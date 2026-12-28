//! The readings `grouping` works from (ADR-0064): made by the small model when they are missing,
//! kept in `sort_readings` until the note's words change.

use super::{grouping, normalize, Obj};
use crate::vault::AppState;
use rusqlite::{params, Connection, OptionalExtension};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::hash::{Hash, Hasher};
use tauri::{AppHandle, Manager};

/// How many notes are read before their readings are saved, so a stopped Sync keeps its work.
const SAVE_EVERY: usize = 64;

struct Note {
    text: String,
    reading: Vec<f32>,
    /// The generative model's state of mind (`minds`), once it has read the note.
    mind: Option<Vec<f32>>,
}

pub(super) struct Readings {
    notes: HashMap<String, Note>,
    topics: Vec<Vec<f32>>,
}

impl Readings {
    /// The notes Sync has read, oldest first.
    pub(super) fn ids(&self) -> Vec<String> {
        let mut ids: Vec<String> = self.notes.keys().cloned().collect();
        ids.sort_unstable();
        ids
    }

    pub(super) fn texts(&self) -> Vec<&str> {
        self.ids().iter().filter_map(|id| self.text_of(id)).collect()
    }

    pub(super) fn text_of(&self, id: &str) -> Option<&str> {
        self.notes.get(id).map(|n| n.text.as_str())
    }

    /// Says which words an answer about this note was given for.
    pub(super) fn hash_of(&self, id: &str) -> Option<String> {
        self.text_of(id).map(hash)
    }

    pub(super) fn reading_of(&self, id: &str) -> Option<&[f32]> {
        self.notes.get(id).map(|n| n.reading.as_slice())
    }

    fn add_minds(&mut self, app: &AppHandle) -> Option<()> {
        let state = app.state::<AppState>();
        let guard = state.db.lock().unwrap();
        let conn = guard.as_ref()?;
        for (id, note) in &mut self.notes {
            note.mind = super::minds::stored(conn, id, &hash(&note.text)).ok().flatten();
        }
        Some(())
    }

    /// Changes whenever `read` would give another answer for these notes.
    pub(super) fn stamp(&self, objs: &[Obj]) -> u64 {
        let mut h = std::hash::DefaultHasher::new();
        for o in objs {
            let note = self.notes.get(&o.id);
            (&o.id, note.map(|n| (&n.text, n.mind.is_some()))).hash(&mut h);
        }
        h.finish()
    }

    /// The average note.
    pub(super) fn ordinary(&self) -> Vec<f32> {
        let mut mean = vec![0.0; super::config::EMBED_DIM];
        for n in self.notes.values() {
            mean.iter_mut().zip(&n.reading).for_each(|(m, x)| *m += x / self.notes.len() as f32);
        }
        mean
    }

    /// `parts::idea_inputs`, read once while the app is open.
    pub(super) async fn ideas(&self, app: &AppHandle) -> Option<Vec<Vec<f32>>> {
        static READ: tokio::sync::OnceCell<Vec<Vec<f32>>> = tokio::sync::OnceCell::const_new();
        read_once(app, &READ, super::parts::idea_inputs()).await
    }

    /// Every note read together, in the order of `objs` (whose vectors are not centred yet).
    /// `None` when there is nothing to compare or too much to hold in memory.
    pub(super) fn read(&self, objs: &[Obj]) -> Option<grouping::Reading> {
        if objs.is_empty() || objs.len() > grouping::MAX_NOTES || self.topics.is_empty() {
            return None;
        }
        // A note the model refused, or that arrived after the readings were made, is judged by
        // the vector Search has of it. One such note must not send the whole Vault back to the
        // older method.
        let texts: Vec<&str> = objs.iter().map(|o| self.notes.get(&o.id).map_or("", |n| n.text.as_str())).collect();
        let doc: Vec<Vec<f32>> = objs.iter().map(|o| o.vec.clone()).collect();
        let second: Vec<Vec<f32>> =
            objs.iter().map(|o| self.notes.get(&o.id).map_or_else(|| o.vec.clone(), |n| n.reading.clone())).collect();
        let minds: Vec<Option<&[f32]>> = objs.iter().map(|o| self.notes.get(&o.id)?.mind.as_deref()).collect();
        Some(grouping::read(&texts, &doc, &second, &minds, &self.topics))
    }
}

pub(super) fn hash(text: &str) -> String {
    format!("{:x}", Sha256::digest(text.as_bytes()))
}

fn stored(conn: &Connection, id: &str, text_hash: &str) -> rusqlite::Result<Option<Vec<f32>>> {
    let blob: Option<Vec<u8>> = conn
        .query_row(
            "SELECT reading FROM sort_readings WHERE object_id = ?1 AND text_hash = ?2",
            [id, text_hash],
            |r| r.get(0),
        )
        .optional()?;
    Ok(blob
        .map(|b| b.as_chunks::<4>().0.iter().map(|c| f32::from_le_bytes(*c)).collect::<Vec<f32>>())
        .filter(|v| v.len() == super::config::EMBED_DIM))
}

fn store(conn: &Connection, id: &str, text_hash: &str, reading: &[f32]) -> rusqlite::Result<()> {
    let blob: Vec<u8> = reading.iter().flat_map(|x| x.to_le_bytes()).collect();
    // OR IGNORE does not cover a foreign key: a note deleted meanwhile must not fail the rest.
    conn.execute(
        "INSERT INTO sort_readings (object_id, text_hash, reading) \
         SELECT id, ?2, ?3 FROM objects WHERE id = ?1 \
         ON CONFLICT(object_id) DO UPDATE SET text_hash = excluded.text_hash, reading = excluded.reading",
        params![id, text_hash, blob],
    )?;
    Ok(())
}

type Waiting = Vec<(String, String)>;

/// The Inbox notes Sync will sort, split into those already read and those still to read.
fn gather(conn: &Connection) -> Result<(HashMap<String, Note>, Waiting), String> {
    let inbox = super::ensure_inbox(conn).map_err(|e| e.to_string())?;
    let ids: Vec<String> = {
        let mut stmt = conn
            .prepare(
                "SELECT o.id FROM objects o JOIN object_embeddings_text e ON e.object_id = o.id \
                 WHERE o.deleted_at IS NULL AND o.canvas_id = ?1 ORDER BY o.id",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt.query_map([&inbox], |r| r.get(0)).map_err(|e| e.to_string())?;
        rows.collect::<rusqlite::Result<_>>().map_err(|e| e.to_string())?
    };
    let (mut known, mut waiting) = (HashMap::new(), Vec::new());
    for id in ids {
        let Some(text) = crate::jobs::embed_input_for(conn, &id).map_err(|e| e.to_string())? else { continue };
        let text = text.trim().to_string();
        match stored(conn, &id, &hash(&text)).map_err(|e| e.to_string())? {
            Some(reading) => {
                known.insert(id, Note { text, reading, mind: None });
            }
            None => waiting.push((id, text)),
        }
    }
    Ok((known, waiting))
}

/// Makes whatever readings are missing. `None` sends Sync to the older method: the small model
/// isn't installed or won't answer, or the Vault is past `grouping::MAX_NOTES`.
pub(super) async fn prepare(app: &AppHandle) -> Option<Readings> {
    let mut read = by_the_small_model(app).await?;
    super::minds::read_for_sync(app).await;
    read.add_minds(app)?;
    Some(read)
}

/// The same without loading the generative model: a note it has not read yet goes without.
pub(super) async fn at_hand(app: &AppHandle) -> Option<Readings> {
    let mut read = by_the_small_model(app).await?;
    read.add_minds(app)?;
    Some(read)
}

async fn by_the_small_model(app: &AppHandle) -> Option<Readings> {
    let state = app.state::<AppState>();
    let (mut notes, waiting) = gather(state.db.lock().unwrap().as_ref()?).ok()?;
    if notes.is_empty() && waiting.is_empty() || notes.len() + waiting.len() > grouping::MAX_NOTES {
        return None;
    }
    let topics = topic_readings(app).await?;
    for batch in waiting.chunks(SAVE_EVERY) {
        let texts: Vec<String> = batch.iter().map(|(_, t)| t.clone()).collect();
        let answers = ask(app, &texts).await?;
        let guard = state.db.lock().unwrap();
        let conn = guard.as_ref()?;
        for ((id, text), answer) in batch.iter().zip(answers) {
            let Ok(mut reading) = answer else { continue };
            normalize(&mut reading);
            let _ = store(conn, id, &hash(text), &reading);
            notes.insert(id.clone(), Note { text: text.clone(), reading, mind: None });
        }
    }
    Some(Readings { notes, topics })
}

async fn ask(app: &AppHandle, texts: &[String]) -> Option<Vec<Result<Vec<f32>, String>>> {
    if !crate::jobs::ensure_embedder(app).await {
        return None;
    }
    let state = app.state::<AppState>();
    let slot = state.embedder.lock().await;
    let answers = slot.as_ref()?.embed_each_with_prefix(texts, grouping::READING_PREFIX).await.ok()?;
    (answers.len() == texts.len()).then_some(answers)
}

/// The topic map is the same for every Vault, so it is read once while the app is open.
async fn topic_readings(app: &AppHandle) -> Option<Vec<Vec<f32>>> {
    static READ: tokio::sync::OnceCell<Vec<Vec<f32>>> = tokio::sync::OnceCell::const_new();
    read_once(app, &READ, grouping::topic_inputs()).await
}

async fn read_once(app: &AppHandle, kept: &'static tokio::sync::OnceCell<Vec<Vec<f32>>>, texts: Vec<String>) -> Option<Vec<Vec<f32>>> {
    kept.get_or_try_init(|| async {
        let answers = ask(app, &texts).await.ok_or(())?;
        let mut vecs: Vec<Vec<f32>> = answers.into_iter().collect::<Result<_, _>>().map_err(|_| ())?;
        vecs.iter_mut().for_each(|v| normalize(v));
        Ok::<_, ()>(vecs)
    })
    .await
    .ok()
    .cloned()
}

/// For the tests of `choices`.
#[cfg(test)]
pub(super) use tests::{add, reword, vault};

#[cfg(test)]
mod tests {
    use super::super::algorithmic_pass_with;
    use super::*;
    use crate::test_support::{embedding_vec, make_object, seed_embedding, TestVault};

    /// The topic map as its own directions, so a note can be put "near topic k" exactly.
    fn topics() -> Vec<Vec<f32>> {
        (0..grouping::topic_inputs().len()).map(|k| embedding_vec(&[(k, 1.0)])).collect()
    }

    /// `per` notes near each of `about`, each with a direction of its own.
    pub(in crate::sync) fn vault(about: &[usize], per: usize) -> (TestVault, Vec<String>, Readings) {
        let v = TestVault::new();
        let inbox = crate::commands::canvas::ensure_inbox(&v.conn).unwrap();
        let (mut ids, mut notes) = (Vec::new(), HashMap::new());
        for &k in about {
            for _ in 0..per {
                let id = make_object(&v.conn, "note", "n");
                v.conn.execute("UPDATE objects SET canvas_id = ?1 WHERE id = ?2", params![inbox, id]).unwrap();
                let mut vec = embedding_vec(&[(k, 1.0), (300 + ids.len(), 0.5)]);
                normalize(&mut vec);
                seed_embedding(&v.conn, &id, &vec);
                notes.insert(id.clone(), Note { text: "a note".into(), reading: vec, mind: None });
                ids.push(id);
            }
        }
        (v, ids, Readings { notes, topics: topics() })
    }

    /// One more Inbox note, pointing where `entries` say.
    pub(in crate::sync) fn add(conn: &Connection, r: &mut Readings, text: &str, entries: &[(usize, f32)]) -> String {
        let inbox = crate::commands::canvas::ensure_inbox(conn).unwrap();
        let id = make_object(conn, "note", text);
        conn.execute("UPDATE objects SET canvas_id = ?1 WHERE id = ?2", params![inbox, id]).unwrap();
        let mut vec = embedding_vec(entries);
        normalize(&mut vec);
        seed_embedding(conn, &id, &vec);
        // As `gather` has it, so that an answer about these words is found again.
        let text = crate::jobs::embed_input_for(conn, &id).unwrap().unwrap().trim().to_string();
        r.notes.insert(id.clone(), Note { text, reading: vec, mind: None });
        id
    }

    pub(in crate::sync) fn reword(r: &mut Readings, id: &str, text: &str) {
        r.notes.get_mut(id).unwrap().text = text.into();
    }

    fn boxes(conn: &Connection) -> HashMap<String, Option<String>> {
        let mut s = conn
            .prepare("SELECT o.id, c.name FROM objects o LEFT JOIN collections c ON c.id = o.primary_collection_id")
            .unwrap();
        let rows = s.query_map([], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        rows.collect::<rusqlite::Result<_>>().unwrap()
    }

    #[test]
    fn v0_45_sync_boxes_each_subject_and_names_it_from_the_topic_map() {
        let (v, ids, r) = vault(&[0, 40, 90], 4);
        let out = algorithmic_pass_with(&v.conn, Some(&r)).unwrap();
        assert_eq!((out.new_clusters, out.filed, out.loose), (3, 12, 0));
        let got = boxes(&v.conn);
        for (n, k) in [0usize, 40, 90].into_iter().enumerate() {
            let topic = &grouping::topic_inputs()[k];
            for id in &ids[n * 4..n * 4 + 4] {
                let name = got[id].as_deref().unwrap();
                assert!(topic.starts_with(&format!("{name}: ")), "{name} for {topic}");
            }
        }
    }

    #[test]
    fn v0_45_a_second_sync_changes_nothing() {
        let (v, _, r) = vault(&[0, 40, 90], 4);
        algorithmic_pass_with(&v.conn, Some(&r)).unwrap();
        let before = boxes(&v.conn);
        // v0.47: nor does it date a single note for the phone, or give a reason to sort again.
        v.conn.execute_batch("UPDATE objects SET synced_at = 7; DELETE FROM organiser_events").unwrap();
        let out = algorithmic_pass_with(&v.conn, Some(&r)).unwrap();
        assert_eq!((out.new_clusters, out.collections_cleaned, out.moved), (0, 0, 0));
        assert_eq!(boxes(&v.conn), before);
        let (dated, events): (i64, i64) = v
            .conn
            .query_row("SELECT (SELECT COUNT(*) FROM objects WHERE synced_at <> 7), (SELECT COUNT(*) FROM organiser_events)", [], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap();
        assert_eq!((dated, events), (0, 0));
    }

    #[test]
    fn v0_45_the_users_own_filing_and_pins_are_left_alone() {
        let (v, ids, r) = vault(&[0, 40], 5);
        v.conn
            .execute("INSERT INTO collections (id, name, created_by, created_at) VALUES ('mine', 'Mine', 'user', 0)", [])
            .unwrap();
        // One note of the first subject filed by hand somewhere else, one of the second pinned loose.
        v.conn
            .execute("UPDATE objects SET primary_collection_id = 'mine', filed_by_user = 1 WHERE id = ?1", [&ids[0]])
            .unwrap();
        v.conn.execute("UPDATE objects SET pinned = 1 WHERE id = ?1", [&ids[5]]).unwrap();
        algorithmic_pass_with(&v.conn, Some(&r)).unwrap();
        let got = boxes(&v.conn);
        assert_eq!(got[&ids[0]].as_deref(), Some("Mine"));
        assert_eq!(got[&ids[5]], None);
        assert_eq!(got[&ids[1]].as_deref(), Some("Mine"), "its own subject follows it there");
        assert!(got[&ids[6]].is_some() && got[&ids[6]] != got[&ids[1]]);
    }

    #[test]
    fn v0_45_one_note_without_a_reading_does_not_undo_the_rest() {
        let (v, ids, mut r) = vault(&[0, 40, 90], 4);
        r.notes.remove(&ids[2]);
        let out = algorithmic_pass_with(&v.conn, Some(&r)).unwrap();
        assert_eq!((out.new_clusters, out.loose), (3, 0));
    }

    #[test]
    fn v0_45_new_boxes_never_overlap() {
        let (v, ids, mut r) = vault(&[0, 12, 25, 40, 55, 70, 90], 3);
        // Make the first box much taller than the others in its row.
        let inbox = crate::commands::canvas::ensure_inbox(&v.conn).unwrap();
        for n in 0..14 {
            let id = make_object(&v.conn, "note", "n");
            v.conn.execute("UPDATE objects SET canvas_id = ?1 WHERE id = ?2", params![inbox, id]).unwrap();
            let mut vec = embedding_vec(&[(0, 1.0), (300 + ids.len() + n, 0.5)]);
            normalize(&mut vec);
            seed_embedding(&v.conn, &id, &vec);
            r.notes.insert(id, Note { text: "a note".into(), reading: vec, mind: None });
        }
        algorithmic_pass_with(&v.conn, Some(&r)).unwrap();
        let mut s = v.conn.prepare("SELECT canvas_box_x, canvas_box_y, canvas_box_w, canvas_box_h FROM collections").unwrap();
        let b: Vec<(f64, f64, f64, f64)> = s
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap();
        assert_eq!(b.len(), 7);
        for (i, p) in b.iter().enumerate() {
            for q in &b[..i] {
                let apart = p.0 >= q.0 + q.2 || q.0 >= p.0 + p.2 || p.1 >= q.1 + q.3 || q.1 >= p.1 + p.3;
                assert!(apart, "{p:?} over {q:?}");
            }
        }
    }

    #[test]
    fn v0_45_a_box_is_named_from_its_notes_own_words() {
        let v = TestVault::new();
        place(&v.conn, "c", (0.0, 0.0, 300.0, 300.0));
        let id = make_object(&v.conn, "note", "");
        let body = r#"{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"Train to Jaipur"}]}]}"#;
        v.conn
            .execute(
                "UPDATE objects SET primary_collection_id = 'c', title = NULL, ai_title = 'A Guess', content = ?1, \
                 content_format = 'tiptap' WHERE id = ?2",
                params![body, id],
            )
            .unwrap();
        assert_eq!(super::super::collection_name_samples(&v.conn, "c").unwrap(), ["Train to Jaipur"]);
    }

    fn place(conn: &Connection, id: &str, at: (f64, f64, f64, f64)) {
        conn.execute(
            "INSERT INTO collections (id, name, created_by, created_at, canvas_box_x, canvas_box_y, canvas_box_w, canvas_box_h) \
             VALUES (?1, ?1, 'sync', 0, ?2, ?3, ?4, ?5)",
            params![id, at.0, at.1, at.2, at.3],
        )
        .unwrap();
    }

    fn at(conn: &Connection, id: &str) -> (f64, f64, f64, f64) {
        crate::commands::canvas::box_bounds(conn, id).unwrap().unwrap()
    }

    /// Three boxes: `grows` gets 9 notes, `right` and `under` stand close to it with 3 each.
    fn neighbours() -> (TestVault, Vec<String>, Readings) {
        let (v, ids, r) = vault(&[0, 40, 90], 9);
        place(&v.conn, "grows", (0.0, 0.0, 300.0, 225.0));
        place(&v.conn, "right", (340.0, 0.0, 808.0, 225.0));
        place(&v.conn, "under", (0.0, 260.0, 808.0, 225.0));
        for (n, id) in ids.iter().enumerate() {
            let home = ["grows", "right", "under"][n / 9];
            if n % 9 < 3 {
                v.conn.execute("UPDATE objects SET primary_collection_id = ?1 WHERE id = ?2", [home, id]).unwrap();
            } else if home != "grows" {
                v.conn.execute("DELETE FROM objects WHERE id = ?1", [id]).unwrap();
            }
        }
        (v, ids, r)
    }

    /// Up to six notes that name one project, whose vectors lie near three different topics, and as
    /// many that don't. The project is known, and a look has given each of its notes a part.
    fn project_vault(named: usize) -> (TestVault, Vec<String>, Readings) {
        let (v, ids, mut r) = vault(&[0, 40, 90], 4);
        v.conn.execute("INSERT INTO collections (id, name, created_by, created_at) VALUES ('p', 'Tesseract', 'sync', 0)", []).unwrap();
        v.conn.execute("INSERT INTO projects (word, name, collection_id) VALUES ('tesseract', 'Tesseract', 'p')", []).unwrap();
        for (n, id) in ids.iter().enumerate().filter(|(n, _)| n % 4 < 2).take(named) {
            r.notes.get_mut(id).unwrap().text = "about Tesseract".into();
            answer(&v.conn, &r, id, if n < 5 { "Development" } else { "Marketing" });
        }
        (v, ids, r)
    }

    fn answer(conn: &Connection, r: &Readings, id: &str, part: &str) {
        conn.execute(
            "INSERT OR REPLACE INTO note_parts (object_id, box_id, text_hash, part) VALUES (?1, 'p', ?2, ?3)",
            params![id, r.hash_of(id).unwrap(), part],
        )
        .unwrap();
    }

    fn inside_box(inner: (f64, f64, f64, f64), outer: (f64, f64, f64, f64)) -> bool {
        super::super::holds(outer, inner)
    }

    #[test]
    fn v0_46_notes_that_name_a_project_share_its_box_split_into_parts() {
        let (v, ids, r) = project_vault(6);
        algorithmic_pass_with(&v.conn, Some(&r)).unwrap();
        let got = boxes(&v.conn);
        let of = |n: usize| got[&ids[n]].as_deref();
        assert_eq!([of(0), of(1), of(4)], [Some("Tesseract · Development"); 3]);
        assert_eq!([of(5), of(8), of(9)], [Some("Tesseract · Marketing"); 3]);
        let whole = at(&v.conn, "p");
        let parts: Vec<String> = super::super::parts::inside(&v.conn).unwrap().into_keys().collect();
        assert_eq!(parts.len(), 2);
        for p in &parts {
            assert!(inside_box(at(&v.conn, p), whole), "{:?} in {whole:?}", at(&v.conn, p));
        }
        assert!(!super::super::overlap(at(&v.conn, &parts[0]), at(&v.conn, &parts[1])));
        // Nothing moves the next time.
        let places = |c: &Connection| -> Vec<(String, f64, f64)> {
            c.prepare("SELECT id, canvas_x, canvas_y FROM objects UNION ALL SELECT id, canvas_box_x, canvas_box_y FROM collections ORDER BY 1")
                .unwrap()
                .query_map([], |r| Ok((r.get(0)?, r.get::<_, Option<f64>>(1)?.unwrap_or(-1.0), r.get::<_, Option<f64>>(2)?.unwrap_or(-1.0))))
                .unwrap()
                .collect::<rusqlite::Result<_>>()
                .unwrap()
        };
        let before = places(&v.conn);
        algorithmic_pass_with(&v.conn, Some(&r)).unwrap();
        assert_eq!(boxes(&v.conn), got);
        assert_eq!(places(&v.conn), before);
    }

    #[test]
    fn v0_47_a_box_is_looked_at_when_it_has_grown_and_only_once() {
        let (v, ids, r) = vault(&[0], 10);
        v.conn.execute("INSERT INTO collections (id, name, created_by, created_at) VALUES ('b', 'Box', 'sync', 0)", []).unwrap();
        let put = |n: std::ops::Range<usize>| {
            for id in &ids[n] {
                v.conn.execute("UPDATE objects SET primary_collection_id = 'b' WHERE id = ?1", [id]).unwrap();
            }
        };
        let due = || super::super::parts::due(&v.conn, &r).unwrap().len();
        put(0..5);
        assert_eq!(due(), 0, "too small");
        put(5..7);
        assert_eq!(due(), 1);
        let seen = ids[..7].to_vec();
        super::super::parts::keep(&v.conn, "b", &seen, &vec![None; 7], &r).unwrap();
        assert_eq!(due(), 0, "nothing new");
        put(7..9);
        assert_eq!(due(), 0, "two more are not a different box");
        put(9..10);
        assert_eq!(due(), 1);
        v.conn.execute("UPDATE collections SET created_by = 'user'", []).unwrap();
        assert_eq!(due(), 0, "the user's own box is theirs to divide");
    }

    #[test]
    fn v0_47_a_part_seen_again_keeps_its_box_and_a_name_from_the_old_list_is_replaced() {
        let (v, ids, r) = project_vault(6);
        algorithmic_pass_with(&v.conn, Some(&r)).unwrap();
        let mine: Vec<String> = [0, 1, 4, 5, 8, 9].map(|n: usize| ids[n].clone()).to_vec();
        let of = |n: usize| -> (String, String) {
            v.conn
                .query_row("SELECT c.id, c.name FROM objects o JOIN collections c ON c.id = o.primary_collection_id WHERE o.id = ?1", [&ids[n]], |r| {
                    Ok((r.get(0)?, r.get(1)?))
                })
                .unwrap()
        };
        let (dev, marketing) = (of(0), of(5));
        // What the migration does to a box named from the fixed list.
        v.conn.execute("UPDATE collections SET part = NULL WHERE id = ?1", [&marketing.0]).unwrap();
        let look = ["Engine", "Engine", "Engine", "Reels", "Reels", "Reels"].map(|p| Some(p.to_string()));
        super::super::parts::keep(&v.conn, "p", &mine, &look, &r).unwrap();
        algorithmic_pass_with(&v.conn, Some(&r)).unwrap();
        assert_eq!(of(0), dev, "the same notes: the same box, by the name it had");
        assert_eq!(of(5), (marketing.0, "Tesseract · Reels".to_string()));
    }

    #[test]
    fn v0_46_a_users_own_filing_outranks_the_project_and_an_edited_note_leaves_its_part() {
        let (v, ids, mut r) = project_vault(6);
        v.conn.execute("INSERT INTO collections (id, name, created_by, created_at) VALUES ('mine', 'Mine', 'user', 0)", []).unwrap();
        algorithmic_pass_with(&v.conn, Some(&r)).unwrap();
        crate::commands::canvas::assign_to_collection_core(&v.conn, &ids[0], Some("mine")).unwrap();
        // Its words changed, so the old answer about it no longer counts.
        r.notes.get_mut(&ids[5]).unwrap().text = "Tesseract, but something else".into();
        algorithmic_pass_with(&v.conn, Some(&r)).unwrap();
        let got = boxes(&v.conn);
        assert_eq!(got[&ids[0]].as_deref(), Some("Mine"));
        assert_eq!(got[&ids[5]].as_deref(), Some("Tesseract"));
    }

    #[test]
    fn v0_46_a_project_box_stays_while_only_its_parts_hold_notes_and_goes_with_them() {
        let (v, ids, r) = project_vault(6);
        algorithmic_pass_with(&v.conn, Some(&r)).unwrap();
        // Two more notes joined them, which no look has seen yet.
        for id in ids.iter().filter(|id| boxes(&v.conn)[*id].as_deref() == Some("Tesseract")) {
            answer(&v.conn, &r, id, "Marketing");
        }
        algorithmic_pass_with(&v.conn, Some(&r)).unwrap();
        let direct: i64 = v.conn.query_row("SELECT COUNT(*) FROM objects WHERE primary_collection_id = 'p'", [], |r| r.get(0)).unwrap();
        assert_eq!(direct, 0, "every note is in a part, and the box is still there");
        at(&v.conn, "p");
        v.conn
            .execute("UPDATE objects SET deleted_at = 1 WHERE primary_collection_id IN (SELECT id FROM collections WHERE part_of = 'p')", [])
            .unwrap();
        algorithmic_pass_with(&v.conn, Some(&r)).unwrap();
        let left: i64 = v.conn.query_row("SELECT (SELECT COUNT(*) FROM projects) + (SELECT COUNT(*) FROM collections WHERE id = 'p' OR part IS NOT NULL)", [], |r| r.get(0)).unwrap();
        assert_eq!(left, 0, "swept with its parts, and the project may come back");
    }

    #[test]
    fn v0_46_moving_a_project_box_carries_its_parts_and_a_part_can_not_leave() {
        let (v, ids, r) = project_vault(6);
        algorithmic_pass_with(&v.conn, Some(&r)).unwrap();
        let part: String = v.conn.query_row("SELECT primary_collection_id FROM objects WHERE id = ?1", [&ids[0]], |r| r.get(0)).unwrap();
        let card = || -> (f64, f64) {
            v.conn.query_row("SELECT canvas_x, canvas_y FROM objects WHERE id = ?1", [&ids[0]], |r| Ok((r.get(0)?, r.get(1)?))).unwrap()
        };
        let (whole, was, c) = (at(&v.conn, "p"), at(&v.conn, &part), card());
        crate::commands::canvas::update_collection_bounds_core(&v.conn, "p", whole.0 + 500.0, whole.1 - 40.0, whole.2, whole.3).unwrap();
        let now = at(&v.conn, &part);
        assert_eq!((now.0, now.1), (was.0 + 500.0, was.1 - 40.0));
        assert_eq!(card(), (c.0 + 500.0, c.1 - 40.0));
        crate::commands::canvas::update_collection_bounds_core(&v.conn, &part, 9000.0, 9000.0, now.2, now.3).unwrap();
        assert_eq!(at(&v.conn, &part), now, "back in its place");
        assert_eq!(card(), (c.0 + 500.0, c.1 - 40.0));
    }

    #[test]
    fn v0_46_renaming_and_deleting_a_project_box_takes_its_parts_along() {
        let (v, ids, r) = project_vault(6);
        algorithmic_pass_with(&v.conn, Some(&r)).unwrap();
        crate::commands::canvas::rename_collection_core(&v.conn, "p", "Tess").unwrap();
        assert_eq!(boxes(&v.conn)[&ids[0]].as_deref(), Some("Tess · Development"));
        algorithmic_pass_with(&v.conn, Some(&r)).unwrap();
        assert_eq!(boxes(&v.conn)[&ids[0]].as_deref(), Some("Tess · Development"), "the same part, not a second one");
        crate::commands::canvas::delete_collection_core(&v.conn, "p", true).unwrap();
        assert!([0, 1, 4, 5, 8, 9].iter().all(|&n| boxes(&v.conn)[&ids[n]].is_none()));
        // The user deleted it: Sync does not bring it back.
        algorithmic_pass_with(&v.conn, Some(&r)).unwrap();
        assert!(!boxes(&v.conn).values().flatten().any(|n| n.starts_with("Tess")));
    }

    #[test]
    fn v0_45_a_box_that_grows_pushes_its_neighbours_aside_with_their_cards() {
        let (v, ids, r) = neighbours();
        algorithmic_pass_with(&v.conn, Some(&r)).unwrap();
        let (g, right, under) = (at(&v.conn, "grows"), at(&v.conn, "right"), at(&v.conn, "under"));
        assert!(g.2 > 1000.0 && g.3 > 260.0, "it did grow: {g:?}");
        assert_eq!((g.0, g.1), (0.0, 0.0), "the box that grew stays put");
        assert_eq!((right.0, right.1), (g.2 + super::super::ROOM, 0.0));
        assert_eq!((under.0, under.1), (0.0, g.3 + super::super::ROOM));
        for (id, b) in [(&ids[9], right), (&ids[18], under)] {
            let c: (f64, f64) = v
                .conn
                .query_row("SELECT canvas_x, canvas_y FROM objects WHERE id = ?1", [id], |r| Ok((r.get(0)?, r.get(1)?)))
                .unwrap();
            assert!(c.0 > b.0 && c.0 < b.0 + b.2 && c.1 > b.1 && c.1 < b.1 + b.3, "{c:?} not in {b:?}");
        }
        // Nothing left to push the next time.
        algorithmic_pass_with(&v.conn, Some(&r)).unwrap();
        assert_eq!((at(&v.conn, "right"), at(&v.conn, "under")), (right, under));
    }

    #[test]
    fn v0_45_a_locked_box_or_one_with_a_pinned_card_is_never_pushed() {
        let (v, ids, r) = neighbours();
        v.conn.execute("UPDATE collections SET layout_locked = 1 WHERE id = 'right'", []).unwrap();
        v.conn.execute("UPDATE objects SET pinned = 1, box_placed = 1 WHERE id = ?1", [&ids[18]]).unwrap();
        let (right, under) = (at(&v.conn, "right"), at(&v.conn, "under"));
        algorithmic_pass_with(&v.conn, Some(&r)).unwrap();
        assert_eq!((at(&v.conn, "right").0, at(&v.conn, "right").1), (right.0, right.1));
        assert_eq!((at(&v.conn, "under").0, at(&v.conn, "under").1), (under.0, under.1));
    }

    #[test]
    fn v0_45_a_note_is_read_again_only_when_its_words_change() {
        let v = TestVault::new();
        let inbox = crate::commands::canvas::ensure_inbox(&v.conn).unwrap();
        let id = make_object(&v.conn, "note", "first words");
        v.conn.execute("UPDATE objects SET canvas_id = ?1 WHERE id = ?2", params![inbox, id]).unwrap();
        seed_embedding(&v.conn, &id, &embedding_vec(&[(0, 1.0)]));

        let (known, waiting) = gather(&v.conn).unwrap();
        assert!(known.is_empty() && waiting.len() == 1);
        store(&v.conn, &id, &hash(&waiting[0].1), &embedding_vec(&[(3, 1.0)])).unwrap();
        let (known, waiting) = gather(&v.conn).unwrap();
        assert!(waiting.is_empty() && known[&id].reading == embedding_vec(&[(3, 1.0)]));

        v.conn.execute("UPDATE objects SET title = 'other words' WHERE id = ?1", [&id]).unwrap();
        assert_eq!(gather(&v.conn).unwrap().1.len(), 1);
        // A note deleted while the model was reading it is skipped, not an error.
        store(&v.conn, "gone", "h", &embedding_vec(&[(3, 1.0)])).unwrap();
    }

    /// Notes of five subjects that are only roughly alike, read by the generative model too.
    fn rough(seed: u64) -> (TestVault, Readings) {
        let (v, ids, mut r) = vault(&[0, 40, 90, 20, 100], 6);
        let mut luck = seed;
        for (n, id) in ids.iter().enumerate() {
            let mut vec = embedding_vec(&[([0, 40, 90, 20, 100][n / 6], 1.0)]);
            for k in 300..324 {
                luck ^= luck << 13;
                luck ^= luck >> 7;
                luck ^= luck << 17;
                vec[k] = 0.42 * ((luck % 2001) as f32 / 1000.0 - 1.0);
            }
            normalize(&mut vec);
            seed_embedding(&v.conn, id, &vec);
            let note = r.notes.get_mut(id).unwrap();
            (note.reading, note.mind) = (vec.clone(), Some(vec));
        }
        (v, r)
    }

    #[test]
    fn v0_49_only_the_first_sort_starts_from_the_second_group_finder() {
        // Unmarked: no box. "sync": the empty box a project got a moment ago. "user": a box of the user's.
        let sorted = |other_box: Option<&str>| {
            let (v, r) = rough(16);
            if let Some(by) = other_box {
                v.conn.execute("INSERT INTO collections (id, name, created_by, created_at) VALUES ('c', 'C', ?1, 0)", [by]).unwrap();
            }
            let out = algorithmic_pass_with(&v.conn, Some(&r)).unwrap();
            let asked: usize = v.conn.query_row("SELECT COUNT(*) FROM unchecked_boxes", [], |r| r.get(0)).unwrap();
            assert_eq!(asked, out.new_clusters, "every box a sort makes is to be asked about");
            (out.new_clusters, out.filed)
        };
        assert_eq!(sorted(None), (5, 29));
        assert_eq!(sorted(Some("sync")), (5, 29));
        assert_eq!(sorted(Some("user")), (4, 20), "as in v0.48");
    }

    #[test]
    fn v0_49_a_note_is_not_put_back_in_a_part_it_was_taken_out_of() {
        let (v, ids, r) = project_vault(6);
        algorithmic_pass_with(&v.conn, Some(&r)).unwrap();
        let home = |n: usize| -> String { v.conn.query_row("SELECT primary_collection_id FROM objects WHERE id = ?1", [&ids[n]], |r| r.get(0)).unwrap() };
        let part = home(0);
        assert_ne!(part, "p");
        let words = super::super::cards::words_hash(&v.conn, &ids[0]).unwrap();
        v.conn.execute("INSERT INTO kept_out (object_id, collection_id, text_hash) VALUES (?1, ?2, ?3)", params![ids[0], part, words]).unwrap();
        algorithmic_pass_with(&v.conn, Some(&r)).unwrap();
        assert_eq!((home(0), home(1)), ("p".to_string(), part));
    }
}
