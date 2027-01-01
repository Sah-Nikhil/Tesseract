//! v0.40: the generative model's part of the Accurate clean-up (`ai::cleanup`).
//!
//! A memo in Hindi or English transcribed at Accurate, here or on the phone, is stored with the rules'
//! version and a mark saying how many of its words the model has gone over (`Clean::pending`). The level is
//! the one of the device that wrote the memo: the phone sends its mark with the memo, whatever the level is
//! here. This pass takes such memos, gives the model
//! a hundred words or so at a time, and stores each piece as it is accepted, so a pass cut short goes
//! on where it stopped. The rules' version is what stays when the model fails or its answer is refused, and
//! for as long as there is no model (the mark waits for one); that is logged for developers (`[clean-up] fell back: …`, never with the memo's
//! words) and not shown to the user (their decision of 2026-12-23).

use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

use futures_util::StreamExt;
use rusqlite::{params, Connection, OptionalExtension};
use crate::AppHandle;
use tauri::{Emitter, Manager};

use crate::ai::cleanup::{accept, model_input, next_piece, phone_memos_keep_every_word, Clean, Memo};
use crate::ai::romanize::{current_script, rederive_one, TranscriptOriginal};
use crate::commands::objects::{next_watermark_after, now_ms};
use crate::models::IncomingObject;
use crate::server::announce::{ObjectsChanged, OBJECTS_CHANGED_EVENT};
use crate::vault::AppState;

/// How long one drain spends here before titles and captions get their turn.
const PHASE_BUDGET: Duration = Duration::from_secs(180);

/// A request that fails (no graphics memory, a server that would not start) is tried again by a later
/// drain, this many times for a memo while the app runs; then the rules' words stay.
const TRIES: u32 = 3;
static FAILED: LazyLock<Mutex<HashMap<String, u32>>> = LazyLock::new(Default::default);

/// Said once while the app runs: a drain comes every 20 seconds.
static NO_MODEL_LOGGED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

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

/// Whose words the model may go over: the desktop's own transcript, or a finished one of the phone's (NULL).
/// Never the user's edit, and an incomplete one only once it is kept or completed.
const OWNERS: &str = "(transcript_by = 'desktop' OR transcript_by IS NULL)";

/// Whisper gives no lines with its words; the timing job queued after them does (`memo_timings`), and it runs
/// before this pass. Until it has, nothing says where the speaker paused.
const LINES_COMING: &str = "(json_extract(transcript_original, '$.segments') IS NULL AND EXISTS ( \
     SELECT 1 FROM sync_jobs j WHERE j.object_id = objects.id AND j.job_type = 'segment_memo' AND j.status = 'pending'))";

/// The memos with words the model has yet to go over, newest first.
fn waiting(conn: &Connection) -> Result<Vec<String>, String> {
    let mut stmt = conn
        .prepare(&format!(
            "SELECT id FROM objects WHERE type = 'voice_memo' AND deleted_at IS NULL AND {OWNERS} \
             AND transcript_original_stale = 0 AND json_extract(transcript_original, '$.clean.pending') IS NOT NULL \
             AND NOT {LINES_COMING} ORDER BY created_at DESC"
        ))
        .map_err(|e| e.to_string())?;
    let rows = stmt.query_map([], |r| r.get(0)).map_err(|e| e.to_string())?;
    rows.collect::<rusqlite::Result<_>>().map_err(|e| e.to_string())
}

/// Whether this memo still waits, for its lines or for the model.
pub(crate) fn waits(conn: &Connection, id: &str) -> Result<bool, String> {
    Ok(read(conn, id)?.is_some())
}

/// A memo that still waits: its original as stored, and whether the phone transcribed it.
struct Waiting {
    raw: String,
    original: TranscriptOriginal,
    clean: Clean,
    done: usize,
    phones: bool,
}

fn read(conn: &Connection, id: &str) -> Result<Option<Waiting>, String> {
    let row: Option<(Option<String>, bool)> = conn
        .query_row(
            &format!(
                "SELECT transcript_original, transcript_by IS NULL FROM objects \
                 WHERE id = ?1 AND type = 'voice_memo' AND deleted_at IS NULL AND {OWNERS} AND transcript_original_stale = 0"
            ),
            [id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let Some((Some(raw), phones)) = row else { return Ok(None) };
    Ok((|| {
        let original = TranscriptOriginal::parse(&raw)?;
        let clean = original.clean.clone()?;
        let done = clean.pending?;
        Some(Waiting { raw, original, clean, done, phones })
    })())
}

/// A push of a memo this desktop has gone over since the phone last pulled it carries the phone's older clean
/// version. The push keeps the desktop's (`incoming_original`), but the phone skipped the memo in its pull,
/// because it had something to send, and its cursor is past it. So its `synced_at` moves and the next pull
/// brings it. Once the phone has it, nothing moves again; a phone that sends no clean version knows of none.
pub(crate) fn serve_again_if_newer(conn: &Connection, input: &IncomingObject) -> Result<(), String> {
    let Some(Some(pushed)) = &input.transcript_original else { return Ok(()) };
    let Some(theirs) = &pushed.clean else { return Ok(()) };
    let raw: Option<String> = conn
        .query_row(
            &format!(
                "SELECT transcript_original FROM objects \
                 WHERE id = ?1 AND type = 'voice_memo' AND deleted_at IS NULL AND {OWNERS} AND transcript_original_stale = 0"
            ),
            [&input.id],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?
        .flatten();
    let stored = raw.as_deref().and_then(TranscriptOriginal::parse).filter(|o| o.text == pushed.text);
    // A memo the model is still at is served again when its next piece is stored.
    if stored.and_then(|o| o.clean).is_some_and(|ours| ours.pending.is_none() && ours != *theirs) {
        conn.execute(
            "UPDATE objects SET synced_at = ?1 WHERE id = ?2",
            params![next_watermark_after(conn, now_ms()).map_err(|e| e.to_string())?, input.id],
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Store the clean version over the original it was made from, and show it. `false` when the memo
/// changed meanwhile (edited, transcribed again, deleted): nothing is written over that.
fn store(conn: &Connection, id: &str, read: &str, original: TranscriptOriginal, clean: Clean) -> Result<bool, String> {
    let column = TranscriptOriginal { clean: Some(clean), ..original }.column()?;
    crate::db::in_savepoint(conn, || {
        // Phone-visible but not a content edit, like the lines a timing pass finds: `synced_at`.
        let n = conn
            .execute(
                &format!(
                    "UPDATE objects SET transcript_original = ?1, synced_at = ?2 \
                     WHERE id = ?3 AND transcript_original = ?4 AND {OWNERS} AND transcript_original_stale = 0 AND deleted_at IS NULL"
                ),
                params![column, next_watermark_after(conn, now_ms()).map_err(|e| e.to_string())?, id, read],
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
    let Some(Waiting { raw, original, mut clean, phones, .. }) = read(conn, id)?.filter(|w| w.raw == read_as) else {
        return Ok(false);
    };
    let drop_repeats = !(phones && phone_memos_keep_every_word());
    let memo = Memo { heard: &original.text, lines: original.segments.as_deref(), drop_repeats };
    let judged = |a: String| accept(&clean.words, piece.clone(), &memo, &a).map_err(str::to_string);
    match answer.and_then(judged) {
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
    if !installed {
        // The rules' version stays, and the memos wait for the day there is a model.
        if !NO_MODEL_LOGGED.swap(true, std::sync::atomic::Ordering::Relaxed) {
            eprintln!("[clean-up] fell back: the generative model is not installed");
        }
        return Ok(());
    }
    crate::jobs::make_room_for(app, "generative").await;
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
            let Some(Waiting { raw, clean, done, .. }) = next else { break };
            let piece = next_piece(&clean.words, done);
            let answer = {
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
    use crate::commands::objects::{fetch_one, transcript_originals_for_objects, upsert_object_core};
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
            ("b", CleanupLevel::Balanced, "Umm main main kal aaunga theek hai.", false),
            ("a", CleanupLevel::Accurate, "Main main kal aaunga theek hai.", true),
        ] {
            memo(&v, id);
            write_cleaned_transcript(&v.conn, id, HEARD, Some(&lines), level, true, 10).unwrap();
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
        write_cleaned_transcript(&v.conn, "m", said, None, CleanupLevel::Balanced, true, 10).unwrap();
        let before = shown(&v, "m");
        let edited = |v: &TestVault| v.conn.query_row("SELECT modified_at FROM objects WHERE id = 'm'", [], |r| r.get::<_, i64>(0)).unwrap();
        let clock = edited(&v);
        assert!(waiting(&v.conn).unwrap().is_empty());
        write_cleaned_transcript(&v.conn, "m", said, Some(&[line(said, 100, 2000)]), CleanupLevel::Accurate, true, 20).unwrap();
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
        write_cleaned_transcript(&v.conn, "m", HEARD, Some(&[line(HEARD, 0, 3000)]), CleanupLevel::Accurate, true, 10).unwrap();
        let Waiting { raw, clean, done, .. } = read(&v.conn, "m").unwrap().unwrap();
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
            write_cleaned_transcript(&v.conn, id, HEARD, None, CleanupLevel::Accurate, true, 10).unwrap();
            let Waiting { raw, clean, done, .. } = read(&v.conn, id).unwrap().unwrap();
            settle(&v.conn, id, &next_piece(&clean.words, done), &raw, answer).unwrap();
            assert_eq!(shown(&v, id), "Main main kal aaunga theek hai.");
        }
        assert!(waiting(&v.conn).unwrap().is_empty(), "and is not asked for again");
    }

    #[test]
    fn v0_40_an_edit_made_while_the_model_ran_is_never_written_over() {
        let v = TestVault::new();
        memo(&v, "m");
        write_cleaned_transcript(&v.conn, "m", HEARD, None, CleanupLevel::Accurate, true, 10).unwrap();
        let Waiting { raw, clean, done, .. } = read(&v.conn, "m").unwrap().unwrap();
        crate::commands::objects::set_memo_transcript_core(&v.conn, "m", "My own words", 20).unwrap();
        assert!(!settle(&v.conn, "m", &next_piece(&clean.words, done), &raw, Ok("मैं कल आऊंगा।".into())).unwrap());
        assert_eq!(shown(&v, "m"), "My own words");
        assert!(waiting(&v.conn).unwrap().is_empty());
    }

    #[test]
    fn v0_40_a_long_memo_goes_on_where_it_stopped() {
        let v = TestVault::new();
        memo(&v, "m");
        let lines: Vec<_> = (0..60).map(|k| line("घर पर काम करूंगा", k * 3000, k * 3000 + 1500)).collect();
        write_cleaned_transcript(&v.conn, "m", &"घर पर काम करूंगा ".repeat(60), Some(&lines), CleanupLevel::Accurate, true, 10).unwrap();
        let mut rounds = 0;
        while let Some(Waiting { raw, clean, done, .. }) = read(&v.conn, "m").unwrap() {
            let piece = next_piece(&clean.words, done);
            assert_eq!(piece.start, done);
            let answer = model_input(&clean.words[piece.clone()]).replace("करूंगा", "करूंगा।");
            settle(&v.conn, "m", &piece, &raw, Ok(answer)).unwrap();
            rounds += 1;
        }
        assert!(rounds > 1);
        assert_eq!(shown(&v, "m").matches("karunga.").count(), 60);
    }

    // --- Memos the phone transcribed (2026-12-24) ---------------------------------------------

    /// `phone-memo-refined.json`: one memo there and back; the phone's half is `phone-memo-refined.test.ts`.
    fn case(which: &str) -> serde_json::Value {
        let all: serde_json::Value =
            serde_json::from_str(include_str!("../../../../packages/shared/romanize/phone-memo-refined.json")).unwrap();
        all[which].clone()
    }

    fn strings(v: &serde_json::Value) -> Vec<String> {
        serde_json::from_value(v.clone()).unwrap()
    }

    fn heard(c: &serde_json::Value) -> TranscriptOriginal {
        TranscriptOriginal {
            text: c["text"].as_str().unwrap().into(),
            segments: serde_json::from_value(c["segments"].clone()).unwrap(),
            spellings: None,
            clean: Some(Clean { words: strings(&c["pushed"]), pending: Some(0) }),
        }
    }

    /// The phone's push of a memo it transcribed: its shown words, lines and original.
    fn push(at: i64, by: Option<&str>, original: &TranscriptOriginal) -> IncomingObject {
        let (words, lines) = original.shown_own(crate::ai::romanize::HindiScript::Latin);
        IncomingObject {
            id: "p".into(),
            r#type: "voice_memo".into(),
            content: Some(crate::jobs::wrap_plain_text(&words)),
            source: "capture_stream".into(),
            created_at: 100,
            modified_at: at,
            transcript_by: by.map(str::to_string),
            transcript_segments: Some(lines),
            transcript_original: Some(Some(original.clone())),
            ..Default::default()
        }
    }

    fn clocks(v: &TestVault) -> (i64, i64) {
        v.conn
            .query_row("SELECT modified_at, COALESCE(synced_at, 0) FROM objects WHERE id = 'p'", [], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap()
    }

    fn jobs(v: &TestVault, kind: &str) -> i64 {
        v.conn
            .query_row("SELECT COUNT(*) FROM sync_jobs WHERE object_id = 'p' AND job_type = ?1 AND status = 'pending'", [kind], |r| r.get(0))
            .unwrap()
    }

    fn stored(v: &TestVault) -> TranscriptOriginal {
        stored_of(v, "p")
    }

    fn stored_of(v: &TestVault, id: &str) -> TranscriptOriginal {
        transcript_originals_for_objects(&v.conn, &[id.to_string()]).unwrap().remove(id).unwrap()
    }

    /// Go over the memo as `drain` does, the model answering `answer`.
    fn refine(v: &TestVault, answer: &str) {
        let Waiting { raw, clean, done, .. } = read(&v.conn, "p").unwrap().expect("the memo waits");
        settle(&v.conn, "p", &next_piece(&clean.words, done), &raw, Ok(answer.to_string())).unwrap();
    }

    #[test]
    fn v0_40_a_phone_memo_is_punctuated_at_accurate_and_served_back() {
        for which in ["hindi", "english"] {
            let (v, c) = (TestVault::new(), case(which));
            let sent = heard(&c);
            upsert_object_core(&v.conn, &push(200, None, &sent)).unwrap();
            assert_eq!(waiting(&v.conn).unwrap(), ["p"]);
            assert_eq!(clocks(&v), (200, 0), "the phone has this version already");
            v.conn.execute("DELETE FROM sync_jobs", []).unwrap();
            refine(&v, c["answer"].as_str().unwrap());
            assert!(waiting(&v.conn).unwrap().is_empty());
            let served = stored(&v);
            assert_eq!(served.clean, Some(Clean { words: strings(&c["refined"]), pending: None }), "{which}");
            assert_eq!((&served.text, &served.segments), (&sent.text, &sent.segments), "what was heard, and when");
            assert_eq!(shown(&v, "p"), c["latin"].as_str().unwrap());
            let object = fetch_one(&v.conn, "p").unwrap();
            assert_eq!(object.transcript_by, None, "the phone's transcript still");
            let (modified, synced) = clocks(&v);
            assert!(modified == 200 && synced > 200, "served by the next pull, and never newer than an edit");
            assert_eq!((jobs(&v, "title_summary"), jobs(&v, "suggest_tags"), jobs(&v, "embed_text")), (0, 0, 1));
        }
    }

    #[test]
    fn v0_40_a_phone_memo_follows_the_phones_level() {
        let waits = |by: Option<&str>, change: &dyn Fn(&mut TranscriptOriginal)| {
            let v = TestVault::new();
            let mut sent = heard(&case("hindi"));
            change(&mut sent);
            upsert_object_core(&v.conn, &push(200, by, &sent)).unwrap();
            !waiting(&v.conn).unwrap().is_empty()
        };
        assert!(waits(None, &|_| {}), "Accurate there, whatever the level is here");
        assert!(!waits(None, &|o| o.clean.as_mut().unwrap().pending = None), "Balanced there");
        assert!(!waits(None, &|o| o.clean = None), "Fast there, or a memo in another language");
        assert!(!waits(Some("user"), &|_| {}));
        assert!(!waits(Some("mobile_partial"), &|_| {}), "not while it is incomplete");
    }

    #[test]
    fn v0_40_an_incomplete_phone_memo_waits_until_it_is_kept() {
        let (v, c) = (TestVault::new(), case("hindi"));
        upsert_object_core(&v.conn, &push(200, Some("mobile_partial"), &heard(&c))).unwrap();
        assert!(waiting(&v.conn).unwrap().is_empty());
        // "Keep this text" on the phone.
        upsert_object_core(&v.conn, &push(201, None, &heard(&c))).unwrap();
        assert_eq!(waiting(&v.conn).unwrap(), ["p"]);
    }

    /// The phone pushes a title, or a rename, before it has pulled the refined version.
    #[test]
    fn v0_40_the_phones_older_version_never_replaces_the_refined_one() {
        let (v, c) = (TestVault::new(), case("hindi"));
        upsert_object_core(&v.conn, &push(200, None, &heard(&c))).unwrap();
        refine(&v, c["answer"].as_str().unwrap());
        let (_, first) = clocks(&v);
        let renamed = IncomingObject { title: Some("Plan".into()), ..push(300, None, &heard(&c)) };
        upsert_object_core(&v.conn, &renamed).unwrap();
        assert_eq!(stored(&v).clean.unwrap().words, strings(&c["refined"]));
        assert_eq!(shown(&v, "p"), c["latin"].as_str().unwrap());
        assert_eq!(fetch_one(&v.conn, "p").unwrap().title.as_deref(), Some("Plan"));
        assert!(waiting(&v.conn).unwrap().is_empty());
        // The same words again are no new version, and the phone skipped the row in its pull while it had this push to send, so it is served again...
        let (_, second) = clocks(&v);
        assert!(second > first);
        // ...until the phone has it: its next push moves nothing.
        upsert_object_core(&v.conn, &push(400, None, &stored(&v))).unwrap();
        assert_eq!(clocks(&v), (400, second));
        // New words are a new version, and go to the model again.
        let mut again = heard(&c);
        again.text = again.text.replacen("आज", "कल", 1);
        again.segments.as_mut().unwrap()[0].text = "umm कल की meeting अच्छी थी".into();
        again.clean.as_mut().unwrap().words[1] = "कल".into();
        let w = TestVault::new();
        for sent in [heard(&c), again] {
            upsert_object_core(&w.conn, &push(200, None, &sent)).unwrap();
            refine(&w, "no answer that fits");
            assert!(waiting(&w.conn).unwrap().is_empty());
        }
        // A phone from before the clean version sends none; nothing is lost and nothing bounces.
        let old = TranscriptOriginal { clean: None, ..heard(&c) };
        upsert_object_core(&v.conn, &push(500, None, &old)).unwrap();
        assert_eq!((clocks(&v), stored(&v).clean.unwrap().words), ((500, second), strings(&c["refined"])));
    }

    #[test]
    fn v0_40_an_edit_or_the_trash_ends_the_models_turn() {
        let c = case("hindi");
        for change in ["edit on the phone", "edit here", "trash", "stale"] {
            let v = TestVault::new();
            upsert_object_core(&v.conn, &push(200, None, &heard(&c))).unwrap();
            let Waiting { raw, clean, done, .. } = read(&v.conn, "p").unwrap().unwrap();
            match change {
                "edit on the phone" => {
                    let mut edit = push(300, Some("user"), &heard(&c));
                    edit.content = Some(crate::jobs::wrap_plain_text("My own words"));
                    edit.transcript_user_edit = Some(Some("My own words".into()));
                    edit.transcript_version = Some(300);
                    upsert_object_core(&v.conn, &edit).unwrap();
                }
                "edit here" => crate::commands::objects::set_memo_transcript_core(&v.conn, "p", "My own words", 300).map(|_| ()).unwrap(),
                "trash" => {
                    v.conn.execute("UPDATE objects SET deleted_at = 300 WHERE id = 'p'", []).unwrap();
                }
                _ => {
                    v.conn.execute("UPDATE objects SET transcript_original_stale = 1 WHERE id = 'p'", []).unwrap();
                }
            }
            let before = shown(&v, "p");
            assert!(waiting(&v.conn).unwrap().is_empty(), "{change}");
            assert!(!settle(&v.conn, "p", &next_piece(&clean.words, done), &raw, Ok(c["answer"].as_str().unwrap().into())).unwrap());
            assert_eq!(shown(&v, "p"), before, "{change}");
        }
    }

    /// The app is closed between two pieces of a long memo.
    #[test]
    fn v0_40_a_phone_memo_goes_on_after_a_restart() {
        let v = TestVault::new();
        let texts = vec!["राहुल के लिए नया phone लेना"; 40];
        let segments: Vec<_> = texts.iter().enumerate().map(|(k, t)| line(t, k as i64 * 4000, k as i64 * 4000 + 2500)).collect();
        let text = texts.join(" ");
        let clean = crate::ai::cleanup::by_rules(&text, Some(&segments), CleanupLevel::Accurate);
        let sent = TranscriptOriginal { text, segments: Some(segments), spellings: None, clean };
        upsert_object_core(&v.conn, &push(200, None, &sent)).unwrap();
        refine(&v, &format!("{}।", vec!["राहुल के लिए नया phone लेना"; 20].join("। ")));
        // All of it is in the row: a new process finds the memo and its place there.
        let Waiting { done, clean, .. } = read(&v.conn, "p").unwrap().unwrap();
        assert_eq!((waiting(&v.conn).unwrap(), done), (vec!["p".to_string()], 120));
        assert_eq!(clean.words.iter().filter(|w| w.ends_with('।')).count(), 21, "the first piece and the memo's end");
        refine(&v, &format!("{}।", vec!["राहुल के लिए नया phone लेना"; 20].join("। ")));
        assert!(waiting(&v.conn).unwrap().is_empty());
        assert_eq!(stored(&v).clean.unwrap().words.iter().filter(|w| w.ends_with('।')).count(), 40);
    }

    /// What Whisper wrote here (at Accurate), and the timing job that has to come first.
    #[test]
    fn v0_40_a_whisper_memo_waits_for_its_lines_and_then_for_the_model() {
        let v = TestVault::new();
        memo(&v, "w");
        v.conn.execute("INSERT INTO attachments (id, object_id, file_path, mime_type, created_at) VALUES ('a', 'w', 'w.m4a', 'audio/mp4', 1)", []).unwrap();
        let said = "Um, we met Rahul at 9 a.m. in Delhi. The food was good but but we left early nobody called.";
        write_cleaned_transcript(&v.conn, "w", said, None, CleanupLevel::Accurate, true, 10).unwrap();
        assert_eq!(shown(&v, "w"), "We met Rahul at 9 a.m. in Delhi. The food was good but but we left early nobody called.");
        assert!(crate::memo_timings::enqueue_after_transcript(&v.conn, "w", 11).unwrap());
        assert!(waiting(&v.conn).unwrap().is_empty(), "nothing says yet where the speaker paused");
        // Another memo's timings, which the model does not wait for.
        memo(&v, "b");
        v.conn.execute("INSERT INTO attachments (id, object_id, file_path, mime_type, created_at) VALUES ('c', 'b', 'b.m4a', 'audio/mp4', 1)", []).unwrap();
        write_cleaned_transcript(&v.conn, "b", "We met.", None, CleanupLevel::Balanced, false, 10).unwrap();
        v.conn.execute("DELETE FROM sync_jobs WHERE object_id = 'b'", []).unwrap();
        assert!(crate::memo_timings::enqueue_after_transcript(&v.conn, "b", 9).unwrap());
        let next = |for_clean_up| crate::memo_timings::next_job(&v.conn, &Default::default(), for_clean_up).unwrap();
        let job = next(true).expect("its timings go first").0;
        let lines = [line("Um, we met Rahul at 9 a.m. in Delhi. The food was good but but we left early", 0, 6000), line("nobody called.", 7000, 8000)];
        assert!(crate::memo_timings::apply(&v.conn, "w", "", Some(said), &lines).unwrap());
        crate::memo_timings::finish(&v.conn, &job, "w", Ok(crate::memo_timings::TimingOutcome::Timed));
        assert_eq!((next(true), waiting(&v.conn).unwrap()), (None, vec!["w".to_string()]));
        assert_eq!(next(false).expect("later").1, "b");

        let Waiting { raw, clean, done, .. } = read(&v.conn, "w").unwrap().unwrap();
        let answer = "We met Rahul, at 9 A.M. In Delhi the food was good, but we left early. Nobody called.";
        settle(&v.conn, "w", &next_piece(&clean.words, done), &raw, Ok(answer.into())).unwrap();
        // Its own marks and capitals stay; one repeat goes, and one full stop comes, at the pause.
        assert_eq!(shown(&v, "w"), "We met Rahul at 9 a.m. in Delhi. The food was good but we left early. Nobody called.");
        let kept = transcript_originals_for_objects(&v.conn, &["w".to_string()]).unwrap().remove("w").unwrap();
        assert_eq!((kept.text.as_str(), kept.segments.unwrap().len()), (said, 2));
    }

    #[test]
    fn v0_40_whisper_memos_stay_as_written_below_accurate_and_in_other_languages() {
        let v = TestVault::new();
        for (id, level, tidy) in [("b", CleanupLevel::Balanced, false), ("f", CleanupLevel::Fast, true), ("es", CleanupLevel::Accurate, false)] {
            memo(&v, id);
            write_cleaned_transcript(&v.conn, id, "Um, we we met.", None, level, tidy, 10).unwrap();
            assert_eq!(shown(&v, id), "Um, we we met.");
            let column: Option<String> = v.conn.query_row("SELECT transcript_original FROM objects WHERE id = ?1", [id], |r| r.get(0)).unwrap();
            assert_eq!(column, None);
        }
        assert!(waiting(&v.conn).unwrap().is_empty());
        // English words by the Hindi engine, which writes no marks: the rules' at Balanced.
        memo(&v, "h");
        write_cleaned_transcript(&v.conn, "h", "i think we met", Some(&[line("i think we met", 0, 900)]), CleanupLevel::Balanced, true, 10).unwrap();
        assert_eq!(shown(&v, "h"), "I think we met.");
    }

    /// Review R4, S3: the Hindi engine writes no marks and Whisper does, so Whisper's words stay as written below
    /// Accurate in Hindi too. Only the script is the memo's (`hindiScript`), as before.
    #[test]
    fn v0_40_whispers_hindi_stays_as_written_below_accurate() {
        let v = TestVault::new();
        for (id, level) in [("b", CleanupLevel::Balanced), ("f", CleanupLevel::Fast)] {
            memo(&v, id);
            write_cleaned_transcript(&v.conn, id, "i think delhi में ठीक है", None, level, false, 10).unwrap();
            assert_eq!(shown(&v, id), "I think delhi mein theek hai");
            assert_eq!(stored_of(&v, id).clean, None);
        }
        assert!(waiting(&v.conn).unwrap().is_empty());
    }

    /// Review R4, S2: an older version of this desktop stored a phone's memo without its clean version.
    #[test]
    fn v0_40_a_clean_version_this_desktop_does_not_have_is_taken_from_the_phone() {
        let c = case("hindi");
        let bare = TranscriptOriginal { clean: None, ..heard(&c) };
        let v = TestVault::new();
        upsert_object_core(&v.conn, &push(200, None, &bare)).unwrap();
        upsert_object_core(&v.conn, &IncomingObject { title: Some("Plan".into()), ..push(300, None, &heard(&c)) }).unwrap();
        assert_eq!(stored(&v).clean, heard(&c).clean);
        assert_eq!(waiting(&v.conn).unwrap(), ["p"]);

        // The desktop's own transcript, made again at Fast, has none on purpose.
        let v = TestVault::new();
        upsert_object_core(&v.conn, &push(200, None, &bare)).unwrap();
        v.conn.execute("UPDATE objects SET transcript_by = 'desktop' WHERE id = 'p'", []).unwrap();
        upsert_object_core(&v.conn, &push(300, Some("desktop"), &heard(&c))).unwrap();
        assert_eq!(stored(&v).clean, None);

        // An incomplete memo transcribed again with the same words, now at Accurate; and never the other way.
        let v = TestVault::new();
        let mut balanced = heard(&c);
        balanced.clean.as_mut().unwrap().pending = None;
        upsert_object_core(&v.conn, &push(200, Some("mobile_partial"), &balanced)).unwrap();
        upsert_object_core(&v.conn, &push(300, None, &heard(&c))).unwrap();
        assert_eq!(waiting(&v.conn).unwrap(), ["p"]);
        refine(&v, c["answer"].as_str().unwrap());
        upsert_object_core(&v.conn, &push(400, None, &heard(&c))).unwrap();
        assert_eq!(stored(&v).clean.unwrap().words, strings(&c["refined"]));

        // The other way about, at Fast: no clean version, and nothing left waiting (N4).
        let v = TestVault::new();
        upsert_object_core(&v.conn, &push(200, Some("mobile_partial"), &heard(&c))).unwrap();
        upsert_object_core(&v.conn, &push(300, None, &bare)).unwrap();
        assert_eq!(stored(&v).clean, None);
        assert!(waiting(&v.conn).unwrap().is_empty());
    }

    /// Review R4, M5: a Sync skips the model's pass over a memo but not its titles.
    #[test]
    fn v0_40_a_memo_that_waits_for_the_model_is_titled_after_it() {
        let (v, c) = (TestVault::new(), case("hindi"));
        upsert_object_core(&v.conn, &push(200, None, &heard(&c))).unwrap();
        assert_eq!(jobs(&v, "title_summary"), 1);
        assert_eq!(crate::jobs::next_titles(&v.conn), Vec::<String>::new());
        assert_eq!(jobs(&v, "title_summary"), 1, "it stays queued");
        refine(&v, c["answer"].as_str().unwrap());
        assert_eq!(crate::jobs::next_titles(&v.conn), ["p"]);
    }

    /// Review R4, M6: the mark is about the Hindi script setting.
    #[test]
    fn v0_40_an_english_original_is_never_served_as_stale() {
        for (which, stale) in [("hindi", Some(true)), ("english", None)] {
            let v = TestVault::new();
            upsert_object_core(&v.conn, &push(200, None, &heard(&case(which)))).unwrap();
            v.conn.execute("UPDATE objects SET transcript_original_stale = 1 WHERE id = 'p'", []).unwrap();
            assert_eq!(fetch_one(&v.conn, "p").unwrap().transcript_original_stale, stale, "{which}");
        }
    }

    /// "Transcribe again" while the model reads: its answer is for words that are gone.
    #[test]
    fn v0_40_an_answer_for_earlier_words_is_dropped() {
        let v = TestVault::new();
        memo(&v, "m");
        let write = |text: &str| write_cleaned_transcript(&v.conn, "m", text, Some(&[line(text, 0, 900)]), CleanupLevel::Accurate, true, 10).unwrap();
        write("मैं मैं कल आऊंगा");
        let Waiting { raw, clean, done, .. } = read(&v.conn, "m").unwrap().unwrap();
        write("मैं मैं परसों आऊंगा");
        assert!(!settle(&v.conn, "m", &next_piece(&clean.words, done), &raw, Ok("मैं कल आऊंगा?".into())).unwrap());
        assert_eq!(shown(&v, "m"), "Main main parson aaunga.");
        assert_eq!(waiting(&v.conn).unwrap(), ["m"], "the new words still wait");
    }

    #[test]
    fn v0_40_without_an_answer_the_phones_version_stays() {
        let (v, c) = (TestVault::new(), case("english"));
        upsert_object_core(&v.conn, &push(200, None, &heard(&c))).unwrap();
        let Waiting { raw, clean, done, .. } = read(&v.conn, "p").unwrap().unwrap();
        settle(&v.conn, "p", &next_piece(&clean.words, done), &raw, Err("the generative model is not installed".into())).unwrap();
        assert!(waiting(&v.conn).unwrap().is_empty());
        assert_eq!(stored(&v).clean.unwrap().words, strings(&c["pushed"]));
    }
}
