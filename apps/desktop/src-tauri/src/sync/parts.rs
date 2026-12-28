//! The boxes inside a box (v0.47, ADR-0066; v0.46 picked them from a fixed list of nine).
//!
//! When a box has formed or grown, the generative model reads each of its notes again, this time
//! told which box it is in (`models_host::reader_inputs_inside`). `grouping::inside` then groups
//! the notes the way whole boxes are found, with the box's own subject taken out. Asking the model
//! to list folders and sort the notes into them put a fifth of the notes in a wrong part even
//! where two such answers agreed; this puts about a sixth there, and writes far less text.
//!
//! The model then names all the parts of a box in one answer, so they can be told apart.
//! `ideas.txt`, and the tags and box names the user wrote, are shown to it only as examples of how
//! exact a name should be.

use super::projects::{ask, cut, with_db};
use super::readings::Readings;
use super::{dot, Obj};
use crate::commands::objects::now_ms;
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, HashMap, HashSet};
use tauri::AppHandle;
use uuid::Uuid;

/// A box with this many notes is looked at.
const SPLIT_AT: usize = 6;
/// Notes the last look has not seen before the box is looked at again.
const LOOK_AGAIN: usize = 3;
const PART_LEAST: usize = 2;
/// The boxes one Sync looks at, those with most unseen notes first; the rest wait for the next.
const BOXES_PER_SYNC: usize = 3;
/// Notes the model is shown beside the one it reads.
const NOTES_SHOWN: usize = 14;
/// Notes of a part its name is made from.
const NOTES_NAMED: usize = 6;
const IDEAS_SHOWN: usize = 14;
/// Between a box and its part in the part's stored name. The Board shows what follows it.
pub(crate) const PART_SEPARATOR: &str = " · ";

const NAME_PARTS: &str = "/no_think You keep one person's notes in order. The folder below holds smaller folders, each with the \
notes in it. Name every smaller folder: 1 to 3 words, exact, true of all the notes in it, and never the name of the whole folder. \
Say the one matter they share, not a detail of a single note. The names must tell the smaller folders apart. Never join two \
things with \"and\" or \"&\".\nThe idea words show the level of a good name. Use one as it is only when it fits perfectly; \
otherwise write a more exact one.";

/// `area|name|hint` per line.
fn ideas() -> impl Iterator<Item = (&'static str, &'static str)> {
    include_str!("ideas.txt").lines().filter_map(|l| {
        let mut p = l.split('|').skip(1);
        Some((p.next()?, p.next()?))
    })
}

/// What the small model is asked to read for each idea.
pub(super) fn idea_inputs() -> Vec<String> {
    ideas().map(|(name, hint)| format!("{name}: {hint}")).collect()
}

/// The ideas nearest to these notes, allowing for ideas near everything.
fn ideas_for(notes: &[&[f32]], ordinary: &[f32], vecs: &[Vec<f32>]) -> Vec<&'static str> {
    let usual: Vec<f32> = vecs.iter().map(|v| dot(v, ordinary)).collect();
    let mut votes = vec![0.0f32; vecs.len()];
    for note in notes {
        let s: Vec<f32> = vecs.iter().zip(&usual).map(|(v, u)| dot(v, note) - 0.5 * u).collect();
        let mut near: Vec<usize> = (0..s.len()).collect();
        near.sort_by(|&a, &b| s[b].total_cmp(&s[a]));
        near.into_iter().take(4).enumerate().for_each(|(rank, k)| votes[k] += 1.0 / (rank + 1) as f32);
    }
    let names: Vec<&str> = ideas().map(|i| i.0).collect();
    let mut order: Vec<usize> = (0..votes.len()).filter(|&k| votes[k] > 0.0).collect();
    order.sort_by(|&a, &b| votes[b].total_cmp(&votes[a]));
    order.into_iter().take(IDEAS_SHOWN).filter_map(|k| names.get(k).copied()).collect()
}

/// What the user calls things: the names of the boxes they made and the tags they wrote. This is
/// how the ideas grow with use.
fn own_words(conn: &Connection) -> rusqlite::Result<Vec<String>> {
    conn.prepare(
        "SELECT name FROM collections WHERE created_by = 'user' AND part_of IS NULL \
         UNION SELECT t.name FROM tags t JOIN object_tags o ON o.tag_id = t.id WHERE o.source = 'user' LIMIT 12",
    )?
    .query_map([], |r| r.get(0))?
    .collect()
}

fn tidy_name(name: &str) -> Option<String> {
    let name = name.replace('·', " ").split_whitespace().collect::<Vec<_>>().join(" ");
    (!name.is_empty()).then_some(name)
}

/// What each note is called after: the names in `answer`, one per group. A name that is missing,
/// or given twice, or that of the whole box, leaves its notes in the box itself.
fn named(answer: &Value, whole: &str, groups: &[Vec<usize>], notes: usize) -> Vec<Option<String>> {
    let mut out = vec![None; notes];
    let mut taken = HashSet::from([whole.to_lowercase()]);
    for (k, group) in groups.iter().enumerate() {
        let Some(name) = answer[(k + 1).to_string()].as_str().and_then(tidy_name) else { continue };
        if taken.insert(name.to_lowercase()) {
            group.iter().for_each(|&i| out[i] = Some(name.clone()));
        }
    }
    out
}

fn names_schema(groups: usize) -> String {
    let keys: Vec<String> = (1..=groups).map(|k| k.to_string()).collect();
    let each: Map<String, Value> = keys.iter().map(|k| (k.clone(), json!({ "type": "string", "maxLength": 30 }))).collect();
    json!({ "type": "object", "properties": each, "required": keys }).to_string()
}

struct Look {
    box_id: String,
    name: String,
    ids: Vec<String>,
    texts: Vec<String>,
}

/// Up to `most` of these, spread evenly.
fn some_of<T>(all: &[T], most: usize) -> impl Iterator<Item = &T> {
    let shown = most.min(all.len());
    (0..shown).map(move |k| &all[k * all.len() / shown])
}

impl Look {
    fn question(&self, groups: &[Vec<usize>], ideas: &[String]) -> String {
        let mut out = format!("Idea words: {}\n\nThe whole folder: {}", ideas.join(", "), self.name);
        for (k, group) in groups.iter().enumerate() {
            out += &format!("\n\nSmaller folder {}:", k + 1);
            for &i in some_of(group, NOTES_NAMED) {
                out += &format!("\n- {}", cut(&self.texts[i], 220));
            }
        }
        out
    }
}

/// Boxes with enough notes the last look has not seen. Never one the user made or that lies in
/// another.
pub(super) fn due(conn: &Connection, readings: &Readings) -> rusqlite::Result<Vec<(String, Vec<String>)>> {
    let mut of: BTreeMap<String, (Vec<String>, usize)> = BTreeMap::new();
    let rows: Vec<(String, String, Option<String>, Option<String>)> = conn
        .prepare(
            "SELECT o.id, w.id, p.box_id, p.text_hash FROM objects o JOIN collections c ON c.id = o.primary_collection_id \
             JOIN collections w ON w.id = COALESCE(c.part_of, c.id) LEFT JOIN note_parts p ON p.object_id = o.id \
             WHERE o.deleted_at IS NULL AND w.created_by = 'sync' ORDER BY o.id",
        )?
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?
        .collect::<rusqlite::Result<_>>()?;
    for (id, whole, seen_in, seen_hash) in rows {
        let Some(hash) = readings.hash_of(&id) else { continue };
        let of = of.entry(whole.clone()).or_default();
        of.1 += usize::from(seen_in.as_deref() != Some(&whole) || seen_hash.as_deref() != Some(&hash));
        of.0.push(id);
    }
    // Parts named from the old fixed list are due however small the box is.
    let old: HashSet<String> = inside(conn)?.into_values().filter(|(_, part)| part.is_none()).map(|(whole, _)| whole).collect();
    let mut due: Vec<(String, Vec<String>, usize)> = of
        .into_iter()
        .map(|(b, (ids, new))| (b, ids, new))
        .filter(|(b, ids, new)| *new >= LOOK_AGAIN && (ids.len() >= SPLIT_AT || old.contains(b)))
        .collect();
    due.sort_by_key(|d| std::cmp::Reverse(d.2));
    due.truncate(BOXES_PER_SYNC);
    Ok(due.into_iter().map(|(b, ids, _)| (b, ids)).collect())
}

/// Looks inside the boxes that are due. `true` when any was looked at, so the notes are sorted
/// into the parts found.
pub(super) async fn look(app: &AppHandle, readings: &Readings) -> bool {
    let looks = with_db(app, |c| {
        let mut looks = Vec::new();
        for (box_id, ids) in due(c, readings)? {
            let name = c.query_row("SELECT name FROM collections WHERE id = ?1", [&box_id], |r| r.get(0))?;
            let texts = ids.iter().map(|id| readings.text_of(id).unwrap_or_default().to_string()).collect();
            looks.push(Look { box_id, name, ids, texts });
        }
        Ok(Some((looks, own_words(c)?)))
    });
    let Some((looks, own)) = looks.filter(|(looks, _)| !looks.is_empty()) else { return false };

    let inputs: Vec<[String; 2]> = looks
        .iter()
        .flat_map(|l| {
            let shown: Vec<String> = some_of(&l.texts, NOTES_SHOWN).map(|t| cut(t, 110)).collect();
            l.texts.iter().map(move |t| crate::models_host::reader_inputs_inside(&l.name, &shown, t)).collect::<Vec<_>>()
        })
        .collect();
    let Some(states) = super::minds::read_all(app, inputs.into_iter().flatten().collect()).await else { return false };
    let mut states = states.into_iter();

    let ideas = readings.ideas(app).await.unwrap_or_default();
    let ordinary = readings.ordinary();
    let mut found = Vec::new();
    let mut questions = Vec::new();
    for (k, l) in looks.iter().enumerate() {
        let (mut alone, mut among) = (Vec::new(), Vec::new());
        for _ in &l.ids {
            alone.push(states.next().flatten());
            among.push(states.next().flatten());
        }
        let texts: Vec<&str> = l.texts.iter().map(String::as_str).collect();
        let vecs: Vec<Vec<f32>> = l.ids.iter().map(|id| readings.reading_of(id).unwrap_or(&ordinary).to_vec()).collect();
        let groups = super::grouping::inside(&texts, &vecs, &[alone, among]);
        if !groups.is_empty() {
            let near: Vec<&[f32]> = vecs.iter().map(Vec::as_slice).collect();
            let words: Vec<String> = ideas_for(&near, &ordinary, &ideas).into_iter().map(str::to_string).chain(own.iter().cloned()).collect();
            questions.push((k, NAME_PARTS.to_string(), l.question(&groups, &words), names_schema(groups.len())));
        }
        found.push(groups);
    }
    let answers: HashMap<usize, Value> = ask(app, questions).await.into_iter().collect();
    with_db(app, |c| {
        for (k, (l, groups)) in looks.iter().zip(&found).enumerate() {
            let parts = match answers.get(&k) {
                Some(answer) => named(answer, &l.name, groups, l.ids.len()),
                None if groups.is_empty() => vec![None; l.ids.len()],
                None => continue, // Not named: looked at again next time.
            };
            keep(c, &l.box_id, &l.ids, &parts, readings)?;
        }
        Ok(Some(()))
    });
    true
}

/// Remembers what a look said. A part that is mostly the notes of a box already there is that
/// box, and keeps its name, unless the name came from the old fixed list.
pub(super) fn keep(conn: &Connection, whole: &str, ids: &[String], parts: &[Option<String>], readings: &Readings) -> rusqlite::Result<()> {
    let there: Vec<(String, Option<String>)> = conn
        .prepare("SELECT id, part FROM collections WHERE part_of = ?1 ORDER BY id")?
        .query_map([whole], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?;
    let mut names: HashMap<String, String> = HashMap::new();
    let mut used: HashSet<String> = HashSet::new();
    for (box_id, part) in there {
        let mut count: BTreeMap<&str, usize> = BTreeMap::new();
        let mut size = 0;
        for (id, new) in ids.iter().zip(parts) {
            let home: Option<String> = conn.query_row("SELECT primary_collection_id FROM objects WHERE id = ?1", [id], |r| r.get(0)).optional()?.flatten();
            if home.as_ref() == Some(&box_id) {
                size += 1;
                if let Some(new) = new {
                    *count.entry(new).or_default() += 1;
                }
            }
        }
        let same = count.into_iter().max_by_key(|(_, n)| *n).filter(|(new, n)| n * 2 >= size && !names.contains_key(*new)).map(|(new, _)| new.to_string());
        let Some(new) = same else { continue };
        let name = match part {
            Some(part) => part,
            None => {
                conn.execute(
                    "UPDATE collections SET part = ?1, name = (SELECT w.name FROM collections w WHERE w.id = collections.part_of) || ?2 || ?1 WHERE id = ?3",
                    params![new, PART_SEPARATOR, box_id],
                )?;
                new.clone()
            }
        };
        if used.insert(name.to_lowercase()) {
            names.insert(new, name);
        }
    }
    for (id, part) in ids.iter().zip(parts) {
        let part = part.as_ref().map(|p| names.get(p).unwrap_or(p));
        conn.execute(
            "INSERT INTO note_parts (object_id, box_id, text_hash, part) SELECT id, ?2, ?3, ?4 FROM objects WHERE id = ?1 \
             ON CONFLICT(object_id) DO UPDATE SET box_id = excluded.box_id, text_hash = excluded.text_hash, part = excluded.part",
            params![id, whole, readings.hash_of(id).unwrap_or_default(), part],
        )?;
    }
    Ok(())
}

/// The boxes inside another box: id → (the box it is in, its part).
pub(super) fn inside(conn: &Connection) -> rusqlite::Result<HashMap<String, (String, Option<String>)>> {
    let mut stmt = conn.prepare("SELECT id, part_of, part FROM collections WHERE part_of IS NOT NULL")?;
    let rows = stmt.query_map([], |r| Ok((r.get(0)?, (r.get(1)?, r.get(2)?))))?;
    rows.collect()
}

/// Puts notes in the parts of the box they were sorted into. `target` is that box, and is changed
/// to the part's; notes `fixed` stay where they are. A note no look has seen since it came or
/// changed is in the box itself, unless it is in one of the parts already.
pub(super) fn split(
    conn: &Connection,
    objs: &[Obj],
    readings: &Readings,
    ruled_out: &super::cards::RuledOut,
    target: &mut [Option<String>],
    fixed: &[bool],
) -> rusqlite::Result<()> {
    let nested = inside(conn)?;
    let mut boxes: HashMap<(String, String), String> = nested
        .iter()
        .filter_map(|(id, (of, part))| Some(((of.clone(), part.as_ref()?.to_lowercase()), id.clone())))
        .collect();
    let mut by_box: BTreeMap<String, Vec<usize>> = BTreeMap::new();
    for i in (0..objs.len()).filter(|&i| !fixed[i]) {
        if let Some(t) = &mut target[i] {
            if let Some((of, _)) = nested.get(t) {
                t.clone_from(of);
            }
            by_box.entry(t.clone()).or_default().push(i);
        }
    }
    for (whole, notes) in by_box {
        // A part by its name, or, not looked at since, by the box it is in.
        let mut parts: BTreeMap<Result<String, String>, Vec<usize>> = BTreeMap::new();
        for i in notes {
            let id = &objs[i].id;
            let said: Option<(Option<String>, String)> = conn
                .query_row("SELECT part, text_hash FROM note_parts WHERE object_id = ?1 AND box_id = ?2", [id, &whole], |r| Ok((r.get(0)?, r.get(1)?)))
                .optional()?;
            let part = match said {
                Some((part, hash)) if Some(&hash) == readings.hash_of(id).as_ref() => part.map(|p| match boxes.get(&(whole.clone(), p.to_lowercase())) {
                    Some(there) => Err(there.clone()),
                    None => Ok(p),
                }),
                Some(_) => None,
                None => objs[i].coll.clone().filter(|c| nested.get(c).is_some_and(|n| n.0 == whole)).map(Err),
            };
            // v0.49: not into a part the user took it out of.
            if let Some(part) = part.filter(|p| !p.as_ref().is_err_and(|there| ruled_out.bars(id, there))) {
                parts.entry(part).or_default().push(i);
            }
        }
        parts.retain(|_, notes| notes.len() >= PART_LEAST);
        if parts.len() < 2 {
            continue;
        }
        for (part, notes) in parts {
            let id = match part {
                Err(there) => there,
                Ok(part) => {
                    let id = Uuid::now_v7().to_string();
                    conn.execute(
                        "INSERT INTO collections (id, name, created_by, created_at, part_of, part) \
                         SELECT ?1, name || ?2, 'sync', ?3, id, ?4 FROM collections WHERE id = ?5",
                        params![id, format!("{PART_SEPARATOR}{part}"), now_ms(), part, whole],
                    )?;
                    boxes.insert((whole.clone(), part.to_lowercase()), id.clone());
                    id
                }
            };
            notes.into_iter().for_each(|i| target[i] = Some(id.clone()));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn v0_47_a_part_needs_a_name_of_its_own() {
        let answer = json!({ "1": " Reel  covers ", "2": "reel covers", "3": "tesseract", "5": "Engine · bugs" });
        let groups = [vec![0, 4], vec![1, 2], vec![3], vec![5], vec![6]];
        let got = named(&answer, "Tesseract", &groups, 8);
        let names: Vec<&str> = got.iter().map(|p| p.as_deref().unwrap_or("-")).collect();
        assert_eq!(names, ["Reel covers", "-", "-", "-", "Reel covers", "-", "Engine bugs", "-"]);
    }

    #[test]
    fn v0_47_every_idea_has_a_name_and_a_hint_and_the_nearest_are_shown() {
        assert_eq!(ideas().count(), include_str!("ideas.txt").lines().count());
        let vecs: Vec<Vec<f32>> = (0..ideas().count()).map(|k| crate::test_support::embedding_vec(&[(k, 1.0)])).collect();
        let note = crate::test_support::embedding_vec(&[(5, 1.0), (9, 0.4)]);
        let names: Vec<&str> = ideas().map(|i| i.0).collect();
        assert_eq!(ideas_for(&[&note], &[0.0; 768], &vecs)[..2], [names[5], names[9]]);
    }
}
