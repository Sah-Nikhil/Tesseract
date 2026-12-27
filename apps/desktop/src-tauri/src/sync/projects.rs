//! What the user is building or running, and the parts of it (v0.46, ADR-0065).
//!
//! This is all the generative model does for sorting. It never says which box a note belongs in:
//! tried on practice Vaults, its answers put more notes in the wrong box, not fewer. It is good at
//! two smaller questions, and each is asked once and the answer kept:
//!   * **Which of these names is a project?** Asked when a name that keeps coming up in the notes
//!     is new. A note that names a project then goes to that project's box.
//!   * **Which part of the project is this note about?** Asked once per note, as a first and a
//!     second choice from a fixed list (`PARTS`), which `choose` settles by the small model's
//!     reading of the other notes.

use super::readings::Readings;
use super::Obj;
use crate::commands::objects::now_ms;
use crate::vault::AppState;
use futures_util::StreamExt;
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, HashMap, HashSet};
use tauri::{AppHandle, Manager};
use uuid::Uuid;

/// Notes that must use a name before it is worth asking about.
const NAMED_IN: usize = 3;
/// A project with this many notes is split into parts.
const SPLIT_AT: usize = 6;
/// One that is split already stays so until it has fewer than this.
const SPLIT_UNTIL: usize = 4;
const PART_LEAST: usize = 2;
/// How much more alike a note must be to the notes of its second choice to go there instead.
const SECOND_LEAD: f32 = 0.15;
/// What one question may hold, so prompt and answer fit the model's 4096 tokens.
const ASK_CHARS: usize = 9000;
const NOTE_CHARS: usize = 400;
/// Below ten, so the answer's keys sort as the notes do.
const NOTES_PER_ASK: usize = 9;

/// Name and what belongs there. The model picks from these; free names came out different for
/// every note.
const PARTS: [(&str, &str); 9] = [
    ("Development", "making or fixing the product itself: features, code, recording an episode, the engine, what it should do"),
    ("Marketing", "getting people to know about it: reels, videos, posts, ads, flyers, trailers, launches, website copy"),
    ("Clients", "people or companies who buy or might buy: what they want, meetings with them, orders, new leads"),
    ("Money", "costs, bills, prices, rent, funding, sponsors, investors"),
    ("Team", "people working on it: hiring, shifts, who does or owns what"),
    ("Research", "finding out: competitors, reading, comparing options"),
    ("Planning", "goals, deadlines, schedule, overall direction"),
    ("Supplies and repairs", "equipment, stock, parts, broken machines"),
    ("Paperwork", "contracts, registration, tax, permits"),
];
const OTHER: &str = "Other";

const PROJECTS_SYSTEM: &str = "/no_think You read one person's notes and list the things of their own they are \
building or running: an app, a company, a shop, a show. Only things with a name of their own that the notes use. \
Never a person, a place, a website or app they only use, a school, or a company they only apply to. Often there are none.";

const PROJECTS_SCHEMA: &str = r#"{
  "type": "object",
  "properties": { "projects": { "type": "array", "maxItems": 6, "items": {
    "type": "object",
    "properties": { "name": { "type": "string", "maxLength": 40 }, "what": { "type": "string", "maxLength": 60 } },
    "required": ["name", "what"] } } },
  "required": ["projects"]
}"#;

/// Capitalised words that are nobody's project.
const COMMON: &str = "the and for work notes note project projects company health family money job study friends \
personal life home search other ideas travel plans planning learning school college monday tuesday wednesday \
thursday friday saturday sunday january february march april may june july august september october november december";

fn lower_words(text: &str) -> Vec<String> {
    super::grouping::words(text).map(|(_, w)| w.to_lowercase()).collect()
}

/// Names used in at least `NAMED_IN` of the notes, in lower case.
fn recurring<'a>(texts: impl Iterator<Item = &'a str> + Clone) -> HashSet<String> {
    let common: HashSet<&str> = COMMON.split_whitespace().collect();
    let names: HashSet<String> =
        texts.clone().flat_map(super::grouping::capitalised).map(str::to_lowercase).filter(|w| !common.contains(w.as_str())).collect();
    let mut count: HashMap<String, usize> = HashMap::new();
    for t in texts {
        for w in lower_words(t).into_iter().collect::<HashSet<_>>() {
            if names.contains(&w) {
                *count.entry(w).or_default() += 1;
            }
        }
    }
    count.into_iter().filter(|(_, n)| *n >= NAMED_IN).map(|(w, _)| w).collect()
}

/// The project a note names most often; the one named first when two are level.
pub(super) fn named<'a>(text: &str, projects: &'a [Project]) -> Option<&'a Project> {
    let words = lower_words(text);
    projects
        .iter()
        .filter_map(|p| {
            let first = words.iter().position(|w| *w == p.word)?;
            Some((words.iter().filter(|w| **w == p.word).count(), std::cmp::Reverse(first), p))
        })
        .max_by_key(|(n, first, _)| (*n, *first))
        .map(|x| x.2)
}

/// A project that has a box.
pub(super) struct Project {
    word: String,
    pub(super) name: String,
    pub(super) box_id: String,
}

pub(super) fn load(conn: &Connection) -> rusqlite::Result<Vec<Project>> {
    let mut stmt = conn.prepare(
        "SELECT p.word, p.name, p.collection_id FROM projects p \
         WHERE p.name IS NOT NULL AND p.collection_id IS NOT NULL ORDER BY p.word",
    )?;
    let rows = stmt.query_map([], |r| Ok(Project { word: r.get(0)?, name: r.get(1)?, box_id: r.get(2)? }))?;
    rows.collect()
}

/// Keeps an answer: `name` is `None` for a word that is no project. A project takes over the box
/// Sync or the user already has for it, or gets a new one.
fn remember(conn: &Connection, word: &str, name: Option<&str>) -> rusqlite::Result<()> {
    let mut box_id = None;
    if let Some(name) = name {
        let boxes: Vec<(String, String, String)> = conn
            .prepare("SELECT id, name, created_by FROM collections WHERE part_of IS NULL ORDER BY (created_by != 'user'), id")?
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
            .collect::<rusqlite::Result<_>>()?;
        let id = match boxes.into_iter().find(|(_, n, _)| lower_words(n).iter().any(|w| w == word)) {
            Some((id, _, by)) => {
                // "Tesseract Development", which Sync named, is about to hold all of Tesseract.
                if by == "sync" {
                    conn.execute("UPDATE collections SET name = ?1 WHERE id = ?2", params![name, id])?;
                }
                id
            }
            None => {
                let id = Uuid::now_v7().to_string();
                conn.execute(
                    "INSERT INTO collections (id, name, created_by, created_at) VALUES (?1, ?2, 'sync', ?3)",
                    params![id, name, now_ms()],
                )?;
                id
            }
        };
        box_id = Some(id);
    }
    conn.execute(
        "INSERT OR IGNORE INTO projects (word, name, collection_id) VALUES (?1, ?2, ?3)",
        params![word, name, box_id],
    )?;
    Ok(())
}

/// Which of the words asked about the answer calls a project. The model also lists things in
/// passing ("the grandad's watch"), so the word itself must be written as a name.
fn accepted(answer: &Value, asked: &HashSet<String>) -> BTreeMap<String, String> {
    let mut out = BTreeMap::new();
    for name in answer["projects"].as_array().into_iter().flatten().filter_map(|p| p["name"].as_str()) {
        let hit = super::grouping::words(name)
            .map(|(_, w)| w)
            .filter(|w| w.starts_with(char::is_uppercase))
            .map(str::to_lowercase)
            .find(|w| asked.contains(w));
        if let Some(w) = hit {
            out.entry(w).or_insert_with(|| name.trim().to_string());
        }
    }
    out
}

fn cut(text: &str, chars: usize) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(chars).collect()
}

/// The notes to show for `asked`: all of them if they fit, else those that use one of the names.
fn projects_question(texts: &[&str], asked: &HashSet<String>) -> String {
    let build = |texts: &[&str]| {
        let each = if texts.len() < 40 { NOTE_CHARS } else { 110 };
        texts.iter().map(|t| format!("- {}", cut(t, each))).collect::<Vec<_>>()
    };
    let mut lines = build(texts);
    if lines.iter().map(|l| l.chars().count()).sum::<usize>() > ASK_CHARS {
        let using: Vec<&str> = texts.iter().copied().filter(|t| lower_words(t).iter().any(|w| asked.contains(w))).collect();
        lines = build(&using);
    }
    let mut room = ASK_CHARS;
    lines.retain(|l| {
        let n = l.chars().count();
        let fits = n <= room;
        room -= n.min(room);
        fits
    });
    format!("Notes:\n{}", lines.join("\n"))
}

fn parts_system() -> String {
    let list: Vec<String> = PARTS.iter().map(|(n, what)| format!("- {n}: {what}")).collect();
    format!(
        "/no_think You file one person's notes about one of their projects. For each note say which part of the project \
         it is about: first, the part that fits best, and second, the next best part, or Other when no other part fits.\n\
         Parts:\n{}",
        list.join("\n")
    )
}

fn parts_schema(notes: usize) -> String {
    let names: Vec<&str> = PARTS.iter().map(|p| p.0).chain([OTHER]).collect();
    let one = json!({ "type": "object", "required": ["first", "second"], "properties": {
        "first": { "type": "string", "enum": names }, "second": { "type": "string", "enum": names } } });
    let keys: Vec<String> = (1..=notes).map(|i| i.to_string()).collect();
    let each: Map<String, Value> = keys.iter().map(|k| (k.clone(), one.clone())).collect();
    json!({ "type": "object", "properties": each, "required": keys }).to_string()
}

/// First and second choice of part.
pub(super) type Choice = (String, String);

/// The part of each note, or `None` for the project's own box. `alike` compares two of the notes.
/// Nothing is split unless at least two parts come out of it.
pub(super) fn choose(picks: &[Option<Choice>], alike: impl Fn(usize, usize) -> f32) -> Vec<Option<String>> {
    let first = |i: usize| picks[i].as_ref().map(|p| p.0.as_str()).filter(|p| *p != OTHER);
    let second = |i: usize| picks[i].as_ref().map(|p| p.1.as_str()).filter(|p| *p != OTHER);
    let n = picks.len();
    let count = |k: &str| (0..n).filter(|&i| first(i) == Some(k)).count();
    let mut live: HashSet<&str> = (0..n).filter_map(first).filter(|k| count(k) >= PART_LEAST).collect();
    // A part one note is surely about, when a note with no part of its own fits it second best.
    for k in (0..n).filter_map(first) {
        if !live.contains(k) && (0..n).any(|i| second(i) == Some(k) && first(i).is_none_or(|f| f != k && !live.contains(f))) {
            live.insert(k);
        }
    }
    let to = |i: usize, k: &str| {
        let (sum, n) = (0..n).filter(|&j| j != i && first(j) == Some(k)).fold((0.0, 0), |(s, n), j| (s + alike(i, j), n + 1));
        if n == 0 { -1.0 } else { sum / n as f32 }
    };
    let mut out: Vec<Option<&str>> = (0..n)
        .map(|i| {
            let (a, b) = (first(i).filter(|k| live.contains(k)), second(i).filter(|k| live.contains(k)));
            match (a, b) {
                (Some(a), Some(b)) if a != b && to(i, b) > to(i, a) + SECOND_LEAD => Some(b),
                (Some(a), _) => Some(a),
                (None, b) => b,
            }
        })
        .collect();
    let mut size: HashMap<&str, usize> = HashMap::new();
    out.iter().flatten().for_each(|k| *size.entry(k).or_default() += 1);
    size.retain(|_, n| *n >= PART_LEAST);
    if size.len() < 2 {
        return vec![None; n];
    }
    out.iter_mut().for_each(|k| *k = k.filter(|k| size.contains_key(k)));
    out.into_iter().map(|k| k.map(str::to_string)).collect()
}

/// The boxes inside another box: id → (the box it is in, its part).
pub(super) fn inside(conn: &Connection) -> rusqlite::Result<HashMap<String, (String, Option<String>)>> {
    let mut stmt = conn.prepare("SELECT id, part_of, part FROM collections WHERE part_of IS NOT NULL")?;
    let rows = stmt.query_map([], |r| Ok((r.get(0)?, (r.get(1)?, r.get(2)?))))?;
    rows.collect()
}

fn picks(conn: &Connection, id: &str, text_hash: &str) -> rusqlite::Result<Option<Choice>> {
    conn.query_row(
        "SELECT first, second FROM note_parts WHERE object_id = ?1 AND text_hash = ?2",
        [id, text_hash],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )
    .optional()
}

/// Splits each project's box into its parts. `target` is the box each note was sorted into and is
/// changed to the part's box; notes `fixed` stay where they are.
pub(super) fn split(
    conn: &Connection,
    objs: &[Obj],
    readings: &Readings,
    target: &mut [Option<String>],
    fixed: &[bool],
) -> rusqlite::Result<()> {
    let nested = inside(conn)?;
    for p in load(conn)? {
        let whole = |t: &Option<String>| t.as_ref().is_some_and(|t| *t == p.box_id || nested.get(t).is_some_and(|n| n.0 == p.box_id));
        let all = target.iter().filter(|t| whole(t)).count();
        let mine: Vec<usize> = (0..objs.len()).filter(|&i| !fixed[i] && whole(&target[i])).collect();
        let mut boxes: HashMap<String, String> = nested
            .iter()
            .filter(|(_, (of, _))| *of == p.box_id)
            .filter_map(|(id, (_, part))| Some((part.clone()?, id.clone())))
            .collect();
        let need = if boxes.is_empty() { SPLIT_AT } else { SPLIT_UNTIL };
        let part_of: Vec<Option<String>> = if all < need {
            vec![None; mine.len()]
        } else {
            let choices: Vec<Option<Choice>> = mine
                .iter()
                .map(|&i| readings.hash_of(&objs[i].id).map_or(Ok(None), |h| picks(conn, &objs[i].id, &h)))
                .collect::<rusqlite::Result<_>>()?;
            let vecs = readings.compared(&mine.iter().map(|&i| &objs[i]).collect::<Vec<_>>());
            choose(&choices, |a, b| super::dot(&vecs[a], &vecs[b]))
        };
        for (&i, part) in mine.iter().zip(part_of) {
            target[i] = Some(match part {
                None => p.box_id.clone(),
                Some(part) => match boxes.get(&part) {
                    Some(id) => id.clone(),
                    None => {
                        let id = Uuid::now_v7().to_string();
                        conn.execute(
                            "INSERT INTO collections (id, name, created_by, created_at, part_of, part) \
                             SELECT ?1, name || ?2, 'sync', ?3, id, ?4 FROM collections WHERE id = ?5",
                            params![id, format!("{PART_SEPARATOR}{part}"), now_ms(), part, p.box_id],
                        )?;
                        boxes.insert(part, id.clone());
                        id
                    }
                },
            });
        }
    }
    Ok(())
}

/// Between a project and its part in the part's stored name. The Board shows what follows it.
pub(crate) const PART_SEPARATOR: &str = " · ";

/// Asks whatever has not been asked yet and keeps the answers. Without the generative model
/// nothing happens, and Sync sorts with what it knows.
pub(super) async fn prepare(app: &AppHandle, readings: &Readings) {
    if let Some((asked, question)) = with_db(app, |c| new_names(c, readings)) {
        if let Some(answer) = ask(app, vec![(asked, PROJECTS_SYSTEM.to_string(), question, PROJECTS_SCHEMA.to_string())]).await.pop() {
            let found = accepted(&answer.1, &answer.0);
            with_db(app, |c| {
                for w in &answer.0 {
                    remember(c, w, found.get(w).map(String::as_str))?;
                }
                Ok(Some(()))
            });
        }
    }
    let waiting = with_db(app, |c| unasked(c, readings).map(Some)).unwrap_or_default();
    let system = parts_system();
    let questions = waiting
        .into_iter()
        .flat_map(|(name, notes)| notes.chunks(NOTES_PER_ASK).map(|n| (name.clone(), n.to_vec())).collect::<Vec<_>>())
        .map(|(name, notes)| {
            let lines: Vec<String> = notes.iter().enumerate().map(|(i, (_, t))| format!("{}. {}", i + 1, cut(t, NOTE_CHARS))).collect();
            let user = format!("Project: {name}\nNotes:\n{}", lines.join("\n"));
            let schema = parts_schema(notes.len());
            (notes, system.clone(), user, schema)
        })
        .collect();
    for (notes, answer) in ask(app, questions).await {
        with_db(app, |c| {
            for (i, (id, _)) in notes.iter().enumerate() {
                let one = &answer[(i + 1).to_string()];
                if let (Some(a), Some(b), Some(h)) = (one["first"].as_str(), one["second"].as_str(), readings.hash_of(id)) {
                    c.execute(
                        "INSERT INTO note_parts (object_id, text_hash, first, second) \
                         SELECT id, ?2, ?3, ?4 FROM objects WHERE id = ?1 \
                         ON CONFLICT(object_id) DO UPDATE SET text_hash = excluded.text_hash, first = excluded.first, second = excluded.second",
                        params![id, h, a, b],
                    )?;
                }
            }
            Ok(Some(()))
        });
    }
}

fn with_db<T>(app: &AppHandle, f: impl FnOnce(&Connection) -> rusqlite::Result<Option<T>>) -> Option<T> {
    let state = app.state::<AppState>();
    let guard = state.db.lock().unwrap();
    f(guard.as_ref()?).ok().flatten()
}

/// Recurring names nobody asked about yet, and the question about them.
fn new_names(conn: &Connection, readings: &Readings) -> rusqlite::Result<Option<(HashSet<String>, String)>> {
    let texts = readings.texts();
    let mut names = recurring(texts.iter().copied());
    let known: Vec<String> = conn.prepare("SELECT word FROM projects")?.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
    known.iter().for_each(|w| {
        names.remove(w);
    });
    Ok((!names.is_empty()).then(|| (names.clone(), projects_question(&texts, &names))))
}

type Notes = Vec<(String, String)>;

/// For each project large enough to split, the notes whose part has not been asked.
fn unasked(conn: &Connection, readings: &Readings) -> rusqlite::Result<Vec<(String, Notes)>> {
    let projects = load(conn)?;
    let mut of: BTreeMap<&str, (&str, Vec<&str>)> = BTreeMap::new();
    let ids = readings.ids();
    for id in &ids {
        let (home, users): (Option<String>, bool) = conn.query_row(
            "SELECT COALESCE(c.part_of, c.id), o.pinned OR o.filed_by_user FROM objects o \
             LEFT JOIN collections c ON c.id = o.primary_collection_id WHERE o.id = ?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        let named = named(readings.text_of(id).unwrap_or_default(), &projects).filter(|_| !users);
        if let Some(p) = named.or_else(|| projects.iter().find(|p| Some(&p.box_id) == home.as_ref())) {
            of.entry(&p.box_id).or_insert((&p.name, Vec::new())).1.push(id);
        }
    }
    let mut out = Vec::new();
    for (name, ids) in of.into_values().filter(|(_, ids)| ids.len() >= SPLIT_AT) {
        let mut notes = Vec::new();
        for id in ids {
            let Some((text, hash)) = readings.text_of(id).zip(readings.hash_of(id)) else { continue };
            if picks(conn, id, &hash)?.is_none() {
                notes.push((id.to_string(), text.to_string()));
            }
        }
        if !notes.is_empty() {
            out.push((name.to_string(), notes));
        }
    }
    Ok(out)
}

/// Puts each question to the generative model. The answers come back with what was asked about.
async fn ask<K>(app: &AppHandle, questions: Vec<(K, String, String, String)>) -> Vec<(K, Value)> {
    if questions.is_empty() || !super::generative_ready(app).await {
        return Vec::new();
    }
    let state = app.state::<AppState>();
    let slot = state.generative.lock().await;
    let Some(chat) = slot.as_ref() else { return Vec::new() };
    crate::ai::chat::generative_stream(questions, |(key, system, user, schema)| async move {
        chat.complete_json_with(&system, &user, &schema, Some(700), 0.0).await.ok().map(|a| (key, a))
    })
    .filter_map(|a| async move { a })
    .collect()
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn project(word: &str) -> Project {
        Project { word: word.into(), name: word.into(), box_id: word.into() }
    }

    #[test]
    fn v0_46_a_note_goes_to_the_project_it_names_most() {
        let p = [project("atlas"), project("tesseract")];
        let of = |t: &str| named(t, &p).map(|p| p.word.as_str());
        assert_eq!(of("Onboard Maya for the TESSERACT game, Atlas helps, tesseract first"), Some("tesseract"));
        assert_eq!(of("Atlas and Tesseract"), Some("atlas"), "level: the one named first");
        assert_eq!(of("Tesseracts are shapes"), None, "a whole word only");
    }

    #[test]
    fn v0_46_only_a_name_that_keeps_coming_up_is_asked_about() {
        let t = ["a day on Tesseract", "more Tesseract on Monday", "fix tesseract for Rohan", "lunch on Monday", "off on Monday"];
        assert_eq!(recurring(t.into_iter()), HashSet::from(["tesseract".to_string()]));
    }

    #[test]
    fn v0_46_a_thing_the_model_lists_in_passing_is_no_project() {
        let asked = HashSet::from(["tesseract".to_string(), "grandad".to_string()]);
        let answer = json!({ "projects": [{ "name": "Tesseract", "what": "" }, { "name": "Tesseract", "what": "" },
            { "name": "The grandad's watch", "what": "" }, { "name": "Firefox", "what": "" }] });
        assert_eq!(accepted(&answer, &asked), BTreeMap::from([("tesseract".to_string(), "Tesseract".to_string())]));
    }

    #[test]
    fn v0_46_a_long_vault_shows_only_the_notes_that_use_the_names() {
        let mut t = vec!["nothing of interest here, only a very long line about the weather and the garden and the birds"; 200];
        t.push("work on Tesseract");
        let q = projects_question(&t, &HashSet::from(["tesseract".to_string()]));
        assert_eq!(q, "Notes:\n- work on Tesseract");
        assert!(projects_question(&["word "; 3], &HashSet::new()).lines().count() == 4, "a short one shows them all");
    }

    fn pick(a: &str, b: &str) -> Option<Choice> {
        Some((a.into(), b.into()))
    }

    #[test]
    fn v0_46_parts_need_two_notes_each_and_two_parts() {
        let flat = |_: usize, _: usize| 0.0;
        let d = || pick("Development", "Other");
        assert_eq!(choose(&[d(), d(), d(), d()], flat), vec![None; 4], "one part is no split");
        let got = choose(&[d(), d(), pick("Marketing", "Team"), pick("Marketing", "Other"), pick("Money", "Other"), None], flat);
        let names: Vec<_> = got.iter().map(|p| p.as_deref()).collect();
        assert_eq!(names, [Some("Development"), Some("Development"), Some("Marketing"), Some("Marketing"), None, None]);
    }

    #[test]
    fn v0_46_a_note_goes_to_its_second_choice_when_the_first_is_nobodys_or_the_notes_say_so() {
        let d = || pick("Development", "Other");
        let m = || pick("Marketing", "Other");
        // Team is this note's alone, so its second choice decides.
        let got = choose(&[d(), d(), m(), m(), pick("Team", "Marketing")], |_, _| 0.0);
        assert_eq!(got[4].as_deref(), Some("Marketing"));
        // Both parts exist; the note reads like the marketing ones.
        let torn = [d(), d(), m(), m(), pick("Development", "Marketing")];
        let like = |lead: f32| choose(&torn, move |i, j| if i.max(j) == 4 && (2..4).contains(&i.min(j)) { lead } else { 0.0 });
        assert_eq!(like(0.3)[4].as_deref(), Some("Marketing"));
        assert_eq!(like(0.1)[4].as_deref(), Some("Development"), "not by enough");
    }
}
