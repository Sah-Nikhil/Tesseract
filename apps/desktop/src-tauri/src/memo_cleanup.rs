//! v0.40: the generative model's part of the Accurate clean-up (`ai::cleanup`).
//!
//! A Hindi memo transcribed at Accurate is stored with the rules' version and a mark saying how many
//! of its words the model has gone over (`Clean::pending`). This pass takes such memos, gives the model
//! a hundred words or so at a time, and stores each piece as it is accepted, so a pass cut short goes
//! on where it stopped. The rules' version is what stays when there is no model, it fails, or its
//! answer is refused; that is logged for developers (`[clean-up] fell back: …`, never with the memo's
//! words) and not shown to the user (their decision of 2026-12-23).

use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

use futures_util::StreamExt;
use rusqlite::{params, Connection, OptionalExtension};
use tauri::{AppHandle, Emitter, Manager};

use crate::ai::cleanup::{accept, model_input, next_piece, Clean};
use crate::ai::romanize::{current_script, rederive_one, TranscriptOriginal};
use crate::server::announce::{ObjectsChanged, OBJECTS_CHANGED_EVENT};
use crate::vault::AppState;

/// How long one drain spends here before titles and captions get their turn.
const PHASE_BUDGET: Duration = Duration::from_secs(180);

/// A request that fails (no graphics memory, a server that would not start) is tried again by a later
/// drain, this many times for a memo while the app runs; then the rules' words stay.
const TRIES: u32 = 3;
static FAILED: LazyLock<Mutex<HashMap<String, u32>>> = LazyLock::new(Default::default);

/// Whether `id`'s failed request is to be tried again later.
fn try_later(id: &str) -> bool {
    let mut failed = FAILED.lock().unwrap();
    let n = failed.entry(id.to_string()).or_default();
    *n += 1;
    let again = *n < TRIES;
    if !again {
        failed.remove(id);
    }
    again
}

/// Whether a memo waits for the model: a Sync then waits for this pass to stop (`wait_for_retag_to_yield`).
pub(crate) fn any_waiting(conn: &Connection) -> bool {
    waiting(conn).is_ok_and(|ids| !ids.is_empty())
}

/// The memos with words the model has yet to go over, newest first.
fn waiting(conn: &Connection) -> Result<Vec<String>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id FROM objects WHERE type = 'voice_memo' AND deleted_at IS NULL AND transcript_by = 'desktop' \
             AND transcript_original_stale = 0 AND json_extract(transcript_original, '$.clean.pending') IS NOT NULL \
             ORDER BY created_at DESC",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt.query_map([], |r| r.get(0)).map_err(|e| e.to_string())?;
    rows.collect::<rusqlite::Result<_>>().map_err(|e| e.to_string())
}

/// The memo's original as stored, while it still waits.
fn read(conn: &Connection, id: &str) -> Result<Option<(String, TranscriptOriginal, Clean, usize)>, String> {
    let raw: Option<String> = conn
        .query_row(
            "SELECT transcript_original FROM objects WHERE id = ?1 AND deleted_at IS NULL AND transcript_by = 'desktop' \
             AND transcript_original_stale = 0",
            [id],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?
        .flatten();
    Ok(raw.and_then(|raw| {
        let original = TranscriptOriginal::parse(&raw)?;
        let clean = original.clean.clone()?;
        let done = clean.pending?;
        Some((raw, original, clean, done))
    }))
}

/// Store the clean version over the original it was made from, and show it. `false` when the memo
/// changed meanwhile (edited, transcribed again, deleted): nothing is written over that.
fn store(conn: &Connection, id: &str, read: &str, original: TranscriptOriginal, clean: Clean) -> Result<bool, String> {
    let column = TranscriptOriginal { clean: Some(clean), ..original }.column()?;
    crate::db::in_savepoint(conn, || {
        // Phone-visible but not a content edit, like the lines a timing pass finds: `synced_at`.
        let n = conn
            .execute(
                "UPDATE objects SET transcript_original = ?1, synced_at = ?2 \
                 WHERE id = ?3 AND transcript_original = ?4 AND transcript_by = 'desktop' AND deleted_at IS NULL",
                params![column, crate::commands::objects::next_watermark(conn)?, id, read],
            )
            .map_err(|e| e.to_string())?;
        if n > 0 {
            rederive_one(conn, id, current_script(conn))?;
        }
        Ok(n > 0)
    })
}

/// One piece done: `answer` is the model's, or why there is none. Returns whether the memo still
/// waits for more.
fn settle(conn: &Connection, id: &str, piece: &std::ops::Range<usize>, read_as: &str, answer: Result<String, String>) -> Result<bool, String> {
    let Some((raw, original, mut clean, _)) = read(conn, id)?.filter(|(raw, ..)| raw == read_as) else {
        return Ok(false);
    };
    match answer.and_then(|a| accept(&clean.words[piece.clone()], &a).map_err(str::to_string)) {
        Ok(words) => {
            clean.words.splice(piece.clone(), words);
        }
        Err(why) => eprintln!("[clean-up] fell back: {why}"),
    }
    clean.pending = Some(piece.end).filter(|&end| end < clean.words.len());
    let more = clean.pending.is_some();
    Ok(store(conn, id, &raw, original, clean)? && more)
}

/// Go over every waiting memo, until none are left or [`PHASE_BUDGET`] is spent. **Never while
/// `sync_running` is set**, like the re-tag phase: a Sync waits for the drain before it files anything.
pub(crate) async fn drain(app: &AppHandle) -> Result<(), String> {
    let state = app.state::<AppState>();
    let syncing = || state.sync_running.load(std::sync::atomic::Ordering::SeqCst);
    if syncing() {
        return Ok(());
    }
    let with_conn = |f: &dyn Fn(&Connection) -> Result<bool, String>| -> Result<bool, String> {
        let guard = state.db.lock().unwrap();
        f(guard.as_ref().ok_or("vault not initialized")?)
    };
    let ids = {
        let guard = state.db.lock().unwrap();
        waiting(guard.as_ref().ok_or("vault not initialized")?)?
    };
    if ids.is_empty() {
        return Ok(());
    }
    let installed = {
        let mut g = state.generative.lock().await;
        if g.is_none() {
            *g = crate::ai::make_generative(app);
        }
        g.is_some()
    };
    if installed {
        crate::jobs::make_room_for(app, "generative").await;
    }
    let started = Instant::now();
    let mut changed: Vec<String> = Vec::new();
    'memos: for id in ids {
        loop {
            if started.elapsed() > PHASE_BUDGET || syncing() {
                break 'memos;
            }
            let next = {
                let guard = state.db.lock().unwrap();
                read(guard.as_ref().ok_or("vault not initialized")?, &id)?
            };
            let Some((raw, _, clean, done)) = next else { break };
            let piece = if installed { next_piece(&clean.words, done) } else { done..clean.words.len() };
            let answer = if installed {
                let input = model_input(&clean.words[piece.clone()]);
                let g = state.generative.lock().await;
                let chat = g.as_ref().ok_or("generative gone")?;
                let mut one = std::pin::pin!(crate::ai::chat::generative_stream([input], |input| async move {
                    // Room for the same words with marks; a runaway answer is cut and then refused.
                    let limit = 64 + 3 * input.chars().count() as u32;
                    chat.complete_json_with(crate::ai::prompts::MEMO_CLEANUP_SYSTEM, &input, crate::ai::prompts::MEMO_CLEANUP_SCHEMA, Some(limit), 0.0)
                        .await
                }));
                // A Sync waits only seconds for this pass, and an answer can take a minute: the request is
                // dropped, and its words are done again later.
                let reply = loop {
                    match tokio::time::timeout(Duration::from_millis(200), one.next()).await {
                        Ok(reply) => break reply,
                        Err(_) if syncing() => break 'memos,
                        Err(_) => {}
                    }
                };
                match reply {
                    Some(Ok(v)) => v.get("cleaned").and_then(|c| c.as_str()).map(str::to_string).ok_or_else(|| "no answer".to_string()),
                    // The server's own words can quote its input: only that it failed is logged.
                    Some(Err(_)) | None if try_later(&id) => {
                        eprintln!("[clean-up] the generative model failed; trying again later");
                        break 'memos;
                    }
                    Some(Err(_)) | None => Err("the generative model failed".to_string()),
                }
            } else {
                Err("the generative model is not installed".to_string())
            };
            let more = with_conn(&|conn| settle(conn, &id, &piece, &raw, answer.clone()))?;
            if changed.last() != Some(&id) {
                changed.push(id.clone());
            }
            if !more {
                break;
            }
        }
    }
    if !changed.is_empty() {
        let _ = app.emit(OBJECTS_CHANGED_EVENT, ObjectsChanged { ids: changed });
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ai::cleanup::CleanupLevel;
    use crate::jobs::{flatten_tiptap, write_cleaned_transcript};
    use crate::models::TranscriptSegment;
    use crate::test_support::TestVault;

    fn memo(v: &TestVault, id: &str) {
        v.conn
            .execute(
                "INSERT INTO objects (id, type, source, created_at, modified_at, transcript_by) \
                 VALUES (?1, 'voice_memo', 'capture_stream', 1, 1, 'desktop_pending')",
                [id],
            )
            .unwrap();
    }

    fn shown(v: &TestVault, id: &str) -> String {
        flatten_tiptap(&v.conn.query_row("SELECT content FROM objects WHERE id = ?1", [id], |r| r.get::<_, String>(0)).unwrap())
    }

    fn line(text: &str, start_ms: i64, end_ms: i64) -> TranscriptSegment {
        TranscriptSegment { start_ms, end_ms, text: text.into() }
    }

    const HEARD: &str = "umm मैं मैं कल आऊंगा ठीक है";

    #[test]
    fn v0_40_each_level_shows_its_version_and_keeps_what_was_heard() {
        let v = TestVault::new();
        let lines = [line("umm मैं मैं कल आऊंगा", 0, 2000), line("ठीक है", 4000, 5000)];
        for (id, level, want, waits) in [
            ("f", CleanupLevel::Fast, "Umm main main kal aaunga theek hai", false),
            ("b", CleanupLevel::Balanced, "Umm main main kal aaunga. Theek hai.", false),
            ("a", CleanupLevel::Accurate, "Main main kal aaunga. Theek hai.", true),
        ] {
            memo(&v, id);
            write_cleaned_transcript(&v.conn, id, HEARD, Some(&lines), level, 10).unwrap();
            assert_eq!(shown(&v, id), want);
            let (raw, timed): (String, String) = v
                .conn
                .query_row("SELECT transcript_original, transcript_segments FROM objects WHERE id = ?1", [id], |r| Ok((r.get(0)?, r.get(1)?)))
                .unwrap();
            assert_eq!(TranscriptOriginal::parse(&raw).unwrap().text, HEARD, "{id}");
            assert!(timed.contains("4000"), "the engine's lines are kept: {timed}");
            assert_eq!(waiting(&v.conn).unwrap().contains(&id.to_string()), waits, "{id}");
        }
    }

    /// "Transcribe again" after choosing Accurate: the same words, and nothing for the rules to change.
    #[test]
    fn v0_40_the_same_words_again_still_take_the_new_level_and_lines() {
        let v = TestVault::new();
        memo(&v, "m");
        let said = "मैं कल आऊंगा ठीक है";
        write_cleaned_transcript(&v.conn, "m", said, None, CleanupLevel::Balanced, 10).unwrap();
        let before = shown(&v, "m");
        let edited = |v: &TestVault| v.conn.query_row("SELECT modified_at FROM objects WHERE id = 'm'", [], |r| r.get::<_, i64>(0)).unwrap();
        let clock = edited(&v);
        assert!(waiting(&v.conn).unwrap().is_empty());
        write_cleaned_transcript(&v.conn, "m", said, Some(&[line(said, 100, 2000)]), CleanupLevel::Accurate, 20).unwrap();
        assert_eq!((shown(&v, "m"), edited(&v)), (before, clock), "no edit: the same words");
        assert_eq!(waiting(&v.conn).unwrap(), ["m"], "the model gets it");
        let timed: String = v.conn.query_row("SELECT transcript_segments FROM objects WHERE id = 'm'", [], |r| r.get(0)).unwrap();
        assert!(timed.contains("2000"), "{timed}");
    }

    #[test]
    fn v0_40_a_failed_request_is_tried_again_a_few_times() {
        assert_eq!([try_later("x"), try_later("x"), try_later("x")], [true, true, false]);
        assert!(try_later("y"), "each memo counts its own");
    }

    #[test]
    fn v0_40_the_models_version_replaces_the_rules_and_survives_a_rewrite() {
        let v = TestVault::new();
        memo(&v, "m");
        write_cleaned_transcript(&v.conn, "m", HEARD, None, CleanupLevel::Accurate, 10).unwrap();
        let (raw, _, clean, done) = read(&v.conn, "m").unwrap().unwrap();
        let piece = next_piece(&clean.words, done);
        assert_eq!(model_input(&clean.words[piece.clone()]), "मैं मैं कल आऊंगा ठीक है");
        let before: i64 = v.conn.query_row("SELECT synced_at FROM objects WHERE id = 'm'", [], |r| r.get(0)).unwrap();
        assert!(!settle(&v.conn, "m", &piece, &raw, Ok("मैं कल आऊंगा, ठीक है?".into())).unwrap());
        assert_eq!(shown(&v, "m"), "Main kal aaunga, theek hai?");
        assert!(waiting(&v.conn).unwrap().is_empty());
        let after: i64 = v.conn.query_row("SELECT synced_at FROM objects WHERE id = 'm'", [], |r| r.get(0)).unwrap();
        assert!(after > before, "the phone pulls it");
        // Opening the Vault rewrites every memo from its original: the clean version stays.
        crate::ai::romanize::rederive_all(&v.conn, current_script(&v.conn)).unwrap();
        assert_eq!(shown(&v, "m"), "Main kal aaunga, theek hai?");
    }

    #[test]
    fn v0_40_a_failed_or_refused_answer_leaves_the_rules_version() {
        let v = TestVault::new();
        for (id, answer) in [("x", Err("down".to_string())), ("y", Ok("बारिश पर एक कविता सुनो दोस्तों".to_string()))] {
            memo(&v, id);
            write_cleaned_transcript(&v.conn, id, HEARD, None, CleanupLevel::Accurate, 10).unwrap();
            let (raw, _, clean, done) = read(&v.conn, id).unwrap().unwrap();
            settle(&v.conn, id, &next_piece(&clean.words, done), &raw, answer).unwrap();
            assert_eq!(shown(&v, id), "Main main kal aaunga theek hai.");
        }
        assert!(waiting(&v.conn).unwrap().is_empty(), "and is not asked for again");
    }

    #[test]
    fn v0_40_an_edit_made_while_the_model_ran_is_never_written_over() {
        let v = TestVault::new();
        memo(&v, "m");
        write_cleaned_transcript(&v.conn, "m", HEARD, None, CleanupLevel::Accurate, 10).unwrap();
        let (raw, _, clean, done) = read(&v.conn, "m").unwrap().unwrap();
        crate::commands::objects::set_memo_transcript_core(&v.conn, "m", "My own words", 20).unwrap();
        assert!(!settle(&v.conn, "m", &next_piece(&clean.words, done), &raw, Ok("मैं कल आऊंगा।".into())).unwrap());
        assert_eq!(shown(&v, "m"), "My own words");
        assert!(waiting(&v.conn).unwrap().is_empty());
    }

    #[test]
    fn v0_40_a_long_memo_goes_on_where_it_stopped() {
        let v = TestVault::new();
        memo(&v, "m");
        write_cleaned_transcript(&v.conn, "m", &"मैं कल घर जाऊंगा ".repeat(60), None, CleanupLevel::Accurate, 10).unwrap();
        let mut rounds = 0;
        while let Some((raw, _, clean, done)) = read(&v.conn, "m").unwrap() {
            let piece = next_piece(&clean.words, done);
            assert_eq!(piece.start, done);
            let answer = model_input(&clean.words[piece.clone()]).replace("जाऊंगा", "जाऊंगा।");
            settle(&v.conn, "m", &piece, &raw, Ok(answer)).unwrap();
            rounds += 1;
        }
        assert!(rounds > 1);
        assert_eq!(shown(&v, "m").matches("jaunga.").count(), 60);
    }
}
