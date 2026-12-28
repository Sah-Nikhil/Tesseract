//! What the user is building or running (v0.46, ADR-0065).
//!
//! The generative model is asked which of the names that keep coming up in the notes is a project
//! of the user's own, once per name, and the answer is kept. A note that names a project then goes
//! to that project's box. The boxes inside a box are `parts`.

use super::readings::Readings;
use crate::commands::objects::now_ms;
use crate::vault::AppState;
use futures_util::StreamExt;
use rusqlite::{params, Connection};
use serde_json::Value;
use std::collections::{BTreeMap, HashMap, HashSet};
use tauri::{AppHandle, Manager};
use uuid::Uuid;

/// Notes that must use a name before it is worth asking about.
const NAMED_IN: usize = 3;
/// What one question may hold, so prompt and answer fit the model's 4096 tokens.
const ASK_CHARS: usize = 9000;
const NOTE_CHARS: usize = 400;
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
    pub(super) box_id: String,
}

pub(super) fn load(conn: &Connection) -> rusqlite::Result<Vec<Project>> {
    let mut stmt = conn.prepare(
        "SELECT p.word, p.collection_id FROM projects p \
         WHERE p.name IS NOT NULL AND p.collection_id IS NOT NULL ORDER BY p.word",
    )?;
    let rows = stmt.query_map([], |r| Ok(Project { word: r.get(0)?, box_id: r.get(1)? }))?;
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
        // v0.49: a project's box holds what names the project, so there is no group to ask about.
        conn.execute("DELETE FROM unchecked_boxes WHERE collection_id = ?1", [&id])?;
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

pub(super) fn cut(text: &str, chars: usize) -> String {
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
}

pub(super) fn with_db<T>(app: &AppHandle, f: impl FnOnce(&Connection) -> rusqlite::Result<Option<T>>) -> Option<T> {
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

/// Puts each question to the generative model. The answers come back with what was asked about.
pub(super) async fn ask<K>(app: &AppHandle, questions: Vec<(K, String, String, String)>) -> Vec<(K, Value)> {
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
    use serde_json::json;

    fn project(word: &str) -> Project {
        Project { word: word.into(), box_id: word.into() }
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

    #[test]
    fn v0_49_a_box_that_becomes_a_projects_is_not_asked_about() {
        let v = crate::test_support::TestVault::new();
        v.conn
            .execute_batch(
                "INSERT INTO collections (id, name, created_by, created_at) VALUES ('a', 'Atlas plans', 'sync', 0), ('b', 'Garden', 'sync', 0); \
                 INSERT INTO unchecked_boxes VALUES ('a'), ('b')",
            )
            .unwrap();
        remember(&v.conn, "atlas", Some("Atlas")).unwrap();
        assert_eq!(v.conn.query_row("SELECT group_concat(collection_id) FROM unchecked_boxes", [], |r| r.get::<_, String>(0)).unwrap(), "b");
    }
}
