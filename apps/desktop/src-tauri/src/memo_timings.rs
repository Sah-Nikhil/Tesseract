//! v0.31.31 (ADR-0054): a memo's timings, from a second Whisper pass.
//!
//! The phone writes its Whisper segments with its transcript. Older memos have none, so
//! their lines can't be tapped. The user can start a run from Settings → AI models: one
//! `segment_memo` job per eligible memo, drained in the background like a re-tag run
//! (`sync/retag.rs`: a run is its jobs' shared `created_at`, it survives a restart,
//! Cancel deletes what is waiting).
//!
//! v0.31.33 (ADR-0054, amended 2026-10-12): the desktop's own transcripts come the same
//! way. Its transcript request has timestamps off again (they changed the words), so a
//! successful desktop transcription queues one `segment_memo` job for the memo
//! (`enqueue_after_transcript`, from `jobs::finish_transcribe_job`). Such a job is
//! marked `sync_jobs.auto = 1` and is **not part of a run**: the Settings bar doesn't
//! count it and Cancel leaves it. A run started while one waits adopts it (`enqueue`).
//!
//! A job runs Whisper on the memo's stored audio **only for the timings**. The stored
//! transcript never changes: the re-run's words are aligned onto the stored words
//! (`align`), and the timings are kept only when the two agree on at least
//! `MIN_SIMILARITY` of their words. Otherwise the job is done with a reason
//! (`last_error` on a `done` row, counted as "skipped") and the memo keeps no timings.

use crate::commands::objects::{next_watermark, now_ms};
use crate::jobs::{mark, LIVE_JOB_SQL};
use crate::models::TranscriptSegment;
use crate::sync::config;
use crate::vault::AppState;
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use crate::AppHandle;
use tauri::Manager;
use uuid::Uuid;

/// The job type a timing run is made of (migration 0023 adds it to the CHECK).
pub(crate) const TIMING_JOB: &str = "segment_memo";

/// The share of words the re-run and the stored transcript must have in common, in
/// order, for its timings to be kept. 0.9: at most one word in ten differs, so a line
/// is at worst a word or two off where it is heard, and a transcript the re-run hears
/// differently (a phone draft, a short window that invented words) is refused.
/// `v0_31_31_the_threshold_keeps_a_word_fix_and_refuses_a_different_transcript` pins
/// both sides with real cases.
pub(crate) const MIN_SIMILARITY: f64 = 0.9;

/// The most cells the banded alignment table may hold (30 M u32 = 120 MB). The band
/// keeps real memos far below it: the 28:30 memo (~2,000 words) needs about 0.5 M. A
/// memo that would need more is skipped with a reason rather than stall the drain.
const MAX_ALIGN_CELLS: usize = 30_000_000;

/// The memos a run covers, newest first: live voice memos with a transcript, audio on
/// this desktop and no timings, whose transcript is not the user's (an edit has none on
/// purpose) and that no `transcribe` job is about to redo (that job brings timings).
const ELIGIBLE_FROM_WHERE: &str = "FROM objects o \
     WHERE o.type = 'voice_memo' AND o.deleted_at IS NULL \
       AND o.transcript_segments IS NULL AND o.transcript_by IS NOT 'user' \
       AND o.content IS NOT NULL AND TRIM(o.content) <> '' \
       AND EXISTS (SELECT 1 FROM attachments a WHERE a.object_id = o.id \
                   AND COALESCE(a.mime_type,'') LIKE 'audio/%') \
       AND NOT EXISTS (SELECT 1 FROM sync_jobs t WHERE t.object_id = o.id \
                       AND t.job_type = 'transcribe' AND t.status IN ('pending','running'))";

pub(crate) fn eligible_ids(conn: &Connection) -> Result<Vec<String>, String> {
    let mut stmt = conn
        .prepare(&format!("SELECT o.id {ELIGIBLE_FROM_WHERE} ORDER BY o.created_at DESC"))
        .map_err(|e| e.to_string())?;
    let rows = stmt.query_map([], |r| r.get::<_, String>(0)).map_err(|e| e.to_string())?;
    rows.collect::<rusqlite::Result<Vec<_>>>().map_err(|e| e.to_string())
}

/// What the Settings dialog shows before a run.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TimingsPreview {
    pub memos: i64,
    /// Seconds of audio to run through Whisper (a memo with no stored length counts as
    /// `TIMING_ASSUMED_MEMO_SECONDS`).
    pub audio_seconds: f64,
    pub estimated_seconds: f64,
}

pub(crate) fn preview_core(conn: &Connection) -> Result<TimingsPreview, String> {
    let (memos, audio_ms, unknown): (i64, i64, i64) = conn
        .query_row(
            &format!(
                "SELECT COUNT(*), COALESCE(SUM(o.duration_ms), 0), \
                        COALESCE(SUM(o.duration_ms IS NULL), 0) {ELIGIBLE_FROM_WHERE}"
            ),
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .map_err(|e| e.to_string())?;
    let audio_seconds = audio_ms as f64 / 1000.0 + unknown as f64 * config::TIMING_ASSUMED_MEMO_SECONDS;
    let estimated_seconds =
        memos as f64 * config::TIMING_SECONDS_PER_MEMO + audio_seconds * config::TIMING_SECONDS_PER_AUDIO_SECOND;
    Ok(TimingsPreview { memos, audio_seconds, estimated_seconds })
}

/// The start of the run with jobs still waiting, if any (the oldest live waiting job the
/// user queued; a job queued after a desktop transcript, `auto = 1`, is no run's).
pub(crate) fn current_run_start(conn: &Connection) -> Result<Option<i64>, String> {
    conn.query_row(
        &format!(
            "SELECT MIN(created_at) FROM sync_jobs WHERE job_type = '{TIMING_JOB}' AND auto = 0 \
             AND status IN ('pending', 'running') AND {LIVE_JOB_SQL}"
        ),
        [],
        |r| r.get(0),
    )
    .map_err(|e| e.to_string())
}

/// Queue one job per id, all stamped with the current run's start (or `now`). A memo
/// that already has a job waiting keeps it (`idx_sync_jobs_dedup`); if that job was
/// queued after a desktop transcript (v0.31.33), the run adopts it, so the run counts
/// every memo its preview counted.
pub(crate) fn enqueue(conn: &Connection, ids: &[String], now: i64) -> Result<usize, String> {
    let start = current_run_start(conn)?.unwrap_or(now);
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    let mut queued = 0usize;
    for id in ids {
        let inserted = tx
            .execute(
                &format!(
                    "INSERT OR IGNORE INTO sync_jobs (id, object_id, job_type, status, attempts, created_at) \
                     VALUES (?1, ?2, '{TIMING_JOB}', 'pending', 0, ?3)"
                ),
                params![Uuid::now_v7().to_string(), id, start],
            )
            .map_err(|e| e.to_string())?;
        let adopted = if inserted == 0 {
            tx.execute(
                &format!(
                    "UPDATE sync_jobs SET auto = 0, created_at = ?1 WHERE object_id = ?2 \
                     AND job_type = '{TIMING_JOB}' AND status = 'pending' AND auto = 1"
                ),
                params![start, id],
            )
            .map_err(|e| e.to_string())?
        } else {
            0
        };
        queued += inserted + adopted;
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(queued)
}

/// v0.31.33 (ADR-0054, amended 2026-10-12): after the desktop wrote a memo's transcript
/// (`jobs::finish_transcribe_job`, on success only), queue the one timing job that gives
/// those words their timings. Only for a memo a run would cover (`ELIGIBLE_FROM_WHERE`:
/// live, audio here, a transcript, no timings, not the user's, no `transcribe` waiting),
/// so a `'user'` transcript or one whose timings stayed with the same words gets none.
/// Marked `auto = 1`: no run's, never counted by the Settings bar. At most one waits per
/// memo (`idx_sync_jobs_dedup`). Returns whether a job was queued.
pub(crate) fn enqueue_after_transcript(conn: &Connection, id: &str, now: i64) -> Result<bool, String> {
    let n = conn
        .execute(
            &format!(
                "INSERT OR IGNORE INTO sync_jobs (id, object_id, job_type, status, attempts, created_at, auto) \
                 SELECT ?1, o.id, '{TIMING_JOB}', 'pending', 0, ?2, 1 {ELIGIBLE_FROM_WHERE} AND o.id = ?3"
            ),
            params![Uuid::now_v7().to_string(), now, id],
        )
        .map_err(|e| e.to_string())?;
    Ok(n > 0)
}

/// One run's progress, counted from its jobs.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TimingsProgress {
    pub started_at: i64,
    pub total: i64,
    /// Memos that got timings.
    pub timed: i64,
    /// Done without timings, each with its reason (`last_error` on the done row).
    pub skipped: i64,
    /// Gave up after `MAX_ATTEMPTS`; the reason is in Background work (ADR-0030).
    pub failed: i64,
    pub active: bool,
}

pub(crate) fn progress_core(conn: &Connection) -> Result<Option<TimingsProgress>, String> {
    let (start, active) = match current_run_start(conn)? {
        Some(s) => (s, true),
        None => {
            let last: Option<i64> = conn
                .query_row(
                    &format!(
                        "SELECT MAX(created_at) FROM sync_jobs WHERE job_type = '{TIMING_JOB}' AND auto = 0 \
                         AND {LIVE_JOB_SQL}"
                    ),
                    [],
                    |r| r.get(0),
                )
                .map_err(|e| e.to_string())?;
            match last {
                Some(s) => (s, false),
                None => return Ok(None),
            }
        }
    };
    let (total, timed, skipped, failed): (i64, i64, i64, i64) = conn
        .query_row(
            &format!(
                "SELECT COUNT(*), \
                        COALESCE(SUM(status = 'done' AND last_error IS NULL), 0), \
                        COALESCE(SUM(status = 'done' AND last_error IS NOT NULL), 0), \
                        COALESCE(SUM(status = 'failed'), 0) \
                 FROM sync_jobs WHERE job_type = '{TIMING_JOB}' AND auto = 0 AND created_at = ?1 \
                   AND {LIVE_JOB_SQL}"
            ),
            [start],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .map_err(|e| e.to_string())?;
    Ok(Some(TimingsProgress { started_at: start, total, timed, skipped, failed, active }))
}

/// What Cancel did.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TimingsCancelled {
    pub removed: usize,
    pub timed: i64,
}

/// Cancel: delete the run's waiting jobs; memos already timed keep their timings.
/// Counted before the delete, as `cancel_retag_core` learned to (v0.31.25). A job queued
/// after a desktop transcript (`auto = 1`, v0.31.33) is no run's and stays: it is that
/// memo's only way to its timings.
pub(crate) fn cancel_core(conn: &Connection) -> Result<TimingsCancelled, String> {
    let timed = progress_core(conn)?.filter(|p| p.active).map_or(0, |p| p.timed);
    let removed = conn
        .execute(
            &format!(
                "DELETE FROM sync_jobs WHERE job_type = '{TIMING_JOB}' AND auto = 0 \
                 AND status IN ('pending', 'running')"
            ),
            [],
        )
        .map_err(|e| e.to_string())?;
    Ok(TimingsCancelled { removed, timed })
}

/// A run the user started has jobs waiting (what the Settings bar shows). Only the tests
/// ask since v0.31.33; the app goes by `jobs_waiting`.
#[cfg(test)]
pub(crate) fn run_waiting(conn: &Connection) -> bool {
    current_run_start(conn).ok().flatten().is_some()
}

/// Any timing job is waiting, a run's or one queued after a desktop transcript
/// (v0.31.33): what the drain and the background loop go by.
pub(crate) fn jobs_waiting(conn: &Connection) -> bool {
    conn.query_row(
        &format!(
            "SELECT EXISTS (SELECT 1 FROM sync_jobs WHERE job_type = '{TIMING_JOB}' \
             AND status = 'pending' AND attempts < ?1 AND {LIVE_JOB_SQL})"
        ),
        [config::MAX_ATTEMPTS],
        |r| r.get(0),
    )
    .unwrap_or(false)
}

/// The next job to run, read fresh each time so a Cancel is never outrun (v0.31.25's
/// lesson). `seen` holds jobs this drain already tried. `for_clean_up` (v0.40): only the jobs of memos that wait
/// for the generative model, which needs to know where the speaker paused (`memo_cleanup`).
pub(crate) fn next_job(
    conn: &Connection,
    seen: &std::collections::HashSet<String>,
    for_clean_up: bool,
) -> Result<Option<(String, String)>, String> {
    let mut stmt = conn
        .prepare(&format!(
            "SELECT j.id, j.object_id FROM sync_jobs j JOIN objects o ON o.id = j.object_id \
             WHERE j.job_type = '{TIMING_JOB}' AND j.status = 'pending' AND o.deleted_at IS NULL \
             AND j.attempts < ?1 \
             AND (NOT ?3 OR json_extract(o.transcript_original, '$.clean.pending') IS NOT NULL) \
             ORDER BY j.attempts, j.rowid LIMIT ?2"
        ))
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![config::MAX_ATTEMPTS, (seen.len() + 1) as i64, for_clean_up], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
        })
        .map_err(|e| e.to_string())?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| e.to_string())?;
    Ok(rows.into_iter().find(|(j, _)| !seen.contains(j)))
}

// --- Aligning the re-run onto the stored words -------------------------------------

/// A word's comparison key: lowercase letters and digits only, so "Fern." and "fern"
/// match. A token with none ("—", "...") has an empty key and is not compared.
fn key(token: &str) -> String {
    token.chars().filter(|c| c.is_alphanumeric()).flat_map(char::to_lowercase).collect()
}

/// The result of aligning a re-run onto a stored transcript.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Alignment {
    /// Words matched in order, over the longer of the two word counts (0..=1).
    pub similarity: f64,
    /// The stored words grouped into the re-run's segments, with its times. Their
    /// texts joined by spaces are the stored transcript's words.
    pub segments: Vec<TranscriptSegment>,
}

/// Align `rerun`'s timed segments onto `stored` (the transcript's text). A longest
/// common subsequence over the two word lists, banded around the diagonal: two
/// transcripts of the same audio stay near it, and one that leaves the band is far
/// below `MIN_SIMILARITY` anyway (the band only ever underestimates). Each stored word
/// takes the segment of the re-run word it matched, or of the stored word before it.
/// `None` when the table would exceed `MAX_ALIGN_CELLS`.
pub(crate) fn align(stored: &str, rerun: &[TranscriptSegment]) -> Option<Alignment> {
    let tokens: Vec<&str> = stored.split_whitespace().collect();
    let a: Vec<(usize, String)> =
        tokens.iter().enumerate().map(|(i, t)| (i, key(t))).filter(|(_, k)| !k.is_empty()).collect();
    let b: Vec<(usize, String)> = rerun
        .iter()
        .enumerate()
        .flat_map(|(s, seg)| seg.text.split_whitespace().map(move |t| (s, key(t))))
        .filter(|(_, k)| !k.is_empty())
        .collect();
    let (n, m) = (a.len(), b.len());
    if n == 0 || m == 0 {
        return Some(Alignment { similarity: 0.0, segments: Vec::new() });
    }
    let width = n.abs_diff(m) + (n.max(m) / 10).max(32);
    if n.saturating_mul(2 * width + 1) > MAX_ALIGN_CELLS {
        return None;
    }
    // rows[i] covers j in lo(i)..=hi(i); a cell outside the band reads as 0, which is
    // always achievable (the empty subsequence), so every value stays a true lower bound.
    let lo = |i: usize| (i * m / n).saturating_sub(width).max(1);
    let hi = |i: usize| (i * m / n + width).min(m);
    let mut rows: Vec<Vec<u32>> = Vec::with_capacity(n + 1);
    rows.push(Vec::new());
    let get = |rows: &Vec<Vec<u32>>, i: usize, j: usize| -> u32 {
        if i == 0 || j == 0 {
            return 0;
        }
        let (l, h) = (lo(i), hi(i));
        if j < l || j > h {
            0
        } else {
            rows[i][j - l]
        }
    };
    for i in 1..=n {
        let (l, h) = (lo(i), hi(i));
        let mut row = vec![0u32; h.saturating_sub(l) + 1];
        if l <= h {
            for j in l..=h {
                let v = if a[i - 1].1 == b[j - 1].1 {
                    get(&rows, i - 1, j - 1) + 1
                } else {
                    let left = if j > l { row[j - 1 - l] } else { 0 };
                    get(&rows, i - 1, j).max(left)
                };
                row[j - l] = v;
            }
        }
        rows.push(row);
    }
    // Backtrack: matched (stored word index in `a`) → re-run segment.
    let mut seg_of_a: Vec<Option<usize>> = vec![None; n];
    let (mut i, mut j) = (n, m);
    let mut matches = 0usize;
    while i > 0 && j > 0 {
        let here = get(&rows, i, j);
        if here == 0 {
            break;
        }
        if a[i - 1].1 == b[j - 1].1 && here == get(&rows, i - 1, j - 1) + 1 {
            seg_of_a[i - 1] = Some(b[j - 1].0);
            matches += 1;
            i -= 1;
            j -= 1;
        } else if get(&rows, i - 1, j) >= get(&rows, i, j - 1) {
            i -= 1;
        } else {
            j -= 1;
        }
    }
    let similarity = matches as f64 / n.max(m) as f64;

    // Every stored token gets a segment: its match, else the previous token's, else the
    // first match after it. Matches are in order, so the result never goes backwards.
    let mut seg_of_token: Vec<Option<usize>> = vec![None; tokens.len()];
    for (k, (ti, _)) in a.iter().enumerate() {
        seg_of_token[*ti] = seg_of_a[k];
    }
    let first = seg_of_token.iter().flatten().next().copied().unwrap_or(0);
    let mut prev = first;
    for s in seg_of_token.iter_mut() {
        match s {
            Some(v) => prev = *v,
            None => *s = Some(prev),
        }
    }
    let mut segments: Vec<TranscriptSegment> = Vec::new();
    let mut current: Option<usize> = None;
    for (t, s) in tokens.iter().zip(seg_of_token.iter().map(|s| s.unwrap_or(first))) {
        if current == Some(s) {
            let last = segments.last_mut().expect("a segment was opened");
            last.text.push(' ');
            last.text.push_str(t);
        } else {
            let r = &rerun[s];
            segments.push(TranscriptSegment { start_ms: r.start_ms, end_ms: r.end_ms, text: (*t).to_string() });
            current = Some(s);
        }
    }
    Some(Alignment { similarity, segments })
}

/// How one job ended.
#[derive(Debug, Clone, PartialEq)]
pub(crate) enum TimingOutcome {
    Timed,
    Skipped(String),
}

/// What the job reads before running Whisper: the stored content, or why it is skipped.
pub(crate) fn prepare(conn: &Connection, id: &str) -> Result<Result<String, String>, String> {
    let row: Option<(String, Option<String>, Option<String>, Option<String>, Option<i64>)> = conn
        .query_row(
            "SELECT type, content, transcript_by, transcript_segments, deleted_at FROM objects WHERE id = ?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let Some((kind, content, by, segments, deleted)) = row else {
        return Ok(Err("the memo no longer exists".to_string()));
    };
    if kind != "voice_memo" || deleted.is_some() {
        return Ok(Err("not a live voice memo".to_string()));
    }
    if by.as_deref() == Some("user") {
        return Ok(Err("the transcript was edited by hand, so it has no timings".to_string()));
    }
    if segments.is_some() {
        return Ok(Err("it already has timings".to_string()));
    }
    match content {
        Some(c) if !crate::jobs::doc_paragraphs(&c).is_empty() => Ok(Ok(c)),
        _ => Ok(Err("it has no transcript yet".to_string())),
    }
}

/// v0.37.1 (ADR-0060, 2026-12-10): the words a re-run is aligned against — the memo's original
/// (the recognizer's own script), when it has one, else its stored content. A Hindi memo shown
/// in Latin would never align with Whisper's Devanagari otherwise.
pub(crate) fn align_source(original_read: Option<&str>, content: &str) -> String {
    original_read.map(crate::jobs::wrap_plain_text).unwrap_or_else(|| content.to_string())
}

/// v0.37.1 fix round 1 (S2): the original's text as the job read it, before Whisper. The
/// alignment uses it and `apply` checks it is still the memo's: a script toggle while Whisper
/// runs rewrites the displayed `content`, not the original, so it must not cost the timings.
pub(crate) fn original_text(conn: &Connection, id: &str) -> Result<Option<String>, String> {
    Ok(original_of(conn, id)?.map(|o| o.text))
}

fn original_of(conn: &Connection, id: &str) -> Result<Option<crate::ai::romanize::TranscriptOriginal>, String> {
    let raw: Option<String> = conn
        // Round 8: a stale original is not what the words came from; time the words themselves.
        .query_row("SELECT transcript_original FROM objects WHERE id = ?1 AND transcript_original_stale = 0", [id], |r| r.get(0))
        .optional()
        .map_err(|e| e.to_string())?
        .flatten();
    Ok(raw.as_deref().and_then(crate::ai::romanize::TranscriptOriginal::parse))
}

/// Store aligned timings — only if the memo still has the content the job read, is not
/// the user's and has none, so nothing that happened while Whisper ran is overwritten.
/// Phone-visible but not a content edit: `synced_at` moves, `modified_at` stays.
///
/// v0.37.1: for a memo with an original, `segments` are in the original's script
/// (`align_source`); they are kept in the original and stored as shown, in the Vault's script
/// as it is at this commit. Fix round 1 (S2): such a memo is checked by the original the job
/// read (`original_read`), not by its displayed `content`, which a script toggle during the
/// run rewrote; one with no original by its content, as before. The edit and delete guards
/// stay either way.
pub(crate) fn apply(
    conn: &Connection,
    id: &str,
    content_read: &str,
    original_read: Option<&str>,
    segments: &[TranscriptSegment],
) -> Result<bool, String> {
    let current = original_of(conn, id)?;
    if current.as_ref().map(|o| o.text.as_str()) != original_read {
        return Ok(false);
    }
    // v0.37.1 round 11 (review of round 10, finding 7): stored with any boundary inside a phrase
    // spelled as one already joined (`join_split_phrases`), as every rendering of it shows.
    let original = current.map(|o| {
        let own = o.own_spellings();
        crate::ai::romanize::TranscriptOriginal {
            segments: Some(crate::ai::romanize::join_split_phrases(segments, &own)).filter(|s| !s.is_empty()),
            ..o
        }
    });
    let shown: Vec<TranscriptSegment> = match &original {
        Some(o) => o
            .shown_own(crate::ai::romanize::current_script(conn))
            .1
            .unwrap_or_default(),
        None => segments.to_vec(),
    };
    let json = crate::jobs::segments_json(&shown)?;
    let Some(json) = json else { return Ok(false) };
    let original_json = original.as_ref().map(|o| o.column()).transpose()?;
    let n = conn
        .execute(
            "UPDATE objects SET transcript_segments = ?1, synced_at = ?2, \
               transcript_original = COALESCE(?5, transcript_original) \
             WHERE id = ?3 AND (?5 IS NOT NULL OR content = ?4) AND transcript_by IS NOT 'user' \
               AND transcript_segments IS NULL AND deleted_at IS NULL",
            params![json, next_watermark(conn)?, id, content_read, original_json],
        )
        .map_err(|e| e.to_string())?;
    Ok(n > 0)
}

/// Decide from a re-run: keep the timings (aligned onto the stored words) or say why not.
pub(crate) fn judge(content: &str, rerun: &[TranscriptSegment]) -> Result<Vec<TranscriptSegment>, String> {
    if rerun.is_empty() {
        return Err("Whisper returned no timed segments for this recording".to_string());
    }
    let stored = crate::jobs::doc_paragraphs(content).join(" ");
    let Some(al) = align(&stored, rerun) else {
        return Err("the transcript is too long to align".to_string());
    };
    if al.similarity < MIN_SIMILARITY {
        return Err(format!(
            "the re-run heard different words ({:.0}% the same, {:.0}% needed), so its timings would not fit",
            al.similarity * 100.0,
            MIN_SIMILARITY * 100.0
        ));
    }
    Ok(al.segments)
}

/// Finish one job: timed → done; skipped → done with the reason kept on the row (and in
/// the log); an error → `mark`'s retry/fail with the reason (ADR-0030).
pub(crate) fn finish(conn: &Connection, job_id: &str, object_id: &str, outcome: Result<TimingOutcome, String>) {
    match outcome {
        Ok(TimingOutcome::Timed) => mark(conn, job_id, Ok(())),
        Ok(TimingOutcome::Skipped(reason)) => {
            eprintln!("[memo timings] {object_id}: skipped, {reason}");
            mark(conn, job_id, Ok(()));
            let msg: String = reason.chars().take(crate::jobs::ERROR_MAX_CHARS).collect();
            let _ = conn.execute("UPDATE sync_jobs SET last_error = ?1 WHERE id = ?2", params![msg, job_id]);
        }
        Err(e) => mark(conn, job_id, Err(e)),
    }
}

/// Run one job: Whisper on the stored audio, then `judge` and `apply`.
pub(crate) async fn time_one(app: &AppHandle, id: &str) -> Result<TimingOutcome, String> {
    let state = app.state::<AppState>();
    // v0.37 (ADR-0060): the timing re-run decodes in the memo's language too, or a Hindi
    // transcript would be compared with an English re-run and never align.
    // v0.37.1 (device run F2): with several languages, the one the stored transcript is in
    // (`Transcriber::timing_language`), never Whisper's free pick, which heard Hindi as Urdu.
    let (content, original_read, languages) = {
        let guard = state.db.lock().unwrap();
        let conn = guard.as_ref().ok_or("no Vault is open")?;
        match prepare(conn, id)? {
            Ok(c) => (c, original_text(conn, id)?, crate::jobs::memo_languages(conn, id)?),
            Err(reason) => return Ok(TimingOutcome::Skipped(reason)),
        }
    };
    let pcm = crate::jobs::decode_memo_audio(app, id).await?;
    // v0.37.1: a Hindi memo shown in Latin is aligned against what Whisper wrote (its original),
    // which is what this re-run writes too.
    let source = align_source(original_read.as_deref(), &content);
    let judged = {
        let mut guard = state.transcriber.lock().await;
        let t = guard.as_mut().ok_or("the transcription slot is not loaded")?;
        t.use_hindi_engine(crate::ai::hindi_engine::files(app)).await;
        let language = t.timing_language(&pcm, &languages, original_read.as_deref().unwrap_or(&content)).await;
        let first = judge(&source, &t.transcribe_timed(&pcm, &language).await?.segments);
        // v0.40: words the Hindi engine does not recognise as its own may be Whisper's, from before the
        // engine was installed or while it was down.
        match first {
            Ok(s) => Ok(s),
            Err(reason) => match t.transcribe_timed_by_whisper(&pcm, &language).await {
                Some(again) => judge(&source, &again?.segments),
                None => Err(reason),
            },
        }
    };
    let segments = match judged {
        Ok(s) => s,
        Err(reason) => return Ok(TimingOutcome::Skipped(reason)),
    };
    let guard = state.db.lock().unwrap();
    let conn = guard.as_ref().ok_or("no Vault is open")?;
    if apply(conn, id, &content, original_read.as_deref(), &segments)? {
        Ok(TimingOutcome::Timed)
    } else {
        Ok(TimingOutcome::Skipped("the memo changed while Whisper ran".to_string()))
    }
}

// --- Commands ------------------------------------------------------------------------

#[tauri::command]
pub fn memo_timings_preview(state: tauri::State<AppState>) -> Result<TimingsPreview, String> {
    let guard = state.db.lock().unwrap();
    let conn = guard.as_ref().ok_or("vault not initialized")?;
    preview_core(conn)
}

/// What starting a run did.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TimingsQueued {
    pub memos: usize,
}

#[tauri::command]
pub async fn start_memo_timings(app: AppHandle) -> Result<TimingsQueued, String> {
    // Asked for explicitly, so a missing audio slot is said now, not left as a run that
    // fails every job.
    crate::models_host::audio_slot_paths(&app)?;
    let ids = {
        let state = app.state::<AppState>();
        let guard = state.db.lock().unwrap();
        let conn = guard.as_ref().ok_or("vault not initialized")?;
        let ids = eligible_ids(conn)?;
        enqueue(conn, &ids, now_ms())?;
        ids
    };
    if !ids.is_empty() && !app.state::<AppState>().sync_running.load(std::sync::atomic::Ordering::SeqCst) {
        let bg = app.clone();
        tauri::async_runtime::spawn(async move {
            let _ = crate::jobs::drain_embeddings(&bg).await;
        });
    }
    Ok(TimingsQueued { memos: ids.len() })
}

#[tauri::command]
pub fn memo_timings_progress(state: tauri::State<AppState>) -> Result<Option<TimingsProgress>, String> {
    let guard = state.db.lock().unwrap();
    let conn = guard.as_ref().ok_or("vault not initialized")?;
    progress_core(conn)
}

#[tauri::command]
pub fn cancel_memo_timings(state: tauri::State<AppState>) -> Result<TimingsCancelled, String> {
    let guard = state.db.lock().unwrap();
    let conn = guard.as_ref().ok_or("vault not initialized")?;
    cancel_core(conn)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::jobs::wrap_plain_text;
    use crate::test_support::{make_object, TestVault};

    fn seg(start_ms: i64, end_ms: i64, text: &str) -> TranscriptSegment {
        TranscriptSegment { start_ms, end_ms, text: text.to_string() }
    }

    /// A live memo with this transcript and, if `audio`, an audio attachment.
    fn memo(v: &TestVault, words: &str, audio: bool) -> String {
        let id = make_object(&v.conn, "voice_memo", "Voice memo");
        v.conn
            .execute("UPDATE objects SET content = ?1, duration_ms = 20000 WHERE id = ?2", params![wrap_plain_text(words), id])
            .unwrap();
        if audio {
            v.conn
                .execute(
                    "INSERT INTO attachments (id, object_id, file_path, mime_type, created_at) \
                     VALUES (?1, ?2, 'attachments/x.m4a', 'audio/mp4', 1)",
                    params![Uuid::now_v7().to_string(), id],
                )
                .unwrap();
        }
        id
    }

    fn joined(segments: &[TranscriptSegment]) -> String {
        segments.iter().map(|s| s.text.as_str()).collect::<Vec<_>>().join(" ")
    }

    /// The stored words come back grouped into the re-run's segments, spelled as stored,
    /// with the re-run's times; together they are exactly the stored transcript.
    #[test]
    fn v0_31_31_alignment_keeps_the_stored_words_and_takes_the_reruns_times() {
        let stored = "Queue growth test. Water the fern, today!";
        let rerun = [seg(0, 1800, "queue growth test"), seg(1800, 3200, "Water the fern today.")];
        let al = align(stored, &rerun).unwrap();
        assert!((al.similarity - 1.0).abs() < 1e-9);
        assert_eq!(al.segments, vec![seg(0, 1800, "Queue growth test."), seg(1800, 3200, "Water the fern, today!")]);
        assert_eq!(joined(&al.segments), stored);

        // A word the re-run didn't hear stays with the line before it; a word only the
        // re-run heard is dropped. Nothing is reordered.
        let al = align("Water the big fern now", &[seg(0, 1000, "Water the"), seg(1000, 2000, "fern now please")]).unwrap();
        assert_eq!(al.segments, vec![seg(0, 1000, "Water the big"), seg(1000, 2000, "fern now")]);
        assert!(align("", &rerun).unwrap().segments.is_empty());
    }

    /// Pins `MIN_SIMILARITY`: a re-run that differs by one word in 30 keeps its timings;
    /// one that differs by 4 in 30 (87%) doesn't; and ADR-0049's real bad draft
    /// ("I'm going to go." for "Queue growth test. Water the fern.") is refused outright.
    #[test]
    fn v0_31_31_the_threshold_keeps_a_word_fix_and_refuses_a_different_transcript() {
        let words: Vec<String> = (0..30).map(|i| format!("word{i}")).collect();
        let stored = words.join(" ");
        let mut one_off = words.clone();
        one_off[7] = "other".into();
        let mut four_off = words.clone();
        for i in [3, 9, 15, 21] {
            four_off[i] = "other".into();
        }
        let rerun = |w: &[String]| vec![seg(0, 5000, &w[..15].join(" ")), seg(5000, 9000, &w[15..].join(" "))];
        let content = wrap_plain_text(&stored);

        let kept = judge(&content, &rerun(&one_off)).unwrap();
        assert_eq!(joined(&kept), stored, "the stored words, not the re-run's");
        let refused = judge(&content, &rerun(&four_off)).unwrap_err();
        assert!(refused.contains("87%"), "{refused}");

        let draft = wrap_plain_text("I'm going to go.");
        assert!(judge(&draft, &[seg(0, 3000, "Queue growth test. Water the fern.")]).is_err());
        assert!(judge(&content, &[]).is_err(), "no timed segments, nothing to keep");
    }

    /// Which memos a run covers: a transcript, audio here, no timings, not the user's, not
    /// about to be transcribed again; never a note or a trashed memo.
    #[test]
    fn v0_31_31_a_run_covers_only_memos_it_can_time() {
        let v = TestVault::new();
        let yes = memo(&v, "Water the fern.", true);
        let no_audio = memo(&v, "Water the fern.", false);
        let edited = memo(&v, "Water the fern.", true);
        v.conn.execute("UPDATE objects SET transcript_by = 'user' WHERE id = ?1", [&edited]).unwrap();
        let timed = memo(&v, "Water the fern.", true);
        v.conn.execute("UPDATE objects SET transcript_segments = '[]' WHERE id = ?1", [&timed]).unwrap();
        let empty = memo(&v, "", true);
        v.conn.execute("UPDATE objects SET content = NULL WHERE id = ?1", [&empty]).unwrap();
        let queued = memo(&v, "Water the fern.", true);
        crate::jobs::insert_job(&v.conn, &queued, "transcribe").unwrap();
        let trashed = memo(&v, "Water the fern.", true);
        v.conn.execute("UPDATE objects SET deleted_at = 5 WHERE id = ?1", [&trashed]).unwrap();
        make_object(&v.conn, "note", "a note");

        assert_eq!(eligible_ids(&v.conn).unwrap(), vec![yes.clone()]);
        let p = preview_core(&v.conn).unwrap();
        assert_eq!(p.memos, 1);
        assert!((p.audio_seconds - 20.0).abs() < 1e-9);
        assert!(
            (p.estimated_seconds - (config::TIMING_SECONDS_PER_MEMO + 20.0 * config::TIMING_SECONDS_PER_AUDIO_SECOND)).abs()
                < 1e-9
        );
        let _ = no_audio;
    }

    /// The jobs are real rows (migration 0023's CHECK takes the type; `INSERT OR IGNORE`
    /// would swallow a refusal), a run counts timed / skipped / failed apart, and Cancel
    /// deletes only what is waiting.
    #[test]
    fn v0_31_31_a_run_is_its_jobs_and_cancel_keeps_what_is_done() {
        let v = TestVault::new();
        let ids: Vec<String> = (0..4).map(|_| memo(&v, "Water the fern.", true)).collect();
        assert_eq!(enqueue(&v.conn, &ids, 1000).unwrap(), 4);
        let rows: i64 = v
            .conn
            .query_row("SELECT COUNT(*) FROM sync_jobs WHERE job_type = 'segment_memo'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(rows, 4, "the CHECK must accept the job type");
        assert!(run_waiting(&v.conn));

        let job = |id: &str| -> String {
            v.conn
                .query_row(
                    "SELECT id FROM sync_jobs WHERE object_id = ?1 AND job_type = 'segment_memo'",
                    [id],
                    |r| r.get(0),
                )
                .unwrap()
        };
        finish(&v.conn, &job(&ids[0]), &ids[0], Ok(TimingOutcome::Timed));
        finish(&v.conn, &job(&ids[1]), &ids[1], Ok(TimingOutcome::Skipped("heard different words".into())));
        let reason: Option<String> = v
            .conn
            .query_row("SELECT last_error FROM sync_jobs WHERE id = ?1", [job(&ids[1])], |r| r.get(0))
            .unwrap();
        assert_eq!(reason.as_deref(), Some("heard different words"), "a skip says why");
        let p = progress_core(&v.conn).unwrap().unwrap();
        assert_eq!((p.total, p.timed, p.skipped, p.failed, p.active), (4, 1, 1, 0, true));

        // A second start while the run waits joins it.
        let late = memo(&v, "Water the fern.", true);
        enqueue(&v.conn, std::slice::from_ref(&late), 9999).unwrap();
        assert_eq!(progress_core(&v.conn).unwrap().unwrap().total, 5);

        let c = cancel_core(&v.conn).unwrap();
        assert_eq!((c.removed, c.timed), (3, 1));
        assert!(!run_waiting(&v.conn));
        let p = progress_core(&v.conn).unwrap().unwrap();
        assert_eq!((p.timed, p.skipped, p.active), (1, 1, false));
    }

    /// Timings are stored only over the content the job read, never on an edited memo or
    /// one that has timings, and as a phone-visible change: `synced_at` moves, the memo
    /// isn't re-dated.
    #[test]
    fn v0_31_31_timings_are_stored_only_over_the_words_they_were_made_for() {
        let v = TestVault::new();
        let id = memo(&v, "Water the fern.", true);
        let content = wrap_plain_text("Water the fern.");
        let (before_mod, before_sync): (i64, Option<i64>) = v
            .conn
            .query_row("SELECT modified_at, synced_at FROM objects WHERE id = ?1", [&id], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap();
        assert!(!apply(&v.conn, &id, &wrap_plain_text("other words"), None, &[seg(0, 1, "x")]).unwrap());
        assert!(apply(&v.conn, &id, &content, None, &[seg(0, 900, "Water the fern.")]).unwrap());
        let o = crate::commands::objects::fetch_one(&v.conn, &id).unwrap();
        assert_eq!(o.transcript_segments, Some(vec![seg(0, 900, "Water the fern.")]));
        assert_eq!(o.modified_at, before_mod);
        let after_sync: Option<i64> =
            v.conn.query_row("SELECT synced_at FROM objects WHERE id = ?1", [&id], |r| r.get(0)).unwrap();
        assert!(after_sync > before_sync, "the phone pulls the timings");
        assert!(!apply(&v.conn, &id, &content, None, &[seg(0, 5, "again")]).unwrap(), "already timed");

        let edited = memo(&v, "Water the fern.", true);
        v.conn.execute("UPDATE objects SET transcript_by = 'user' WHERE id = ?1", [&edited]).unwrap();
        assert!(!apply(&v.conn, &edited, &content, None, &[seg(0, 1, "x")]).unwrap());
        assert!(prepare(&v.conn, &edited).unwrap().is_err(), "and the job skips it before running Whisper");
        assert!(prepare(&v.conn, &id).unwrap().is_err(), "already timed");
    }

    /// v0.31.33: a job queued after a desktop transcript is no run's. The Settings bar
    /// neither shows it as a run nor counts it in one; Cancel leaves it; a run started
    /// while it waits adopts it, so the run counts every memo its preview counted. A
    /// memo a run wouldn't cover (the user's words, timings already) gets none.
    #[test]
    fn v0_31_33_an_auto_job_is_no_runs_and_cancel_leaves_it() {
        let v = TestVault::new();
        let auto = memo(&v, "Water the fern.", true);
        assert!(enqueue_after_transcript(&v.conn, &auto, 500).unwrap());
        assert!(!enqueue_after_transcript(&v.conn, &auto, 600).unwrap(), "one waits per memo");
        assert!(jobs_waiting(&v.conn), "the drain runs it");
        assert!(!run_waiting(&v.conn), "but it is no run");
        assert_eq!(progress_core(&v.conn).unwrap(), None, "the Settings bar shows nothing");

        let edited = memo(&v, "Water the fern.", true);
        v.conn.execute("UPDATE objects SET transcript_by = 'user' WHERE id = ?1", [&edited]).unwrap();
        assert!(!enqueue_after_transcript(&v.conn, &edited, 500).unwrap(), "not for the user's words");
        let timed = memo(&v, "Water the fern.", true);
        v.conn.execute("UPDATE objects SET transcript_segments = '[]' WHERE id = ?1", [&timed]).unwrap();
        assert!(!enqueue_after_transcript(&v.conn, &timed, 500).unwrap(), "not when it has timings");

        // A run of two memos, while a third memo's auto job waits outside it.
        let a = memo(&v, "Water the fern.", true);
        let b = memo(&v, "Water the fern.", true);
        enqueue(&v.conn, &[a, b], 1000).unwrap();
        let other = memo(&v, "Water the fern.", true);
        enqueue_after_transcript(&v.conn, &other, 2000).unwrap();
        let p = progress_core(&v.conn).unwrap().unwrap();
        assert_eq!((p.started_at, p.total), (1000, 2), "the auto jobs are not counted");

        let c = cancel_core(&v.conn).unwrap();
        assert_eq!(c.removed, 2, "only the run's jobs");
        assert!(jobs_waiting(&v.conn), "the auto jobs still wait");
        assert!(!run_waiting(&v.conn));

        // A run started now adopts both waiting auto jobs.
        let ids = eligible_ids(&v.conn).unwrap();
        assert!(ids.contains(&auto) && ids.contains(&other));
        enqueue(&v.conn, &ids, 3000).unwrap();
        let p = progress_core(&v.conn).unwrap().unwrap();
        assert_eq!((p.started_at, p.total), (3000, ids.len() as i64), "every memo the preview counted");
        let autos: i64 = v
            .conn
            .query_row("SELECT COUNT(*) FROM sync_jobs WHERE job_type = 'segment_memo' AND auto = 1", [], |r| r.get(0))
            .unwrap();
        assert_eq!(autos, 0);
    }

    /// v0.37.1 (ADR-0060, 2026-12-10): a Hindi memo shown in Latin is aligned against its
    /// original (what Whisper writes), and its lines are kept in both scripts: Devanagari in
    /// the original, the Vault's script in `transcript_segments`, matching the shown words.
    #[test]
    fn v0_37_1_a_latin_memo_is_timed_against_its_original() {
        let v = TestVault::new();
        let id = memo(&v, "draft", true);
        crate::jobs::write_desktop_transcript(&v.conn, &id, "मुझे नहीं पता कल मिलते हैं", now_ms()).unwrap();
        let content: String = v.conn.query_row("SELECT content FROM objects WHERE id = ?1", [&id], |r| r.get(0)).unwrap();
        assert_eq!(crate::jobs::flatten_tiptap(&content), "Mujhe nahi pata kal milte hain");
        let original = original_text(&v.conn, &id).unwrap();
        let source = align_source(original.as_deref(), &content);
        assert_eq!(crate::jobs::flatten_tiptap(&source), "मुझे नहीं पता कल मिलते हैं");
        let rerun = vec![seg(0, 900, "मुझे नहीं पता"), seg(900, 2000, "कल मिलते हैं")];
        let segments = judge(&source, &rerun).unwrap();
        assert!(apply(&v.conn, &id, &content, original.as_deref(), &segments).unwrap());
        let o = crate::commands::objects::fetch_one(&v.conn, &id).unwrap();
        let shown: Vec<String> = o.transcript_segments.unwrap().into_iter().map(|s| s.text).collect();
        assert_eq!(shown, vec!["Mujhe nahi pata", "kal milte hain"]);
        let kept: Vec<String> = o.transcript_original.flatten().unwrap().segments.unwrap().into_iter().map(|s| s.text).collect();
        assert_eq!(kept, vec!["मुझे नहीं पता", "कल मिलते हैं"]);
    }

    /// v0.37.1 fix round 1 (S2): switching the Hindi script while Whisper times a memo must not
    /// cost the timings. The job read the memo in Latin; the toggle rewrote its displayed words
    /// to Devanagari; the commit still lands (checked by the original), in the new script.
    #[test]
    fn v0_37_1_a_script_toggle_during_timing_keeps_the_timings() {
        use crate::ai::romanize::{apply_script, HindiScript};
        let v = TestVault::new();
        let id = memo(&v, "draft", true);
        crate::jobs::write_desktop_transcript(&v.conn, &id, "मुझे नहीं पता कल मिलते हैं", now_ms()).unwrap();
        let content = prepare(&v.conn, &id).unwrap().unwrap();
        let original = original_text(&v.conn, &id).unwrap();
        // … Whisper runs; meanwhile the user switches to Devanagari.
        apply_script(&v.conn, HindiScript::Devanagari).unwrap();
        let segments = judge(&align_source(original.as_deref(), &content), &[seg(0, 900, "मुझे नहीं पता"), seg(900, 2000, "कल मिलते हैं")]).unwrap();
        assert!(apply(&v.conn, &id, &content, original.as_deref(), &segments).unwrap(), "the timings land");
        let o = crate::commands::objects::fetch_one(&v.conn, &id).unwrap();
        let shown: Vec<String> = o.transcript_segments.unwrap().into_iter().map(|s| s.text).collect();
        assert_eq!(shown, vec!["मुझे नहीं पता", "कल मिलते हैं"], "in the script of the commit");
        // A memo whose original changed while Whisper ran is still refused.
        let other = memo(&v, "draft", true);
        crate::jobs::write_desktop_transcript(&v.conn, &other, "पिता", now_ms()).unwrap();
        let c2 = prepare(&v.conn, &other).unwrap().unwrap();
        let o2 = original_text(&v.conn, &other).unwrap();
        crate::jobs::write_desktop_transcript(&v.conn, &other, "पीता", now_ms() + 5).unwrap();
        assert!(!apply(&v.conn, &other, &c2, o2.as_deref(), &[seg(0, 900, "पिता")]).unwrap());
    }
}
