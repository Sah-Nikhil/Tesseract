//! The boxes a loose note could go into (v0.48, ADR-0067), after IBM's SwiftFile: when the
//! organiser is not sure, it offers the likeliest boxes and the user files the note with one click.
//!
//! **Nothing about the choices is stored.** They are worked out from the boxes as they are now, so
//! a note filed a moment ago already counts for the next one. That is how the choices learn: in a
//! test that stopped the boxes taking notes in, the choices stopped getting better.

use super::readings::{self, Readings};
use super::{grouping, load_objs, parts};
use crate::commands::canvas::ensure_inbox;
use crate::vault::AppState;
use rusqlite::{params, Connection};
use serde::Serialize;
use std::collections::HashSet;
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Manager, State};

/// With fewer boxes than this the user sees them all at a glance, and most loose notes want a new
/// box anyway: nothing is asked.
const LEAST_BOXES: usize = 4;

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BoxChoice {
    pub object_id: String,
    /// The boxes that suit it, best first.
    pub boxes: Vec<OfferedBox>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OfferedBox {
    pub id: String,
    /// The boxes inside it, best first.
    pub parts: Vec<String>,
}

/// The notes whose words are still those the user said "leave loose" to.
pub(super) fn left_loose(conn: &Connection, readings: &Readings) -> rusqlite::Result<HashSet<String>> {
    let mut stmt = conn.prepare("SELECT object_id, text_hash FROM left_loose")?;
    let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
    let rows: Vec<(String, String)> = rows.collect::<rusqlite::Result<_>>()?;
    Ok(rows.into_iter().filter(|(id, hash)| readings.hash_of(id).as_ref() == Some(hash)).map(|(id, _)| id).collect())
}

/// Comparing every note with every other is the slow part, and the answer to it stays the same
/// until a note comes, goes or changes.
type Kept = Mutex<Option<(u64, Arc<grouping::Reading>)>>;

fn choose(conn: &Connection, readings: &Readings, kept: &Kept) -> Result<Vec<BoxChoice>, String> {
    let said = |e: rusqlite::Error| e.to_string();
    let objs = load_objs(conn, &ensure_inbox(conn).map_err(said)?)?;
    let stamp = readings.stamp(&objs);
    let mut kept = kept.lock().unwrap();
    let read = match &*kept {
        Some((of, read)) if *of == stamp => read.clone(),
        _ => {
            let Some(read) = readings.read(&objs).map(Arc::new) else { return Ok(Vec::new()) };
            *kept = Some((stamp, read.clone()));
            read
        }
    };
    let nested = parts::inside(conn).map_err(said)?;
    let (mut boxes, mut inner): (Vec<&str>, Vec<&str>) = (Vec::new(), Vec::new());
    fn number<'a>(known: &mut Vec<&'a str>, id: &'a str) -> usize {
        known.iter().position(|b| *b == id).unwrap_or_else(|| {
            known.push(id);
            known.len() - 1
        })
    }
    let (now, part): (Vec<Option<usize>>, Vec<Option<usize>>) = objs
        .iter()
        .map(|o| match (o.coll.as_deref(), o.coll.as_ref().and_then(|c| nested.get(c))) {
            (Some(part), Some((whole, _))) => (Some(number(&mut boxes, whole)), Some(number(&mut inner, part))),
            (whole, _) => (whole.map(|w| number(&mut boxes, w)), None),
        })
        .unzip();
    if boxes.len() < LEAST_BOXES {
        return Ok(Vec::new());
    }
    let alone = left_loose(conn, readings).map_err(said)?;
    let mut out: Vec<(f32, BoxChoice)> = objs
        .iter()
        .zip(read.choices(&now, &part))
        .filter(|(o, offers)| !offers.is_empty() && !o.membership_is_users() && !alone.contains(&o.id) && readings.text_of(&o.id).is_some())
        .map(|(o, offers)| {
            let offered = |o: &grouping::Offer| OfferedBox {
                id: boxes[o.group].to_string(),
                parts: o.parts.iter().map(|&p| inner[p].to_string()).collect(),
            };
            (offers[0].suits, BoxChoice { object_id: o.id.clone(), boxes: offers.iter().map(offered).collect() })
        })
        .collect();
    // The clearest first: those take a glance each, and what they add helps with the rest.
    out.sort_by(|a, b| b.0.total_cmp(&a.0).then_with(|| a.1.object_id.cmp(&b.1.object_id)));
    Ok(out.into_iter().map(|x| x.1).collect())
}

/// Is there a loose note, and enough boxes to choose from?
fn anything_to_ask(conn: &Connection) -> rusqlite::Result<bool> {
    conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM objects WHERE deleted_at IS NULL AND primary_collection_id IS NULL AND pinned = 0 \
            AND canvas_id = (SELECT id FROM canvases WHERE kind = 'inbox')) \
         AND (SELECT COUNT(*) FROM collections WHERE part_of IS NULL) >= ?1",
        [LEAST_BOXES as i64],
        |r| r.get(0),
    )
}

/// The loose notes with the boxes each could go into. Never loads the generative model.
#[tauri::command]
pub async fn box_choices(app: AppHandle) -> Result<Vec<BoxChoice>, String> {
    static KEPT: Kept = Mutex::new(None);
    let state = app.state::<AppState>();
    if !state.db.lock().unwrap().as_ref().is_some_and(|c| anything_to_ask(c).unwrap_or(false)) {
        return Ok(Vec::new());
    }
    // `None`: the small model isn't installed, or the Vault is too large to compare.
    let Some(readings) = readings::at_hand(&app).await else { return Ok(Vec::new()) };
    let guard = state.db.lock().unwrap();
    choose(guard.as_ref().ok_or("vault not initialized")?, &readings, &KEPT)
}

fn set_left_loose(conn: &Connection, id: &str, leave: bool) -> Result<(), String> {
    if !leave {
        return conn.execute("DELETE FROM left_loose WHERE object_id = ?1", [id]).map(|_| ()).map_err(|e| e.to_string());
    }
    let text = crate::jobs::embed_input_for(conn, id).map_err(|e| e.to_string())?.ok_or("this has no words to go by")?;
    conn.execute(
        "INSERT INTO left_loose (object_id, text_hash) VALUES (?1, ?2) ON CONFLICT(object_id) DO UPDATE SET text_hash = excluded.text_hash",
        params![id, readings::hash(text.trim())],
    )
    .map(|_| ())
    .map_err(|e| e.to_string())
}

/// `leave: false` takes the answer back.
#[tauri::command]
pub fn leave_loose(state: State<AppState>, object_id: String, leave: bool) -> Result<(), String> {
    let guard = state.db.lock().unwrap();
    set_left_loose(guard.as_ref().ok_or("vault not initialized")?, &object_id, leave)
}

#[cfg(test)]
mod tests {
    use super::super::algorithmic_pass_with;
    use super::super::readings::{add, reword, vault};
    use super::*;
    use crate::commands::canvas::assign_to_collection_core;

    fn box_of(conn: &Connection, id: &str) -> Option<String> {
        conn.query_row("SELECT primary_collection_id FROM objects WHERE id = ?1", [id], |r| r.get(0)).unwrap()
    }

    fn offered(conn: &Connection, r: &Readings, kept: &Kept, id: &str) -> Option<Vec<String>> {
        choose(conn, r, kept).unwrap().into_iter().find(|c| c.object_id == id).map(|c| c.boxes.into_iter().map(|b| b.id).collect())
    }

    /// A note as much like the first subject as the second.
    const TORN: &[(usize, f32)] = &[(0, 1.0), (40, 1.0), (500, 0.4)];

    #[test]
    fn v0_48_a_torn_note_is_left_loose_and_offered_both_boxes_first() {
        let (v, ids, mut r) = vault(&[0, 40, 90, 20], 4);
        algorithmic_pass_with(&v.conn, Some(&r)).unwrap();
        let torn = add(&v.conn, &mut r, "torn", TORN);
        algorithmic_pass_with(&v.conn, Some(&r)).unwrap();
        assert_eq!(box_of(&v.conn, &torn), None);
        let kept = Kept::default();
        let all = choose(&v.conn, &r, &kept).unwrap();
        assert_eq!(all.len(), 1, "a filed note is not asked about: {all:?}");
        let mut both = [0, 4].map(|n| box_of(&v.conn, &ids[n]).unwrap());
        let mut got: Vec<String> = all[0].boxes.iter().map(|b| b.id.clone()).collect();
        both.sort();
        got.sort();
        assert_eq!(got, both, "and not the boxes it has nothing to do with");
        // The user's pin says it is loose on purpose.
        v.conn.execute("UPDATE objects SET pinned = 1 WHERE id = ?1", [&torn]).unwrap();
        assert_eq!(offered(&v.conn, &r, &kept, &torn), None);
    }

    #[test]
    fn v0_48_what_the_user_chose_counts_for_the_very_next_note() {
        for pick in [0, 4] {
            let (v, ids, mut r) = vault(&[0, 40, 90, 20], 4);
            algorithmic_pass_with(&v.conn, Some(&r)).unwrap();
            let first = add(&v.conn, &mut r, "torn", TORN);
            let next = add(&v.conn, &mut r, "torn too", TORN);
            // The same comparison serves before and after: only where the notes are has changed.
            let kept = Kept::default();
            assert!(offered(&v.conn, &r, &kept, &next).is_some());
            let chosen = box_of(&v.conn, &ids[pick]).unwrap();
            assign_to_collection_core(&v.conn, &first, Some(&chosen)).unwrap();
            assert_eq!(offered(&v.conn, &r, &kept, &next).unwrap()[0], chosen);
            assert_eq!(offered(&v.conn, &r, &kept, &first), None);
        }
    }

    #[test]
    fn v0_48_left_loose_means_not_asked_and_not_filed_until_the_words_change() {
        let (v, ids, mut r) = vault(&[0, 40, 90, 20], 4);
        algorithmic_pass_with(&v.conn, Some(&r)).unwrap();
        // Plainly of the first subject: Sync would file it.
        let id = add(&v.conn, &mut r, "plain", &[(0, 1.0), (500, 0.4)]);
        let kept = Kept::default();
        set_left_loose(&v.conn, &id, true).unwrap();
        assert_eq!(offered(&v.conn, &r, &kept, &id), None);
        algorithmic_pass_with(&v.conn, Some(&r)).unwrap();
        assert_eq!(box_of(&v.conn, &id), None);

        set_left_loose(&v.conn, &id, false).unwrap();
        assert!(offered(&v.conn, &r, &kept, &id).is_some(), "the answer was taken back");
        set_left_loose(&v.conn, &id, true).unwrap();
        reword(&mut r, &id, "plain, and more");
        assert!(offered(&v.conn, &r, &kept, &id).is_some(), "other words, another question");
        algorithmic_pass_with(&v.conn, Some(&r)).unwrap();
        assert_eq!(box_of(&v.conn, &id), box_of(&v.conn, &ids[0]));
        // Filed, so the old answer is gone for good.
        assert_eq!(v.conn.query_row("SELECT COUNT(*) FROM left_loose", [], |r| r.get::<_, i64>(0)).unwrap(), 0);
    }

    #[test]
    fn v0_48_the_boxes_inside_a_box_come_with_it_the_likeliest_first() {
        for likely in [2, 3] {
            let (v, ids, mut r) = vault(&[0, 40, 90, 20], 4);
            algorithmic_pass_with(&v.conn, Some(&r)).unwrap();
            let whole = box_of(&v.conn, &ids[0]).unwrap();
            for (part, n) in [("p1", 2), ("p2", 3)] {
                v.conn
                    .execute("INSERT INTO collections (id, name, created_by, created_at, part_of, part) VALUES (?1, ?1, 'sync', 0, ?2, ?1)", [part, &whole])
                    .unwrap();
                v.conn.execute("UPDATE objects SET primary_collection_id = ?1 WHERE id = ?2", [part, &ids[n]]).unwrap();
            }
            // Like note `likely` in what only that note has.
            let id = add(&v.conn, &mut r, "torn", &[(0, 1.0), (40, 1.0), (300 + likely, 0.6)]);
            let all = choose(&v.conn, &r, &Kept::default()).unwrap();
            let asked = all.iter().find(|c| c.object_id == id).unwrap();
            let got = asked.boxes.iter().find(|b| b.id == whole).unwrap();
            assert_eq!(got.parts, if likely == 2 { ["p1", "p2"] } else { ["p2", "p1"] });
            assert!(asked.boxes.iter().all(|b| !b.id.starts_with('p') && (b.id == whole || b.parts.is_empty())));
        }
    }

    #[test]
    fn v0_48_nothing_is_asked_while_there_are_only_a_few_boxes() {
        for (about, asks) in [(&[0, 40, 90][..], false), (&[0, 40, 90, 20][..], true)] {
            let (v, ids, r) = vault(about, 4);
            algorithmic_pass_with(&v.conn, Some(&r)).unwrap();
            assert!(!anything_to_ask(&v.conn).unwrap(), "every note is filed");
            assign_to_collection_core(&v.conn, &ids[0], None).unwrap();
            assert_eq!(anything_to_ask(&v.conn).unwrap(), asks);
            assert_eq!(choose(&v.conn, &r, &Kept::default()).unwrap().len(), usize::from(asks));
        }
    }
}
