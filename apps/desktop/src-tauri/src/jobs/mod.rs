//! Job pipeline (v0.4 embeddings + v0.5 enrichment). Opportunistic drain, slot-
//! grouped so heavy models load once per batch (v0.5 D5): extract_text (no model)
//! → embed_text (embedding slot) → title_summary (generative) → caption (captioning).
//! Background jobs write only AI-owned fields (ai_title/ai_summary/content-derived
//! text, D2); tags and Collection names happen inside Sync only.

use crate::commands::objects::now_ms;
use crate::models_host::{llama_server_path, text_model_path, TextEmbedder};
use crate::sync::config;
use crate::vault::AppState;
use futures_util::StreamExt;
use rusqlite::{params, Connection, OptionalExtension};
use sha2::{Digest, Sha256};
use std::sync::atomic::Ordering;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};
use uuid::Uuid;

pub fn hash_input(s: &str) -> String {
    let mut h = Sha256::new();
    h.update(s.as_bytes());
    format!("{:x}", h.finalize())
}

fn collect_text(v: &serde_json::Value, out: &mut String) {
    if let Some(t) = v.get("text").and_then(|t| t.as_str()) {
        out.push_str(t);
        out.push(' ');
    }
    // v0.31.1: a wikilink is an atom node with no `text`; its words are the `label`
    // attr (`editor/wikilink.ts`). Without this, "links to [[Hypercube]] and" was
    // indexed as "links to   and", so the linked name wasn't searchable from the note.
    if v.get("type").and_then(|t| t.as_str()) == Some("wikilink") {
        if let Some(label) = v.pointer("/attrs/label").and_then(|l| l.as_str()) {
            out.push_str(label);
            out.push(' ');
        }
    }
    if let Some(arr) = v.get("content").and_then(|c| c.as_array()) {
        for c in arr {
            collect_text(c, out);
        }
    }
}

/// Flatten a Tiptap JSON doc to plain text (falls back to the raw string).
pub fn flatten_tiptap(content: &str) -> String {
    match serde_json::from_str::<serde_json::Value>(content) {
        Ok(v) => {
            let mut s = String::new();
            collect_text(&v, &mut s);
            s.trim().to_string()
        }
        Err(_) => content.trim().to_string(),
    }
}

/// Single left-to-right pass replacing `[[tsr:<uuid>|<label>]]` and `![label](url)`/
/// `[label](url)` (covers both the ordinary case and this module's own
/// `![<label>](tsr-att://<uuid>)` embed micro-syntax — same paren shape, same fix)
/// with just the label. Manual scan, not a regex crate (this codebase hand-rolls its
/// markdown parsing throughout `obsidian::parse` rather than take a regex dependency).
fn strip_links_and_wikilinks(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut i = 0usize;
    while i < input.len() {
        if input[i..].starts_with("[[tsr:") {
            if let Some(rel_close) = input[i..].find("]]") {
                let inner = &input[i + 2..i + rel_close]; // "tsr:<id>|<label>"
                if let Some(pipe) = inner.find('|') {
                    out.push_str(&inner[pipe + 1..]);
                    i += rel_close + 2;
                    continue;
                }
            }
        }
        let bang = input[i..].starts_with('!');
        let bracket_start = if bang { i + 1 } else { i };
        if input.as_bytes().get(bracket_start) == Some(&b'[') {
            if let Some(rel_close) = input[bracket_start..].find(']') {
                let close = bracket_start + rel_close;
                if input.as_bytes().get(close + 1) == Some(&b'(') {
                    if let Some(rel_paren_close) = input[close + 1..].find(')') {
                        let paren_close = close + 1 + rel_paren_close;
                        out.push_str(&input[bracket_start + 1..close]);
                        i = paren_close + 1;
                        continue;
                    }
                }
            }
        }
        let ch = input[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

/// Drop paired inline single-backtick spans (`` `code` `` → `code`), keeping the
/// text between the backticks. Fenced ` ``` ` blocks are handled line-by-line in
/// `flatten_markdown` itself, not here.
fn strip_inline_code(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(open) = rest.find('`') {
        out.push_str(&rest[..open]);
        let after_open = &rest[open + 1..];
        match after_open.find('`') {
            Some(close) => {
                out.push_str(&after_open[..close]);
                rest = &after_open[close + 1..];
            }
            None => {
                // Unmatched backtick — no closing mark, keep the rest verbatim.
                out.push('`');
                rest = after_open;
                break;
            }
        }
    }
    out.push_str(rest);
    out
}

fn is_hr_line(trimmed: &str) -> bool {
    if trimmed.len() < 3 {
        return false;
    }
    let first = trimmed.chars().next().unwrap();
    if first != '-' && first != '*' && first != '_' {
        return false;
    }
    trimmed.chars().all(|c| c == first || c == ' ')
}

/// Flatten a raw markdown body to plain text (v0.13 D-plan Step 4). Line/string-based,
/// not a full parser — lossy is fine, this only feeds FTS5 + embeddings (same
/// philosophy as `flatten_tiptap`'s JSON-parse-or-fallback above). Strips common md
/// syntax while keeping human-readable text, plus this module's own `tsr:`/`tsr-att:`
/// micro-syntax written by `obsidian::parse::rewrite_body`.
pub fn flatten_markdown(content: &str) -> String {
    let s = strip_links_and_wikilinks(content);
    let s = strip_inline_code(&s);

    let mut out_lines = Vec::new();
    for line in s.lines() {
        let indent_len = line.len() - line.trim_start().len();
        let trimmed_start = &line[indent_len..];

        // Fenced code delimiter (up to 3 leading spaces, like CommonMark) — drop the
        // marker line itself, keep the code content lines (they pass through below).
        if indent_len <= 3 && trimmed_start.starts_with("```") {
            continue;
        }
        // Horizontal rule: a line of only `-`/`*`/`_` (and spaces), length >= 3.
        if indent_len <= 3 && is_hr_line(trimmed_start.trim_end()) {
            continue;
        }

        let mut l = trimmed_start;
        // Heading markers: up to 3 leading spaces then 1-6 `#` then a space.
        if indent_len <= 3 {
            let hashes = l.chars().take_while(|&c| c == '#').count();
            if (1..=6).contains(&hashes) && l[hashes..].starts_with(' ') {
                l = l[hashes..].trim_start();
                out_lines.push(format!("{}{}", &line[..indent_len], l));
                continue;
            }
        }
        // Blockquote marker.
        if let Some(rest) = l.strip_prefix("> ").or_else(|| l.strip_prefix('>')) {
            out_lines.push(format!("{}{}", &line[..indent_len], rest));
            continue;
        }
        // Bullet list marker: `-`/`*`/`+` + space.
        if let Some(rest) = l
            .strip_prefix("- ")
            .or_else(|| l.strip_prefix("* "))
            .or_else(|| l.strip_prefix("+ "))
        {
            out_lines.push(format!("{}{}", &line[..indent_len], rest));
            continue;
        }
        // Ordered list marker: digits + `.` + space.
        let digits = l.chars().take_while(|c| c.is_ascii_digit()).count();
        if digits > 0 {
            let after_digits = &l[digits..];
            if let Some(rest) = after_digits.strip_prefix(". ") {
                out_lines.push(format!("{}{}", &line[..indent_len], rest));
                continue;
            }
        }
        out_lines.push(line.to_string());
    }
    let mut joined = out_lines.join("\n");

    // Bold/italic/strike marker characters — keep inner text. Order matters: longer
    // markers first so `**bold**` doesn't get eaten by the single-`*` pass.
    for pat in ["***", "___", "**", "__", "~~", "*", "_"] {
        joined = joined.replace(pat, "");
    }

    joined.trim().to_string()
}

/// Build the text-embedding input for an Object (D12 + v0.5: a Note's input now
/// includes its attachments' extracted_text, per ADR-0001 — inline images make the
/// parent Note findable). None ⇒ nothing to embed in the text slot.
pub fn embed_input_for(conn: &Connection, object_id: &str) -> rusqlite::Result<Option<String>> {
    let row: Option<(String, Option<String>, Option<String>, String, Option<String>)> = conn
        .query_row(
            "SELECT type, title, content, content_format, ai_title FROM objects WHERE id = ?1 AND deleted_at IS NULL",
            [object_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
        )
        .optional()?;
    let Some((type_, title, content, content_format, ai_title)) = row else {
        return Ok(None);
    };
    let t = title.as_deref().unwrap_or("").trim().to_string();
    let s = match type_.as_str() {
        "note" | "idea" | "task" | "project" | "code_snippet" | "research_paper" => {
            // Branch on stored format, not type (D-plan Step 4) — correctness, even
            // though only `note` can currently be `markdown` (D-user-3 scope).
            let body = content
                .as_deref()
                .map(|c| {
                    if content_format == "markdown" {
                        flatten_markdown(c)
                    } else {
                        flatten_tiptap(c)
                    }
                })
                .unwrap_or_default();
            let mut stmt = conn.prepare(
                "SELECT extracted_text FROM attachments WHERE object_id = ?1 AND extracted_text IS NOT NULL",
            )?;
            let extra: Vec<String> = stmt
                .query_map([object_id], |r| r.get::<_, String>(0))?
                .filter_map(|r| r.ok())
                .collect();
            format!("{t}\n{body}\n{}", extra.join("\n"))
        }
        // v0.31.1: the name the card shows — the user's title, else the page title the
        // link preview wrote to `ai_title`. With `title` alone, every bookmark nobody
        // renamed was embedded from its bare URL, so three YouTube links and bbc.co.uk
        // sat together in the vector space: Sync boxed "Goal Setting and Discipline"
        // with "Power Rangers", and they were the nearest results for gibberish.
        // (Bookmarks get no `title_summary`, so `ai_title` here is always the page's.)
        //
        // v0.31.3: then what the page said about itself and what the user wrote about it.
        // Both are appended only when present, so a bookmark with neither keeps exactly
        // v0.31.1's input and isn't re-embedded at launch. Without the comment here, a
        // commented dead link was a tag candidate whose shortlist came from its URL alone.
        "bookmark" | "website" => {
            let name = if t.is_empty() { ai_title.as_deref().unwrap_or("").trim() } else { t.as_str() };
            let mut s = format!("{name} {}", content.as_deref().unwrap_or("").trim());
            let ext: Option<(Option<String>, Option<String>)> = conn
                .query_row(
                    "SELECT page_description, comment FROM object_ext_bookmark WHERE object_id = ?1",
                    [object_id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()?;
            if let Some((description, comment)) = ext {
                for extra in [description, comment].into_iter().flatten() {
                    let extra = extra.trim();
                    if !extra.is_empty() {
                        s.push('\n');
                        s.push_str(extra);
                    }
                }
            }
            s
        }
        // v0.19.5: a Voice Memo's `content` is the phone-written **Tiptap JSON**
        // transcript (v0.18), not plain text — embedding it raw fed the model
        // `{"type":"doc","content":[{"type":"paragraph"...` and buried the words in
        // structure. Flatten it like a Note's body. The other three types here do
        // store plain text (captions, PDF extraction), so they stay as they were.
        "voice_memo" => format!(
            "{t}\n{}",
            content.as_deref().map(flatten_tiptap).unwrap_or_default()
        ),
        // v0.5: image captions and PDF extracted text land in `content`, unifying
        // these types into text space (D4/D12).
        "image" | "pdf" => {
            format!("{t}\n{}", content.as_deref().unwrap_or("").trim())
        }
        // v0.39 (ADR-0057): a drawing's `content` is the Excalidraw element array, not
        // words. Until v0.39 it sat in the arm above, so every drawing was embedded, indexed
        // and summarised from coordinates, and a large one overflowed the embedder's batch
        // for good (2026-12-06). Now: the title, the words typed into the drawing, and its
        // picture's reading (the captioning model's words and description), each line only
        // when it has something. The scene JSON never reaches this string.
        "canvas_drawing" => {
            let typed = content.as_deref().map(crate::drawing::drawing_text).unwrap_or_default();
            // Fix rounds 1–2 (reviews P2-2, R5): only the reading of the scene as it is now. A
            // drawing erased, or redrawn as something else, keeps its picture row (an Undo back
            // to that scene brings the reading back) but is not searched by it.
            let reading = crate::commands::drawings::current_reading(conn, object_id, content.as_deref())?
                .map(|(_, r)| crate::drawing::reading_text(&r))
                .unwrap_or_default();
            [t.as_str(), typed.trim(), reading.trim()]
                .into_iter()
                .filter(|s| !s.is_empty())
                .collect::<Vec<_>>()
                .join("\n")
        }
        _ => return Ok(None),
    };
    let s = s.trim().to_string();
    Ok(if s.is_empty() { None } else { Some(s) })
}

pub(crate) fn insert_job(conn: &Connection, object_id: &str, job_type: &str) -> rusqlite::Result<()> {
    // v0.37.2 (review S2): a new `transcribe` job and what it tells the phone commit together.
    if job_type == "transcribe" {
        return crate::db::in_savepoint(conn, || {
            insert_job_row(conn, object_id, job_type)?;
            // The memo is no longer "failed for good", whoever queued it (Transcribe again, the
            // backlog, a phone's push).
            refresh_desktop_transcribe_error(conn, object_id).map(|_| ())
        });
    }
    insert_job_row(conn, object_id, job_type)
}

fn insert_job_row(conn: &Connection, object_id: &str, job_type: &str) -> rusqlite::Result<()> {
    // UNIQUE(object_id, job_type) WHERE pending ⇒ OR IGNORE dedupes storms.
    conn.execute(
        "INSERT OR IGNORE INTO sync_jobs (id, object_id, job_type, status, attempts, created_at) \
         VALUES (?1, ?2, ?3, 'pending', 0, ?4)",
        params![Uuid::now_v7().to_string(), object_id, job_type, now_ms()],
    )?;
    Ok(())
}

/// v0.37.2: the one rule for `objects.desktop_transcribe_error`, shared word for word by
/// migration 0035's backfill (a test holds them equal) and `refresh_desktop_transcribe_error`.
/// `{o}` is the `objects` alias.
///
/// Review round 2 (S1, S8): the reason is served only for a memo the phone left to the desktop
/// (`transcript_by = 'desktop_pending'`), only while **no** `transcribe` job of it is pending
/// (whatever its age: a model install or Retry failed can re-queue an older row), and then it is
/// the reason of the most recently failed job (`last_failed_at`, then id — the order
/// `retry_failed_where` keeps duplicates by). A success ends it however the job rows look:
/// `write_desktop_transcript` makes the memo `'desktop'`, and an edit makes it `'user'`.
/// `failed` is exactly "failed for good": `try_mark` leaves a job `pending` until its attempts are
/// spent, and a wrong-script transcript fails at once (`finish_transcribe_job`). Both subqueries
/// are served by `idx_sync_jobs_transcribe` (migration 0035, review S4).
pub(crate) const DESKTOP_TRANSCRIBE_ERROR_RULE: &str = "CASE WHEN {o}.type = 'voice_memo' \
       AND {o}.transcript_by IS 'desktop_pending' \
       AND NOT EXISTS (SELECT 1 FROM sync_jobs p WHERE p.job_type = 'transcribe' \
                       AND p.object_id = {o}.id AND p.status = 'pending') \
     THEN (SELECT COALESCE(f.last_error, 'the reason was not recorded') FROM sync_jobs f \
           WHERE f.job_type = 'transcribe' AND f.object_id = {o}.id AND f.status = 'failed' \
           ORDER BY f.last_failed_at DESC, f.id DESC LIMIT 1) END";

/// v0.37.2: a phone that left a memo to the desktop (`transcript_by = 'desktop_pending'`)
/// learns when the desktop gives up on it, instead of waiting for ever.
///
/// `objects.desktop_transcribe_error` (migration 0035) is derived, never set by hand:
/// `DESKTOP_TRANSCRIBE_ERROR_RULE` over the memo and its `transcribe` jobs. Called after every
/// change to either: `finish_transcribe_job` (success or failure), `insert_job` (any new
/// transcribe job), `queue_desktop_transcript` (every phone push and audio upload, which can
/// change `transcript_by`), `set_memo_transcript_core` (a desktop edit), and the bulk moves
/// back to `pending` (`retry_failed_where`, `wake_waiting_jobs`, through
/// `refresh_all_transcribe_errors`). Callers that change job rows run it in the same savepoint
/// or transaction (review S2).
///
/// It writes only when the value changes, and then moves `synced_at`, never `modified_at` (the
/// memo's content did not change), to a value strictly above any `serverTime` a pull has handed
/// out (`next_watermark_after`, review B1), so the phone's next pull carries it.
/// Returns whether it wrote.
pub(crate) fn refresh_desktop_transcribe_error(conn: &Connection, object_id: &str) -> rusqlite::Result<bool> {
    refresh_desktop_transcribe_error_at(conn, object_id, now_ms())
}

/// `refresh_desktop_transcribe_error` with the wall clock given, for the same-millisecond test.
pub(crate) fn refresh_desktop_transcribe_error_at(conn: &Connection, object_id: &str, now: i64) -> rusqlite::Result<bool> {
    let row: Option<(Option<String>, Option<String>)> = conn
        .query_row(
            &format!(
                "SELECT {}, o.desktop_transcribe_error FROM objects o WHERE o.id = ?1",
                DESKTOP_TRANSCRIBE_ERROR_RULE.replace("{o}", "o")
            ),
            [object_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    match row {
        Some((wanted, stored)) if wanted != stored => {
            let watermark = crate::commands::objects::next_watermark_after(conn, now)?;
            conn.execute(
                "UPDATE objects SET desktop_transcribe_error = ?1, synced_at = ?2 WHERE id = ?3",
                params![wanted, watermark, object_id],
            )?;
            Ok(true)
        }
        _ => Ok(false),
    }
}

/// v0.37.2 (the user's decision of 2026-12-21, review round 2 Q2): once per launch, after
/// `retry_failed_on_launch`, every live memo the phone left to the desktop that the desktop still
/// gave up on gets a fresh `synced_at` (`next_watermark_after`: strictly above now, one value
/// each; never `modified_at`), so a phone that pulled the reason while on a build that dropped the
/// field (or before this desktop had it) is sent it again after the desktop's next launch. The
/// field is brought in line with the rule first. Churn is bounded to those memos: the launch retry
/// re-queues every ordinary failure, so in practice wrong-script failures waiting on the desktop.
/// Returns how many it re-stamped.
pub fn restamp_failed_waiting_memos(conn: &Connection) -> usize {
    let run = crate::db::in_savepoint(conn, || -> rusqlite::Result<usize> {
        refresh_all_transcribe_errors(conn)?;
        let ids: Vec<String> = conn
            .prepare(
                "SELECT id FROM objects WHERE type = 'voice_memo' AND deleted_at IS NULL \
                 AND transcript_by IS 'desktop_pending' AND desktop_transcribe_error IS NOT NULL ORDER BY id",
            )?
            .query_map([], |r| r.get::<_, String>(0))?
            .collect::<rusqlite::Result<_>>()?;
        for id in &ids {
            let watermark = crate::commands::objects::next_watermark_after(conn, now_ms())?;
            conn.execute("UPDATE objects SET synced_at = ?1 WHERE id = ?2", params![watermark, id])?;
        }
        Ok(ids.len())
    });
    match run {
        Ok(n) => n,
        Err(e) => {
            eprintln!("[tesseract] could not re-send failed transcriptions to the phone at launch: {e}");
            0
        }
    }
}

/// v0.37.2 (review S1): `refresh_desktop_transcribe_error` for every memo whose value a bulk job
/// change can move: every memo the phone left to the desktop, and every memo that has a reason
/// now. Not only the flagged ones: a dedupe in `retry_failed_where` can drop a pending twin and
/// leave a failed row standing, which uncovers a failure on a memo that had none.
pub(crate) fn refresh_all_transcribe_errors(conn: &Connection) -> rusqlite::Result<usize> {
    let ids: Vec<String> = conn
        .prepare(
            "SELECT id FROM objects WHERE type = 'voice_memo' \
             AND (transcript_by IS 'desktop_pending' OR desktop_transcribe_error IS NOT NULL)",
        )?
        .query_map([], |r| r.get::<_, String>(0))?
        .collect::<rusqlite::Result<_>>()?;
    let mut changed = 0;
    for id in ids {
        if refresh_desktop_transcribe_error(conn, &id)? {
            changed += 1;
        }
    }
    Ok(changed)
}

/// Enqueue an `embed_text` job if the object's embed input changed (D9 hash guard).
///
/// v0.9 D1/§5.2: also writes `content_text` — the exact same flattened string this
/// function already computes for the embedding hash, so FTS5 and the vector index
/// can never drift apart. This one write site covers every call site that matters
/// (object save, PDF-extract, captioning — everywhere `enqueue_embed` already runs)
/// without a separate flattener-extraction pass, and doubles as the one-time
/// backfill for pre-v0.9 rows: `enqueue_backlog` already calls this for every
/// Object on every app start.
pub fn enqueue_embed(conn: &Connection, object_id: &str) -> rusqlite::Result<()> {
    let Some(input) = embed_input_for(conn, object_id)? else {
        return clear_drawing_text(conn, object_id);
    };
    conn.execute(
        "UPDATE objects SET content_text = ?1 WHERE id = ?2",
        params![input, object_id],
    )?;
    let embedded_hash: Option<String> = conn
        .query_row(
            "SELECT embedded_hash FROM objects WHERE id = ?1",
            [object_id],
            |r| r.get(0),
        )
        .optional()?
        .flatten();
    if embedded_hash.as_deref() == Some(hash_input(&input).as_str()) {
        return Ok(());
    }
    insert_job(conn, object_id, "embed_text")
}

/// v0.39 fix round 1 (review P2-1): a live drawing with nothing to embed — no title, no
/// typed words, no reading — must not keep what was derived from an earlier input. Before
/// v0.39 that was its scene JSON: `content_text` (searchable coordinates), the vector and the
/// hash it was made from. All three are cleared, so search and Sync stop seeing the drawing
/// until it has words. Fix round 3 (review F6): every live type, not only drawings — a note
/// emptied of its title and body kept its old vector the same way.
fn clear_drawing_text(conn: &Connection, object_id: &str) -> rusqlite::Result<()> {
    let live: bool = conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM objects WHERE id = ?1 AND deleted_at IS NULL)",
        [object_id],
        |r| r.get(0),
    )?;
    if !live {
        return Ok(());
    }
    conn.execute(
        "UPDATE objects SET content_text = NULL, embedded_hash = NULL \
         WHERE id = ?1 AND (content_text IS NOT NULL OR embedded_hash IS NOT NULL)",
        [object_id],
    )?;
    conn.execute("DELETE FROM object_embeddings_text WHERE object_id = ?1", [object_id])?;
    Ok(())
}

/// v0.7.5 (v0.4 D2/D3): enqueue `embed_image` for image-type Objects that haven't
/// been embedded yet. Like `caption`'s enqueue (v0.5), this fires before the
/// attachment row necessarily exists — the drain reads the attachment at execution
/// time, by which point `create_canvas_object`/`import_files_to_vault` have written
/// it. `embedded_hash_image` (not the attachment path) is the "already done" guard,
/// since images aren't edited in place — a re-import is a new Object, not a new hash.
pub fn enqueue_embed_image(conn: &Connection, object_id: &str) -> rusqlite::Result<()> {
    let row: Option<(String, Option<String>)> = conn
        .query_row(
            "SELECT type, embedded_hash_image FROM objects WHERE id = ?1 AND deleted_at IS NULL",
            [object_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    let Some((type_, hash)) = row else {
        return Ok(());
    };
    if type_ != "image" || hash.is_some() {
        return Ok(());
    }
    insert_job(conn, object_id, "embed_image")
}

/// v0.5: enqueue enrichment appropriate to the object's current state. Called on
/// create/update alongside enqueue_embed, and by the backlog scan.
pub fn enqueue_enrichment(conn: &Connection, object_id: &str) -> rusqlite::Result<()> {
    let row: Option<(String, Option<String>, Option<String>, Option<String>, Option<String>)> = conn
        .query_row(
            "SELECT type, content, ai_title, ai_enriched_by, transcript_by FROM objects WHERE id = ?1 AND deleted_at IS NULL",
            [object_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
        )
        .optional()?;
    let Some((type_, content, ai_title, ai_enriched_by, transcript_by)) = row else {
        return Ok(());
    };
    // v0.37 (ADR-0058, 2026-12-08): no title or summary from an incomplete phone transcript.
    // Clearing the mark (complete re-run, "Keep this text", auto-accept, the desktop's own
    // transcript) asks again.
    if type_ == "voice_memo" && transcript_by.as_deref() == Some(PARTIAL_TRANSCRIPT) {
        return Ok(());
    }
    let has_content = content.as_deref().is_some_and(|c| !c.trim().is_empty());

    match type_.as_str() {
        "image" => {
            if !has_content {
                insert_job(conn, object_id, "caption")?; // caption → content → embed (D4)
            }
        }
        "pdf" => {
            if !has_content {
                insert_job(conn, object_id, "extract_text")?; // D12
            }
        }
        // v0.17.2 (ADR-0022): fetch the page's og:title + og:image once. Enqueued
        // unconditionally — the DRAIN phase gates on the `fetchLinkPreviews` setting,
        // so turning the switch on later picks up every bookmark pasted while it was
        // off. Same shape as a model-dependent phase waiting for its model to exist.
        "bookmark" => {
            if ai_title.is_none() {
                insert_job(conn, object_id, "fetch_link_preview")?;
            }
        }
        "note" => {
            // Note attachments lacking extracted_text ⇒ caption job on the note.
            let missing: i64 = conn.query_row(
                "SELECT COUNT(*) FROM attachments WHERE object_id = ?1 AND extracted_text IS NULL \
                 AND (mime_type LIKE 'image/%')",
                [object_id],
                |r| r.get(0),
            )?;
            if missing > 0 {
                insert_job(conn, object_id, "caption")?;
            }
        }
        // v0.39 (ADR-0057): a drawing's picture not read yet ⇒ caption it. Only the
        // picture (`rendered_from`), never the photos dropped into the drawing.
        "canvas_drawing" => {
            queue_unread_picture(conn, object_id)?;
            sync_drawing_summary(conn, object_id)?;
        }
        _ => {}
    }

    // Title/summary for anything with text content and no ai_title yet. Content
    // changes re-run it via update_object's call (cheap dedupe: pending unique).
    // v0.12 D5: also re-run for a still-`mobile_draft` object even though it already
    // has an ai_title — the desktop's larger model must overwrite the on-device draft
    // before Sync's tag pass (suggest_tags_pass) can flip it to `'desktop'`.
    // v0.17.2: a bookmark's `content` is its URL, so the generative pass would be
    // titling the object from a URL string. `fetch_link_preview` is the right source
    // for that name; if the fetch fails the card keeps showing the URL, which is
    // exactly what it did before this phase existed.
    if (ai_title.is_none() || ai_enriched_by.as_deref() == Some("mobile_draft"))
        && (has_content || type_ == "note")
        && type_ != "bookmark"
    {
        insert_job(conn, object_id, "title_summary")?;
    }
    Ok(())
}

/// v0.37 (ADR-0058, 2026-12-08): `objects.transcript_by` of an incomplete Phone-mode
/// transcript. While a memo carries it, no title or summary is made from its words.
pub(crate) const PARTIAL_TRANSCRIPT: &str = "mobile_partial";

/// v0.37: whether an Object already has an AI title (the refresh after a transcript change
/// asks for a new one outright, because `enqueue_enrichment` skips titled memos).
pub(crate) fn has_ai_title(conn: &Connection, object_id: &str) -> rusqlite::Result<bool> {
    Ok(conn
        .query_row("SELECT ai_title IS NOT NULL FROM objects WHERE id = ?1", [object_id], |r| r.get::<_, bool>(0))
        .optional()?
        .unwrap_or(false))
}

/// v0.37: a `title_summary` job claimed for a memo that is (again) Incomplete is finished
/// without a call: its words are not final. Clearing the mark queues a new one.
pub(crate) fn title_held_for_partial(conn: &Connection, object_id: &str) -> rusqlite::Result<bool> {
    Ok(conn
        .query_row(
            "SELECT type = 'voice_memo' AND transcript_by IS 'mobile_partial' FROM objects WHERE id = ?1",
            [object_id],
            |r| r.get::<_, bool>(0),
        )
        .optional()?
        .unwrap_or(false))
}

/// v0.37 (ADR-0058, 2026-12-08): keep incomplete phone transcripts nobody acted on.
///
/// A memo marked `'mobile_partial'` for at least `after_ms` (counted from
/// `transcript_flagged_at`, when this desktop first saw the mark) is accepted as it is: the
/// mark goes, `synced_at` moves so the phone pulls the cleared mark (phone-visible, not a
/// content edit: the words don't change, ADR-0028), and its title and summary are queued.
/// `after_ms = None` ("Never") does nothing. Returns the ids it accepted. Never fails the
/// caller's loop over one row.
pub(crate) fn accept_stale_partials(conn: &Connection, now: i64, after_ms: Option<i64>) -> Result<Vec<String>, String> {
    // v0.37 (review of 2026-12-09, S4): a mark with no clock started — stored by a desktop
    // older than migration 0027 (it kept a newer phone's mark), or a row from before the push
    // stamped it — counts from now, so it is accepted one threshold after the upgrade instead of
    // never. Also under "Never", so a later change of the setting counts from this first sight.
    conn.execute(
        "UPDATE objects SET transcript_flagged_at = ?1 \
         WHERE transcript_by = 'mobile_partial' AND transcript_flagged_at IS NULL AND deleted_at IS NULL",
        [now],
    )
    .map_err(|e| e.to_string())?;
    let Some(after) = after_ms else {
        return Ok(Vec::new());
    };
    let ids: Vec<String> = {
        let mut stmt = conn
            .prepare(
                "SELECT id FROM objects WHERE transcript_by = 'mobile_partial' AND deleted_at IS NULL \
                 AND transcript_flagged_at IS NOT NULL AND transcript_flagged_at <= ?1",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt.query_map([now - after], |r| r.get::<_, String>(0)).map_err(|e| e.to_string())?;
        rows.filter_map(|r| r.ok()).collect()
    };
    let mut accepted = Vec::new();
    for id in ids {
        let watermark = crate::commands::objects::next_watermark(conn)?;
        let n = conn
            .execute(
                "UPDATE objects SET transcript_by = NULL, transcript_flagged_at = NULL, synced_at = ?1 \
                 WHERE id = ?2 AND transcript_by = 'mobile_partial'",
                params![watermark, id],
            )
            .map_err(|e| e.to_string())?;
        if n > 0 {
            let _ = enqueue_enrichment(conn, &id);
            let _ = insert_job(conn, &id, "title_summary");
            accepted.push(id);
        }
    }
    Ok(accepted)
}

/// v0.37 (ADR-0058, 2026-12-08): the desktop's "Transcribe again" on an incomplete memo.
/// Queues the ordinary `transcribe` job on the memo's uploaded recording; the job's
/// `write_desktop_transcript` replaces the cut-short words with `'desktop'` ones, which clears
/// the mark, and the title follows. Works while the phone is offline. A failed earlier job of
/// the same memo is removed first, so the new one is not read as "already failed for good".
/// Errors when the memo has no audio here (nothing to transcribe) or is not a voice memo.
pub(crate) fn queue_retranscribe(conn: &Connection, object_id: &str) -> Result<(), String> {
    let row: Option<(bool, bool)> = conn
        .query_row(
            "SELECT o.type = 'voice_memo' AND o.deleted_at IS NULL, \
                    EXISTS (SELECT 1 FROM attachments a WHERE a.object_id = o.id \
                            AND COALESCE(a.mime_type,'') LIKE 'audio/%') \
             FROM objects o WHERE o.id = ?1",
            [object_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    match row {
        None | Some((false, _)) => Err("only a voice memo can be transcribed again".to_string()),
        Some((true, false)) => Err("this memo's recording has not reached the desktop yet".to_string()),
        // v0.37.2 (review S2): the failed job's removal, its replacement and the phone's
        // cleared reason commit together, so no reason is left without the job it came from.
        Some((true, true)) => crate::db::in_savepoint(conn, || -> rusqlite::Result<()> {
            conn.execute(
                "DELETE FROM sync_jobs WHERE object_id = ?1 AND job_type = 'transcribe' AND status = 'failed'",
                [object_id],
            )?;
            insert_job(conn, object_id, "transcribe")
        })
        .map_err(|e| e.to_string()),
    }
}

/// v0.39: queue `caption` when a drawing's picture has no reading yet. Only the picture
/// (`rendered_from`), never the photos dropped into the drawing.
///
/// Fix round 3 (review F16): not when this very picture's caption already failed for good
/// (`attempt_rev` is its id). A plain scene save calls this; re-arming the failed read on every
/// save hid the failure and retried behind the user's back. A new picture has a new id, and
/// "Retry failed" re-arms the failed job itself.
pub(crate) fn queue_unread_picture(conn: &Connection, object_id: &str) -> rusqlite::Result<()> {
    let unread: bool = conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM attachments a JOIN objects o ON o.id = a.object_id \
         WHERE a.object_id = ?1 AND o.type = 'canvas_drawing' \
         AND a.rendered_from IS NOT NULL AND a.extracted_text IS NULL \
         AND NOT EXISTS (SELECT 1 FROM sync_jobs j WHERE j.object_id = a.object_id \
                         AND j.job_type = 'caption' AND j.status = 'failed' AND j.attempt_rev = a.id))",
        [object_id],
        |r| r.get(0),
    )?;
    if unread {
        insert_job(conn, object_id, "caption")?;
    }
    Ok(())
}

/// Fix rounds 2–4 (reviews R5, F7): keep a drawing's AI title and summary in step with
/// what it says now.
///
/// `objects.ai_source` records what the AI title and summary were made from:
/// `reading:<fingerprint>` (a picture's reading, with the typed words), `words` (typed words,
/// no reading) or NULL (the title alone, or nothing). The machine-made title and summary are
/// cleared (never the user's `title`; `synced_at` moves, because the phone shows them) when
/// - the reading they came from no longer belongs to the drawing as it is now (everything
///   erased, or a different scene),
/// - they came from typed words and the drawing now has neither typed words nor a reading —
///   even if a user title remains (review F7: "Sketch" with its "House" label erased), or
/// - the drawing has nothing to summarise at all.
///
/// A new summary is then queued if there is anything to summarise. When a reading of the
/// current scene exists and the summary wasn't made from it (an Undo back to a read scene, or
/// a summary that ran before the reading), a summary is queued. Never for
/// `ai_enriched_by = 'user'` (reserved). A summary of typed words that were edited but not
/// emptied is kept, like a note's.
fn sync_drawing_summary(conn: &Connection, object_id: &str) -> rusqlite::Result<()> {
    let row: Option<(Option<String>, Option<String>, Option<String>, Option<String>, Option<String>)> = conn
        .query_row(
            "SELECT content, ai_title, ai_summary, ai_source, ai_enriched_by FROM objects \
             WHERE id = ?1 AND type = 'canvas_drawing' AND deleted_at IS NULL",
            [object_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
        )
        .optional()?;
    let Some((content, ai_title, ai_summary, source, enriched_by)) = row else { return Ok(()) };
    if enriched_by.as_deref() == Some("user") {
        return Ok(());
    }
    let current = crate::commands::drawings::current_reading(conn, object_id, content.as_deref())?.map(|(fp, _)| fp);
    let typed = content.as_deref().is_some_and(|c| !crate::drawing::drawing_text(c).trim().is_empty());
    let has_input = embed_input_for(conn, object_id)?.is_some();
    let source_retired = match source.as_deref() {
        Some(s) if s.starts_with(SOURCE_READING) => current.as_deref() != Some(&s[SOURCE_READING.len()..]),
        Some(SOURCE_WORDS) => !typed && current.is_none(),
        _ => false,
    };
    let has_machine_fields = ai_title.is_some() || ai_summary.is_some();
    if source_retired || (!has_input && has_machine_fields) {
        if has_machine_fields {
            let watermark = crate::commands::objects::next_watermark(conn)
                .map_err(|e| rusqlite::Error::ToSqlConversionFailure(e.into()))?;
            conn.execute(
                "UPDATE objects SET ai_title = NULL, ai_summary = NULL, ai_source = NULL, synced_at = ?2 \
                 WHERE id = ?1",
                params![object_id, watermark],
            )?;
        } else {
            conn.execute("UPDATE objects SET ai_source = NULL WHERE id = ?1", [object_id])?;
        }
        if has_input {
            insert_job(conn, object_id, "title_summary")?;
        }
        return Ok(());
    }
    if let Some(fp) = current {
        if source.as_deref() != Some(format!("{SOURCE_READING}{fp}").as_str()) {
            insert_job(conn, object_id, "title_summary")?;
        }
    }
    Ok(())
}

/// `objects.ai_source` values (v0.39 fix round 4).
const SOURCE_READING: &str = "reading:";
const SOURCE_WORDS: &str = "words";

/// What a drawing's summary is being made from now, as `objects.ai_source` records it.
fn drawing_summary_source(conn: &Connection, obj_id: &str) -> rusqlite::Result<Option<String>> {
    let content: Option<String> = conn.query_row("SELECT content FROM objects WHERE id = ?1", [obj_id], |r| r.get(0))?;
    if let Some((fp, _)) = crate::commands::drawings::current_reading(conn, obj_id, content.as_deref())? {
        return Ok(Some(format!("{SOURCE_READING}{fp}")));
    }
    let typed = content.as_deref().is_some_and(|c| !crate::drawing::drawing_text(c).trim().is_empty());
    Ok(typed.then(|| SOURCE_WORDS.to_string()))
}

// ── A job's attempts and the revision they were spent on (v0.39 fix round 3) ─────────────
//
// A claimed job stays `pending` until it is finished. While the model runs, the Object can
// change: a note is edited, a drawing gets a new picture. The newer work's own enqueue is then
// swallowed by the claim (the pending dedup index), so the claim *is* the newer work. Three
// rules keep that honest for `embed_text`, `title_summary` and `caption`:
//
// 1. `begin_attempt`, at claim: the attempts on the row count only if they were spent on the
//    revision being claimed now (`sync_jobs.attempt_rev`); otherwise the budget starts again
//    (reviews F6, F11: a replacement between attempts no longer inherits the old one's).
// 2. `settle`, at finish: an attempt whose revision changed while it ran is neither charged
//    nor finished — the row is left exactly as it is, still pending, so there is no second
//    write that could fail or be cut off (reviews F10, R7). The next claim resets its budget.
// 3. Every other finish goes through `try_mark`, the fallible form of `mark` (sole-finisher
//    rule, src-tauri CLAUDE.md), so a write that can't be made leaves the claim pending and
//    says so instead of reporting success.
//
// Drains claim summaries and captions with a cursor (`claim_after`): each job is tried at
// most once per drain, a superseded one included, so the drain always reaches its later
// phases (reviews R10, F13, F19).

/// The revision of the work a job of `job_type` would do for `obj_id` now: the hash of an
/// `embed_text` or `title_summary` input, a drawing's current picture id for `caption` (the
/// same for every other type's caption). `None`: nothing to do.
pub(crate) fn job_revision(conn: &Connection, job_type: &str, obj_id: &str) -> rusqlite::Result<Option<String>> {
    match job_type {
        "embed_text" => Ok(embed_input_for(conn, obj_id)?.map(|i| hash_input(&i))),
        "title_summary" => Ok(summary_input(conn, obj_id)?.map(|i| hash_input(&i))),
        "caption" => {
            let drawing: bool = conn
                .query_row("SELECT type = 'canvas_drawing' FROM objects WHERE id = ?1", [obj_id], |r| r.get(0))
                .optional()?
                .unwrap_or(false);
            if drawing {
                Ok(crate::commands::drawings::picture_of(conn, obj_id)?.map(|p| p.0))
            } else {
                Ok(Some(String::new()))
            }
        }
        _ => Ok(None),
    }
}

/// Start an attempt at `rev`: keep the attempt count only if it was spent on `rev`.
fn begin_attempt(conn: &Connection, job_id: &str, rev: Option<&str>) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE sync_jobs SET attempts = CASE WHEN attempt_rev IS ?2 THEN attempts ELSE 0 END, attempt_rev = ?2 \
         WHERE id = ?1",
        params![job_id, rev],
    )?;
    Ok(())
}

/// How an attempt ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Settled {
    /// Marked with its outcome.
    Marked,
    /// The work changed while the attempt ran: left pending, uncharged.
    Superseded,
}

/// Finish an attempt made at revision `attempted`. `Err`: the revision couldn't be read or
/// the job couldn't be marked; the row is then unchanged (still pending).
pub(crate) fn settle(
    conn: &Connection,
    job_id: &str,
    job_type: &str,
    obj_id: &str,
    attempted: Option<&str>,
    outcome: Result<(), String>,
) -> rusqlite::Result<Settled> {
    if job_revision(conn, job_type, obj_id)?.as_deref() != attempted {
        return Ok(Settled::Superseded);
    }
    try_mark(conn, job_id, outcome)?;
    Ok(Settled::Marked)
}

/// `settle` for a drain: a failure to settle is recorded as the job's failure if it can be
/// (a revision that can't be read is this job's problem, review F14), and logged if not —
/// either way the drain goes on.
fn settle_or_fail(
    conn: &Connection,
    job_id: &str,
    job_type: &str,
    obj_id: &str,
    attempted: Option<&str>,
    outcome: Result<(), String>,
) -> Option<Settled> {
    match settle(conn, job_id, job_type, obj_id, attempted, outcome) {
        Ok(settled) => Some(settled),
        Err(e) => {
            if let Err(e2) = try_mark(conn, job_id, Err(format!("finishing the job failed: {e}"))) {
                eprintln!("[tesseract] could not finish job {job_id}: {e}; nor record it: {e2}");
            }
            None
        }
    }
}

/// Pending jobs of `job_type` with an id after `cursor`, in id order, at most `limit`: one
/// page of a drain's claims. Job ids are UUIDv7, so new work sorts after the cursor and is
/// reached in the same drain, while a job already tried in it is not tried again.
fn claim_after(conn: &Connection, job_type: &str, cursor: &str, limit: usize) -> rusqlite::Result<Vec<(String, String)>> {
    let mut stmt = conn.prepare(
        "SELECT j.id, j.object_id FROM sync_jobs j JOIN objects o ON o.id = j.object_id \
         WHERE j.job_type = ?1 AND j.status = 'pending' AND o.deleted_at IS NULL \
         AND j.attempts < ?2 AND j.id > ?3 ORDER BY j.id LIMIT ?4",
    )?;
    let rows = stmt.query_map(params![job_type, config::MAX_ATTEMPTS, cursor, limit as i64], |r| {
        Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
    })?;
    rows.collect()
}

/// What `title_summary` sends the model for an Object: its embedding input, clipped.
fn summary_input(conn: &Connection, obj_id: &str) -> rusqlite::Result<Option<String>> {
    // Both dispatch and the final revision check must reject an incomplete transcript.
    if title_held_for_partial(conn, obj_id)? {
        return Ok(None);
    }
    Ok(embed_input_for(conn, obj_id)?.map(|input| input.chars().take(12_000).collect()))
}

/// Apply one `title_summary` answer and finish its job. Never `?` out of the drain: a failed
/// write is this job's failure.
///
/// The answer is applied only if the input it was made from is still the input now (fix
/// rounds 1–3, reviews P2-4, R7, F10): otherwise it is dropped and the claim left pending for
/// the newer input. The title, the summary, a drawing's `ai_source` (review R5) and the
/// job's end commit in one transaction, so none of them can land without the others.
fn apply_summary_answer(conn: &Connection, job_id: &str, obj_id: &str, sent: &str, title: &str, summary: &str) {
    if let Err(e) = try_apply_summary(conn, job_id, obj_id, sent, title, summary) {
        mark(conn, job_id, Err(e));
    }
}

/// `apply_summary_answer`'s work; settles the job itself on every `Ok` path.
fn try_apply_summary(conn: &Connection, job_id: &str, obj_id: &str, sent: &str, title: &str, summary: &str) -> Result<(), String> {
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    let rev = hash_input(sent);
    if job_revision(&tx, "title_summary", obj_id).map_err(|e| e.to_string())?.as_deref() != Some(rev.as_str()) {
        return Ok(()); // superseded: nothing written, the claim stays pending
    }
    apply_title_summary(&tx, obj_id, title, summary)?;
    if is_drawing(&tx, obj_id)? {
        let source = drawing_summary_source(&tx, obj_id).map_err(|e| e.to_string())?;
        tx.execute("UPDATE objects SET ai_source = ?2 WHERE id = ?1", params![obj_id, source])
            .map_err(|e| e.to_string())?;
    }
    try_mark(&tx, job_id, Ok(())).map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())
}

fn is_drawing(conn: &Connection, obj_id: &str) -> Result<bool, String> {
    conn.query_row("SELECT type = 'canvas_drawing' FROM objects WHERE id = ?1", [obj_id], |r| r.get::<_, bool>(0))
        .optional()
        .map(|t| t.unwrap_or(false))
        .map_err(|e| e.to_string())
}

/// A failed `title_summary` call: charged only if its input is still the input now.
fn fail_summary(conn: &Connection, job_id: &str, obj_id: &str, sent: &str, error: String) {
    let rev = hash_input(sent);
    settle_or_fail(conn, job_id, "title_summary", obj_id, Some(&rev), Err(error));
}

/// How many pending jobs one claim looks at, under one hold of the database lock (fix round
/// 4, review G9): a long run of jobs with nothing to do is worked through a page at a time,
/// with the lock released between pages, never in one hold.
const CLAIM_PAGE: usize = 8;

/// The next `title_summary` batch after `cursor`: up to four claimed jobs with their inputs,
/// from **one** page of at most `CLAIM_PAGE` jobs, and whether more may follow the cursor.
/// A job with nothing to summarise is finished here, and one whose input can't be read is
/// failed here with that error (review F14); either way the claim goes on to the next job
/// rather than ending the phase (review F19): an empty batch with `more` means "claim again",
/// not "the phase is done". The cursor advances past every job looked at.
fn claim_summary_batch(conn: &Connection, cursor: &mut String) -> Result<(Vec<(String, String, String)>, bool), String> {
    let mut out = Vec::new();
    let page = claim_after(conn, "title_summary", cursor, CLAIM_PAGE).map_err(|e| e.to_string())?;
    let full = page.len() == CLAIM_PAGE;
    for (job_id, obj_id) in page {
        cursor.clone_from(&job_id);
        // v0.40: the title of a memo the model has yet to go over is made from the finished words. The job stays
        // pending; the same model writes both, so this never waits for one that is missing.
        if crate::memo_cleanup::waits(conn, &obj_id)? {
            continue;
        }
        match summary_input(conn, &obj_id) {
            Err(e) => mark(conn, &job_id, Err(format!("reading the Object to summarise failed: {e}"))),
            Ok(None) => mark(conn, &job_id, Ok(())),
            Ok(Some(input)) => match begin_attempt(conn, &job_id, Some(&hash_input(&input))) {
                Err(e) => mark(conn, &job_id, Err(format!("starting the job failed: {e}"))),
                Ok(()) => out.push((job_id, obj_id, input)),
            },
        }
        if out.len() == 4 {
            return Ok((out, true));
        }
    }
    Ok((out, full))
}

/// The memos the next title batch would take, for `memo_cleanup`'s tests.
#[cfg(test)]
pub(crate) fn next_titles(conn: &Connection) -> Vec<String> {
    claim_summary_batch(conn, &mut String::new()).unwrap().0.into_iter().map(|(_, id, _)| id).collect()
}

/// The next `embed_text` batch after `cursor` (fix round 4, review G7): one page of at most
/// `limit` pending jobs, each bound to its input's revision, and whether more may follow.
/// Paging by id, not by "the first pending jobs", reaches the jobs behind ones already tried
/// in this drain (superseded attempts stay pending and would otherwise fill every page).
fn claim_embed_batch(conn: &Connection, cursor: &mut String, limit: usize) -> Result<(Vec<(String, String, String)>, bool), String> {
    let page = claim_after(conn, "embed_text", cursor, limit).map_err(|e| e.to_string())?;
    let full = page.len() == limit;
    let mut out = Vec::new();
    for (job_id, obj_id) in page {
        cursor.clone_from(&job_id);
        // v0.39 fix round 3 (review F14): one Object that can't be read fails its own job;
        // the batch and the drain go on.
        match embed_input_for(conn, &obj_id) {
            Err(e) => mark(conn, &job_id, Err(format!("reading the Object to embed failed: {e}"))),
            Ok(None) => mark(conn, &job_id, Ok(())),
            Ok(Some(input)) => match begin_attempt(conn, &job_id, Some(&hash_input(&input))) {
                Err(e) => mark(conn, &job_id, Err(format!("starting the job failed: {e}"))),
                Ok(()) => out.push((job_id, obj_id, input)),
            },
        }
    }
    Ok((out, full))
}

/// The next `caption` batch after `cursor`: up to four claimed `(job id, object id)` pairs.
/// Nothing is bound here (fix round 4, reviews F11/G6): a drawing's picture can change while
/// earlier slots of the batch are read, so each job's revision and budget are bound when it
/// is dispatched, by `bind_caption_attempt`. A claim reads no Object, so a page of claims
/// can't be all errors (review G8).
fn claim_caption_batch(conn: &Connection, cursor: &mut String) -> Result<Vec<(String, String)>, String> {
    let batch = claim_after(conn, "caption", cursor, 4).map_err(|e| e.to_string())?;
    if let Some((last, _)) = batch.last() {
        cursor.clone_from(last);
    }
    Ok(batch)
}

/// Bind a claimed `caption` job to the work as it stands at dispatch (fix round 4, reviews
/// F11/G6): its revision (a drawing's current picture) and the budget spent on that revision.
/// This runs in its own hold of the lock; `caption_one` releases it before reading the target
/// (`caption_target`), so the picture can change in between. That is safe because
/// `caption_target` checks the bound revision against the current one, and `settle` leaves a
/// mismatched job pending and uncharged for the next drain. `Ok(None)`: the job is no longer pending
/// (finished, retried or removed since the claim), so it isn't run. `Err`: the attempt
/// couldn't start; the caller marks the job with it.
fn bind_caption_attempt(conn: &Connection, job_id: &str, obj_id: &str) -> Result<Option<Option<String>>, String> {
    let pending: bool = conn
        .query_row("SELECT status = 'pending' FROM sync_jobs WHERE id = ?1", [job_id], |r| r.get(0))
        .optional()
        .map_err(|e| format!("starting the job failed: {e}"))?
        .unwrap_or(false);
    if !pending {
        return Ok(None);
    }
    let rev = job_revision(conn, "caption", obj_id).map_err(|e| format!("starting the job failed: {e}"))?;
    begin_attempt(conn, job_id, rev.as_deref()).map_err(|e| format!("starting the job failed: {e}"))?;
    Ok(Some(rev))
}

/// What `caption_one` did with a claimed job.
enum CaptionRun {
    /// Not run: no longer pending at dispatch.
    Skipped,
    /// The attempt couldn't start; the job was marked with the reason.
    Failed,
    /// Run at the revision bound at dispatch; settle it with this outcome.
    Ran(Result<(), String>),
}

/// Write a generated title and summary.
///
/// v0.31.1: a **voice memo** the phone hasn't drafted yet (`ai_enriched_by` NULL) is
/// marked `'desktop'` and its `synced_at` bumped. The phone pushes a transcript before it
/// drafts, so the desktop often titles a memo first — and with the mark left NULL, the
/// phone's later draft replaced the desktop's title (the upsert and the phone's
/// `DRAFT_SUPERSEDED` both yield only to `'desktop'`), and without the bump the phone
/// never pulled the desktop's title at all. Seen 2026-09-29: "Basil watering reminder"
/// overwritten by the phone's draft. A `mobile_draft` row keeps its mark: Sync's tag pass
/// flips it once the draft tags are replaced, and flipping here would make that pass
/// merge them instead.
///
/// v0.31.17: every type's `synced_at` is bumped, not only a memo's. A photo's title comes
/// from its caption through here, and a phone note's reply bubble shows this title; with
/// only memos bumped, neither reached the phone until filing or tagging happened to touch
/// the row (2026-10-02 phone run: 3 of 20 phone photos and 6 of 32 notes never got one).
fn apply_title_summary(conn: &Connection, obj_id: &str, title: &str, summary: &str) -> Result<(), String> {
    conn.execute(
        "UPDATE objects SET ai_title = ?1, ai_summary = ?2, synced_at = ?4, \
           ai_enriched_by = CASE WHEN type = 'voice_memo' AND ai_enriched_by IS NULL \
                                 THEN 'desktop' ELSE ai_enriched_by END \
         WHERE id = ?3",
        params![title, summary, obj_id, crate::commands::objects::next_watermark(conn)?],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// Wrap plain text as the minimal Tiptap document `content` holds.
///
/// **Byte-for-byte the shape `apps/mobile/src/lib/tiptap.ts`'s `wrapPlainText`
/// produces**, because a transcript must not be distinguishable by its JSON from
/// one the phone wrote — every reader of `content` (the editor, `flattenTiptap`,
/// the embed input, FTS) would otherwise have two shapes to handle.
pub(crate) fn wrap_plain_text(text: &str) -> String {
    let trimmed = text.trim();
    let content = if trimmed.is_empty() {
        serde_json::json!([])
    } else {
        serde_json::json!([{ "type": "text", "text": trimmed }])
    };
    serde_json::json!({
        "type": "doc",
        "content": [{ "type": "paragraph", "content": content }]
    })
    .to_string()
}

/// v0.31.31: a Tiptap document with one paragraph per entry, for a transcript the user
/// edited. Built the same way as `wrap_plain_text` (same `json!` shape, so the same key
/// order), and **one entry gives exactly `wrap_plain_text`'s document** (a test pins
/// it): an edited one-paragraph transcript is indistinguishable by its JSON from one a
/// machine wrote. Entries are trimmed and empty ones dropped; none at all gives the
/// empty paragraph `wrap_plain_text("")` gives.
pub(crate) fn wrap_paragraphs(paragraphs: &[&str]) -> String {
    let blocks: Vec<serde_json::Value> = paragraphs
        .iter()
        .map(|p| p.trim())
        .filter(|p| !p.is_empty())
        .map(|p| serde_json::json!({ "type": "paragraph", "content": [{ "type": "text", "text": p }] }))
        .collect();
    if blocks.is_empty() {
        return wrap_plain_text("");
    }
    serde_json::json!({ "type": "doc", "content": blocks }).to_string()
}

/// v0.31.31: the text of each top-level block of a Tiptap document, the way the memo
/// screen shows them (`contentBlocks` on the desktop: one paragraph per block, empty
/// ones dropped). Text nodes inside a block are joined with nothing between them,
/// because marks split one run of words into several nodes. Not `flatten_tiptap`,
/// which puts a space after every node and joins the blocks. Content that isn't JSON
/// is one block, as `flatten_tiptap` treats it.
pub(crate) fn doc_paragraphs(content: &str) -> Vec<String> {
    fn text_of(v: &serde_json::Value, out: &mut String) {
        if let Some(t) = v.get("text").and_then(|t| t.as_str()) {
            out.push_str(t);
        }
        if let Some(arr) = v.get("content").and_then(|c| c.as_array()) {
            for c in arr {
                text_of(c, out);
            }
        }
    }
    let Ok(v) = serde_json::from_str::<serde_json::Value>(content) else {
        let t = content.trim();
        return if t.is_empty() { Vec::new() } else { vec![t.to_string()] };
    };
    v.get("content")
        .and_then(|c| c.as_array())
        .map(|blocks| {
            blocks
                .iter()
                .map(|b| {
                    let mut s = String::new();
                    text_of(b, &mut s);
                    s.trim().to_string()
                })
                .filter(|s| !s.is_empty())
                .collect()
        })
        .unwrap_or_default()
}

/// v0.37.1: a memo whose `transcribe` job failed because the transcript stayed in the wrong
/// script (`ai::scripts::wrong_script_message`). Nothing automatic transcribes it again — not the
/// launch retry, not the backlog — only "Transcribe again" (`queue_retranscribe`), because the
/// same model on the same audio writes the same text and the retry would hide the message while
/// it ran. `?1` is `ai::scripts::WRONG_SCRIPT_PREFIX`; `{alias}` the `objects` row's alias.
fn wrong_script_failed_sql(alias: &str) -> String {
    format!(
        "EXISTS (SELECT 1 FROM sync_jobs w WHERE w.object_id = {alias}.id AND w.job_type = 'transcribe' \
         AND w.status = 'failed' AND substr(COALESCE(w.last_error, ''), 1, length(?1)) = ?1)"
    )
}

/// v0.28 (ADR-0043): enqueue `transcribe` for voice memos the phone cannot do.
///
/// The desktop cannot see `wav_path` or `pending_pipeline` — both are mobile-local
/// and deliberately never pushed — so its whole view of an un-transcribed memo is
/// "has audio, has no content". That is **also** true of a memo recorded ninety
/// seconds ago that a phone is transcribing right now, and enqueuing that one means
/// two devices decoding the same audio and racing to write `content` under LWW.
///
/// `TRANSCRIBE_ABANDONED_AFTER_MS` is the guard, and it is a heuristic on purpose:
/// see the constant for why six hours and why v0.29 replaces it with ADR-0043's
/// explicit one-owner state.
///
/// v0.37.1: never a memo whose transcription stayed in the wrong script (`wrong_script_failed_sql`).
pub fn enqueue_transcriptions(conn: &Connection, now: i64) -> rusqlite::Result<usize> {
    let cutoff = now - config::TRANSCRIBE_ABANDONED_AFTER_MS;
    let ids: Vec<String> = {
        let mut stmt = conn.prepare(&format!(
            "SELECT o.id FROM objects o \
             WHERE o.type = 'voice_memo' AND o.deleted_at IS NULL \
             AND (o.content IS NULL OR TRIM(o.content) = '') \
             AND o.modified_at < ?2 \
             AND EXISTS (SELECT 1 FROM attachments a WHERE a.object_id = o.id \
                         AND COALESCE(a.mime_type,'') LIKE 'audio/%') \
             AND NOT {}",
            wrong_script_failed_sql("o")
        ))?;
        let rows = stmt.query_map(params![crate::ai::scripts::WRONG_SCRIPT_PREFIX, cutoff], |r| r.get::<_, String>(0))?;
        rows.filter_map(|r| r.ok()).collect()
    };
    let n = ids.len();
    for id in ids {
        insert_job(conn, &id, "transcribe")?;
    }
    Ok(n)
}

/// v0.31.10 (ADR-0049): the desktop finalises a phone draft transcript.
///
/// For a live voice memo whose transcript is the phone's short-window draft
/// (`transcript_by = 'mobile_draft'`), enqueue `transcribe` **once its audio is on the
/// desktop**, and return `true`: the caller must not enqueue title, tags or embedding,
/// because the final text is still to come (`finish_transcribe_job` enqueues them).
/// Called by the push (`upsert_object_core`, for a re-push after the audio arrived)
/// and by the audio upload (`put_with_id_core`, the usual order).
///
/// A draft whose `transcribe` job already failed for good is not held: the desktop
/// can't transcribe it, so it is enriched from the draft, and no new job piles up
/// beside the failed one on every re-push. "Retry failed" brings that job back.
/// `insert_job`'s partial unique index keeps a second enqueue from duplicating a
/// pending job.
///
/// v0.31.11 (ADR-0050): the same for `transcript_by = 'desktop_pending'`, a memo the
/// phone captured in `desktop` mode and did not transcribe. It has no transcript to
/// enrich from, so holding costs nothing; `write_desktop_transcript` makes it
/// `'desktop'`, and a failed job leaves it `'desktop_pending'` with the reason on the
/// job. The mark on the memo decides, never the current `transcriptionMode`: a memo
/// captured before a mode change keeps the treatment it was captured with.
pub(crate) fn queue_desktop_transcript(conn: &Connection, object_id: &str) -> rusqlite::Result<bool> {
    // v0.37.2 (review S1): every push and audio upload passes here, and a push can change the
    // memo's `transcript_by`, which the phone's reason depends on.
    refresh_desktop_transcribe_error(conn, object_id)?;
    let row: Option<(bool, bool)> = conn
        .query_row(
            // COALESCE, not a bare `IN`: `NULL IN (…)` is NULL, which is not a bool.
            "SELECT \
               o.type = 'voice_memo' AND o.deleted_at IS NULL \
                 AND COALESCE(o.transcript_by, '') IN ('mobile_draft', 'desktop_pending') \
                 AND NOT EXISTS (SELECT 1 FROM sync_jobs j WHERE j.object_id = o.id \
                                 AND j.job_type = 'transcribe' AND j.status = 'failed'), \
               EXISTS (SELECT 1 FROM attachments a WHERE a.object_id = o.id \
                       AND COALESCE(a.mime_type,'') LIKE 'audio/%') \
             FROM objects o WHERE o.id = ?1",
            [object_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    let Some((draft, has_audio)) = row else {
        return Ok(false);
    };
    if !draft {
        return Ok(false);
    }
    if has_audio {
        insert_job(conn, object_id, "transcribe")?;
    }
    Ok(true)
}

/// v0.31.10 (ADR-0049): write the desktop's transcript of a memo, the DB half of
/// `transcribe_one` (which needs whisper-server and so has no unit test).
///
/// - A `'user'` transcript is never written (reserved for an edited one): `Ok`, no
///   change, because there is nothing left for the job to do.
/// - Otherwise `transcript_by` becomes `'desktop'`, whether or not the words changed,
///   so the phone drops its "Draft" label.
/// - Words changed (or there was no transcript: ADR-0043's trigger-1 memos) ⇒ a content
///   edit, so `modified_at` moves. `MAX(now, modified_at + 1)` rather than `now`: the
///   phone's pushed `modified_at` is on the phone's clock, and the desktop's transcript
///   must be newer than it for the phone's own last-write-wins to take it.
/// - Same words ⇒ not a content edit, but phone-visible, so `synced_at` moves via
///   `next_watermark` and `modified_at` stays (the memo is not re-dated). "Same" is
///   compared on the flattened text, so a JSON shape difference is not a change.
///
/// v0.31.31 (ADR-0054): a memo's timings travel with its words. v0.31.33 (amended
/// 2026-10-12): the desktop's transcript comes without timings (its request has
/// timestamps off), so changed words clear `transcript_segments` (the old ones timed
/// other words) and `finish_transcribe_job` queues the `segment_memo` job that times the
/// new ones. Same words keep the stored segments, which still time them.
#[cfg(test)]
pub(crate) fn write_desktop_transcript(conn: &Connection, obj_id: &str, text: &str, now: i64) -> Result<(), String> {
    write_cleaned_transcript(conn, obj_id, text, None, crate::ai::cleanup::CleanupLevel::Fast, false, now)
}

/// v0.40: [`write_desktop_transcript`] with the recognizer's timed `lines`, when it gave them, and a
/// memo's clean version at `level` kept beside the words (`ai::cleanup`), when `tidy` says that this engine's words
/// in this language get one. Devanagari always has an original; Latin letters only with a clean version.
pub(crate) fn write_cleaned_transcript(
    conn: &Connection,
    obj_id: &str,
    text: &str,
    lines: Option<&[crate::models::TranscriptSegment]>,
    level: crate::ai::cleanup::CleanupLevel,
    tidy: bool,
    now: i64,
) -> Result<(), String> {
    // v0.37.2 (review round 2, should-fix 1): the desktop's words and the phone's cleared reason
    // (the memo is `'desktop'` now) commit together, before the job is settled.
    crate::db::in_savepoint(conn, || {
        write_desktop_transcript_inner(conn, obj_id, text, lines, level, tidy, now)?;
        refresh_desktop_transcribe_error(conn, obj_id).map(|_| ()).map_err(|e| e.to_string())
    })
}

fn write_desktop_transcript_inner(
    conn: &Connection,
    obj_id: &str,
    text: &str,
    lines: Option<&[crate::models::TranscriptSegment]>,
    level: crate::ai::cleanup::CleanupLevel,
    tidy: bool,
    now: i64,
) -> Result<(), String> {
    let row: Option<(Option<String>, Option<String>, Option<String>)> = conn
        .query_row(
            "SELECT content, transcript_by, transcript_original FROM objects WHERE id = ?1",
            [obj_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let Some((stored, by, stored_original)) = row else {
        return Err("the memo no longer exists".to_string());
    };
    if by.as_deref() == Some("user") {
        return Ok(());
    }
    // v0.37 (ADR-0058, 2026-12-08): the desktop's words replace an incomplete phone
    // transcript ("Transcribe again" on the desktop). The mark goes with the owner change
    // below; the auto-accept clock stops, and the title is asked for outright, because one
    // may exist from cut-short text titled before the mark existed.
    if by.as_deref() == Some(PARTIAL_TRANSCRIPT) {
        conn.execute("UPDATE objects SET transcript_flagged_at = NULL WHERE id = ?1", [obj_id])
            .map_err(|e| e.to_string())?;
        insert_job(conn, obj_id, "title_summary").map_err(|e| e.to_string())?;
    }
    // v0.37.1 (ADR-0060, 2026-12-10): Whisper writes Hindi in Devanagari. That text is kept as
    // the memo's original, and the memo shows it in the Vault's Hindi script (Latin by default);
    // an English transcript has no original and shows as it is.
    // Round 7 (review B2): with the learned spellings that apply now, kept with it.
    let words = |t: &str| t.split_whitespace().map(str::to_string).collect::<Vec<_>>();
    // v0.40: lines that are not these words time nothing.
    let lines = lines.filter(|l| !l.is_empty() && l.iter().flat_map(|s| words(&s.text)).eq(words(text)));
    let overrides = crate::ai::romanize::load_overrides(conn);
    let stored_original = stored_original.as_deref().and_then(crate::ai::romanize::TranscriptOriginal::parse);
    let latin = || crate::ai::romanize::TranscriptOriginal { text: text.trim().to_string(), segments: None, spellings: None, clean: None };
    let heard = crate::ai::romanize::TranscriptOriginal::pinned(text.trim(), None, &overrides).or_else(|| tidy.then(latin));
    let original = heard.map(|o| {
        // The same recognizer text again, without lines this time: the stored ones still time it.
        let kept = stored_original.as_ref().filter(|s| s.text == o.text).and_then(|s| s.segments.clone());
        let segments = lines.map(|l| crate::ai::romanize::join_split_phrases(l, &o.own_spellings())).or(kept);
        let clean = tidy.then(|| crate::ai::cleanup::by_rules(&o.text, segments.as_deref(), level)).flatten();
        crate::ai::romanize::TranscriptOriginal { segments, clean, ..o }
    });
    // Latin words with no clean version (Fast, or nothing but "umm") show as they are, with no original.
    let original = original.filter(|o| o.clean.is_some() || crate::ai::romanize::has_devanagari(&o.text));
    let original_json = original.as_ref().map(|o| o.column()).transpose()?;
    let (shown, shown_lines) = match &original {
        Some(o) => o.shown_own(crate::ai::romanize::current_script(conn)),
        None => (text.to_string(), None),
    };
    let segments_column = match &shown_lines {
        Some(s) => segments_json(s)?,
        None => None,
    };
    let text = shown.as_str();
    // v0.37.1 fix round 1 (S1, B3): "the same words" means the same recognizer text, not only
    // the same display. Same text: the stored original stays as it is — with the phone draft's
    // timed lines, which the timing pass then needs not redo. Different text that happens to
    // display alike (पिता / पीता, both "pita") is new words: rewritten, lines cleared and
    // re-timed, like any change.
    let same_original = stored_original.as_ref().map(|o| &o.text) == original.as_ref().map(|o| &o.text);
    let unchanged = same_original && stored.as_deref().map(flatten_tiptap).as_deref() == Some(text.trim());
    if unchanged {
        let watermark = crate::commands::objects::next_watermark(conn)?;
        // v0.40: what this run brought besides the words is kept: its lines, and its clean version, which
        // may be waiting for the model ("Transcribe again" after choosing Accurate).
        let updated = stored_original
            .zip(original)
            .map(|(s, new)| crate::ai::romanize::TranscriptOriginal { segments: new.segments, clean: new.clean, ..s }.column())
            .transpose()?;
        conn.execute(
            "UPDATE objects SET transcript_by = 'desktop', synced_at = ?1, transcript_original_stale = 0, \
               transcript_original = COALESCE(?3, transcript_original), \
               transcript_segments = COALESCE(?4, transcript_segments) \
             WHERE id = ?2 AND transcript_by IS NOT 'user'",
            params![watermark, obj_id, updated, segments_column],
        )
    } else {
        conn.execute(
            "UPDATE objects SET content = ?1, transcript_by = 'desktop', transcript_segments = ?5, \
               transcript_original = ?4, transcript_original_stale = 0, modified_at = MAX(?2, modified_at + 1) \
             WHERE id = ?3 AND transcript_by IS NOT 'user'",
            params![wrap_plain_text(text), now, obj_id, original_json, segments_column],
        )
    }
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// v0.31.31: segments as stored in `objects.transcript_segments` — a JSON array, or NULL
/// for none (never `[]`, so "has timings" is one test everywhere: `IS NOT NULL`).
pub(crate) fn segments_json(segments: &[crate::models::TranscriptSegment]) -> Result<Option<String>, String> {
    if segments.is_empty() {
        return Ok(None);
    }
    serde_json::to_string(segments).map(Some).map_err(|e| e.to_string())
}

/// v0.31.12: give a memo the length the desktop just decoded, when it has none.
///
/// A recorded memo's `duration_ms` comes from the phone's recorder and a shared voice
/// note's from the phone's `decode` step, which `desktop` transcription mode skips
/// (ADR-0050): that note's bubble showed "—" for good. `transcribe_one` has the decoded
/// audio in hand anyway, so it calls this before transcribing, and the length arrives
/// even when no speech is found.
///
/// - Only a NULL is filled. A length the phone wrote is never replaced.
/// - A length is phone-visible but not a content edit, so `synced_at` moves via
///   `next_watermark` and `modified_at` stays (the memo is not re-dated).
/// - A decode of no samples writes nothing: NULL ("unknown") is truer than 0:00.
///
/// Returns whether it wrote.
pub(crate) fn fill_missing_duration(conn: &Connection, obj_id: &str, decoded_secs: f64) -> Result<bool, String> {
    let duration_ms = (decoded_secs * 1000.0).round() as i64;
    if !decoded_secs.is_finite() || duration_ms <= 0 {
        return Ok(false);
    }
    let watermark = crate::commands::objects::next_watermark(conn)?;
    let written = conn
        .execute(
            "UPDATE objects SET duration_ms = ?1, synced_at = ?2 \
             WHERE id = ?3 AND duration_ms IS NULL",
            params![duration_ms, watermark, obj_id],
        )
        .map_err(|e| e.to_string())?;
    Ok(written > 0)
}

/// v0.31.10: finish one `transcribe` job, then enqueue what waited for it.
///
/// Title, summary and embedding are enqueued **on failure too**: a draft memo's were
/// held for this job (`queue_desktop_transcript`), and they run from the draft rather
/// than leave the memo untitled because the desktop couldn't transcribe it (no audio
/// slot, no speech found). On a memo with no transcript at all they find no content
/// and enqueue nothing new. Never `?`: a drain marks and moves on.
///
/// v0.31.33 (ADR-0054, amended 2026-10-12): on success, also one `segment_memo` job for
/// the memo's timings (`memo_timings::enqueue_after_transcript`), which skips a `'user'`
/// transcript and one that kept its timings. It runs after titles and captions
/// (`drain_inner`'s phase 5b), so the second Whisper pass never delays them.
///
/// v0.37.1 (the user's decision of 2026-12-16): a transcript still in the wrong script
/// (`ai::scripts::wrong_script_message`) fails the job at once: the same model on the same audio
/// writes the same text, so the retries would only spend minutes of Whisper. The Memo View shows
/// the message with "Transcribe again" (`queue_retranscribe`), which replaces this failed job.
///
/// v0.37.2 (review round 2, should-fix 1): returns whether the job's end was recorded. When it
/// was not (the settlement and the phone's reason roll back together), the job is still pending,
/// and the drain stops rather than claim it again at once (`drain_transcriptions`): the next
/// drain tries again.
pub(crate) fn finish_transcribe_job(conn: &Connection, job_id: &str, obj_id: &str, outcome: Result<(), String>) -> bool {
    let succeeded = outcome.is_ok();
    // v0.37.2 (review S2): the job's end and what it tells the phone commit together. A failed
    // write leaves the job as it was (still pending, claimed again), as `try_mark` documents.
    let settled = crate::db::in_savepoint(conn, || -> rusqlite::Result<()> {
        match &outcome {
            Err(e) if crate::ai::scripts::is_wrong_script_message(e) => {
                let msg: String = e.chars().take(ERROR_MAX_CHARS).collect();
                conn.execute(
                    "UPDATE sync_jobs SET attempts = attempts + 1, status = 'failed', last_error = ?2, \
                     last_failed_at = ?3 WHERE id = ?1",
                    params![job_id, msg, now_ms()],
                )?;
            }
            _ => try_mark(conn, job_id, outcome.clone())?,
        }
        // v0.37.2: a failure for good reaches the phone; a success (or a retry still to come)
        // clears what an earlier failure told it.
        refresh_desktop_transcribe_error(conn, obj_id).map(|_| ())
    });
    if let Err(e) = &settled {
        eprintln!("[tesseract] could not record the end of job {job_id} ({obj_id}): {e}");
    }
    // v0.28: the transcript is the thing `enqueue_enrichment`'s `has_content` gate
    // was waiting for. ADR-0041 was explicit that the gate must not be loosened;
    // giving it real content is the legitimate way past it.
    let _ = enqueue_enrichment(conn, obj_id);
    let _ = enqueue_embed(conn, obj_id);
    if succeeded {
        if let Err(e) = crate::memo_timings::enqueue_after_transcript(conn, obj_id, now_ms()) {
            eprintln!("[memo timings] {obj_id}: could not queue the timing job: {e}");
        }
    }
    settled.is_ok()
}

/// First-launch (v0.5) backlog: enqueue enrichment for the whole corpus (§5.7).
pub fn enqueue_backlog(conn: &Connection) -> rusqlite::Result<()> {
    let ids: Vec<String> = {
        let mut stmt = conn.prepare("SELECT id FROM objects WHERE deleted_at IS NULL")?;
        let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
        rows.filter_map(|r| r.ok()).collect()
    };
    for id in ids {
        enqueue_enrichment(conn, &id)?;
        enqueue_embed(conn, &id)?;
        enqueue_embed_image(conn, &id)?;
    }
    // v0.28: the backlog is where the four stranded memos in the live Vault are
    // actually picked up — they predate every phone install that could still
    // transcribe them, so nothing else will ever enqueue them.
    enqueue_transcriptions(conn, now_ms())?;
    Ok(())
}

/// v0.19.5: **`INSERT OR REPLACE` does not work on a `vec0` table.** sqlite-vec's
/// virtual-table implementation does not honour SQLite's conflict-resolution clause,
/// so re-writing an existing row fails with
/// `UNIQUE constraint failed on object_embeddings_text primary key` — the `OR REPLACE`
/// reads as though it were a plain `INSERT`. Delete first, then insert.
///
/// This is not a hypothetical. Every embedding write in v0.4–v0.19.4 used
/// `INSERT OR REPLACE`, so **re-embedding an Object that already had an embedding has
/// never once succeeded.** Editing a note enqueues a fresh `embed_text` job (the D9
/// hash guard), that job lands at the head of the claim queue, and its failure
/// propagated out of the whole drain — starving every other job behind it and every
/// later phase. One edited note stalled a real vault's entire AI pipeline for ten
/// days. See KNOWN_ISSUES § v0.19.5.
///
/// The two statements are deliberately not wrapped in a transaction: callers run
/// inside the shared `state.db` lock, several already hold an enclosing transaction,
/// and a torn write here is self-healing — the row is simply re-embedded next drain.
fn write_vec_row(
    conn: &Connection,
    table: &str,
    key_column: &str,
    key: &str,
    vec: &[f32],
) -> Result<(), String> {
    let json = serde_json::to_string(vec).map_err(|e| e.to_string())?;
    conn.execute(
        &format!("DELETE FROM {table} WHERE {key_column} = ?1"),
        params![key],
    )
    .map_err(|e| e.to_string())?;
    conn.execute(
        &format!("INSERT INTO {table}({key_column}, embedding) VALUES (?1, ?2)"),
        params![key, json],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// Store a text embedding (JSON array form — sqlite-vec parses it).
pub fn write_embedding(conn: &Connection, object_id: &str, vec: &[f32]) -> Result<(), String> {
    write_vec_row(conn, "object_embeddings_text", "object_id", object_id, vec)
}

/// Store an image embedding (v0.7.5 — same JSON-array convention as text).
pub fn write_image_embedding(conn: &Connection, object_id: &str, vec: &[f32]) -> Result<(), String> {
    write_vec_row(conn, "object_embeddings_image", "object_id", object_id, vec)
}

/// Store a tag embedding (v0.5). Same vec0 constraint as the two above — this one is
/// hit less often only because `embed_missing_tags` filters to tags with no embedding
/// yet, which made it a latent copy of the same bug rather than a second symptom.
pub fn write_tag_embedding(conn: &Connection, tag_id: &str, vec: &[f32]) -> Result<(), String> {
    write_vec_row(conn, "tag_embeddings", "tag_id", tag_id, vec)
}

/// v0.31.1: a job counts only while its Object is live, or when it has no Object at all
/// (`purge_trash`, `insight_scan`). `claim` has always skipped trashed Objects, but the
/// counts and "Retry failed" did not, so a bookmark trashed with its preview job still
/// pending read "1 in progress" on the Inbox until the purge, and a trashed Object's
/// failed job was retried forever without ever being claimed. Restoring the Object
/// brings its jobs back. Written against the unaliased `sync_jobs` table.
pub(crate) const LIVE_JOB_SQL: &str = "(sync_jobs.object_id IS NULL OR EXISTS \
     (SELECT 1 FROM objects lj WHERE lj.id = sync_jobs.object_id AND lj.deleted_at IS NULL))";

/// v0.10 D6a/D11: shared by the desktop IPC command and `GET /health`'s `pendingJobs`.
pub(crate) fn pending_count_core(conn: &Connection) -> Result<i64, String> {
    conn.query_row(
        &format!("SELECT COUNT(*) FROM sync_jobs WHERE status = 'pending' AND {LIVE_JOB_SQL}"),
        [],
        |r| r.get(0),
    )
    .map_err(|e| e.to_string())
}

/// Live jobs sitting in `failed` (v0.31.1: a trashed Object's failure is not counted).
pub(crate) fn failed_count_core(conn: &Connection) -> rusqlite::Result<i64> {
    conn.query_row(
        &format!("SELECT COUNT(*) FROM sync_jobs WHERE status = 'failed' AND {LIVE_JOB_SQL}"),
        [],
        |r| r.get(0),
    )
}

#[tauri::command]
pub fn pending_jobs_count(state: tauri::State<AppState>) -> Result<i64, String> {
    let guard = state.db.lock().unwrap();
    let conn = guard.as_ref().ok_or("vault not initialized")?;
    pending_count_core(conn)
}

// ---------------------------------------------------------------------------
// Drain machinery
// ---------------------------------------------------------------------------

pub(crate) async fn ensure_embedder(app: &AppHandle) -> bool {
    let state = app.state::<AppState>();
    let mut g = state.embedder.lock().await;
    if g.is_some() {
        return true;
    }
    match (llama_server_path(app), text_model_path(app)) {
        (Some(bin), Some(model)) => {
            *g = Some(TextEmbedder::new(bin, model));
            true
        }
        _ => false,
    }
}

/// v0.7.5: lazily construct the in-process SigLIP2 session holder (not the ONNX
/// session itself — that loads on first `embed()` call, per `ImageEmbedder::ensure_loaded`).
pub(crate) async fn ensure_image_embedder(app: &AppHandle) -> bool {
    let state = app.state::<AppState>();
    let mut g = state.image_embedder.lock().await;
    if g.is_some() {
        return true;
    }
    match crate::models_host::image_model_path(app) {
        Some(model) => {
            *g = Some(crate::models_host::ImageEmbedder::new(model));
            true
        }
        None => false,
    }
}

/// One heavy model at a time (D5): shut down the slots we're not about to use.
pub(crate) async fn make_room_for(app: &AppHandle, keep: &str) {
    let state = app.state::<AppState>();
    if keep != "generative" {
        if let Some(g) = state.generative.lock().await.as_ref() {
            g.shutdown().await;
        }
    }
    if keep != "captioning" {
        if let Some(c) = state.captioner.lock().await.as_ref() {
            c.shutdown().await;
        }
    }
    // v0.28: the audio slot joins the same rotation. ADR-0009 D5's one-heavy-model
    // -at-a-time rule is not weakened by adding a fifth — it is why the fifth has
    // to be listed here at all. 574 MB of whisper resident *alongside* a generative
    // model is exactly the RAM budget that rule exists to protect.
    if keep != "transcription" {
        if let Some(t) = state.transcriber.lock().await.as_ref() {
            t.shutdown().await;
        }
    }
    // The same weights as the generative slot, loaded another way: never both.
    if keep != "reading" {
        if let Some(r) = state.reader.lock().await.as_ref() {
            r.shutdown().await;
        }
    }
}

fn claim(conn: &Connection, job_type: &str, limit: usize) -> Result<Vec<(String, String)>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT j.id, j.object_id FROM sync_jobs j JOIN objects o ON o.id = j.object_id \
             WHERE j.job_type = ?1 AND j.status = 'pending' AND o.deleted_at IS NULL \
             AND j.attempts < ?2 LIMIT ?3",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(
            params![job_type, config::MAX_ATTEMPTS, limit as i64],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
        )
        .map_err(|e| e.to_string())?;
    rows.collect::<rusqlite::Result<Vec<_>>>().map_err(|e| e.to_string())
}

/// Cap on the stored failure text (v0.20.5).
///
/// v0.20.3 happened because unbounded model output reached somewhere that assumed
/// it was short. A rusqlite error carrying a whole SQL statement, or a model server
/// echoing an input back in its error body, is the same shape — so this end is
/// bounded at the write site rather than trusted.
pub(crate) const ERROR_MAX_CHARS: usize = 500;

/// **The single writer of a job's terminal state** (v0.20.5). Everything that
/// finishes a job goes through here — `drain_inner`'s phases, `insights`, `trash`.
///
/// The signature is a `Result`, not a `bool`, and that is the entire point: a
/// failure cannot be recorded without the reason for it, because there is nowhere
/// to put a failure that doesn't carry one. The predecessor took `ok: bool`, so
/// every failure site read `Err(_) => mark(conn, &job_id, false)` — the error text
/// existed at that moment, in all eight branches, and was dropped on the floor. One
/// `embed_text` job then failed on every drain for days with the queue able to say
/// only `embed_text | failed | 1`; recovering what llama-server had already told us
/// took a database dig and a replay against a live model (v0.20.3).
///
/// `last_error` is cleared by **success only**. It deliberately survives the move
/// back to `pending` that "Retry failed" and the launch auto-retry perform: wiping
/// it there would blank the badge and leave the Job queue unable to say what it was
/// retrying, which is most of what this phase exists to fix.
pub(crate) fn mark(conn: &Connection, job_id: &str, outcome: Result<(), String>) {
    if let Err(e) = try_mark(conn, job_id, outcome) {
        eprintln!("[tesseract] could not record the end of job {job_id}: {e}");
    }
}

/// `mark`, reporting a write that failed (v0.39 fix round 3, review F10). The job is then
/// unchanged: still pending, to be claimed again. Callers that commit a job's end with other
/// writes use this inside their transaction.
pub(crate) fn try_mark(conn: &Connection, job_id: &str, outcome: Result<(), String>) -> rusqlite::Result<()> {
    match outcome {
        Ok(()) => {
            conn.execute(
                "UPDATE sync_jobs SET status='done', last_error=NULL WHERE id=?1",
                [job_id],
            )?;
        }
        Err(e) => {
            let msg: String = e.chars().take(ERROR_MAX_CHARS).collect();
            conn.execute(
                "UPDATE sync_jobs SET attempts = attempts + 1, \
                 status = CASE WHEN attempts + 1 >= ?2 THEN 'failed' ELSE 'pending' END, \
                 last_error = ?3, last_failed_at = ?4 WHERE id = ?1",
                params![job_id, config::MAX_ATTEMPTS, msg, now_ms()],
            )?;
        }
    }
    Ok(())
}

/// v0.31.1: the user did this job's work by hand (a manual "Fetch preview" that
/// succeeded), so every open `job_type` job for the Object — failed or still pending —
/// is finished through `mark`, which is also what clears the stored reason.
pub(crate) fn settle_jobs(conn: &Connection, object_id: &str, job_type: &str) {
    let ids: Vec<String> = conn
        .prepare(
            "SELECT id FROM sync_jobs WHERE object_id = ?1 AND job_type = ?2 \
             AND status IN ('failed', 'pending')",
        )
        .and_then(|mut s| {
            s.query_map(params![object_id, job_type], |r| r.get::<_, String>(0))?
                .collect::<rusqlite::Result<Vec<_>>>()
        })
        .unwrap_or_default();
    for id in ids {
        mark(conn, &id, Ok(()));
    }
}

/// Move every `failed` job back to `pending` with a clean attempt budget (v0.20.5).
///
/// Shared by the Settings button and the once-per-launch auto-retry, so the two can
/// never disagree about what "retry" means. `last_error` and `last_failed_at` are
/// deliberately left in place — only success clears them. A retry that wipes the
/// reason blanks the rail badge and leaves the Job queue describing a job it can no
/// longer explain, which is the state this phase exists to end.
/// Move every `failed` job back to `pending`, clearing its attempt count.
///
/// **v0.28.2: the redundant pending twin is dropped first, and skipping that made this
/// function a no-op on any Vault that had one.** `idx_sync_jobs_dedup` is a *partial*
/// unique index — `(object_id, job_type) WHERE status = 'pending'` — so it forbids two
/// pending jobs for one object and says nothing about a `failed` row beside them.
/// `insert_job`'s `INSERT OR IGNORE` therefore happily enqueues a fresh pending job for
/// an object whose previous attempt is sitting failed, and a real Vault accumulated four
/// such pairs. The blanket UPDATE then tried to make the failed row pending too, hit
/// `UNIQUE constraint failed: sync_jobs.object_id, sync_jobs.job_type`, and **rolled back
/// entirely** — so "Retry failed jobs" retried nothing at all, and neither did
/// `retry_failed_on_launch`, which only logs to stderr.
///
/// The failed row is the one kept, not the twin: it carries `last_error`, and ADR-0030
/// requires the reason to survive the move back to `pending`. The twin is pure duplicate
/// work on the same object, with no history.
///
/// The `object_id IS NOT NULL` guard matches the index exactly. SQLite treats NULLs as
/// distinct in a unique index, so vault-wide jobs (`purge_trash`, `name_cluster`) never
/// collide and must not be deleted as though they had.
///
/// **v0.31.1: older failed duplicates are dropped too, for the same reason.** The
/// backlog re-queues a job for an Object whose last attempt failed (a dead link's
/// preview, a memo with no speech); that attempt fails and becomes a *second* failed
/// row. Moving both back to `pending` then broke the same index and rolled everything
/// back, so from the second failure on nothing was ever retried, and each launch added
/// one more failed row: 16 dead jobs read "76 failed" after five launches. The newest
/// failed row (latest reason) is the one kept.
pub(crate) fn retry_failed(conn: &Connection) -> rusqlite::Result<usize> {
    retry_failed_where(conn, false)
}

/// `retry_failed`, and with `keep_wrong_script` (the launch retry) a `transcribe` job that failed
/// because the transcript stayed in the wrong script stays failed (`wrong_script_failed_sql`).
/// "Retry failed", which the user presses, retries it too.
fn retry_failed_where(conn: &Connection, keep_wrong_script: bool) -> rusqlite::Result<usize> {
    let tx = conn.unchecked_transaction()?;
    tx.execute(
        "DELETE FROM sync_jobs
           WHERE status = 'failed'
             AND object_id IS NOT NULL
             AND EXISTS (
                   SELECT 1 FROM sync_jobs n
                    WHERE n.status = 'failed'
                      AND n.job_type = sync_jobs.job_type
                      AND n.object_id = sync_jobs.object_id
                      AND (COALESCE(n.last_failed_at, 0) > COALESCE(sync_jobs.last_failed_at, 0)
                           OR (COALESCE(n.last_failed_at, 0) = COALESCE(sync_jobs.last_failed_at, 0)
                               AND n.id > sync_jobs.id)))",
        [],
    )?;
    tx.execute(
        "DELETE FROM sync_jobs
           WHERE status = 'pending'
             AND object_id IS NOT NULL
             AND EXISTS (
                   SELECT 1 FROM sync_jobs f
                    WHERE f.status = 'failed'
                      AND f.job_type = sync_jobs.job_type
                      AND f.object_id = sync_jobs.object_id)",
        [],
    )?;
    let n = if keep_wrong_script {
        tx.execute(
            &format!(
                "UPDATE sync_jobs SET status = 'pending', attempts = 0 WHERE status = 'failed' AND {LIVE_JOB_SQL} \
                 AND NOT (sync_jobs.job_type = 'transcribe' \
                          AND substr(COALESCE(sync_jobs.last_error, ''), 1, length(?1)) = ?1)"
            ),
            [crate::ai::scripts::WRONG_SCRIPT_PREFIX],
        )?
    } else {
        tx.execute(
            &format!("UPDATE sync_jobs SET status = 'pending', attempts = 0 WHERE status = 'failed' AND {LIVE_JOB_SQL}"),
            [],
        )?
    };
    // v0.37.2: a transcription tried again is no longer failed for good; in the same commit.
    refresh_all_transcribe_errors(&tx)?;
    tx.commit()?;
    Ok(n)
}

/// Failure reasons a model install cures (one-tap AI setup). Named so the wake below
/// matches only the jobs that failed for want of a model or runtime.
pub(crate) const TRANSCRIBER_START_FAILED: &str = "the transcription engine could not be started";
pub(crate) const GENERATIVE_MISSING: &str = "the generative model is not installed";

/// Which models are usable now, as far as the waiting jobs care.
#[derive(Clone, Copy, Default)]
pub(crate) struct ReadyResources {
    /// whisper-server and the audio weights both resolve.
    pub audio: bool,
    /// llama-server and a generative model both resolve.
    pub generative: bool,
}

/// The `(job_type, last_error)` pairs that `ready` makes runnable again.
fn wake_pairs(ready: ReadyResources) -> Vec<(&'static str, &'static str)> {
    let mut out = Vec::new();
    if ready.audio {
        for job in ["transcribe", crate::memo_timings::TIMING_JOB] {
            for reason in [
                crate::models_host::AUDIO_ENGINE_MISSING,
                crate::models_host::AUDIO_MODEL_MISSING,
                TRANSCRIBER_START_FAILED,
            ] {
                out.push((job, reason));
            }
        }
    }
    if ready.generative {
        out.push((crate::sync::retag::RETAG_JOB, GENERATIVE_MISSING));
    }
    out
}

/// One-tap AI setup: bring back the jobs that failed **only because a model or runtime
/// was missing**, now that it is installed.
///
/// Matched on `(job_type, last_error)` exactly, so a job that failed for any other
/// reason stays failed with its reason showing (ADR-0030) — this is not "Retry failed".
/// The phases whose slot was missing and that skip gracefully (embeddings, captions,
/// titles) left their jobs `pending` and need only the drain the caller starts.
///
/// Such a job goes back to `pending` with a fresh attempt budget; `last_error` stays
/// until it succeeds, as everywhere else. A pending twin is dropped first, and older
/// failed duplicates with the same reason, for the reason `retry_failed` does it:
/// `idx_sync_jobs_dedup` allows one pending row per `(object_id, job_type)`.
pub(crate) fn wake_waiting_jobs(conn: &Connection, ready: ReadyResources) -> rusqlite::Result<usize> {
    let pairs = wake_pairs(ready);
    if pairs.is_empty() {
        return Ok(0);
    }
    let tx = conn.unchecked_transaction()?;
    let mut woken = 0;
    for (job, reason) in pairs {
        tx.execute(
            "DELETE FROM sync_jobs
               WHERE status = 'failed' AND job_type = ?1 AND last_error = ?2
                 AND object_id IS NOT NULL
                 AND EXISTS (
                       SELECT 1 FROM sync_jobs n
                        WHERE n.status = 'failed' AND n.job_type = sync_jobs.job_type
                          AND n.object_id = sync_jobs.object_id AND n.last_error = ?2
                          AND (COALESCE(n.last_failed_at, 0) > COALESCE(sync_jobs.last_failed_at, 0)
                               OR (COALESCE(n.last_failed_at, 0) = COALESCE(sync_jobs.last_failed_at, 0)
                                   AND n.id > sync_jobs.id)))",
            params![job, reason],
        )?;
        tx.execute(
            "DELETE FROM sync_jobs
               WHERE status = 'pending' AND job_type = ?1 AND object_id IS NOT NULL
                 AND EXISTS (
                       SELECT 1 FROM sync_jobs f
                        WHERE f.status = 'failed' AND f.job_type = sync_jobs.job_type
                          AND f.object_id = sync_jobs.object_id AND f.last_error = ?2)",
            params![job, reason],
        )?;
        woken += tx.execute(
            &format!(
                "UPDATE sync_jobs SET status = 'pending', attempts = 0                  WHERE job_type = ?1 AND last_error = ?2 AND status IN ('failed', 'pending')                  AND {LIVE_JOB_SQL}"
            ),
            params![job, reason],
        )?;
    }
    // v0.37.2: as in `retry_failed_where`.
    refresh_all_transcribe_errors(&tx)?;
    tx.commit()?;
    Ok(woken)
}

/// After a model or runtime lands (`ai::download`'s install functions, so per-row
/// downloads and the installer alike): wake what was waiting for it and start a drain,
/// unless a Sync is running (it drains itself).
pub(crate) fn wake_ready_jobs(app: &AppHandle) {
    let ready = ReadyResources {
        audio: crate::models_host::audio_slot_paths(app).is_ok(),
        generative: llama_server_path(app).is_some()
            && crate::ai::installed_model(app, crate::ai::slots::Slot::Generative).is_some(),
    };
    let state = app.state::<AppState>();
    {
        let guard = state.db.lock().unwrap();
        let Some(conn) = guard.as_ref() else { return };
        match wake_waiting_jobs(conn, ready) {
            Ok(0) => {}
            Ok(n) => eprintln!("[tesseract] {n} job(s) waiting for a model can run now"),
            Err(e) => eprintln!("[tesseract] could not wake jobs after a model install: {e}"),
        }
    }
    if state.sync_running.load(Ordering::SeqCst) {
        return;
    }
    let bg = app.clone();
    tauri::async_runtime::spawn(async move {
        let _ = drain_embeddings(&bg).await;
    });
}

/// Called once from `setup`, after the Vault opens (v0.20.5).
///
/// A job that burned `MAX_ATTEMPTS` was previously dead until someone found the
/// Settings button, so a failure caused by something transient — the model not
/// downloaded yet, a file still being written, a network blip on a link preview —
/// stayed failed for the life of the Vault.
///
/// This is safe only *because* the failure is now recorded: the objection to
/// auto-retry is that it re-runs doomed work and hides the symptom, and that holds
/// exactly as long as nothing can see the symptom. `last_error` survives the reset,
/// so a job that fails again lands back in the list with its reason, and the rail
/// badge returns. Once per launch, never on a timer — a loop would rediscover the
/// v0.20.3 failure mode of retrying the same impossible work forever.
///
/// v0.37.1: except a transcription that stayed in the wrong script (`retry_failed_where`).
pub fn retry_failed_on_launch(conn: &Connection) -> usize {
    match retry_failed_where(conn, true) {
        Ok(0) => 0,
        Ok(n) => {
            eprintln!("[tesseract] retrying {n} failed job(s) left over from the last session");
            n
        }
        Err(e) => {
            eprintln!("[tesseract] could not retry failed jobs at launch: {e}");
            0
        }
    }
}

/// v0.19.5: claims an `AtomicBool` and releases it on **every** exit path.
///
/// `draining` used to be cleared on the line after `drain_inner` returned, which
/// meant any exit that wasn't a return — a panic, a cancelled future, a task dropped
/// at shutdown, an await that never finishes — left it stuck `true` for the life of
/// the process. From then on every drain, including the one the Sync button runs,
/// took the "someone else is draining" early return and did nothing. Silently,
/// reporting `embedded: 0` as success. It cost ten days of embeddings in a real
/// vault before anyone looked at the job table.
///
/// `Drop` runs in all of those cases, which is the entire reason this type exists.
/// Take it with [`FlagGuard::claim`]; `None` means someone else holds the flag.
pub(crate) struct FlagGuard<'a>(&'a std::sync::atomic::AtomicBool);

impl<'a> FlagGuard<'a> {
    pub(crate) fn claim(flag: &'a std::sync::atomic::AtomicBool) -> Option<Self> {
        if flag.swap(true, Ordering::SeqCst) {
            None
        } else {
            Some(Self(flag))
        }
    }
}

impl Drop for FlagGuard<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

/// Drain all pending jobs, slot-grouped. Returns count of embeddings written (the
/// number Sync's summary reports). Guarded to a single concurrent drain.
pub async fn drain_embeddings(app: &AppHandle) -> Result<usize, String> {
    let state = app.state::<AppState>();
    let Some(_guard) = FlagGuard::claim(&state.draining) else {
        return Ok(0);
    };

    // Belt to the guard's braces: a drain that stops making progress without
    // erroring gets cancelled instead of holding the slot until the app restarts.
    // Cancelled jobs stay `pending` and are retried on the next pass.
    let timeout = Duration::from_millis(config::DRAIN_TIMEOUT_MS);

    // v0.20.5: count `failed` before and after so the report describes *this* pass.
    // A running total would re-announce the same dead job on every drain, which is
    // the fastest way to teach someone to ignore the notification entirely.
    let before = failed_count(app);
    let out = match tokio::time::timeout(timeout, drain_inner(app)).await {
        Ok(res) => res,
        Err(_) => Err(format!(
            "job drain exceeded {}s and was cancelled",
            timeout.as_secs()
        )),
    };
    let after = failed_count(app);
    if after > before {
        report_job_failures(app, after - before);
    }
    out
}

/// Jobs currently sitting in `failed`. Best-effort: a locked or absent DB reports 0,
/// which makes the caller's before/after diff zero rather than a spurious alert.
fn failed_count(app: &AppHandle) -> i64 {
    let state = app.state::<AppState>();
    let guard = state.db.lock().unwrap();
    let Some(conn) = guard.as_ref() else { return 0 };
    failed_count_core(conn).unwrap_or(0)
}

/// Tell the user a job gave up for good (v0.20.5).
///
/// Follows `tray::report_sync`'s rule exactly — **OS notification when there is no
/// visible window, an event for the frontend to toast when there is, never both.**
/// A drain runs in the background with no guarantee a window exists, so a toast
/// alone reaches nobody when the app is minimised to the tray, which is precisely
/// when a long enrichment pass is most likely to be running.
///
/// Gated on `notify_job_failures` (default on). The rail badge is deliberately
/// *not* gated: turning the notification off should mean "stop interrupting me",
/// not "stop telling me", and the badge is the passive half of this phase.
fn report_job_failures(app: &AppHandle, new_failures: i64) {
    use tauri_plugin_notification::NotificationExt;

    let wants_notification = crate::vault::read_config(app).is_none_or(|c| c.notify_job_failures);
    let visible = app
        .get_webview_window("main")
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false);

    // A hidden window still runs its webview, so an emitted event would sit there as
    // an unseen toast *and* fire a notification — `notified` is what stops the user
    // finding a stale toast waiting for them when they reopen the window. Exactly
    // `tray::report_sync`'s contract; the frontend honours the flag the same way.
    let mut notified = false;
    if wants_notification && !visible {
        let body = if new_failures == 1 {
            "1 background job failed. Insights → Background work has the reason.".to_string()
        } else {
            format!("{new_failures} background jobs failed. Insights → Background work has the reasons.")
        };
        notified = app
            .notification()
            .builder()
            .title("Tesseract — a job needs attention")
            .body(body)
            .show()
            .is_ok();
    }

    let _ = app.emit(
        JOBS_FAILED_EVENT,
        JobsFailedEvent { count: new_failures, notified },
    );
}

/// Payload of [`JOBS_FAILED_EVENT`]. `count` is the failures *this pass* produced,
/// not the running total — a running total re-announces the same dead job on every
/// drain, which teaches you to ignore it.
#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct JobsFailedEvent {
    count: i64,
    /// An OS notification already carried this. The frontend must not also toast.
    notified: bool,
}

/// Store one `embed_text` batch's answers and finish each job; returns how many embedded.
///
/// v0.19.5: **one job's failure is that job's failure.** These writes used to be `?`, so a
/// single un-writable row aborted the whole drain — leaving the other 14 jobs in the batch
/// unmarked and un-embedded, and phases 1b–5 unrun, on every pass forever. The job is
/// marked failed and the loop moves on; three strikes and `claim` stops offering it.
///
/// v0.39 fix round 1 (review P2-9): the same for the model's answer. An input the server
/// refused even at `EMBED_MIN_CHARS` fails its own job only; the vectors of the inputs
/// beside it are stored and their jobs finished. `outcomes` is `Err` when the whole call
/// failed; each job then settles that error on its own.
///
/// Fix rounds 2–3 (reviews R4, F6): each job settles at the input it was sent. If the Object
/// changed while the model ran, nothing is written and nothing charged — the claim is the
/// newer input's work (an Object emptied of text was already cleared by the edit itself).
/// A vector, its hash and the job's end commit together.
fn apply_embed_outcomes(
    conn: &Connection,
    batch: &[(String, String, String)],
    outcomes: Result<Vec<Result<Vec<f32>, String>>, String>,
) -> usize {
    let mut total = 0usize;
    let mut each = match &outcomes {
        Ok(v) => v.clone().into_iter().map(Some).collect::<Vec<_>>(),
        Err(_) => Vec::new(),
    }
    .into_iter();
    for (job_id, obj_id, input) in batch {
        let outcome: Result<Vec<f32>, String> = match &outcomes {
            Err(e) => Err(format!("embedding failed: {e}")),
            Ok(_) => match each.next().flatten() {
                Some(Ok(vec)) => Ok(vec),
                Some(Err(e)) => Err(format!("embedding failed: {e}")),
                None => Err("embedding response was short".to_string()),
            },
        };
        let rev = hash_input(input);
        let vec = match outcome {
            Err(e) => {
                settle_or_fail(conn, job_id, "embed_text", obj_id, Some(&rev), Err(e));
                continue;
            }
            Ok(vec) => vec,
        };
        let stored = (|| -> Result<Settled, String> {
            let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
            if job_revision(&tx, "embed_text", obj_id).map_err(|e| e.to_string())?.as_deref() != Some(rev.as_str()) {
                return Ok(Settled::Superseded);
            }
            write_embedding(&tx, obj_id, &vec)?;
            tx.execute("UPDATE objects SET embedded_hash = ?1 WHERE id = ?2", params![rev, obj_id])
                .map_err(|e| e.to_string())?;
            try_mark(&tx, job_id, Ok(())).map_err(|e| e.to_string())?;
            tx.commit().map_err(|e| e.to_string())?;
            Ok(Settled::Marked)
        })();
        match stored {
            Ok(Settled::Marked) => total += 1,
            Ok(Settled::Superseded) => {}
            Err(e) => {
                eprintln!("[tesseract] embed write failed for {obj_id}: {e}");
                mark(conn, job_id, Err(format!("storing the embedding failed: {e}")));
            }
        }
    }
    total
}

/// Emitted whenever a drain leaves *new* permanently-failed jobs behind.
pub const JOBS_FAILED_EVENT: &str = "tesseract://jobs-failed";

async fn drain_inner(app: &AppHandle) -> Result<usize, String> {
    let state = app.state::<AppState>();

    // Phase 0 — extract_text (no model needed).
    loop {
        let batch = {
            let guard = state.db.lock().unwrap();
            let conn = guard.as_ref().ok_or("vault not initialized")?;
            claim(conn, "extract_text", 8)?
        };
        if batch.is_empty() {
            break;
        }
        for (job_id, obj_id) in batch {
            let path: Option<String> = {
                let guard = state.db.lock().unwrap();
                let conn = guard.as_ref().ok_or("vault not initialized")?;
                conn.query_row(
                    "SELECT file_path FROM attachments WHERE object_id = ?1 ORDER BY created_at LIMIT 1",
                    [&obj_id],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| e.to_string())?
            };
            let vault = state.vault.lock().unwrap().clone();
            let text = match (path, vault) {
                (Some(p), Some(v)) => {
                    let abs = v.join(&p);
                    // pdf-extract is sync CPU work; fine at batch scale.
                    tokio::task::spawn_blocking(move || pdf_extract::extract_text(&abs).ok())
                        .await
                        .ok()
                        .flatten()
                }
                _ => None,
            };
            let guard = state.db.lock().unwrap();
            let conn = guard.as_ref().ok_or("vault not initialized")?;
            match text {
                Some(t) if !t.trim().is_empty() => {
                    let clipped: String = t.chars().take(20_000).collect();
                    conn.execute(
                        "UPDATE objects SET content = ?1 WHERE id = ?2",
                        params![clipped, obj_id],
                    )
                    .map_err(|e| e.to_string())?;
                    enqueue_embed(conn, &obj_id).map_err(|e| e.to_string())?;
                    enqueue_enrichment(conn, &obj_id).map_err(|e| e.to_string())?;
                    mark(conn, &job_id, Ok(()));
                }
                _ => mark(
                    conn,
                    &job_id,
                    Err("no extractable text in the attachment".to_string()),
                ),
            }
        }
    }

    // Phase 0b — fetch_link_preview (v0.17.2, ADR-0022). Network, no model, so it
    // sits beside extract_text rather than in a model slot. Gated on the Settings
    // switch *here* rather than at enqueue time: jobs queued while it was off stay
    // pending and drain the first time it's on, which is the behaviour you want when
    // you flip it after pasting a batch of links.
    if crate::vault::read_config(app).is_some_and(|c| c.fetch_link_previews) {
        // v0.24.11 (ADR-0039): read once for the whole phase. Re-reading per job would
        // let a mid-drain Settings change apply to half a batch, which is a state
        // nothing on screen could explain.
        let allow_private =
            crate::vault::read_config(app).is_some_and(|c| c.allow_private_link_previews);
        loop {
            let batch = {
                let guard = state.db.lock().unwrap();
                let conn = guard.as_ref().ok_or("vault not initialized")?;
                claim(conn, "fetch_link_preview", config::LINK_PREVIEW_BATCH)?
            };
            if batch.is_empty() {
                break;
            }
            for (job_id, obj_id) in batch {
                let url: Option<String> = {
                    let guard = state.db.lock().unwrap();
                    let conn = guard.as_ref().ok_or("vault not initialized")?;
                    conn.query_row(
                        "SELECT content FROM objects WHERE id = ?1 AND type = 'bookmark'",
                        [&obj_id],
                        |r| r.get(0),
                    )
                    .optional()
                    .map_err(|e| e.to_string())?
                };
                let vault = state.vault.lock().unwrap().clone();
                let (url, vault) = match (url, vault) {
                    (Some(u), Some(v)) if !u.trim().is_empty() => (u, v),
                    _ => {
                        let guard = state.db.lock().unwrap();
                        if let Some(conn) = guard.as_ref() {
                            mark(
                                conn,
                                &job_id,
                                Err("bookmark has no URL, or no Vault is open".to_string()),
                            );
                        }
                        continue;
                    }
                };

                let fetched =
                    crate::link_preview::fetch_preview(url.trim(), allow_private).await;

                let guard = state.db.lock().unwrap();
                let conn = guard.as_ref().ok_or("vault not initialized")?;
                match fetched {
                    Ok(f) if !f.is_empty() => {
                        let applied =
                            crate::link_preview::apply_preview(conn, &vault, &obj_id, &f);
                        if applied.is_ok() {
                            // The card's displayed name changed ⇒ its embedding input did.
                            let _ = enqueue_embed(conn, &obj_id);
                        }
                        mark(
                            conn,
                            &job_id,
                            applied.map_err(|e| format!("storing the link preview failed: {e}")),
                        );
                    }
                    // A page with no OG tags, no description and no <title> is a
                    // *successful* fetch that found nothing. Retrying finds the same
                    // nothing twice more and burns the attempt budget, so this is done,
                    // not failed. (An error page that answered 200 is an Err from
                    // `fetch_preview` since v0.31.3, so it fails below with its title.)
                    Ok(_) => mark(conn, &job_id, Ok(())),
                    Err(e) => mark(conn, &job_id, Err(format!("fetching the page failed: {e}"))),
                }
            }
        }
    }

    // Phase 1 — embed_text.
    //
    // v0.19.5 closed a head-of-line hole: a job that fails stays `pending` until it burns
    // MAX_ATTEMPTS, so re-claiming within the same pass would hand back the same failing job
    // forever. Since fix round 4 (review G7) the claim pages by job id from a cursor, so a
    // job tried once in this drain is behind the cursor, and the jobs after it are reached
    // however many tried ones are still pending.
    let mut total = 0usize;
    let mut cursor = String::new();
    if ensure_embedder(app).await {
        loop {
            let (batch, more) = {
                let guard = state.db.lock().unwrap();
                let conn = guard.as_ref().ok_or("vault not initialized")?;
                claim_embed_batch(conn, &mut cursor, config::EMBED_BATCH)?
            };
            if batch.is_empty() {
                if more {
                    continue;
                }
                break;
            }
            let inputs: Vec<String> = batch.iter().map(|(_, _, i)| i.clone()).collect();
            let vectors = {
                let g = state.embedder.lock().await;
                match g.as_ref() {
                    Some(emb) => emb.embed_each(&inputs).await,
                    None => Err("the embedding model was unloaded".to_string()),
                }
            };
            let guard = state.db.lock().unwrap();
            let conn = guard.as_ref().ok_or("vault not initialized")?;
            // A failure of the embedding *call* takes out the whole batch at once and is
            // almost always the model being down, so there is nothing to be gained by
            // continuing this phase. Each job still settles it on its own (review F6), and
            // only this phase ends: the phases after it still run (review G7).
            let call_failed = vectors.as_ref().err().cloned();
            total += apply_embed_outcomes(conn, &batch, vectors);
            if let Some(e) = call_failed {
                eprintln!("[tesseract] embedding failed, the embed phase ends for this drain: {e}");
                break;
            }
        }
    }

    // Phase 1b — embed_image (v0.7.5, v0.4 D2). In-process ONNX, no server to wait
    // on; best-effort like the insight scan below — a missing/broken model shouldn't
    // block text embeddings/enrichment.
    let _ = drain_embed_image(app).await;

    // Phase 1c — transcribe (audio slot, v0.28/ADR-0044). **Before** title_summary,
    // not after: the transcript is what `enqueue_enrichment`'s `has_content` gate is
    // waiting for, so running it first means a memo transcribed on this pass can be
    // titled on the same pass instead of waiting for the next drain.
    //
    // Best-effort like embed_image: the audio slot is the newest and heaviest thing
    // here, and a machine that has never downloaded it must not lose its embeddings
    // and enrichment to that.
    let _ = drain_transcriptions(app).await;

    // Phase 1c' — v0.40: the timings of memos the generative model is about to go over, which say where the
    // speaker paused. Whisper is still loaded from the phase above. The others' wait for phase 5b.
    let _ = drain_memo_timings(app, true).await;

    // Phase 1d — v0.40: the generative model goes over the memos waiting for it. Before their titles,
    // so a title is made from the clean words. Best-effort: the memo already shows the rules' version.
    let _ = crate::memo_cleanup::drain(app).await;

    // Phase 2 — title_summary (generative slot).
    drain_title_summary(app).await?;

    // Phase 3 — caption (captioning slot).
    drain_captions(app).await?;

    // Phase 4 — insight_scan (v0.7, no model needed). Best-effort: a scan failure
    // shouldn't take down the embeddings/enrichment drain that got us here.
    let _ = crate::insights::drain_pending_scan(app).await;

    // Phase 5 — purge_trash (v0.8.5, ADR-0009 opportunistic cadence). Best-effort,
    // same treatment as the insight scan above.
    let _ = crate::trash::drain_pending_purge(app).await;

    // Phase 5b — memo timings (v0.31.31, ADR-0054): a run the user started from
    // Settings, and since v0.31.33 the one job queued after each desktop transcript.
    // After titles and captions, so a second Whisper pass never holds a new memo's
    // title back (it costs a reload of the audio slot when jobs wait); before re-tags,
    // because a new memo's timings are its own work. Time-boxed, skipped by a Sync's
    // drain, best-effort like the phases around it.
    let _ = drain_memo_timings(app, false).await;

    // Phase 6 — suggest_tags: re-tag runs the user started (v0.31.23). Last, so a new
    // capture's own work comes first on every pass, and time-boxed, so a long run hands
    // the loop back every `RETAG_PHASE_BUDGET_MS`. Best-effort like the two above.
    let _ = drain_retags(app).await;

    Ok(total)
}

/// v0.31.23: run re-tag jobs, one Object at a time, until none are left, a Sync wants
/// to run, or `RETAG_PHASE_BUDGET_MS` is spent.
///
/// **Never while `sync_running` is set**: a Sync's own drain skips this phase, and a
/// background drain stops at the next job once a Sync starts (it waits for that,
/// `wait_for_retag_to_yield`). So the jobs never hold Sync up, and Sync's tag pass
/// skips any Object they have queued (`TAG_SKIP_QUEUED_RETAG`), so the two never tag
/// one Object at once. Each job is finished by `mark`, with the reason on a failure.
async fn drain_retags(app: &AppHandle) -> Result<(), String> {
    use crate::sync::retag;
    let state = app.state::<AppState>();
    if state.sync_running.load(Ordering::SeqCst) {
        return Ok(());
    }
    // Nothing waiting ⇒ no model to load.
    {
        let guard = state.db.lock().unwrap();
        let conn = guard.as_ref().ok_or("vault not initialized")?;
        if retag::claim_retags(conn, 1)?.is_empty() {
            return Ok(());
        }
    }
    let has_model = {
        let mut g = state.generative.lock().await;
        if g.is_none() {
            *g = crate::ai::make_generative(app);
        }
        g.is_some()
    };
    if !has_model {
        // `start_retag` refuses without the model, so this is a model deleted mid-run.
        // Say so on each job (ADR-0030) rather than leave the bar stuck with no reason.
        let guard = state.db.lock().unwrap();
        let conn = guard.as_ref().ok_or("vault not initialized")?;
        for (job_id, _) in retag::claim_retags(conn, usize::MAX >> 1)? {
            mark(conn, &job_id, Err(GENERATIVE_MISSING.to_string()));
        }
        return Ok(());
    }
    make_room_for(app, "generative").await;

    let started = std::time::Instant::now();
    let budget = Duration::from_millis(config::RETAG_PHASE_BUDGET_MS);
    // As in phase 1: a job that fails stays `pending` until it burns MAX_ATTEMPTS, so
    // `seen` keeps this pass from taking it again straight away.
    let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();
    let (mut ran, mut ran_for) = (0u32, Duration::ZERO);
    loop {
        if state.sync_running.load(Ordering::SeqCst) || started.elapsed() >= budget {
            break;
        }
        // One job at a time, read fresh (v0.31.25): a job Cancel deleted is never run.
        let next = {
            let guard = state.db.lock().unwrap();
            let conn = guard.as_ref().ok_or("vault not initialized")?;
            retag::next_retag(conn, &seen)?
        };
        let Some((job_id, obj_id)) = next else { break };
        seen.insert(job_id.clone());
        let t = std::time::Instant::now();
        let outcome = retag::retag_one(app, &obj_id).await;
        if matches!(outcome, Ok(true)) {
            ran += 1;
            ran_for += t.elapsed();
        }
        let guard = state.db.lock().unwrap();
        let conn = guard.as_ref().ok_or("vault not initialized")?;
        mark(conn, &job_id, outcome.map(|_| ()));
    }
    if ran >= config::RETAG_TIMING_MIN_SAMPLE {
        retag::record_timing(app, ran_for.as_secs_f64() / f64::from(ran));
    }
    Ok(())
}

/// v0.31.23: before a Sync's own drain, give a background drain that is re-tagging the
/// moment to finish its current job (it stops at the next one once `sync_running` is
/// set), up to `RETAG_SYNC_WAIT_MS`. Without it the Sync's drain found the flag taken
/// and returned at once, and a capture made during a long run was clustered unembedded.
/// Only while a re-tag run is waiting; otherwise a Sync starts exactly as before.
/// v0.31.33: and while memo-timing jobs wait, which stop at the next job the same way.
pub(crate) async fn wait_for_retag_to_yield(app: &AppHandle) {
    let state = app.state::<AppState>();
    // Without the model those memos wait for good, and nothing is going over them.
    let has_model = crate::ai::make_generative(app).is_some();
    let waiting = {
        let guard = state.db.lock().unwrap();
        guard
            .as_ref()
            .is_some_and(|c| {
                crate::sync::retag::run_waiting(c) || crate::memo_timings::jobs_waiting(c) || (has_model && crate::memo_cleanup::any_waiting(c))
            })
    };
    if !waiting {
        return;
    }
    let deadline = std::time::Instant::now() + Duration::from_millis(config::RETAG_SYNC_WAIT_MS);
    while state.draining.load(Ordering::SeqCst) && std::time::Instant::now() < deadline {
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
}

/// v0.7.5 (v0.4 D2/D3): drain `embed_image` jobs via the in-process SigLIP2 session.
/// Mirrors `drain_inner`'s embed_text phase, minus the HTTP round trip.
async fn drain_embed_image(app: &AppHandle) -> Result<(), String> {
    let state = app.state::<AppState>();
    if !ensure_image_embedder(app).await {
        return Ok(()); // model not installed — graceful skip, same as other slots
    }

    loop {
        let batch: Vec<(String, String, String)> = {
            let guard = state.db.lock().unwrap();
            let conn = guard.as_ref().ok_or("vault not initialized")?;
            let claimed = claim(conn, "embed_image", 4)?;
            let mut out = Vec::new();
            for (job_id, obj_id) in claimed {
                let path: Option<String> = conn
                    .query_row(
                        "SELECT file_path FROM attachments WHERE object_id = ?1 ORDER BY created_at LIMIT 1",
                        [&obj_id],
                        |r| r.get(0),
                    )
                    .optional()
                    .map_err(|e| e.to_string())?;
                match path {
                    Some(p) => out.push((job_id, obj_id, p)),
                    // Not written yet — retry next drain. It still records a reason,
                    // because after MAX_ATTEMPTS this stops being "not yet" and
                    // becomes a permanent failure someone has to explain.
                    None => mark(
                        conn,
                        &job_id,
                        Err("the image file has not been written to the Vault yet".to_string()),
                    ),
                }
            }
            out
        };
        if batch.is_empty() {
            break;
        }

        let vault = state.vault.lock().unwrap().clone();
        let Some(vault) = vault else { break };
        let bytes_list: Vec<Vec<u8>> = batch
            .iter()
            .map(|(_, _, p)| std::fs::read(vault.join(p)).unwrap_or_default())
            .collect();

        let vectors = {
            let g = state.image_embedder.lock().await;
            let emb = g.as_ref().ok_or("image embedder gone")?;
            emb.embed(&bytes_list)
        };
        let guard = state.db.lock().unwrap();
        let conn = guard.as_ref().ok_or("vault not initialized")?;
        match vectors {
            Ok(vs) => {
                for ((job_id, obj_id, path), vec) in batch.iter().zip(vs.iter()) {
                    write_image_embedding(conn, obj_id, vec)?;
                    conn.execute(
                        "UPDATE objects SET embedded_hash_image = ?1 WHERE id = ?2",
                        params![hash_input(path), obj_id],
                    )
                    .map_err(|e| e.to_string())?;
                    mark(conn, job_id, Ok(()));
                }
            }
            Err(e) => {
                for (job_id, _, _) in &batch {
                    mark(conn, job_id, Err(format!("image embedding failed: {e}")));
                }
                return Err(format!("image embedding failed: {e}"));
            }
        }
    }
    Ok(())
}

async fn drain_title_summary(app: &AppHandle) -> Result<(), String> {
    let state = app.state::<AppState>();
    {
        let mut g = state.generative.lock().await;
        if g.is_none() {
            *g = crate::ai::make_generative(app);
        }
        if g.is_none() {
            return Ok(()); // model not installed — graceful skip
        }
    }
    make_room_for(app, "generative").await;

    let mut cursor = String::new();
    loop {
        let (batch, more): (Vec<(String, String, String)>, bool) = {
            let guard = state.db.lock().unwrap();
            let conn = guard.as_ref().ok_or("vault not initialized")?;
            claim_summary_batch(conn, &mut cursor)?
        };
        if batch.is_empty() {
            if more {
                continue; // a page of finished or failed claims: the next page, lock released
            }
            break;
        }
        // v0.21.5: the batch's calls run `GENERATIVE_PARALLEL` at a time under one guard
        // (the guard protects the `Option`, not the request: `complete_json` takes
        // `&self`). Each answer is written as it lands, under the database lock and
        // never across an await, so a drain cut short loses only the calls in flight;
        // their jobs were never marked and stay `pending`.
        let g = state.generative.lock().await;
        let chat = g.as_ref().ok_or("generative gone")?;
        let mut answers = std::pin::pin!(crate::ai::chat::generative_stream(
            batch,
            |(job_id, obj_id, input)| async move {
                let result = chat
                    .complete_json(
                        crate::ai::prompts::TITLE_SUMMARY_SYSTEM,
                        &input,
                        crate::ai::prompts::TITLE_SUMMARY_SCHEMA,
                    )
                    .await;
                (job_id, obj_id, input, result)
            }
        ));
        while let Some((job_id, obj_id, input, result)) = answers.next().await {
            let guard = state.db.lock().unwrap();
            let conn = guard.as_ref().ok_or("vault not initialized")?;
            match result {
                Ok(v) => {
                    let title = v.get("title").and_then(|t| t.as_str()).unwrap_or("");
                    let summary = v.get("summary").and_then(|s| s.as_str()).unwrap_or("");
                    // D11: ai_title only — never touches the user-owned `title`.
                    apply_summary_answer(conn, &job_id, &obj_id, &input, title, summary);
                }
                Err(e) => fail_summary(conn, &job_id, &obj_id, &input, format!("the generative model failed: {e}")),
            }
        }
    }
    Ok(())
}

/// v0.28 (ADR-0043/0044) — the transcription phase.
///
/// Unlike the other slots this does **not** silently skip when the slot is missing.
/// Two independent downloads make the slot half-installable, and a memo that stays
/// blank because a binary is absent must say so (ADR-0030) rather than look like a
/// memo nobody has got to yet — which is precisely the invisible state this whole
/// line of work exists to end.
async fn drain_transcriptions(app: &AppHandle) -> Result<(), String> {
    let state = app.state::<AppState>();

    // Nothing claimed ⇒ nothing to report, and in particular no reason to complain
    // that the slot is missing on a machine that has no memos waiting.
    {
        let guard = state.db.lock().unwrap();
        let conn = guard.as_ref().ok_or("vault not initialized")?;
        if claim(conn, "transcribe", 1)?.is_empty() {
            return Ok(());
        }
    }

    // Resolve both halves once, up front. `audio_slot_paths` names the missing one.
    if let Err(reason) = crate::models_host::audio_slot_paths(app) {
        let guard = state.db.lock().unwrap();
        let conn = guard.as_ref().ok_or("vault not initialized")?;
        // v0.31.10: through `finish_transcribe_job`, so a draft memo held for this job
        // is still titled, from its draft (ADR-0049's no-audio-slot case).
        for (job_id, obj_id) in claim(conn, "transcribe", 32)? {
            finish_transcribe_job(conn, &job_id, &obj_id, Err(reason.clone()));
        }
        return Ok(());
    }

    {
        let mut t = state.transcriber.lock().await;
        if t.is_none() {
            *t = crate::ai::make_transcriber(app);
        }
        if t.is_none() {
            // v0.31.10: not a silent return. A draft memo's title and embedding are
            // held for this job, so it must end (and release them) like the
            // slot-missing branch above, with the reason on the row (ADR-0030).
            drop(t);
            let guard = state.db.lock().unwrap();
            let conn = guard.as_ref().ok_or("vault not initialized")?;
            for (job_id, obj_id) in claim(conn, "transcribe", 32)? {
                finish_transcribe_job(
                    conn,
                    &job_id,
                    &obj_id,
                    Err(TRANSCRIBER_START_FAILED.to_string()),
                );
            }
            return Ok(());
        }
    }
    make_room_for(app, "transcription").await;

    // One at a time, not a batch: whisper is the heaviest slot in the app and a
    // 28-minute memo is a single job that runs for minutes. Claiming four would
    // only make the failure blast radius bigger.
    let mut next = {
        let guard = state.db.lock().unwrap();
        let conn = guard.as_ref().ok_or("vault not initialized")?;
        claim(conn, "transcribe", 1)?.into_iter().next()
    };
    while let Some((job_id, obj_id)) = next {
        let outcome = transcribe_one(app, &obj_id).await;
        let guard = state.db.lock().unwrap();
        let conn = guard.as_ref().ok_or("vault not initialized")?;
        next = settle_then_claim_next(conn, &job_id, &obj_id, outcome)?;
    }
    Ok(())
}

/// v0.37.2 (review rounds 2–3): the transcription drain's step between two jobs — record this
/// job's end, then claim the next. A job whose end could not be recorded (`finish_transcribe_job`
/// rolled it back) is still pending, and the pass stops (`None`) instead of claiming it again at
/// once, which would repeat its inference in a tight loop; the next drain tries again.
pub(crate) fn settle_then_claim_next(
    conn: &Connection,
    job_id: &str,
    obj_id: &str,
    outcome: Result<(), String>,
) -> Result<Option<(String, String)>, String> {
    if !finish_transcribe_job(conn, job_id, obj_id, outcome) {
        return Ok(None);
    }
    Ok(claim(conn, "transcribe", 1)?.into_iter().next())
}

/// v0.31.31 (ADR-0054): run memo-timing jobs one at a time, read fresh each time (so a
/// Cancel is never outrun), until none are left or `TIMING_PHASE_BUDGET_MS` is spent.
/// A missing audio slot fails each waiting job with the reason (ADR-0030).
///
/// v0.31.33: runs a run's jobs and those queued after a desktop transcript alike, and,
/// like `drain_retags`, never while `sync_running` is set: a Sync's drain skips it and a
/// background drain stops at the next job once a Sync starts.
///
/// v0.40: `for_clean_up` runs only the jobs of memos that wait for the generative model.
async fn drain_memo_timings(app: &AppHandle, for_clean_up: bool) -> Result<(), String> {
    use crate::memo_timings;
    let state = app.state::<AppState>();
    if state.sync_running.load(Ordering::SeqCst) {
        return Ok(());
    }
    {
        let guard = state.db.lock().unwrap();
        let conn = guard.as_ref().ok_or("vault not initialized")?;
        if memo_timings::next_job(conn, &Default::default(), for_clean_up)?.is_none() {
            return Ok(());
        }
    }
    let unavailable = match crate::models_host::audio_slot_paths(app) {
        Err(reason) => Some(reason),
        Ok(_) => {
            let mut t = state.transcriber.lock().await;
            if t.is_none() {
                *t = crate::ai::make_transcriber(app);
            }
            t.is_none().then(|| TRANSCRIBER_START_FAILED.to_string())
        }
    };
    if let Some(reason) = unavailable {
        let guard = state.db.lock().unwrap();
        let conn = guard.as_ref().ok_or("vault not initialized")?;
        let mut seen = std::collections::HashSet::new();
        while let Some((job_id, _)) = memo_timings::next_job(conn, &seen, for_clean_up)? {
            seen.insert(job_id.clone());
            mark(conn, &job_id, Err(reason.clone()));
        }
        return Ok(());
    }
    make_room_for(app, "transcription").await;

    let started = std::time::Instant::now();
    let budget = Duration::from_millis(config::TIMING_PHASE_BUDGET_MS);
    let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();
    while started.elapsed() < budget && !state.sync_running.load(Ordering::SeqCst) {
        let next = {
            let guard = state.db.lock().unwrap();
            let conn = guard.as_ref().ok_or("vault not initialized")?;
            memo_timings::next_job(conn, &seen, for_clean_up)?
        };
        let Some((job_id, obj_id)) = next else { break };
        seen.insert(job_id.clone());
        let outcome = memo_timings::time_one(app, &obj_id).await;
        let guard = state.db.lock().unwrap();
        let conn = guard.as_ref().ok_or("vault not initialized")?;
        memo_timings::finish(conn, &job_id, &obj_id, outcome);
    }
    Ok(())
}

/// Decode one memo's audio and write its transcript.
async fn transcribe_one(app: &AppHandle, obj_id: &str) -> Result<(), String> {
    let state = app.state::<AppState>();
    let pcm = decode_memo_audio(app, obj_id).await?;

    // v0.31.12: a shared voice note captured in `desktop` mode has no length yet.
    // Before transcribing, so a recording with no speech still gets one. Its own
    // block: the database guard must be gone before the `await` below.
    {
        let guard = state.db.lock().unwrap();
        let conn = guard.as_ref().ok_or("no Vault is open")?;
        fill_missing_duration(conn, obj_id, pcm.duration_secs())?;
    }
    transcribe_decoded(app, obj_id, pcm).await
}

/// v0.31.31: read and decode a memo's first audio attachment to 16 kHz mono — the input
/// both the transcribe job and the timing job (`memo_timings`) give whisper-server.
pub(crate) async fn decode_memo_audio(app: &AppHandle, obj_id: &str) -> Result<crate::ai::audio::Pcm, String> {
    let state = app.state::<AppState>();

    let (abs_path, ext) = {
        let guard = state.db.lock().unwrap();
        let conn = guard.as_ref().ok_or("no Vault is open")?;
        let vault = state
            .vault
            .lock()
            .unwrap()
            .clone()
            .ok_or("no Vault is open")?;
        let rel: String = conn
            .query_row(
                "SELECT file_path FROM attachments WHERE object_id = ?1 \
                 AND COALESCE(mime_type,'') LIKE 'audio/%' ORDER BY created_at LIMIT 1",
                [obj_id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .ok_or("this memo has no audio on the desktop — nothing can transcribe it")?;
        let abs = vault.join(&rel);
        let ext = std::path::Path::new(&rel)
            .extension()
            .and_then(|e| e.to_str())
            .map(|s| s.to_ascii_lowercase());
        (abs, ext)
    };

    let bytes = tokio::fs::read(&abs_path)
        .await
        .map_err(|e| format!("could not read the recording: {e}"))?;

    // Decoding is CPU-bound and can run for seconds on a long memo, so it goes to a
    // blocking thread rather than stalling the async runtime the whole app shares.
    tokio::task::spawn_blocking(move || crate::ai::audio::decode_to_mono_16k(bytes, ext.as_deref()))
        .await
        .map_err(|e| format!("the decoder panicked: {e}"))?
}

/// v0.37 (ADR-0060): the language whisper-server decodes this memo in, from the languages
/// the phone fixed when it was captured (`objects.speech_languages`). NULL — a desktop
/// recording, an older phone, a memo from before migration 0034 — is English, as before.
#[cfg_attr(not(test), allow(dead_code))]
pub(crate) fn memo_decode_language(conn: &Connection, obj_id: &str) -> Result<String, String> {
    let stored: Option<String> = conn
        .query_row("SELECT speech_languages FROM objects WHERE id = ?1", [obj_id], |r| r.get(0))
        .optional()
        .map_err(|e| e.to_string())?
        .flatten();
    Ok(crate::ai::transcribe::decode_language(stored.as_deref()))
}

/// v0.37.1 (device run F2): the known languages the memo was captured with
/// (`ai::transcribe::known_languages`); empty for NULL, which decodes in English.
pub(crate) fn memo_languages(conn: &Connection, obj_id: &str) -> Result<Vec<&'static str>, String> {
    let stored: Option<String> = conn
        .query_row("SELECT speech_languages FROM objects WHERE id = ?1", [obj_id], |r| r.get(0))
        .optional()
        .map_err(|e| e.to_string())?
        .flatten();
    Ok(crate::ai::transcribe::known_languages(stored.as_deref()))
}

/// v0.37.2 (the user's decision of 2026-12-21): each wrong-script memo. The count decides whether
/// the script converter (`ai::scripts::convert_script`) is worth building.
const SCRIPT_CHECKS_FILE: &str = "script-checks.jsonl";

/// v0.37.2 (the user's decision of 2026-12-22): each memo whose English was checked against its
/// other language (`ai::heard_language`). A file of its own, so the wrong-script count stays one.
const LANGUAGE_CHECKS_FILE: &str = "language-checks.jsonl";

/// One memo's check, appended as a JSON line to `file` in the app's data folder and logged under
/// `[tag]`. Never fails the job.
fn record_check(app: &AppHandle, tag: &str, file: &str, line: &str) {
    use std::io::Write;
    // `writeln!` on stderr, never `eprintln!`: that panics when stderr is gone, and this runs
    // before the transcript is written.
    let _ = writeln!(std::io::stderr().lock(), "[{tag}] {line}");
    if let Ok(dir) = app.path().app_data_dir() {
        if let Err(e) = append_check(&dir.join(file), line) {
            let _ = writeln!(std::io::stderr().lock(), "[{tag}] could not record the check: {e}");
        }
    }
}

/// One `language-checks.jsonl` line: which language was kept and the numbers that decided it, never
/// the memo's words.
pub(crate) fn language_check_line(obj_id: &str, languages: &[&str], check: &crate::ai::heard_language::LanguageCheck, at: i64) -> String {
    serde_json::json!({
        "at": at,
        "memoId": obj_id,
        "kept": check.kept,
        "other": check.other,
        "englishProbability": check.english_probability,
        "otherProbability": check.other_probability,
        "englishLogprob": check.english_logprob,
        "otherLogprob": check.other_logprob,
        "languages": languages,
    })
    .to_string()
}

/// One `script-checks.jsonl` line: the phone's `ScriptCheckEntry` fields (`scriptChecks.ts`).
pub(crate) fn script_check_line(obj_id: &str, languages: &[&str], check: &crate::ai::scripts::ScriptCheck, at: i64) -> String {
    serde_json::json!({
        "at": at,
        "memoId": obj_id,
        "outcome": check.outcome,
        "firstScript": check.first_script,
        "language": check.language,
        "languages": languages,
    })
    .to_string()
}

pub(crate) fn append_check(path: &std::path::Path, line: &str) -> std::io::Result<()> {
    use std::io::Write;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let mut f = std::fs::OpenOptions::new().create(true).append(true).open(path)?;
    writeln!(f, "{line}")
}

/// The rest of `transcribe_one`, once the audio is decoded.
async fn transcribe_decoded(app: &AppHandle, obj_id: &str, pcm: crate::ai::audio::Pcm) -> Result<(), String> {
    let state = app.state::<AppState>();
    // v0.37: read before the `await` below, in its own block, so the database guard is gone.
    let languages = {
        let guard = state.db.lock().unwrap();
        let conn = guard.as_ref().ok_or("no Vault is open")?;
        memo_languages(conn, obj_id)?
    };
    // v0.31.33: the plain transcript, timestamps off (`Transcriber::transcribe`). v0.37.1 (device
    // run F2): with several languages, decoded in the most probable of the memo's own languages,
    // never one it wasn't captured in (`Transcriber::transcribe_memo`).
    let decode = {
        let mut guard = state.transcriber.lock().await;
        let t = guard.as_mut().ok_or("the transcription slot is not loaded")?;
        t.use_hindi_engine(crate::ai::hindi_engine::files(app)).await;
        t.transcribe_memo(&pcm, &languages).await
    };
    // v0.37.2 (the user's decision of 2026-12-22): a memo Whisper was not sure is English was also
    // decoded in its other language; which one was kept goes into the record.
    if let Some(check) = &decode.language_check {
        record_check(app, "language", LANGUAGE_CHECKS_FILE, &language_check_line(obj_id, &languages, check, now_ms()));
    }
    // v0.37.2 (the user's decision of 2026-12-21): a memo first decoded in the wrong script is
    // counted, rescued or failed, before the result is used.
    if let Some(check) = &decode.script_check {
        record_check(app, "script", SCRIPT_CHECKS_FILE, &script_check_line(obj_id, &languages, check, now_ms()));
    }
    let (transcript, language) = decode.settled?;
    let level = crate::vault::read_config(app).map(|c| c.memo_cleanup).unwrap_or_default();

    if transcript.trim().is_empty() {
        // Not an error the user can act on, but not a success either: writing `""`
        // would mark the memo permanently done and silently unre-tryable.
        //
        // The decoded length is carried because it separates the two causes a bare
        // "no speech" cannot: a genuinely silent recording, and a decode that
        // produced a fraction of the audio it should have. Reading "no speech in
        // 0.4s" against a 28-minute memo names the second one immediately.
        return Err(format!(
            "no speech found in the recording ({:.1}s of audio decoded)",
            pcm.duration_secs()
        ));
    }
    // v0.31.1: Whisper describes a silent or noise-only recording ("*phone rings*",
    // "[BLANK_AUDIO]") rather than returning nothing. Saving that as the transcript
    // marked the memo done for good with a made-up sound as its content.
    if !crate::ai::transcribe::is_speech(&transcript) {
        let heard: String = transcript.trim().chars().take(80).collect();
        return Err(format!(
            "no speech found in the recording ({:.1}s of audio decoded; Whisper heard only \"{heard}\")",
            pcm.duration_secs()
        ));
    }

    // v0.31.10 (ADR-0049): the no-speech returns above leave a draft as it was; this
    // writes the final transcript and `transcript_by = 'desktop'`, never over `'user'`.
    let guard = state.db.lock().unwrap();
    let conn = guard.as_ref().ok_or("no Vault is open")?;
    // v0.31.33 (ADR-0054 amended): no segments; `finish_transcribe_job` queues the job
    // that finds them.
    // v0.40: the Hindi engine's words come with their lines, so there is nothing left to find.
    // The rules know Hindi and English. Whisper punctuates, so what it wrote is gone over only at Accurate; the
    // Hindi engine, the only one that gives lines, does not, so its words get the rules at Balanced as well.
    let tidy = matches!(language.as_str(), "hi" | "en")
        && (level == crate::ai::cleanup::CleanupLevel::Accurate || decode.lines.is_some());
    write_cleaned_transcript(conn, obj_id, &transcript, decode.lines.as_deref(), level, tidy, now_ms())
}

async fn drain_captions(app: &AppHandle) -> Result<(), String> {
    let state = app.state::<AppState>();
    // v0.31.23: nothing to caption ⇒ don't make room. `make_room_for("captioning")`
    // shuts the generative model down, and a re-tag run (phase 6) would then reload it
    // on every drain.
    {
        let guard = state.db.lock().unwrap();
        let conn = guard.as_ref().ok_or("vault not initialized")?;
        if claim(conn, "caption", 1)?.is_empty() {
            return Ok(());
        }
    }
    {
        let mut c = state.captioner.lock().await;
        if c.is_none() {
            *c = crate::ai::make_captioner(app);
        }
        if c.is_none() {
            return Ok(()); // slot not installed — graceful skip
        }
    }
    make_room_for(app, "captioning").await;

    let mut cursor = String::new();
    loop {
        let batch = {
            let guard = state.db.lock().unwrap();
            let conn = guard.as_ref().ok_or("vault not initialized")?;
            claim_caption_batch(conn, &mut cursor)?
        };
        if batch.is_empty() {
            break;
        }
        for (job_id, obj_id) in batch {
            let mut attempted: Option<String> = None;
            let run = caption_one(app, &job_id, &obj_id, &mut attempted).await;
            let drawing = {
                let guard = state.db.lock().unwrap();
                let conn = guard.as_ref().ok_or("vault not initialized")?;
                match run {
                    CaptionRun::Skipped => continue,
                    CaptionRun::Failed => {}
                    CaptionRun::Ran(outcome) => {
                        finish_caption_job(conn, &job_id, &obj_id, attempted.as_deref(), outcome);
                    }
                }
                is_drawing(conn, &obj_id).unwrap_or(false)
            };
            // A terminal failure at dispatch is an event too (review G8): the open drawing
            // stops saying "Reading…".
            if drawing {
                crate::commands::drawings::emit_reading_changed(app, &obj_id);
            }
        }
    }
    Ok(())
}

/// Finish one `caption` job at the picture it read (`attempted`; for other types a constant
/// revision). A drawing picture replaced while the model read the old one leaves the claim
/// pending, uncharged, for the new picture (reviews P2-3, R8, F10, F11): see `settle`.
fn finish_caption_job(conn: &Connection, job_id: &str, obj_id: &str, attempted: Option<&str>, outcome: Result<(), String>) -> Option<Settled> {
    settle_or_fail(conn, job_id, "caption", obj_id, attempted, outcome)
}

/// The drawing picture `caption_one` reads: `(attachment id, file path, mime)`. A lookup
/// error is the job's error (fix round 1, review P2-8): swallowed, it read as "nothing to
/// caption" and the job finished as done.
fn drawing_caption_target(conn: &Connection, obj_id: &str) -> Result<Option<(String, String, String)>, String> {
    conn.query_row(
        "SELECT id, file_path, COALESCE(mime_type,'image/png') FROM attachments \
         WHERE object_id = ?1 AND rendered_from IS NOT NULL AND extracted_text IS NULL",
        [obj_id],
        |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?)),
    )
    .optional()
    .map_err(|e| format!("could not read the drawing's picture: {e}"))
}

/// The captioning prompt for one target of `caption_one`.
///
/// v0.14 D9: image Object ⇒ context is its title (= original filename); inline note
/// attachment ⇒ context names the note it's embedded in. v0.39 (ADR-0057): a drawing's
/// picture gets the drawing prompt, with the drawing's title as context the same way.
fn prompt_for(type_: &str, title: Option<&str>, is_attachment: bool) -> String {
    let title = title.map(str::trim).filter(|t| !t.is_empty());
    if type_ == "canvas_drawing" {
        return crate::ai::prompts::drawing_read_prompt(title);
    }
    let context: Option<String> = if is_attachment {
        title.map(|t| format!("appears in a note titled \"{t}\""))
    } else {
        title.map(str::to_string)
    };
    crate::ai::prompts::caption_prompt(context.as_deref())
}

/// Store one caption and queue what follows from it.
///
/// An inline note image (`att_id` set) keeps it in `extracted_text` only — never an
/// Object (ADR-0001); an image Object's caption becomes its `content` and joins the text
/// space (D4). v0.39: a drawing's picture is an attachment too, so its reading lands in the
/// picture's `extracted_text`; if the picture was replaced while the model read it, the
/// write touches nothing and the new picture's own job reads that one. An image or a drawing
/// then re-runs enrichment (the title and summary, when the Object has none yet).
///
/// v0.39 fix round 1:
/// - The caption and the work it queues commit together (review P2-8). Before, a failed
///   re-embed or enrichment insert was ignored and the job finished as done; a retry would
///   then skip the image, its text already stored. Now any failure rolls the caption back and
///   fails the job, and the retry finds it unread.
/// - **Every new reading of a drawing re-queues its summary** (review P2-4, the parent's
///   decision): the summary would otherwise keep whatever it was first made from (often the
///   title alone), because `enqueue_enrichment` only titles an Object with no AI title. Only
///   the AI fields are rewritten; the user's `title` never is. Not for `ai_enriched_by =
///   'user'` (reserved). A summary still in flight from the older input is dropped when it
///   lands (`apply_summary_answer`).
fn store_caption(
    conn: &Connection,
    type_: &str,
    obj_id: &str,
    att_id: Option<&str>,
    text: &str,
) -> Result<(), String> {
    let tx = conn.unchecked_transaction().map_err(|e| format!("storing the caption failed: {e}"))?;
    let written = match att_id {
        Some(aid) => tx.execute(
            "UPDATE attachments SET extracted_text = ?1 WHERE id = ?2",
            params![text, aid],
        ),
        None => tx.execute(
            "UPDATE objects SET content = ?1 WHERE id = ?2",
            params![text, obj_id],
        ),
    }
    .map_err(|e| format!("storing the caption failed: {e}"))?;
    let follow_up = (|| -> rusqlite::Result<()> {
        enqueue_embed(&tx, obj_id)?;
        if type_ == "image" || type_ == "canvas_drawing" {
            enqueue_enrichment(&tx, obj_id)?; // now has content ⇒ title/summary
        }
        if type_ == "canvas_drawing" && written > 0 {
            tx.execute(
                "INSERT OR IGNORE INTO sync_jobs (id, object_id, job_type, status, attempts, created_at) \
                 SELECT ?1, id, 'title_summary', 'pending', 0, ?2 FROM objects \
                 WHERE id = ?3 AND deleted_at IS NULL AND ai_enriched_by IS NOT 'user'",
                params![Uuid::now_v7().to_string(), now_ms(), obj_id],
            )?;
        }
        Ok(())
    })();
    follow_up.map_err(|e| format!("queueing the work after the caption failed: {e}"))?;
    tx.commit().map_err(|e| format!("storing the caption failed: {e}"))
}

/// Caption an image Object (→ content, D4) or a Note's image attachments
/// (→ attachments.extracted_text, ADR-0001). Chains a re-embed either way.
///
/// v0.14 D9: also fetches `objects.title` so the captioner gets filename/note-title
/// context — otherwise the model never sees a name like `hackerhut.png` at all.
/// Caption one claimed job: bind it (`bind_caption_attempt`, setting `attempted`) under the
/// database lock, release the lock, then read its target and call the model
/// (`caption_target`). The picture can change between the bind and the read; `caption_target`
/// checks the bound revision and `settle` leaves a superseded attempt pending and uncharged.
async fn caption_one(app: &AppHandle, job_id: &str, obj_id: &str, attempted: &mut Option<String>) -> CaptionRun {
    let state = app.state::<AppState>();
    {
        let guard = state.db.lock().unwrap();
        let Some(conn) = guard.as_ref() else { return CaptionRun::Ran(Err("no Vault is open".to_string())) };
        match bind_caption_attempt(conn, job_id, obj_id) {
            Ok(None) => return CaptionRun::Skipped,
            Ok(Some(rev)) => *attempted = rev,
            Err(e) => {
                mark(conn, job_id, Err(e));
                return CaptionRun::Failed;
            }
        }
    }
    CaptionRun::Ran(caption_target(app, obj_id, attempted.as_deref()).await)
}

/// Read and caption `obj_id`'s target. For a drawing, the picture read must be the one the
/// attempt was bound to (`bound`); a newer one leaves the attempt to `settle` as superseded.
async fn caption_target(app: &AppHandle, obj_id: &str, bound: Option<&str>) -> Result<(), String> {
    let state = app.state::<AppState>();

    // Gather targets: (attachment_id or None, abs path, mime)
    let (type_, title, vault, targets): (
        String,
        Option<String>,
        std::path::PathBuf,
        Vec<(Option<String>, String, String)>,
    ) = {
        let guard = state.db.lock().unwrap();
        let Some(conn) = guard.as_ref() else { return Err("no Vault is open".to_string()) };
        let Some(vault) = state.vault.lock().unwrap().clone() else {
            return Err("no Vault is open".to_string());
        };
        let Ok((type_, title)): rusqlite::Result<(String, Option<String>)> = conn.query_row(
            "SELECT type, title FROM objects WHERE id = ?1",
            [obj_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        ) else {
            return Err("the Object no longer exists".to_string());
        };
        let mut targets = Vec::new();
        if type_ == "image" {
            if let Ok(Some((p, m))) = conn
                .query_row(
                    "SELECT file_path, COALESCE(mime_type,'image/png') FROM attachments \
                     WHERE object_id = ?1 ORDER BY created_at LIMIT 1",
                    [obj_id],
                    |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
                )
                .optional()
            {
                targets.push((None, p, m));
            }
        } else if type_ == "canvas_drawing" {
            // v0.39 (ADR-0057): the drawing's picture, never its photos. Its reading goes to
            // the picture's `extracted_text` (the `Some(aid)` write below).
            if let Some((id, p, m)) = drawing_caption_target(conn, obj_id)? {
                if Some(id.as_str()) != bound {
                    // Published between the bind and this read: not this attempt's picture.
                    return Err("the drawing's picture changed before it was read".to_string());
                }
                targets.push((Some(id), p, m));
            }
        } else {
            let Ok(mut stmt) = conn.prepare(
                "SELECT id, file_path, COALESCE(mime_type,'image/png') FROM attachments \
                 WHERE object_id = ?1 AND extracted_text IS NULL AND mime_type LIKE 'image/%'",
            ) else {
                return Err("could not read the Object's attachments".to_string());
            };
            let rows = stmt.query_map([obj_id], |r| {
                Ok((
                    Some(r.get::<_, String>(0)?),
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                ))
            });
            if let Ok(rows) = rows {
                targets.extend(rows.filter_map(|r| r.ok()));
            }
        }
        (type_, title, vault, targets)
    };
    if targets.is_empty() {
        return Ok(()); // nothing to do counts as done
    }

    for (att_id, rel_path, mime) in targets {
        let abs = vault.join(&rel_path);
        let Ok(bytes) = std::fs::read(&abs) else {
            return Err(format!("the image file is missing from the Vault: {rel_path}"));
        };
        let prompt = prompt_for(&type_, title.as_deref(), att_id.is_some());
        let caption = {
            let c = state.captioner.lock().await;
            let Some(cap) = c.as_ref() else {
                return Err("the captioning model is not loaded".to_string());
            };
            cap.caption(&bytes, &mime, &prompt).await
        };
        let text = caption.map_err(|e| format!("the captioning model failed: {e}"))?;

        let guard = state.db.lock().unwrap();
        let Some(conn) = guard.as_ref() else { return Err("no Vault is open".to_string()) };
        store_caption(conn, &type_, obj_id, att_id.as_deref(), &text)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// v0.37.2 (the user's decision of 2026-12-21): a wrong-script memo becomes one JSON line in
    /// `script-checks.jsonl`, in the phone's field names, appended, never replacing earlier ones.
    #[test]
    fn v0_37_2_script_checks_are_appended_one_json_line_each() {
        let dir = std::env::temp_dir().join(format!("tesseract-script-checks-{}", Uuid::now_v7()));
        let path = dir.join("script-checks.jsonl");
        let failed = crate::ai::scripts::ScriptCheck { outcome: "failed", first_script: Some("Arab"), language: "hi".into() };
        let rescued = crate::ai::scripts::ScriptCheck { outcome: "redecoded", first_script: Some("Arab"), language: "hi".into() };
        append_check(&path, &script_check_line("m1", &["en", "hi"], &rescued, 10)).unwrap();
        append_check(&path, &script_check_line("m2", &["en", "hi"], &failed, 20)).unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        let lines: Vec<serde_json::Value> = text.lines().map(|l| serde_json::from_str(l).unwrap()).collect();
        assert_eq!(lines.len(), 2);
        assert_eq!(
            lines[1],
            serde_json::json!({"at": 20, "memoId": "m2", "outcome": "failed", "firstScript": "Arab", "language": "hi", "languages": ["en", "hi"]})
        );
        assert_eq!(lines[0]["outcome"], "redecoded");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// v0.37.2 (the user's decision of 2026-12-22): a memo checked for English becomes one line in
    /// a file of its own, with the numbers that decided it.
    #[test]
    fn v0_37_2_language_checks_say_which_language_was_kept() {
        let check = crate::ai::heard_language::LanguageCheck {
            kept: "hi",
            other: "hi",
            english_probability: 0.466,
            other_probability: 0.488,
            english_logprob: Some(-0.58),
            other_logprob: Some(-0.16),
        };
        let line: serde_json::Value = serde_json::from_str(&language_check_line("m1", &["en", "hi"], &check, 10)).unwrap();
        assert_eq!(
            line,
            serde_json::json!({
                "at": 10, "memoId": "m1", "kept": "hi", "other": "hi", "englishProbability": 0.466, "otherProbability": 0.488,
                "englishLogprob": -0.58, "otherLogprob": -0.16, "languages": ["en", "hi"]
            })
        );
        assert_ne!(LANGUAGE_CHECKS_FILE, SCRIPT_CHECKS_FILE, "the wrong-script count stays its own");
    }
    use crate::test_support::{embedding_vec, make_note, make_object, TestVault};

    // ── v0.28.2: retry, against the partial dedup index ──────────────────────────
    //
    // `idx_sync_jobs_dedup` is `(object_id, job_type) WHERE status = 'pending'`, so a
    // failed job and a pending job for one object coexist happily until something
    // tries to make the failed one pending. That something is `retry_failed`, and
    // when it collided the whole UPDATE rolled back and nothing was retried at all.
    // Reproduced from a real Vault that had four such pairs.

    /// A job row in an explicit state, bypassing `insert_job` so a test can build the
    /// pair the dedup index permits but `retry_failed` could not survive.
    fn put_job(conn: &Connection, object_id: &str, job_type: &str, status: &str, attempts: i64) {
        conn.execute(
            "INSERT INTO sync_jobs (id, object_id, job_type, status, attempts, created_at, last_error)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                uuid::Uuid::now_v7().to_string(),
                object_id,
                job_type,
                status,
                attempts,
                now_ms(),
                if status == "failed" { Some("the model fell over") } else { None },
            ],
        )
        .unwrap();
    }

    /// `make_note` enqueues real jobs of its own; clear them so each test builds the
    /// exact row pair it is about.
    fn clear_jobs(conn: &Connection) {
        conn.execute("DELETE FROM sync_jobs", []).unwrap();
    }

    fn count(conn: &Connection, status: &str) -> i64 {
        conn.query_row(
            "SELECT COUNT(*) FROM sync_jobs WHERE status = ?1",
            params![status],
            |r| r.get(0),
        )
        .unwrap()
    }

    #[test]
    fn v0_28_2_retry_survives_a_failed_job_that_has_a_pending_twin() {
        let v = TestVault::new();
        let id = make_note(&v.conn, "a note the embedder choked on", "body");
        clear_jobs(&v.conn);
        put_job(&v.conn, &id, "embed_text", "failed", 3);
        put_job(&v.conn, &id, "embed_text", "pending", 0);

        let n = retry_failed(&v.conn).expect("retry must not fail on a duplicated job");

        assert_eq!(n, 1, "the failed job should have been retried");
        assert_eq!(count(&v.conn, "failed"), 0, "nothing may be left failed");
        assert_eq!(
            count(&v.conn, "pending"),
            1,
            "the twin is redundant work on the same object and must not survive as a second row",
        );
    }

    /// ADR-0030: the reason survives the move back to `pending`. The twin carries no
    /// history, so keeping *it* and dropping the failed row would silently discard the
    /// only record of why the job died.
    #[test]
    fn v0_28_2_retry_keeps_the_row_that_carries_the_reason() {
        let v = TestVault::new();
        let id = make_note(&v.conn, "a note", "body");
        clear_jobs(&v.conn);
        put_job(&v.conn, &id, "embed_text", "failed", 3);
        put_job(&v.conn, &id, "embed_text", "pending", 0);

        retry_failed(&v.conn).unwrap();

        let err: Option<String> = v
            .conn
            .query_row("SELECT last_error FROM sync_jobs", [], |r| r.get(0))
            .unwrap();
        assert_eq!(err.as_deref(), Some("the model fell over"));
    }

    /// A vault-wide job has a NULL `object_id`, which SQLite treats as distinct in a
    /// unique index — so two of them never collide and neither may be deleted as
    /// though they had.
    #[test]
    fn v0_28_2_retry_leaves_vault_wide_jobs_alone() {
        let v = TestVault::new();
        v.conn
            .execute(
                "INSERT INTO sync_jobs (id, object_id, job_type, status, attempts, created_at)
                 VALUES (?1, NULL, 'purge_trash', 'pending', 0, ?2)",
                params![uuid::Uuid::now_v7().to_string(), now_ms()],
            )
            .unwrap();
        v.conn
            .execute(
                "INSERT INTO sync_jobs (id, object_id, job_type, status, attempts, created_at)
                 VALUES (?1, NULL, 'purge_trash', 'failed', 3, ?2)",
                params![uuid::Uuid::now_v7().to_string(), now_ms()],
            )
            .unwrap();

        retry_failed(&v.conn).unwrap();

        assert_eq!(count(&v.conn, "pending"), 2, "both vault-wide jobs survive");
        assert_eq!(count(&v.conn, "failed"), 0);
    }

    /// The ordinary case still works, and the twin-delete must not eat a pending job
    /// belonging to a *different* object or a different type.
    #[test]
    fn v0_28_2_retry_does_not_touch_unrelated_pending_work() {
        let v = TestVault::new();
        let a = make_note(&v.conn, "a", "body");
        let b = make_note(&v.conn, "b", "body");
        clear_jobs(&v.conn);
        put_job(&v.conn, &a, "embed_text", "failed", 3);
        put_job(&v.conn, &b, "embed_text", "pending", 0);
        put_job(&v.conn, &a, "title_summary", "pending", 0);

        let n = retry_failed(&v.conn).unwrap();

        assert_eq!(n, 1);
        assert_eq!(count(&v.conn, "pending"), 3, "both unrelated jobs plus the retried one");
        assert_eq!(count(&v.conn, "failed"), 0);
    }

    // ── v0.28: the transcription enqueue (ADR-0043) ────────────────────────────
    //
    // The eligibility rule is SQL, so it is tested against a real database rather
    // than a reimplementation of the predicate — the failure mode worth catching is
    // the rule admitting a memo it should not, and a mock of the rule agrees with
    // the rule by construction.

    /// Give `id` an audio attachment and an age, as the phone's sync would.
    fn make_stranded_memo(conn: &Connection, title: &str, modified_at: i64) -> String {
        let id = make_object(conn, "voice_memo", title);
        conn.execute(
            "INSERT INTO attachments (id, object_id, file_path, mime_type, created_at) \
             VALUES (?1, ?2, ?3, 'audio/m4a', ?4)",
            params![
                Uuid::now_v7().to_string(),
                id,
                format!("attachments/{id}.m4a"),
                modified_at
            ],
        )
        .unwrap();
        conn.execute(
            "UPDATE objects SET content = NULL, modified_at = ?1 WHERE id = ?2",
            params![modified_at, id],
        )
        .unwrap();
        id
    }

    fn pending_transcribe_ids(conn: &Connection) -> Vec<String> {
        let mut stmt = conn
            .prepare("SELECT object_id FROM sync_jobs WHERE job_type = 'transcribe'")
            .unwrap();
        let rows = stmt.query_map([], |r| r.get::<_, String>(0)).unwrap();
        let mut v: Vec<String> = rows.filter_map(|r| r.ok()).collect();
        v.sort();
        v
    }

    /// **The bug that migration 0018 exists for, pinned so it cannot come back.**
    ///
    /// `sync_jobs.job_type` carries a CHECK constraint listing every legal value,
    /// and `insert_job` is an `INSERT OR IGNORE` — which swallows a CHECK violation
    /// exactly as quietly as the duplicate it was written to swallow. Before 0018
    /// the enqueue reported the right number of eligible memos and wrote nothing at
    /// all, with no error anywhere.
    ///
    /// Asserting on the *row* rather than on the return value is the whole point:
    /// the return value was already correct while the table stayed empty.
    #[test]
    fn v0_28_the_transcribe_job_type_survives_the_check_constraint() {
        let v = TestVault::new();
        let id = make_object(&v.conn, "voice_memo", "memo");

        insert_job(&v.conn, &id, "transcribe").expect("insert_job must not error");

        let n: i64 = v
            .conn
            .query_row(
                "SELECT COUNT(*) FROM sync_jobs WHERE job_type = 'transcribe' AND object_id = ?1",
                [&id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(n, 1, "the row must actually be there, not merely not error");

        // And the constraint still rejects a value nobody declared, so this test is
        // pinning a specific addition rather than the removal of the guard.
        let bogus = v.conn.execute(
            "INSERT INTO sync_jobs (id, object_id, job_type, status, attempts, created_at) \
             VALUES ('x', ?1, 'not_a_job_type', 'pending', 0, 1)",
            [&id],
        );
        assert!(bogus.is_err(), "the CHECK constraint must still be enforced");
    }

    /// The reported case: a memo from days ago, audio on the desktop, no transcript.
    /// Nothing else in the app will ever enqueue it — it has no `pending_pipeline`
    /// because the pull deliberately never writes one.
    #[test]
    fn v0_28_enqueues_a_memo_whose_audio_outlived_the_phone_that_recorded_it() {
        let v = TestVault::new();
        let now = now_ms();
        let stranded = make_stranded_memo(&v.conn, "8 Sept", now - 9 * 24 * 3600 * 1000);

        let n = enqueue_transcriptions(&v.conn, now).unwrap();
        assert_eq!(n, 1);
        assert_eq!(pending_transcribe_ids(&v.conn), vec![stranded]);
    }

    /// The collision this guard exists to prevent. The desktop cannot see
    /// `wav_path`, so a freshly-recorded memo looks identical to a stranded one —
    /// and transcribing it would race the phone that is working on it right now.
    #[test]
    fn v0_28_leaves_a_freshly_recorded_memo_to_the_phone() {
        let v = TestVault::new();
        let now = now_ms();
        make_stranded_memo(&v.conn, "just now", now - 90_000);

        assert_eq!(enqueue_transcriptions(&v.conn, now).unwrap(), 0);
        assert!(pending_transcribe_ids(&v.conn).is_empty());
    }

    /// The window is a boundary and boundaries are where an off-by-one lives.
    #[test]
    fn v0_28_the_abandonment_window_is_the_boundary_it_claims_to_be() {
        let v = TestVault::new();
        let now = now_ms();
        let cutoff = config::TRANSCRIBE_ABANDONED_AFTER_MS;

        make_stranded_memo(&v.conn, "exactly at the window", now - cutoff);
        assert_eq!(
            enqueue_transcriptions(&v.conn, now).unwrap(),
            0,
            "a memo exactly at the window is not yet abandoned"
        );

        let older = make_stranded_memo(&v.conn, "just past it", now - cutoff - 1);
        assert_eq!(enqueue_transcriptions(&v.conn, now).unwrap(), 1);
        assert_eq!(pending_transcribe_ids(&v.conn), vec![older]);
    }

    /// Three rows that must never be picked up, each for a different reason.
    #[test]
    fn v0_28_refuses_memos_it_cannot_or_must_not_transcribe() {
        let v = TestVault::new();
        let now = now_ms();
        let old = now - 9 * 24 * 3600 * 1000;

        // Already transcribed — re-running would overwrite a good transcript.
        let done = make_stranded_memo(&v.conn, "done", old);
        v.conn
            .execute(
                "UPDATE objects SET content = ?1 WHERE id = ?2",
                params![wrap_plain_text("already transcribed"), done],
            )
            .unwrap();

        // Deleted.
        let deleted = make_stranded_memo(&v.conn, "deleted", old);
        v.conn
            .execute(
                "UPDATE objects SET deleted_at = ?1 WHERE id = ?2",
                params![now, deleted],
            )
            .unwrap();

        // No audio on the desktop at all — the phone died before its first sync.
        // ADR-0043: honestly unrecoverable, and it must not be offered as work.
        make_object(&v.conn, "voice_memo", "no audio anywhere");
        v.conn
            .execute(
                "UPDATE objects SET content = NULL, modified_at = ?1 WHERE title = ?2",
                params![old, "no audio anywhere"],
            )
            .unwrap();

        // A note with an audio attachment is not a voice memo.
        let note = make_note(&v.conn, "a note", "");
        v.conn
            .execute(
                "INSERT INTO attachments (id, object_id, file_path, mime_type, created_at) \
                 VALUES (?1, ?2, 'attachments/x.m4a', 'audio/m4a', ?3)",
                params![Uuid::now_v7().to_string(), note, old],
            )
            .unwrap();
        v.conn
            .execute(
                "UPDATE objects SET content = NULL, modified_at = ?1 WHERE id = ?2",
                params![old, note],
            )
            .unwrap();

        assert_eq!(enqueue_transcriptions(&v.conn, now).unwrap(), 0);
        assert!(pending_transcribe_ids(&v.conn).is_empty());
    }

    /// Whitespace-only content is not a transcript. Without `TRIM`, a memo whose
    /// content is `" "` would look done forever and never be picked up.
    #[test]
    fn v0_28_blank_content_counts_as_no_transcript() {
        let v = TestVault::new();
        let now = now_ms();
        let id = make_stranded_memo(&v.conn, "blank", now - 9 * 24 * 3600 * 1000);
        v.conn
            .execute(
                "UPDATE objects SET content = '   ' WHERE id = ?1",
                params![id],
            )
            .unwrap();

        assert_eq!(enqueue_transcriptions(&v.conn, now).unwrap(), 1);
    }

    /// Running twice must not queue the memo twice — `insert_job`'s dedupe is what
    /// stops every drain pass stacking another copy of a long job.
    #[test]
    fn v0_28_enqueueing_twice_leaves_one_job() {
        let v = TestVault::new();
        let now = now_ms();
        make_stranded_memo(&v.conn, "stranded", now - 9 * 24 * 3600 * 1000);

        enqueue_transcriptions(&v.conn, now).unwrap();
        enqueue_transcriptions(&v.conn, now).unwrap();

        let n: i64 = v
            .conn
            .query_row(
                "SELECT COUNT(*) FROM sync_jobs WHERE job_type = 'transcribe'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(n, 1);
    }

    /// The desktop's transcript must be byte-identical in shape to the phone's, or
    /// every reader of `content` has two shapes to handle. Pinned against
    /// `apps/mobile/src/lib/tiptap.ts`'s `wrapPlainText`.
    #[test]
    fn v0_28_transcript_json_matches_what_the_phone_writes() {
        // Parsed, not string-compared: key order is serde's business, the document
        // structure is what every reader of `content` depends on.
        let doc: serde_json::Value = serde_json::from_str(&wrap_plain_text("  hello  ")).unwrap();
        assert_eq!(
            doc,
            serde_json::json!({
                "type": "doc",
                "content": [{ "type": "paragraph",
                              "content": [{ "type": "text", "text": "hello" }] }]
            }),
            "the transcript must round-trip as one paragraph of trimmed text"
        );
        // An empty transcript yields an empty paragraph, never a text node with an
        // empty string — the phone's shape exactly.
        let empty: serde_json::Value = serde_json::from_str(&wrap_plain_text("   ")).unwrap();
        assert_eq!(
            empty,
            serde_json::json!({
                "type": "doc",
                "content": [{ "type": "paragraph", "content": [] }]
            })
        );
    }

    #[test]
    fn v0_19_5_re_embedding_an_object_overwrites_instead_of_failing() {
        // The bug that stalled a real vault for ten days. `INSERT OR REPLACE` is not
        // honoured by sqlite-vec's vec0 tables — it behaves as a plain INSERT and
        // fails with "UNIQUE constraint failed ... primary key" — so re-embedding an
        // Object that already had an embedding had NEVER worked, in any release.
        // Edit a note, and its re-enqueued job sits at the head of the claim queue
        // failing forever.
        let v = TestVault::new();
        let id = make_note(&v.conn, "T", "body");

        write_embedding(&v.conn, &id, &embedding_vec(&[(0, 1.0)])).expect("first write");
        write_embedding(&v.conn, &id, &embedding_vec(&[(1, 1.0)]))
            .expect("re-embedding an already-embedded Object must succeed");

        // Overwritten, not duplicated — a second row would corrupt every centroid
        // and every nearest-neighbour search that reads this table.
        let rows: i64 = v
            .conn
            .query_row(
                "SELECT COUNT(*) FROM object_embeddings_text_rowids WHERE id = ?1",
                [&id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(rows, 1, "re-embedding must replace the row, not add one");

        // And the value is the new vector, not the old one.
        let json: String = v
            .conn
            .query_row(
                "SELECT vec_to_json(embedding) FROM object_embeddings_text WHERE object_id = ?1",
                [&id],
                |r| r.get(0),
            )
            .unwrap();
        let got: Vec<f32> = serde_json::from_str(&json).unwrap();
        assert_eq!(got[1], 1.0, "the newer vector must win");
        assert_eq!(got[0], 0.0, "the older vector must be gone");
    }

    #[test]
    fn v0_19_5_image_and_tag_embeddings_are_rewritable_too() {
        // Same vec0 constraint, same fix, two more tables. `write_tag_embedding` was
        // a latent copy of the bug: `embed_missing_tags` only writes tags that have
        // no embedding yet, so it never hit the failing path — until something else
        // re-embedded a tag.
        let v = TestVault::new();
        let id = make_object(&v.conn, "image", "photo.png");
        write_image_embedding(&v.conn, &id, &embedding_vec(&[(0, 1.0)])).unwrap();
        write_image_embedding(&v.conn, &id, &embedding_vec(&[(2, 1.0)]))
            .expect("image embeddings must be rewritable");

        v.conn
            .execute("INSERT INTO tags (id, name) VALUES ('tag-1', 'tesseract')", [])
            .unwrap();
        write_tag_embedding(&v.conn, "tag-1", &embedding_vec(&[(0, 1.0)])).unwrap();
        write_tag_embedding(&v.conn, "tag-1", &embedding_vec(&[(3, 1.0)]))
            .expect("tag embeddings must be rewritable");
    }

    #[test]
    fn v0_19_5_flag_guard_releases_on_panic_and_early_return() {
        use std::sync::atomic::AtomicBool;
        let flag = AtomicBool::new(false);

        // Normal claim/release.
        {
            let g = FlagGuard::claim(&flag);
            assert!(g.is_some(), "an unheld flag must be claimable");
            assert!(flag.load(Ordering::SeqCst));
            assert!(
                FlagGuard::claim(&flag).is_none(),
                "a held flag must refuse a second claim"
            );
        }
        assert!(!flag.load(Ordering::SeqCst), "dropping the guard releases the flag");

        // The case that actually bit: the holder dies without returning. The old
        // code cleared the flag on the line *after* the work, so this left it stuck
        // `true` forever and every later drain silently no-opped.
        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _g = FlagGuard::claim(&flag).expect("claimable");
            panic!("drain blew up");
        }));
        assert!(
            !flag.load(Ordering::SeqCst),
            "a panicking holder must not leave the flag claimed"
        );
        assert!(FlagGuard::claim(&flag).is_some(), "and the next drain can still run");
    }

    #[test]
    fn v0_19_5_voice_memo_embeds_its_transcript_not_its_json() {
        // A Voice Memo's `content` is the phone-written Tiptap JSON transcript
        // (v0.18). Embedding it raw fed EmbeddingGemma more punctuation than prose.
        let v = TestVault::new();
        let id = make_object(&v.conn, "voice_memo", "Tesseract spelling mistakes");
        v.conn
            .execute(
                "UPDATE objects SET content = ?1 WHERE id = ?2",
                params![
                    r#"{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"the search box mangles accented words"}]}]}"#,
                    id
                ],
            )
            .unwrap();

        let input = embed_input_for(&v.conn, &id).unwrap().unwrap();
        assert!(input.contains("the search box mangles accented words"), "transcript text survives");
        assert!(input.contains("Tesseract spelling mistakes"), "title still leads the input");
        assert!(!input.contains("\"type\""), "no Tiptap scaffolding reaches the embedder: {input}");
        assert!(!input.contains("paragraph"), "no node names reach the embedder: {input}");
    }

    #[test]
    fn v0_31_1_a_desktop_titled_memo_is_not_overwritten_by_the_phone() {
        let v = TestVault::new();
        let memo = make_object(&v.conn, "voice_memo", "placeholder");
        let drafted = make_object(&v.conn, "voice_memo", "placeholder");
        let note = make_object(&v.conn, "note", "placeholder");
        v.conn
            .execute("UPDATE objects SET ai_enriched_by = 'mobile_draft' WHERE id = ?1", [&drafted])
            .unwrap();
        let read = |id: &str| -> (Option<String>, i64) {
            v.conn
                .query_row("SELECT ai_enriched_by, synced_at FROM objects WHERE id = ?1", [id], |r| {
                    Ok((r.get(0)?, r.get(1)?))
                })
                .unwrap()
        };
        let (_, memo_before) = read(&memo);
        let (_, note_before) = read(&note);

        apply_title_summary(&v.conn, &memo, "Basil watering reminder", "s").unwrap();
        apply_title_summary(&v.conn, &drafted, "Desktop title", "s").unwrap();
        apply_title_summary(&v.conn, &note, "Note title", "s").unwrap();

        let (by, synced) = read(&memo);
        assert_eq!(by.as_deref(), Some("desktop"), "the phone's draft must now yield to it");
        assert!(synced > memo_before, "and the phone must pull it");
        assert_eq!(read(&drafted).0.as_deref(), Some("mobile_draft"), "Sync's tag pass flips a draft, not this");
        let (note_by, note_synced) = read(&note);
        assert_eq!(note_by, None, "only a memo is marked 'desktop'");
        // v0.31.17: but every type is pulled again, or its title never reaches the phone.
        assert!(note_synced > note_before, "a note's desktop title must reach the phone too");

        // The phone's draft then arrives through the ordinary push: it must not win.
        let later = crate::commands::objects::now_ms() + 60_000;
        let push = crate::models::IncomingObject {
            id: memo.clone(),
            r#type: "voice_memo".to_string(),
            source: "capture_stream".to_string(),
            created_at: later,
            modified_at: later,
            ai_title: Some("Water the basil".to_string()),
            ai_summary: Some("draft".to_string()),
            ai_enriched_by: Some("mobile_draft".to_string()),
            ..Default::default()
        };
        let after = crate::commands::objects::upsert_object_core(&v.conn, &push).unwrap();
        assert_eq!(after.ai_title.as_deref(), Some("Basil watering reminder"));
        assert_eq!(after.ai_enriched_by.as_deref(), Some("desktop"));
    }

    #[test]
    fn v0_31_1_a_bookmark_is_embedded_by_the_name_its_card_shows() {
        let v = TestVault::new();
        let id = make_object(&v.conn, "bookmark", "placeholder");
        v.conn
            .execute(
                "UPDATE objects SET title = NULL, ai_title = 'Rick Astley - Never Gonna Give You Up', \
                 content = 'https://youtu.be/dQw4w9WgXcQ' WHERE id = ?1",
                [&id],
            )
            .unwrap();
        let input = embed_input_for(&v.conn, &id).unwrap().unwrap();
        assert!(input.starts_with("Rick Astley - Never Gonna Give You Up"), "the preview's title leads: {input}");
        assert!(input.contains("youtu.be"), "the URL stays: {input}");

        // A user's rename wins over the page title, as on the card.
        v.conn
            .execute("UPDATE objects SET title = 'Song for the party' WHERE id = ?1", [&id])
            .unwrap();
        let input = embed_input_for(&v.conn, &id).unwrap().unwrap();
        assert!(input.starts_with("Song for the party"), "{input}");
        assert!(!input.contains("Rick Astley"), "{input}");
    }

    /// v0.31.3: what the page said and what the user wrote join the name and URL, and a
    /// bookmark with neither keeps v0.31.1's exact input, so the launch backlog doesn't
    /// re-embed every bookmark for nothing.
    #[test]
    fn v0_31_3_a_bookmark_is_embedded_with_its_description_and_comment() {
        let v = TestVault::new();
        let id = make_object(&v.conn, "bookmark", "placeholder");
        v.conn
            .execute(
                "UPDATE objects SET title = NULL, ai_title = 'A talk', content = 'https://example.com/talk' WHERE id = ?1",
                [&id],
            )
            .unwrap();
        assert_eq!(embed_input_for(&v.conn, &id).unwrap().unwrap(), "A talk https://example.com/talk");

        v.conn
            .execute(
                "INSERT INTO object_ext_bookmark (object_id, page_description, comment) \
                 VALUES (?1, 'On spaced repetition.', NULL)",
                [&id],
            )
            .unwrap();
        assert_eq!(
            embed_input_for(&v.conn, &id).unwrap().unwrap(),
            "A talk https://example.com/talk\nOn spaced repetition."
        );

        v.conn
            .execute("UPDATE object_ext_bookmark SET comment = ' for the study group ' WHERE object_id = ?1", [&id])
            .unwrap();
        assert_eq!(
            embed_input_for(&v.conn, &id).unwrap().unwrap(),
            "A talk https://example.com/talk\nOn spaced repetition.\nfor the study group"
        );
    }

    #[test]
    fn v0_31_1_the_launch_backlog_re_embeds_a_bookmark_embedded_from_its_url() {
        // A Vault from before the fix holds bookmarks whose embedded_hash is the bare
        // URL's. The backlog (every launch) must notice the input changed.
        let v = TestVault::new();
        let id = make_object(&v.conn, "bookmark", "placeholder");
        v.conn
            .execute(
                "UPDATE objects SET title = NULL, ai_title = 'BBC - Home', content = 'http://www.bbc.co.uk', \
                 embedded_hash = ?1 WHERE id = ?2",
                params![hash_input("http://www.bbc.co.uk"), id],
            )
            .unwrap();
        clear_jobs(&v.conn);
        enqueue_backlog(&v.conn).unwrap();
        let pending: i64 = v
            .conn
            .query_row(
                "SELECT COUNT(*) FROM sync_jobs WHERE object_id = ?1 AND job_type = 'embed_text' AND status = 'pending'",
                [&id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(pending, 1);
    }

    #[test]
    fn v0_4_hash_input_stable_and_content_sensitive() {
        let h1 = hash_input("hello world");
        let h2 = hash_input("hello world");
        let h3 = hash_input("hello there");
        assert_eq!(h1, h2, "same input hashes identically");
        assert_ne!(h1, h3, "different input hashes differently");
    }

    #[test]
    fn v0_4_embed_input_for_reflects_content_change() {
        let v = TestVault::new();
        let id = make_note(&v.conn, "Title", "body one");
        let input1 = embed_input_for(&v.conn, &id).unwrap().unwrap();
        assert!(input1.contains("body one"));

        v.conn
            .execute("UPDATE objects SET content = ?1 WHERE id = ?2", params!["body two", id])
            .unwrap();
        let input2 = embed_input_for(&v.conn, &id).unwrap().unwrap();
        assert!(input2.contains("body two"));
        assert_ne!(input1, input2);
    }

    #[test]
    fn v0_4_enqueue_embed_dedupes_pending_jobs() {
        let v = TestVault::new();
        let id = make_note(&v.conn, "T", "some body text");
        enqueue_embed(&v.conn, &id).unwrap();
        enqueue_embed(&v.conn, &id).unwrap();
        let count: i64 = v
            .conn
            .query_row(
                "SELECT COUNT(*) FROM sync_jobs WHERE object_id = ?1 AND job_type = 'embed_text' AND status = 'pending'",
                [&id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(count, 1, "repeated enqueue for unchanged content must not create duplicate pending jobs");
    }

    #[test]
    fn v0_4_write_embedding_vec0_roundtrip() {
        let v = TestVault::new();
        let id = make_object(&v.conn, "note", "A");
        let vec = embedding_vec(&[(0, 1.0)]);
        write_embedding(&v.conn, &id, &vec).unwrap();

        let json: String = v
            .conn
            .query_row("SELECT vec_to_json(embedding) FROM object_embeddings_text WHERE object_id = ?1", [&id], |r| {
                r.get(0)
            })
            .unwrap();
        let round: Vec<f32> = serde_json::from_str(&json).unwrap();
        assert_eq!(round.len(), 768);
        assert_eq!(round[0], 1.0);
    }

    #[test]
    fn v0_5_flatten_tiptap_extracts_nested_text() {
        let doc = serde_json::json!({
            "type": "doc",
            "content": [
                {"type": "paragraph", "content": [{"type": "text", "text": "hello"}]},
                {"type": "blockquote", "content": [{"type": "paragraph", "content": [{"type": "text", "text": "world"}]}]}
            ]
        });
        let flat = flatten_tiptap(&doc.to_string());
        assert!(flat.contains("hello"));
        assert!(flat.contains("world"));
    }

    #[test]
    fn v0_5_flatten_tiptap_falls_back_to_raw_on_non_json() {
        assert_eq!(flatten_tiptap("  plain text  "), "plain text");
    }

    /// v0.31.1: the name inside a wikilink is part of the note's searchable text.
    #[test]
    fn v0_31_1_a_wikilinks_label_is_in_the_flattened_text() {
        let doc = serde_json::json!({
            "type": "doc",
            "content": [{"type": "paragraph", "content": [
                {"type": "text", "text": "This links to "},
                {"type": "wikilink", "attrs": {"objectId": "0199", "label": "Hypercube - Wikipedia"}},
                {"type": "text", "text": " and done."}
            ]}]
        });
        let flat = flatten_tiptap(&doc.to_string());
        let words: Vec<&str> = flat.split_whitespace().collect();
        assert_eq!(words.join(" "), "This links to Hypercube - Wikipedia and done.");
    }

    /// Read one job's terminal state: (status, attempts, last_error).
    fn job_state(conn: &Connection, job_id: &str) -> (String, i64, Option<String>) {
        conn.query_row(
            "SELECT status, attempts, last_error FROM sync_jobs WHERE id = ?1",
            [job_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .unwrap()
    }

    fn one_job_id(conn: &Connection, object_id: &str) -> String {
        conn.query_row(
            "SELECT id FROM sync_jobs WHERE object_id = ?1 LIMIT 1",
            [object_id],
            |r| r.get(0),
        )
        .unwrap()
    }

    #[test]
    fn v0_20_5_a_failure_records_its_reason_and_when() {
        let v = TestVault::new();
        let id = make_note(&v.conn, "T", "body");
        enqueue_embed(&v.conn, &id).unwrap();
        let job = one_job_id(&v.conn, &id);

        mark(&v.conn, &job, Err("input (3983 tokens) is too large".to_string()));

        let (status, attempts, err) = job_state(&v.conn, &job);
        assert_eq!(status, "pending", "one failure is not yet terminal");
        assert_eq!(attempts, 1);
        assert_eq!(err.as_deref(), Some("input (3983 tokens) is too large"));
        let failed_at: Option<i64> = v
            .conn
            .query_row("SELECT last_failed_at FROM sync_jobs WHERE id = ?1", [&job], |r| r.get(0))
            .unwrap();
        assert!(failed_at.unwrap_or(0) > 0, "a failure must be timestamped");
    }

    #[test]
    fn v0_20_5_the_reason_survives_burning_every_attempt() {
        let v = TestVault::new();
        let id = make_note(&v.conn, "T", "body");
        enqueue_embed(&v.conn, &id).unwrap();
        let job = one_job_id(&v.conn, &id);

        for _ in 0..config::MAX_ATTEMPTS {
            mark(&v.conn, &job, Err("the model is down".to_string()));
        }

        let (status, attempts, err) = job_state(&v.conn, &job);
        assert_eq!(status, "failed");
        assert_eq!(attempts, config::MAX_ATTEMPTS);
        assert_eq!(
            err.as_deref(),
            Some("the model is down"),
            "the terminal state is exactly where the reason matters most"
        );
    }

    /// The invariant the whole phase rests on. "Retry failed" and the launch
    /// auto-retry both move the row back to `pending`; if either wiped the reason,
    /// the rail badge would blank and the Job queue would be describing a job it
    /// could no longer explain — which is the silence being fixed.
    #[test]
    fn v0_20_5_retry_keeps_the_reason_and_only_success_clears_it() {
        let v = TestVault::new();
        let id = make_note(&v.conn, "T", "body");
        enqueue_embed(&v.conn, &id).unwrap();
        let job = one_job_id(&v.conn, &id);
        for _ in 0..config::MAX_ATTEMPTS {
            mark(&v.conn, &job, Err("embedding failed".to_string()));
        }

        let n = retry_failed(&v.conn).unwrap();
        assert_eq!(n, 1);
        let (status, attempts, err) = job_state(&v.conn, &job);
        assert_eq!(status, "pending");
        assert_eq!(attempts, 0, "a retry restores the attempt budget");
        assert_eq!(err.as_deref(), Some("embedding failed"), "the reason must survive a retry");

        mark(&v.conn, &job, Ok(()));
        let (status, _, err) = job_state(&v.conn, &job);
        assert_eq!(status, "done");
        assert_eq!(err, None, "success is the only thing that clears the reason");
    }

    /// v0.20.3 was caused by unbounded model text reaching somewhere that assumed
    /// it was short. The column that records those failures does not repeat it.
    #[test]
    fn v0_20_5_a_huge_error_is_capped_before_it_is_stored() {
        let v = TestVault::new();
        let id = make_note(&v.conn, "T", "body");
        enqueue_embed(&v.conn, &id).unwrap();
        let job = one_job_id(&v.conn, &id);

        mark(&v.conn, &job, Err("e".repeat(ERROR_MAX_CHARS * 4)));

        let (_, _, err) = job_state(&v.conn, &job);
        assert_eq!(err.unwrap().chars().count(), ERROR_MAX_CHARS);
    }

    /// v0.31.1: a manual "Fetch preview" that worked closes the automatic job it did the
    /// work of, so its old failure stops showing in Background work and on the badge.
    #[test]
    fn v0_31_1_settle_jobs_closes_a_failed_preview_job() {
        let v = TestVault::new();
        let id = make_object(&v.conn, "bookmark", "placeholder");
        v.conn.execute("UPDATE objects SET title = NULL, ai_title = NULL WHERE id = ?1", [&id]).unwrap();
        insert_job(&v.conn, &id, "fetch_link_preview").unwrap();
        let job: String = v
            .conn
            .query_row("SELECT id FROM sync_jobs WHERE object_id = ?1 AND job_type = 'fetch_link_preview'", [&id], |r| r.get(0))
            .unwrap();
        for _ in 0..config::MAX_ATTEMPTS {
            mark(&v.conn, &job, Err("refusing to preview 127.0.0.1".into()));
        }
        assert_eq!(job_state(&v.conn, &job).0, "failed");

        settle_jobs(&v.conn, &id, "fetch_link_preview");

        let (status, _, err) = job_state(&v.conn, &job);
        assert_eq!(status, "done");
        assert_eq!(err, None, "success clears the reason");
        assert_eq!(failed_count_core(&v.conn).unwrap(), 0);
    }

    /// v0.31.1: a job whose Object is in the Trash is not "in progress" and not
    /// "failed": `claim` never takes it, so counting it held the Inbox's work pill at
    /// "1 in progress" until the purge. A Vault-wide job (no Object) still counts.
    #[test]
    fn v0_31_1_a_trashed_objects_jobs_are_not_counted() {
        let v = TestVault::new();
        let live = make_note(&v.conn, "Live", "body");
        let gone = make_note(&v.conn, "Gone", "other body");
        enqueue_embed(&v.conn, &live).unwrap();
        enqueue_embed(&v.conn, &gone).unwrap();
        v.conn
            .execute(
                "INSERT INTO sync_jobs (id, object_id, job_type, status, attempts, created_at) \
                 VALUES ('vault-wide', NULL, 'purge_trash', 'pending', 0, 0)",
                [],
            )
            .unwrap();
        let pending_for = |id: &str| -> i64 {
            v.conn
                .query_row("SELECT COUNT(*) FROM sync_jobs WHERE status = 'pending' AND object_id = ?1", [id], |r| r.get(0))
                .unwrap()
        };
        let live_pending = pending_for(&live);
        assert!(live_pending > 0 && pending_for(&gone) > 0, "both notes have pending jobs");

        v.conn.execute("UPDATE objects SET deleted_at = 1 WHERE id = ?1", [&gone]).unwrap();

        assert_eq!(pending_count_core(&v.conn).unwrap(), live_pending + 1, "the live note's jobs + the vault-wide one");
        let summary_pending: i64 = crate::commands::system::queue_summary_core(&v.conn)
            .unwrap()
            .iter()
            .filter(|r| r.status == "pending")
            .map(|r| r.count)
            .sum();
        assert_eq!(summary_pending, live_pending + 1, "the work pill reads this");
    }

    /// v0.31.1: "Retry failed" leaves a trashed Object's failed job where it is (it could
    /// never be claimed), the failure isn't listed or counted, and restoring the Object
    /// brings it back so it can be retried then.
    #[test]
    fn v0_31_1_retry_failed_leaves_a_trashed_objects_failure_alone() {
        let v = TestVault::new();
        let live = make_note(&v.conn, "Live", "body");
        let gone = make_note(&v.conn, "Gone", "other body");
        enqueue_embed(&v.conn, &live).unwrap();
        enqueue_embed(&v.conn, &gone).unwrap();
        v.conn.execute("UPDATE sync_jobs SET status = 'failed', attempts = 3", []).unwrap();
        let jobs_of = |id: &str, status: &str| -> i64 {
            v.conn
                .query_row("SELECT COUNT(*) FROM sync_jobs WHERE object_id = ?1 AND status = ?2", [id, status], |r| r.get(0))
                .unwrap()
        };
        let (live_n, gone_n) = (jobs_of(&live, "failed"), jobs_of(&gone, "failed"));
        assert!(live_n > 0 && gone_n > 0);
        v.conn.execute("UPDATE objects SET deleted_at = 1 WHERE id = ?1", [&gone]).unwrap();

        assert_eq!(failed_count_core(&v.conn).unwrap(), live_n);
        let listed = crate::commands::system::failed_jobs_core(&v.conn).unwrap();
        assert_eq!(listed.len() as i64, live_n);
        assert!(listed.iter().all(|j| j.object_id.as_deref() == Some(live.as_str())), "only the live note's failures are listed");

        retry_failed(&v.conn).unwrap();
        assert_eq!(jobs_of(&gone, "failed"), gone_n, "a trashed Object's jobs are not re-queued");
        assert_eq!(jobs_of(&live, "pending"), live_n, "the live note's jobs are");
        assert_eq!(failed_count_core(&v.conn).unwrap(), 0);

        v.conn.execute("UPDATE objects SET deleted_at = NULL WHERE id = ?1", [&gone]).unwrap();
        assert_eq!(failed_count_core(&v.conn).unwrap(), gone_n, "restored, its failures show again");
    }

    /// v0.31.1: two failed rows for one job (the backlog re-queued it, it failed again)
    /// must not stop "Retry failed". Moving both to `pending` broke the unique index and
    /// rolled back everything, and each launch added another failed row.
    #[test]
    fn v0_31_1_retry_failed_survives_a_job_that_failed_twice() {
        let v = TestVault::new();
        let obj = make_note(&v.conn, "Dead link", "body");
        let other = make_note(&v.conn, "Other", "other body");
        for (i, (id, err, at)) in [(&obj, "old reason", 100), (&obj, "newest reason", 300), (&obj, "middle", 200), (&other, "its own", 50)]
            .iter()
            .enumerate()
        {
            v.conn
                .execute(
                    "INSERT INTO sync_jobs (id, object_id, job_type, status, attempts, created_at, last_error, last_failed_at) \
                     VALUES (?1, ?2, 'fetch_link_preview', 'failed', 3, 0, ?3, ?4)",
                    params![format!("job-{i}"), id, err, at],
                )
                .unwrap();
        }

        let n = retry_failed(&v.conn).expect("retry must not roll back on duplicate failures");
        assert_eq!(n, 2, "one job per Object goes back to pending");
        let rows: Vec<(String, String, Option<String>)> = {
            let mut stmt = v.conn
                .prepare("SELECT object_id, status, last_error FROM sync_jobs WHERE job_type = 'fetch_link_preview' ORDER BY object_id = ?1 DESC")
                .unwrap();
            stmt.query_map([&obj], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).unwrap().map(|r| r.unwrap()).collect()
        };
        assert_eq!(rows.len(), 2, "the older duplicates are gone: {rows:?}");
        assert_eq!(rows[0], (obj.clone(), "pending".to_string(), Some("newest reason".to_string())));
        assert_eq!(rows[1].1, "pending");
    }

    /// Migration 0013 adds the columns and backfills nothing — a job that failed
    /// before this version reads as "failed, reason not recorded", which is true.
    /// Inventing a placeholder would put words in the pipeline's mouth.
    #[test]
    fn v0_20_5_migration_backfills_no_reason() {
        let v = TestVault::new();
        let id = make_note(&v.conn, "T", "body");
        enqueue_embed(&v.conn, &id).unwrap();
        let job = one_job_id(&v.conn, &id);
        v.conn
            .execute("UPDATE sync_jobs SET status = 'failed', attempts = 3 WHERE id = ?1", [&job])
            .unwrap();

        let (status, _, err) = job_state(&v.conn, &job);
        assert_eq!(status, "failed");
        assert_eq!(err, None, "a pre-v0.20.5 failure has no recorded reason, and must not gain a fake one");
    }

    #[test]
    fn v0_5_enqueue_enrichment_dedupes() {
        let v = TestVault::new();
        let id = make_object(&v.conn, "image", "photo");
        enqueue_enrichment(&v.conn, &id).unwrap();
        enqueue_enrichment(&v.conn, &id).unwrap();
        let count: i64 = v
            .conn
            .query_row(
                "SELECT COUNT(*) FROM sync_jobs WHERE object_id = ?1 AND job_type = 'caption' AND status = 'pending'",
                [&id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(count, 1);
    }

    /// v0.12 D5: a `mobile_draft` object must get a `title_summary` job even though
    /// it already has an `ai_title` — the desktop pass has to overwrite the on-device
    /// draft, not skip it like the ordinary "already titled" case does.
    #[test]
    fn v0_12_enqueue_enrichment_reruns_title_summary_for_mobile_draft() {
        let v = TestVault::new();
        let id = make_note(&v.conn, "Voice memo", "transcript body");
        v.conn
            .execute(
                "UPDATE objects SET ai_title = 'Draft title', ai_enriched_by = 'mobile_draft' WHERE id = ?1",
                [&id],
            )
            .unwrap();
        enqueue_enrichment(&v.conn, &id).unwrap();
        let count: i64 = v
            .conn
            .query_row(
                "SELECT COUNT(*) FROM sync_jobs WHERE object_id = ?1 AND job_type = 'title_summary' AND status = 'pending'",
                [&id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(count, 1, "mobile_draft objects must be re-enqueued for desktop title/summary refinement");
    }

    /// A `desktop`-enriched object (already refined) must NOT be re-enqueued just
    /// because it has an `ai_title` — only the `mobile_draft` state re-triggers.
    #[test]
    fn v0_12_enqueue_enrichment_skips_already_desktop_enriched() {
        let v = TestVault::new();
        // make_note's own insert already enqueues a title_summary job (ai_title was
        // NULL at creation) — mark it done so it doesn't mask what THIS call does.
        let id = make_note(&v.conn, "Note", "body");
        v.conn
            .execute("UPDATE sync_jobs SET status = 'done' WHERE object_id = ?1", [&id])
            .unwrap();
        v.conn
            .execute(
                "UPDATE objects SET ai_title = 'Real title', ai_enriched_by = 'desktop' WHERE id = ?1",
                [&id],
            )
            .unwrap();
        enqueue_enrichment(&v.conn, &id).unwrap();
        let count: i64 = v
            .conn
            .query_row(
                "SELECT COUNT(*) FROM sync_jobs WHERE object_id = ?1 AND job_type = 'title_summary' AND status = 'pending'",
                [&id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(count, 0, "an already desktop-enriched object should not be re-enqueued");
    }

    #[test]
    fn v0_13_flatten_markdown_strips_syntax_keeps_words() {
        let md = "# Heading One\n\n**bold** and *italic* and __also bold__ and _also italic_ and ~~gone~~.\n\n\
                   - bullet one\n1. ordered one\n\n> quoted line\n\n```\ncode line\n```\n\n\
                   inline `snippet` here.\n\n[[tsr:obj-1|Known Note]] and ![pic](tsr-att://att-1).\n\n---\n";
        let flat = flatten_markdown(md);

        for leftover in ["#", "**", "__", "~~", "```", "> ", "- bullet", "1. ordered"] {
            assert!(!flat.contains(leftover), "leftover markdown syntax `{leftover}` in: {flat}");
        }
        for word in [
            "Heading One",
            "bold",
            "italic",
            "also bold",
            "also italic",
            "gone",
            "bullet one",
            "ordered one",
            "quoted line",
            "code line",
            "snippet",
            "Known Note",
            "pic",
        ] {
            assert!(flat.contains(word), "expected word `{word}` to survive flattening: {flat}");
        }
        assert!(!flat.contains("tsr:"), "tsr: micro-syntax must be fully stripped: {flat}");
        assert!(!flat.contains("tsr-att://"), "tsr-att micro-syntax must be fully stripped: {flat}");
    }

    #[test]
    fn v0_13_embed_input_for_branches_on_content_format() {
        use crate::test_support::make_note_with_format;

        let v = TestVault::new();
        let md_body = "# Title\n\nSome **bold** markdown body with a [[tsr:obj-1|Link]].";
        let md_id = make_note_with_format(&v.conn, "MD Note", md_body, "markdown", "import");
        let md_input = embed_input_for(&v.conn, &md_id).unwrap().unwrap();
        assert!(md_input.contains("Some"));
        assert!(md_input.contains("bold"));
        assert!(md_input.contains("Link"));
        assert!(!md_input.contains('#'), "markdown note must go through flatten_markdown, not flatten_tiptap: {md_input}");
        assert!(!md_input.contains("**"));

        let tiptap_body = serde_json::json!({
            "type": "doc",
            "content": [
                {"type": "paragraph", "content": [{"type": "text", "text": "plain tiptap body"}]}
            ]
        })
        .to_string();
        let tiptap_id = make_note_with_format(&v.conn, "TT Note", &tiptap_body, "tiptap", "user");
        let tiptap_input = embed_input_for(&v.conn, &tiptap_id).unwrap().unwrap();
        assert!(tiptap_input.contains("plain tiptap body"));
        assert!(!tiptap_input.contains("\"type\""), "tiptap note must go through flatten_tiptap, not raw JSON: {tiptap_input}");
    }

    // ── v0.31.10 (ADR-0049): the desktop finalises a phone draft transcript ─────────

    /// A draft memo as the phone's push leaves it (content, `mobile_draft`), with its
    /// clocks pinned so a test can see which one moved.
    fn draft_memo(conn: &Connection, words: &str) -> String {
        let id = make_object(conn, "voice_memo", "Voice memo (0:05)");
        conn.execute(
            "UPDATE objects SET content = ?1, transcript_by = 'mobile_draft', \
               ai_title = 'Draft title', ai_enriched_by = 'mobile_draft', \
               modified_at = 1000, synced_at = 0 WHERE id = ?2",
            params![wrap_plain_text(words), id],
        )
        .unwrap();
        clear_jobs(conn);
        id
    }

    #[test]
    fn v0_37_partial_memos_reject_queued_and_in_flight_titles() {
        let v = TestVault::new();
        let id = draft_memo(&v.conn, "A memo cut short.");
        insert_job(&v.conn, &id, "title_summary").unwrap();
        let (job, _, sent) = claim_summary_batch(&v.conn, &mut String::new()).unwrap().0.pop().unwrap();
        v.conn.execute("UPDATE objects SET transcript_by = 'mobile_partial' WHERE id = ?1", [&id]).unwrap();

        apply_summary_answer(&v.conn, &job, &id, &sent, "Wrong title", "Wrong summary");
        let title: String = v.conn.query_row("SELECT ai_title FROM objects WHERE id = ?1", [&id], |r| r.get(0)).unwrap();
        assert_eq!(title, "Draft title");
        insert_job(&v.conn, &id, "title_summary").unwrap();
        assert!(claim_summary_batch(&v.conn, &mut String::new()).unwrap().0.is_empty());
        assert_eq!(pending_of(&v.conn, &id, "title_summary"), 0);
    }

    fn clocks(conn: &Connection, id: &str) -> (i64, i64, Option<String>, Option<String>) {
        conn.query_row(
            "SELECT modified_at, synced_at, content, transcript_by FROM objects WHERE id = ?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .unwrap()
    }

    fn pending_of(conn: &Connection, id: &str, job_type: &str) -> i64 {
        conn.query_row(
            "SELECT COUNT(*) FROM sync_jobs WHERE object_id = ?1 AND job_type = ?2 AND status = 'pending'",
            params![id, job_type],
            |r| r.get(0),
        )
        .unwrap()
    }

    /// Different words are a content edit: `modified_at` moves (past the phone's own
    /// clock, so the phone's last-write-wins takes it) and the owner becomes 'desktop'.
    #[test]
    fn v0_31_10_a_changed_transcript_bumps_modified_at() {
        let v = TestVault::new();
        let id = draft_memo(&v.conn, "I'm going to go.");
        v.conn.execute("UPDATE objects SET modified_at = 5000 WHERE id = ?1", [&id]).unwrap();

        write_desktop_transcript(&v.conn, &id, "Queue growth test. Water the fern.", 2000).unwrap();

        let (modified, synced, content, by) = clocks(&v.conn, &id);
        assert_eq!(content.as_deref(), Some(wrap_plain_text("Queue growth test. Water the fern.").as_str()));
        assert_eq!(by.as_deref(), Some("desktop"));
        assert_eq!(modified, 5001, "newer than the phone's modified_at, even with the desktop clock behind");
        assert_eq!(synced, 0, "a content edit moves the content clock, not synced_at");
    }

    /// The same words are not a content edit, but the phone must still see the new
    /// owner, so `synced_at` moves via `next_watermark` and the memo isn't re-dated.
    #[test]
    fn v0_31_10_an_identical_transcript_bumps_synced_at_not_modified_at() {
        let v = TestVault::new();
        let id = draft_memo(&v.conn, "Water the fern.");

        write_desktop_transcript(&v.conn, &id, "  Water the fern. ", now_ms()).unwrap();

        let (modified, synced, content, by) = clocks(&v.conn, &id);
        assert_eq!(by.as_deref(), Some("desktop"), "the owner changes whether or not the text did");
        assert_eq!(modified, 1000, "same words: not re-dated");
        assert!(synced > 1000, "but the pull must carry the new owner (synced_at {synced})");
        assert_eq!(content.as_deref(), Some(wrap_plain_text("Water the fern.").as_str()));
    }

    /// Nothing automatic overwrites a transcript the user edited.
    #[test]
    fn v0_31_10_a_user_transcript_is_never_written() {
        let v = TestVault::new();
        let id = draft_memo(&v.conn, "what I typed");
        v.conn.execute("UPDATE objects SET transcript_by = 'user' WHERE id = ?1", [&id]).unwrap();
        let before = clocks(&v.conn, &id);

        write_desktop_transcript(&v.conn, &id, "what whisper heard", now_ms()).unwrap();
        assert_eq!(clocks(&v.conn, &id), before, "content, owner and both clocks untouched");
        write_desktop_transcript(&v.conn, &id, "what I typed", now_ms()).unwrap();
        assert_eq!(clocks(&v.conn, &id), before, "the same-words branch doesn't touch it either");
    }

    /// ADR-0043's trigger-1 memos (no transcript, the desktop transcribes) are
    /// 'desktop' too.
    #[test]
    fn v0_31_10_a_memo_with_no_transcript_is_marked_desktop() {
        let v = TestVault::new();
        let id = make_stranded_memo(&v.conn, "8 Sept", 1000);

        write_desktop_transcript(&v.conn, &id, "Pick up the dry cleaning.", 2000).unwrap();

        let (modified, _, content, by) = clocks(&v.conn, &id);
        assert_eq!(content.as_deref(), Some(wrap_plain_text("Pick up the dry cleaning.").as_str()));
        assert_eq!(by.as_deref(), Some("desktop"));
        assert_eq!(modified, 2000);
    }

    /// The enrichment a draft held is enqueued when its `transcribe` job ends: on
    /// success (from the desktop's text), and on failure too (from the draft), so no
    /// memo is left untitled because the desktop couldn't transcribe it.
    #[test]
    fn v0_31_10_the_held_enrichment_runs_after_the_job_success_or_failure() {
        let v = TestVault::new();
        for failed in [false, true] {
            let id = draft_memo(&v.conn, "draft words");
            insert_job(&v.conn, &id, "transcribe").unwrap();
            let job_id: String = v
                .conn
                .query_row("SELECT id FROM sync_jobs WHERE object_id = ?1", [&id], |r| r.get(0))
                .unwrap();
            assert_eq!(pending_of(&v.conn, &id, "title_summary"), 0);

            let outcome = if failed {
                Err("the audio slot is not installed".to_string())
            } else {
                write_desktop_transcript(&v.conn, &id, "the final words", now_ms())
            };
            finish_transcribe_job(&v.conn, &job_id, &id, outcome);

            assert_eq!(pending_of(&v.conn, &id, "title_summary"), 1, "failed={failed}: title enqueued");
            assert_eq!(pending_of(&v.conn, &id, "embed_text"), 1, "failed={failed}: embedding enqueued");
            let (status, error): (String, Option<String>) = v
                .conn
                .query_row("SELECT status, last_error FROM sync_jobs WHERE id = ?1", [&job_id], |r| {
                    Ok((r.get(0)?, r.get(1)?))
                })
                .unwrap();
            if failed {
                assert_eq!(error.as_deref(), Some("the audio slot is not installed"), "ADR-0030: says why");
                assert_eq!(clocks(&v.conn, &id).3.as_deref(), Some("mobile_draft"), "the draft stays");
            } else {
                assert_eq!(status, "done");
            }
        }
    }

    // ── v0.31.11 (ADR-0050): a memo the phone left for the desktop ──────────────────

    /// A memo as the phone's push leaves it in `desktop` mode: audio on the desktop,
    /// no transcript, no title, marked `desktop_pending`.
    fn pending_memo(conn: &Connection) -> String {
        let id = make_stranded_memo(conn, "Voice memo (0:05)", 1000);
        conn.execute("UPDATE objects SET transcript_by = 'desktop_pending' WHERE id = ?1", [&id])
            .unwrap();
        clear_jobs(conn);
        id
    }

    /// `queue_desktop_transcript` enqueues exactly one `transcribe` job for a
    /// `desktop_pending` memo whose audio is here and holds its enrichment, and none
    /// while the audio is missing. A final memo (NULL) and a transcribed one
    /// (`'desktop'`) get nothing, which is what keeps `phone` mode off this machine.
    #[test]
    fn v0_31_11_a_desktop_pending_memo_gets_one_transcribe_job_once_audio_exists() {
        let v = TestVault::new();
        let id = pending_memo(&v.conn);
        assert!(queue_desktop_transcript(&v.conn, &id).unwrap(), "held for the desktop's transcript");
        assert!(queue_desktop_transcript(&v.conn, &id).unwrap());
        assert_eq!(pending_of(&v.conn, &id, "transcribe"), 1, "one job, however often it is asked");

        let no_audio = make_object(&v.conn, "voice_memo", "Voice memo (0:03)");
        v.conn
            .execute("UPDATE objects SET transcript_by = 'desktop_pending' WHERE id = ?1", [&no_audio])
            .unwrap();
        clear_jobs(&v.conn);
        assert!(queue_desktop_transcript(&v.conn, &no_audio).unwrap(), "still waiting");
        assert_eq!(pending_of(&v.conn, &no_audio, "transcribe"), 0, "but nothing to transcribe yet");

        for owner in [None, Some("desktop"), Some("user")] {
            let other = make_stranded_memo(&v.conn, "8 Sept", 1000);
            v.conn
                .execute("UPDATE objects SET transcript_by = ?1 WHERE id = ?2", params![owner, other])
                .unwrap();
            clear_jobs(&v.conn);
            assert!(!queue_desktop_transcript(&v.conn, &other).unwrap(), "{owner:?} is not held");
            assert_eq!(pending_of(&v.conn, &other, "transcribe"), 0, "{owner:?} is not transcribed here");
        }
    }

    /// The job's success: the desktop's words, `transcript_by = 'desktop'`, a
    /// `modified_at` past the phone's, and the title the phone never drafted is
    /// enqueued now that there is text to title.
    #[test]
    fn v0_31_11_the_desktops_transcript_ends_the_wait_and_titles_the_memo() {
        let v = TestVault::new();
        let id = pending_memo(&v.conn);
        v.conn.execute("UPDATE objects SET modified_at = 5000 WHERE id = ?1", [&id]).unwrap();
        queue_desktop_transcript(&v.conn, &id).unwrap();
        let job_id: String = v
            .conn
            .query_row("SELECT id FROM sync_jobs WHERE object_id = ?1", [&id], |r| r.get(0))
            .unwrap();
        assert_eq!(pending_of(&v.conn, &id, "title_summary"), 0);

        let outcome = write_desktop_transcript(&v.conn, &id, "Water the fern.", 2000);
        finish_transcribe_job(&v.conn, &job_id, &id, outcome);

        let (modified, _, content, by) = clocks(&v.conn, &id);
        assert_eq!(by.as_deref(), Some("desktop"));
        assert_eq!(content.as_deref(), Some(wrap_plain_text("Water the fern.").as_str()));
        assert_eq!(modified, 5001, "newer than the phone's modified_at, even with the desktop clock behind");
        assert_eq!(pending_of(&v.conn, &id, "title_summary"), 1, "titled from the desktop's transcript");
        assert_eq!(pending_of(&v.conn, &id, "embed_text"), 1);
        assert!(!queue_desktop_transcript(&v.conn, &id).unwrap(), "no longer held");
    }

    /// The job's failure (no audio slot, no speech): the memo stays `desktop_pending`
    /// with the reason on the job (ADR-0030), and once the job has failed for good a
    /// re-push neither holds the memo nor piles a new job beside the failed one.
    #[test]
    fn v0_31_11_a_failed_job_leaves_the_memo_pending_with_its_reason() {
        let v = TestVault::new();
        let id = pending_memo(&v.conn);
        queue_desktop_transcript(&v.conn, &id).unwrap();
        let job_id: String = v
            .conn
            .query_row("SELECT id FROM sync_jobs WHERE object_id = ?1", [&id], |r| r.get(0))
            .unwrap();

        finish_transcribe_job(&v.conn, &job_id, &id, Err("the audio slot is not installed".to_string()));

        let (_, _, content, by) = clocks(&v.conn, &id);
        assert_eq!(by.as_deref(), Some("desktop_pending"), "still waiting, not silently final");
        assert_eq!(content, None);
        let error: Option<String> = v
            .conn
            .query_row("SELECT last_error FROM sync_jobs WHERE id = ?1", [&job_id], |r| r.get(0))
            .unwrap();
        assert_eq!(error.as_deref(), Some("the audio slot is not installed"));

        v.conn.execute("UPDATE sync_jobs SET status = 'failed' WHERE id = ?1", [&job_id]).unwrap();
        assert!(!queue_desktop_transcript(&v.conn, &id).unwrap(), "a job failed for good stops the hold");
        assert_eq!(pending_of(&v.conn, &id, "transcribe"), 0, "no new job next to the failed one");
    }

    /// v0.37.1 (the user's decision of 2026-12-16): a transcript still in the wrong script stores
    /// nothing, fails the job at once with the message the Memo View shows, and "Transcribe
    /// again" replaces the failed job with a fresh one. The audio is untouched.
    #[test]
    fn v0_37_1_a_wrong_script_transcript_fails_at_once_and_stores_nothing() {
        let v = TestVault::new();
        let id = pending_memo(&v.conn);
        queue_desktop_transcript(&v.conn, &id).unwrap();
        let job_id = one_job_id(&v.conn, &id);
        let message = crate::ai::scripts::wrong_script_message("hi");

        finish_transcribe_job(&v.conn, &job_id, &id, Err(message.clone()));

        let (status, attempts, error) = job_state(&v.conn, &job_id);
        assert_eq!((status.as_str(), attempts), ("failed", 1), "no retries of the same decode");
        assert_eq!(error.as_deref(), Some("Couldn't transcribe this memo in Hindi."));
        let (_, _, content, by) = clocks(&v.conn, &id);
        assert_eq!((content, by.as_deref()), (None, Some("desktop_pending")), "nothing stored");
        let audio: i64 = v
            .conn
            .query_row("SELECT COUNT(*) FROM attachments WHERE object_id = ?1", [&id], |r| r.get(0))
            .unwrap();
        assert_eq!(audio, 1, "the recording is kept");

        // Nothing automatic transcribes it again: not the launch retry, not the backlog (the memo
        // is old enough for it), not a re-push. The message stays on the memo.
        v.conn.execute("UPDATE objects SET modified_at = 0 WHERE id = ?1", [&id]).unwrap();
        assert_eq!(retry_failed_on_launch(&v.conn), 0);
        enqueue_transcriptions(&v.conn, now_ms()).unwrap();
        assert!(!queue_desktop_transcript(&v.conn, &id).unwrap());
        assert_eq!(pending_of(&v.conn, &id, "transcribe"), 0, "no automatic retry");
        assert_eq!(job_state(&v.conn, &job_id).0, "failed");
        // The backlog still finds an old memo without such a failure.
        let stranded = make_stranded_memo(&v.conn, "Voice memo (0:04)", 0);
        enqueue_transcriptions(&v.conn, now_ms()).unwrap();
        assert_eq!(pending_of(&v.conn, &stranded, "transcribe"), 1);

        queue_retranscribe(&v.conn, &id).unwrap();
        assert_eq!(pending_of(&v.conn, &id, "transcribe"), 1, "Transcribe again queues a fresh job");
        let failed: i64 = v
            .conn
            .query_row("SELECT COUNT(*) FROM sync_jobs WHERE object_id = ?1 AND status = 'failed'", [&id], |r| r.get(0))
            .unwrap();
        assert_eq!(failed, 0);

        // Any other failure keeps its retries.
        let other = one_job_id(&v.conn, &id);
        finish_transcribe_job(&v.conn, &other, &id, Err("whisper-server /inference failed".to_string()));
        assert_eq!(job_state(&v.conn, &other).0, "pending");
    }

    // ── v0.37.2: the phone learns that the desktop gave up on a memo ────────────────

    /// The memo's `desktop_transcribe_error` and `synced_at`.
    fn desktop_error(conn: &Connection, id: &str) -> (Option<String>, i64) {
        conn.query_row(
            "SELECT desktop_transcribe_error, COALESCE(synced_at, 0) FROM objects WHERE id = ?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap()
    }

    /// An ordinary failure is told to the phone only once the job has failed for good: the
    /// attempts that will be retried leave the memo as it was, the last one sets the reason and
    /// moves `synced_at` above every watermark (so the next pull carries it), and `modified_at`
    /// stays. The pull serves it as `desktopTranscribeError`.
    #[test]
    fn v0_37_2_a_desktop_pending_memo_learns_of_a_failure_for_good_only() {
        let v = TestVault::new();
        let id = pending_memo(&v.conn);
        queue_desktop_transcript(&v.conn, &id).unwrap();
        let job_id = one_job_id(&v.conn, &id);
        let modified = clocks(&v.conn, &id).0;

        for attempt in 1..config::MAX_ATTEMPTS {
            finish_transcribe_job(&v.conn, &job_id, &id, Err("invalid audio".to_string()));
            assert_eq!(job_state(&v.conn, &job_id).0, "pending", "attempt {attempt} will be retried");
            assert_eq!(desktop_error(&v.conn, &id).0, None, "attempt {attempt}: not failed for good yet");
        }
        let before = crate::commands::objects::next_watermark(&v.conn).unwrap();
        finish_transcribe_job(&v.conn, &job_id, &id, Err("invalid audio".to_string()));

        assert_eq!(job_state(&v.conn, &job_id).0, "failed");
        let (error, synced) = desktop_error(&v.conn, &id);
        assert_eq!(error.as_deref(), Some("invalid audio"));
        assert!(synced >= before, "the pull must carry it: synced_at moved past every watermark");
        assert_eq!(clocks(&v.conn, &id).0, modified, "not a content edit");
        let pulled = crate::commands::objects::list_since_core(&v.conn, before - 1, "", 50).unwrap();
        let row = pulled.iter().find(|o| o.id == id).expect("the memo rides the next pull");
        assert_eq!(row.desktop_transcribe_error.as_deref(), Some("invalid audio"));
        let json = serde_json::to_value(row).unwrap();
        assert_eq!(json["desktopTranscribeError"], "invalid audio");
        assert_eq!(json["transcriptBy"], "desktop_pending", "the memo still waits on the desktop");

        // Nothing changed, nothing written: a second refresh moves no clock.
        let synced_now = desktop_error(&v.conn, &id).1;
        assert!(!refresh_desktop_transcribe_error(&v.conn, &id).unwrap());
        assert_eq!(desktop_error(&v.conn, &id).1, synced_now);
    }

    /// A wrong-script transcript fails the job at once, so the phone hears at once, with the
    /// exact message the desktop's Memo View shows. The launch retry leaves it failed and the
    /// reason in place; "Transcribe again" clears it.
    #[test]
    fn v0_37_2_a_wrong_script_failure_reaches_the_phone_at_once_and_stays_through_launch() {
        let v = TestVault::new();
        let id = pending_memo(&v.conn);
        queue_desktop_transcript(&v.conn, &id).unwrap();
        let job_id = one_job_id(&v.conn, &id);
        let message = crate::ai::scripts::wrong_script_message("hi");

        finish_transcribe_job(&v.conn, &job_id, &id, Err(message.clone()));
        assert_eq!(desktop_error(&v.conn, &id).0.as_deref(), Some("Couldn't transcribe this memo in Hindi."));

        assert_eq!(retry_failed_on_launch(&v.conn), 0);
        v.conn.execute("UPDATE objects SET modified_at = 0 WHERE id = ?1", [&id]).unwrap();
        enqueue_transcriptions(&v.conn, now_ms()).unwrap();
        assert_eq!(desktop_error(&v.conn, &id).0.as_deref(), Some(message.as_str()), "still failed for good");

        let before = desktop_error(&v.conn, &id).1;
        queue_retranscribe(&v.conn, &id).unwrap();
        let (error, synced) = desktop_error(&v.conn, &id);
        assert_eq!(error, None, "Transcribe again: the desktop is trying again");
        assert!(synced > before, "and the phone is told");
    }

    /// Every way a failed transcription is tried again clears the reason (the user's Retry
    /// failed, the launch retry for anything but a wrong script, a model install, the backlog
    /// queuing a fresh job beside the failed one), and a success after it leaves none.
    #[test]
    fn v0_37_2_a_retried_or_successful_transcription_clears_the_reason() {
        let v = TestVault::new();
        let fail_for_good = |id: &str, reason: &str| {
            let job_id = one_job_id(&v.conn, id);
            for _ in 0..config::MAX_ATTEMPTS {
                finish_transcribe_job(&v.conn, &job_id, id, Err(reason.to_string()));
            }
            assert_eq!(desktop_error(&v.conn, id).0.as_deref(), Some(reason));
            job_id
        };

        // "Retry failed" and the launch retry.
        for at_launch in [false, true] {
            let id = pending_memo(&v.conn);
            queue_desktop_transcript(&v.conn, &id).unwrap();
            let job_id = fail_for_good(&id, "whisper-server /inference failed");
            if at_launch {
                assert_eq!(retry_failed_on_launch(&v.conn), 1);
            } else {
                assert_eq!(retry_failed(&v.conn).unwrap(), 1);
            }
            assert_eq!(desktop_error(&v.conn, &id).0, None, "at_launch={at_launch}");
            // Then it succeeds.
            let outcome = write_desktop_transcript(&v.conn, &id, "Water the fern.", now_ms());
            finish_transcribe_job(&v.conn, &job_id, &id, outcome);
            assert_eq!(desktop_error(&v.conn, &id).0, None);
            assert_eq!(clocks(&v.conn, &id).3.as_deref(), Some("desktop"));
        }

        // A model install wakes a job that failed for want of the model.
        let id = pending_memo(&v.conn);
        queue_desktop_transcript(&v.conn, &id).unwrap();
        fail_for_good(&id, crate::models_host::AUDIO_MODEL_MISSING);
        assert!(wake_waiting_jobs(&v.conn, ReadyResources { audio: true, generative: false }).unwrap() >= 1);
        assert_eq!(desktop_error(&v.conn, &id).0, None, "woken by the install");

        // The backlog queues a fresh job beside the failed one: the newest job decides.
        let id = pending_memo(&v.conn);
        queue_desktop_transcript(&v.conn, &id).unwrap();
        fail_for_good(&id, "invalid audio");
        v.conn.execute("UPDATE objects SET modified_at = 0 WHERE id = ?1", [&id]).unwrap();
        enqueue_transcriptions(&v.conn, now_ms()).unwrap();
        assert_eq!(pending_of(&v.conn, &id, "transcribe"), 1);
        assert_eq!(desktop_error(&v.conn, &id).0, None, "a pending job is newer than the failed one");
    }

    /// Review round 2 (should-fix 1): a desktop edit and a desktop transcript commit with the
    /// phone's cleared reason or not at all, and a job whose end cannot be recorded stops the
    /// drain instead of being claimed again at once. A trigger that fails the reason's write
    /// stands in for any failure there.
    #[test]
    fn v0_37_2_an_edit_or_transcript_commits_with_the_phones_reason() {
        let v = TestVault::new();
        let block = "CREATE TEMP TRIGGER block_reason BEFORE UPDATE OF desktop_transcribe_error ON objects \
                     BEGIN SELECT RAISE(ABORT, 'interrupted'); END;";
        let failed_memo = || -> String {
            let id = pending_memo(&v.conn);
            queue_desktop_transcript(&v.conn, &id).unwrap();
            let job = one_job_id(&v.conn, &id);
            finish_transcribe_job(&v.conn, &job, &id, Err(crate::ai::scripts::wrong_script_message("hi")));
            assert!(desktop_error(&v.conn, &id).0.is_some());
            id
        };

        // The desktop edit: refused whole, then saved whole with the same text.
        let id = failed_memo();
        v.conn.execute_batch(block).unwrap();
        assert!(crate::commands::objects::set_memo_transcript_core(&v.conn, &id, "Typed by hand.", now_ms()).is_err());
        let (_, _, content, by) = clocks(&v.conn, &id);
        assert_eq!((content, by.as_deref()), (None, Some("desktop_pending")), "the edit rolled back with the reason");
        v.conn.execute_batch("DROP TRIGGER temp.block_reason").unwrap();
        crate::commands::objects::set_memo_transcript_core(&v.conn, &id, "Typed by hand.", now_ms()).unwrap();
        assert_eq!(clocks(&v.conn, &id).3.as_deref(), Some("user"));
        assert_eq!(desktop_error(&v.conn, &id).0, None);

        // The desktop's own transcript (Transcribe again succeeded): its words and the cleared
        // reason together.
        let id = failed_memo();
        queue_retranscribe(&v.conn, &id).unwrap();
        // Make the reason stale on purpose so the success has one to clear.
        v.conn.execute("UPDATE objects SET desktop_transcribe_error = 'stale' WHERE id = ?1", [&id]).unwrap();
        v.conn.execute_batch(block).unwrap();
        assert!(write_desktop_transcript(&v.conn, &id, "Water the fern.", now_ms()).is_err());
        assert_eq!(clocks(&v.conn, &id).2, None, "no words without the cleared reason");
        let job = one_job_id(&v.conn, &id);
        assert!(!finish_transcribe_job(&v.conn, &job, &id, Err("whisper-server /inference failed".to_string())));
        assert_eq!(job_state(&v.conn, &job), ("pending".to_string(), 0, None), "not recorded: the drain stops");
        v.conn.execute_batch("DROP TRIGGER temp.block_reason").unwrap();
        write_desktop_transcript(&v.conn, &id, "Water the fern.", now_ms()).unwrap();
        assert_eq!(desktop_error(&v.conn, &id).0, None);
        assert!(finish_transcribe_job(&v.conn, &job, &id, Ok(())));

        // The drain's step: an unrecorded end stops the pass, although the job is still claimable.
        clear_jobs(&v.conn);
        v.conn
            .execute(
                "UPDATE objects SET transcript_by = 'desktop_pending', desktop_transcribe_error = 'stale' WHERE id = ?1",
                [&id],
            )
            .unwrap();
        insert_job_row(&v.conn, &id, "transcribe").unwrap();
        let pending_job = one_job_id(&v.conn, &id);
        v.conn.execute_batch(block).unwrap();
        let again = settle_then_claim_next(&v.conn, &pending_job, &id, Err("whisper-server /inference failed".to_string())).unwrap();
        assert_eq!(again, None, "the pass stops instead of claiming the same job again");
        assert_eq!(claim(&v.conn, "transcribe", 1).unwrap().len(), 1, "the job is still there for the next drain");
        v.conn.execute_batch("DROP TRIGGER temp.block_reason").unwrap();
    }

    /// Review round 2 Q2 → (c): the launch re-stamp moves `synced_at` (strictly above now, distinct)
    /// only for live `desktop_pending` memos the desktop still gave up on, never `modified_at`, and
    /// does the same again on the next launch for those memos only.
    #[test]
    fn v0_37_2_the_launch_restamp_resends_only_failed_waiting_memos() {
        let v = TestVault::new();
        let wrong = crate::ai::scripts::wrong_script_message("hi");
        let memo = |reason: Option<&str>, by: Option<&str>, trashed: bool| -> String {
            let id = make_stranded_memo(&v.conn, "Voice memo (0:03)", 1000);
            v.conn
                .execute(
                    "UPDATE objects SET transcript_by = ?1, synced_at = 5, deleted_at = ?2 WHERE id = ?3",
                    params![by, trashed.then_some(50_i64), id],
                )
                .unwrap();
            v.conn.execute("DELETE FROM sync_jobs WHERE object_id = ?1", [&id]).unwrap();
            if let Some(reason) = reason {
                v.conn
                    .execute(
                        "INSERT INTO sync_jobs (id, object_id, job_type, status, attempts, created_at, last_error, last_failed_at) \
                         VALUES (?1, ?2, 'transcribe', 'failed', 3, 1, ?3, 2)",
                        params![uuid::Uuid::now_v7().to_string(), id, reason],
                    )
                    .unwrap();
            }
            refresh_desktop_transcribe_error(&v.conn, &id).unwrap();
            v.conn.execute("UPDATE objects SET synced_at = 5 WHERE id = ?1", [&id]).unwrap();
            id
        };
        let waiting = memo(Some(wrong.as_str()), Some("desktop_pending"), false);
        let retried = memo(Some("invalid audio"), Some("desktop_pending"), false);
        let transcribed = memo(None, Some("desktop"), false);
        let phone_memo = memo(Some(wrong.as_str()), None, false);
        let trashed = memo(Some(wrong.as_str()), Some("desktop_pending"), true);
        let modified = clocks(&v.conn, &waiting).0;

        // As at Vault open: the launch retry, then the re-stamp.
        retry_failed_on_launch(&v.conn);
        let before = crate::commands::objects::now_ms();
        assert_eq!(restamp_failed_waiting_memos(&v.conn), 1);
        let (reason, first) = desktop_error(&v.conn, &waiting);
        assert_eq!(reason.as_deref(), Some(wrong.as_str()));
        assert!(first > before, "strictly above now, so the next pull carries it");
        assert_eq!(clocks(&v.conn, &waiting).0, modified, "never re-dated");
        assert_eq!(desktop_error(&v.conn, &retried).0, None, "re-queued by the launch retry: trying again");
        for id in [&transcribed, &phone_memo, &trashed] {
            assert_eq!(desktop_error(&v.conn, id).1, 5, "{id}: not re-stamped");
        }

        // The next launch: the same memo again, and only it.
        let retried_clock = desktop_error(&v.conn, &retried).1;
        assert_eq!(restamp_failed_waiting_memos(&v.conn), 1);
        assert!(desktop_error(&v.conn, &waiting).1 > first);
        assert_eq!(desktop_error(&v.conn, &retried).1, retried_clock);
    }

    /// Review B1: a pull answered at T (its `serverTime`), then the failure written in that same
    /// millisecond, then the next pull from T: the memo must be in it. Same for the clear. With
    /// `next_watermark`'s `max(now, max + 1)` the write lands on T and the exclusive pull skips it.
    #[test]
    fn v0_37_2_a_reason_written_in_the_pulls_millisecond_reaches_the_next_pull() {
        let v = TestVault::new();
        let id = pending_memo(&v.conn);
        queue_desktop_transcript(&v.conn, &id).unwrap();
        let job_id = one_job_id(&v.conn, &id);
        // Every stored watermark is below the fixed clock.
        let t = crate::commands::objects::next_watermark(&v.conn).unwrap() + 10_000;
        let page = crate::server::handlers::list_objects_page(&v.conn, 0, "", 500, t).unwrap();
        let server_time = serde_json::to_value(&page).unwrap()["serverTime"].as_i64().unwrap();
        assert_eq!(server_time, t);

        // The job fails for good, and the phone is told in the same millisecond.
        v.conn
            .execute(
                "UPDATE sync_jobs SET status = 'failed', attempts = 3, last_error = 'invalid audio', last_failed_at = 1 WHERE id = ?1",
                [&job_id],
            )
            .unwrap();
        assert!(refresh_desktop_transcribe_error_at(&v.conn, &id, t).unwrap());
        let next = crate::server::handlers::list_objects_page(&v.conn, server_time, "", 500, t + 1).unwrap();
        let next = serde_json::to_value(&next).unwrap();
        let row = next["objects"].as_array().unwrap().iter().find(|o| o["id"] == id.as_str()).cloned();
        assert_eq!(row.expect("the failure must ride the next pull")["desktopTranscribeError"], "invalid audio");

        // And the clear, written in the next pull's millisecond.
        let t2 = next["serverTime"].as_i64().unwrap();
        v.conn.execute("UPDATE sync_jobs SET status = 'pending', attempts = 0 WHERE id = ?1", [&job_id]).unwrap();
        assert!(refresh_desktop_transcribe_error_at(&v.conn, &id, t2).unwrap());
        let after = crate::server::handlers::list_objects_page(&v.conn, t2, "", 500, t2 + 1).unwrap();
        let after = serde_json::to_value(&after).unwrap();
        let row = after["objects"].as_array().unwrap().iter().find(|o| o["id"] == id.as_str()).cloned();
        assert!(row.expect("the clear must ride the next pull")["desktopTranscribeError"].is_null());
    }

    /// Review S1: one effective state. A pending job means the desktop is trying, whatever its
    /// age (a model install re-queues an older row beside a newer wrong-script failure); else the
    /// most recently failed job's reason; a later success ends it whatever failed rows remain.
    /// A launch-retry dedupe that drops a pending twin uncovers the failure beside it, on a memo
    /// that had no reason before.
    #[test]
    fn v0_37_2_one_effective_state_whatever_the_job_ages() {
        let v = TestVault::new();
        let id = pending_memo(&v.conn);
        let wrong = crate::ai::scripts::wrong_script_message("hi");
        v.conn
            .execute(
                "INSERT INTO sync_jobs (id, object_id, job_type, status, attempts, created_at, last_error, last_failed_at) VALUES \
                 ('old', ?1, 'transcribe', 'failed', 3, 5, ?2, 100), ('new', ?1, 'transcribe', 'failed', 1, 9, ?3, 200)",
                params![id, crate::models_host::AUDIO_MODEL_MISSING, wrong],
            )
            .unwrap();
        refresh_desktop_transcribe_error(&v.conn, &id).unwrap();
        assert_eq!(desktop_error(&v.conn, &id).0.as_deref(), Some(wrong.as_str()), "the latest failure");

        // The model lands: the OLDER job is pending again, so the desktop is trying.
        assert_eq!(wake_waiting_jobs(&v.conn, ReadyResources { audio: true, generative: false }).unwrap(), 1);
        assert_eq!(job_state(&v.conn, "old").0, "pending");
        assert_eq!(desktop_error(&v.conn, &id).0, None, "an older pending job still means trying");

        // It fails for good again: now the latest failure is its own.
        for _ in 0..config::MAX_ATTEMPTS {
            finish_transcribe_job(&v.conn, "old", &id, Err("invalid audio".to_string()));
        }
        assert_eq!(desktop_error(&v.conn, &id).0.as_deref(), Some("invalid audio"));

        // Re-queued once more and it succeeds: the memo is the desktop's now, whatever job rows
        // remain.
        retry_failed(&v.conn).unwrap();
        let outcome = write_desktop_transcript(&v.conn, &id, "Water the fern.", now_ms());
        finish_transcribe_job(&v.conn, "old", &id, outcome);
        assert_eq!(desktop_error(&v.conn, &id).0, None, "a later success is kept");

        // A dedupe that uncovers a failure: a wrong-script failed row with a pending twin.
        let other = pending_memo(&v.conn);
        v.conn
            .execute(
                "INSERT INTO sync_jobs (id, object_id, job_type, status, attempts, created_at, last_error, last_failed_at) \
                 VALUES ('w', ?1, 'transcribe', 'failed', 1, 5, ?2, 100)",
                params![other, wrong],
            )
            .unwrap();
        insert_job(&v.conn, &other, "transcribe").unwrap();
        assert_eq!(desktop_error(&v.conn, &other).0, None, "the twin is pending");
        retry_failed_on_launch(&v.conn);
        assert_eq!(pending_of(&v.conn, &other, "transcribe"), 0, "the twin is dropped, the failure stays");
        assert_eq!(desktop_error(&v.conn, &other).0.as_deref(), Some(wrong.as_str()), "and the phone is told");
    }

    /// Review S2: a job's end and the phone's reason commit together, and so do Transcribe
    /// again's delete, insert and clear. A trigger that fails the memo's write stands in for a
    /// failure between the statements.
    #[test]
    fn v0_37_2_settlement_and_the_reason_commit_together() {
        let v = TestVault::new();
        let id = pending_memo(&v.conn);
        queue_desktop_transcript(&v.conn, &id).unwrap();
        let job_id = one_job_id(&v.conn, &id);
        let block = "CREATE TEMP TRIGGER block_reason BEFORE UPDATE OF desktop_transcribe_error ON objects \
                     BEGIN SELECT RAISE(ABORT, 'interrupted'); END;";

        v.conn.execute_batch(block).unwrap();
        finish_transcribe_job(&v.conn, &job_id, &id, Err(crate::ai::scripts::wrong_script_message("hi")));
        assert_eq!(job_state(&v.conn, &job_id), ("pending".to_string(), 0, None), "the job's end rolled back too");
        v.conn.execute_batch("DROP TRIGGER temp.block_reason").unwrap();

        finish_transcribe_job(&v.conn, &job_id, &id, Err(crate::ai::scripts::wrong_script_message("hi")));
        assert_eq!(job_state(&v.conn, &job_id).0, "failed");
        assert!(desktop_error(&v.conn, &id).0.is_some());

        v.conn.execute_batch(block).unwrap();
        assert!(queue_retranscribe(&v.conn, &id).is_err());
        assert_eq!(job_state(&v.conn, &job_id).0, "failed", "the failed job was not deleted alone");
        assert_eq!(pending_of(&v.conn, &id, "transcribe"), 0, "nor replaced alone");
        assert!(desktop_error(&v.conn, &id).0.is_some(), "and its reason still stands");
        v.conn.execute_batch("DROP TRIGGER temp.block_reason").unwrap();
        queue_retranscribe(&v.conn, &id).unwrap();
        assert_eq!(desktop_error(&v.conn, &id).0, None);
    }

    /// Review S1/S8: the reason is only for a memo the phone left to the desktop. A desktop edit
    /// (the memo becomes `'user'`) ends it.
    #[test]
    fn v0_37_2_only_a_memo_left_to_the_desktop_has_a_reason() {
        let v = TestVault::new();
        let id = pending_memo(&v.conn);
        queue_desktop_transcript(&v.conn, &id).unwrap();
        finish_transcribe_job(&v.conn, &one_job_id(&v.conn, &id), &id, Err(crate::ai::scripts::wrong_script_message("hi")));
        assert!(desktop_error(&v.conn, &id).0.is_some());
        crate::commands::objects::set_memo_transcript_core(&v.conn, &id, "Typed by hand.", now_ms()).unwrap();
        assert_eq!(desktop_error(&v.conn, &id).0, None, "the user's transcript now");

        let phone = make_stranded_memo(&v.conn, "Voice memo (0:02)", 1000);
        clear_jobs(&v.conn);
        insert_job(&v.conn, &phone, "transcribe").unwrap();
        finish_transcribe_job(&v.conn, &one_job_id(&v.conn, &phone), &phone, Err(crate::ai::scripts::wrong_script_message("hi")));
        assert_eq!(desktop_error(&v.conn, &phone).0, None, "not left to the desktop: the phone shows its own state");
    }

    /// The field is the desktop's: a phone's push (which never sends it, and an older or
    /// hand-made push that does) leaves it as it is.
    #[test]
    fn v0_37_2_a_phone_push_never_writes_the_desktops_reason() {
        let v = TestVault::new();
        let id = pending_memo(&v.conn);
        queue_desktop_transcript(&v.conn, &id).unwrap();
        finish_transcribe_job(&v.conn, &one_job_id(&v.conn, &id), &id, Err(crate::ai::scripts::wrong_script_message("hi")));
        let modified = clocks(&v.conn, &id).0;

        let push: crate::models::IncomingObject = serde_json::from_value(serde_json::json!({
            "id": id,
            "type": "voice_memo",
            "title": "Renamed on the phone",
            "content": null,
            "source": "capture_stream",
            "createdAt": 1,
            "modifiedAt": modified + 10,
            "transcriptBy": "desktop_pending",
            "desktopTranscribeError": null,
        }))
        .unwrap();
        let answer = crate::commands::objects::upsert_object_core(&v.conn, &push).unwrap();

        assert_eq!(answer.title.as_deref(), Some("Renamed on the phone"), "the push itself landed");
        assert_eq!(desktop_error(&v.conn, &id).0.as_deref(), Some("Couldn't transcribe this memo in Hindi."));
        assert_eq!(
            answer.desktop_transcribe_error.as_deref(),
            Some("Couldn't transcribe this memo in Hindi."),
            "the push answer tells the phone too"
        );
    }

    // ── v0.31.12: a memo with no length gets the one the desktop decoded ────────────

    fn duration_of(conn: &Connection, id: &str) -> Option<i64> {
        conn.query_row("SELECT duration_ms FROM objects WHERE id = ?1", [id], |r| r.get(0))
            .unwrap()
    }

    /// A shared voice note captured in `desktop` mode arrives with no `duration_ms`.
    /// The decoded length is written, and the phone's pull must carry it: `synced_at`
    /// moves past every other row's watermark, `modified_at` stays (not re-dated).
    /// The length comes from a real decode of a committed recording, not a number
    /// the test made up.
    #[test]
    fn v0_31_12_a_memo_with_no_length_gets_the_decoded_one_and_the_pull_sees_it() {
        const TONE_16K: &[u8] = include_bytes!("../../fixtures/audio/tone-16k-mono.m4a");
        let v = TestVault::new();
        let id = pending_memo(&v.conn);
        v.conn
            .execute("UPDATE objects SET modified_at = 1000, synced_at = 0 WHERE id = ?1", [&id])
            .unwrap();
        assert_eq!(duration_of(&v.conn, &id), None);
        let newest_other: i64 = v
            .conn
            .query_row(
                "SELECT IFNULL(MAX(MAX(modified_at, synced_at)), 0) FROM objects WHERE id <> ?1",
                [&id],
                |r| r.get(0),
            )
            .unwrap();

        let pcm = crate::ai::audio::decode_to_mono_16k(TONE_16K.to_vec(), Some("m4a")).unwrap();
        assert!(fill_missing_duration(&v.conn, &id, pcm.duration_secs()).unwrap());

        let ms = duration_of(&v.conn, &id).expect("the decoded length is stored");
        assert!((1900..=2200).contains(&ms), "about 2 s of audio, in milliseconds, got {ms}");
        let (modified, synced, content, by) = clocks(&v.conn, &id);
        assert_eq!(modified, 1000, "a length is not a content edit: the memo is not re-dated");
        assert!(
            synced > 1000 && synced > newest_other,
            "the pull must carry the length (synced_at {synced}, newest other row {newest_other})"
        );
        assert_eq!(by.as_deref(), Some("desktop_pending"), "the transcript's owner is untouched");
        assert_eq!(content, None);
    }

    /// The phone's own length wins: a recorded memo (or a note the phone decoded) keeps
    /// it, and nothing is re-sent. Nor does an empty decode write 0:00 over "unknown".
    #[test]
    fn v0_31_12_a_length_the_phone_wrote_is_never_replaced() {
        let v = TestVault::new();
        let id = pending_memo(&v.conn);
        v.conn
            .execute(
                "UPDATE objects SET duration_ms = 7000, modified_at = 1000, synced_at = 0 WHERE id = ?1",
                [&id],
            )
            .unwrap();
        let before = clocks(&v.conn, &id);

        assert!(!fill_missing_duration(&v.conn, &id, 11.0).unwrap());
        assert_eq!(duration_of(&v.conn, &id), Some(7000));
        assert_eq!(clocks(&v.conn, &id), before, "nothing changed, so nothing for the phone to pull");

        let empty = pending_memo(&v.conn);
        v.conn.execute("UPDATE objects SET synced_at = 0 WHERE id = ?1", [&empty]).unwrap();
        let before = clocks(&v.conn, &empty);
        assert!(!fill_missing_duration(&v.conn, &empty, 0.0).unwrap());
        assert!(!fill_missing_duration(&v.conn, &empty, f64::NAN).unwrap());
        assert_eq!(duration_of(&v.conn, &empty), None, "no samples decoded: still unknown");
        assert_eq!(clocks(&v.conn, &empty), before);
    }

    // ── v0.31.33 (ADR-0054 amended 2026-10-12): desktop timings from a second pass ──

    fn timing_jobs(conn: &Connection, id: &str) -> Vec<(String, i64)> {
        let mut stmt = conn
            .prepare("SELECT status, auto FROM sync_jobs WHERE object_id = ?1 AND job_type = 'segment_memo'")
            .unwrap();
        stmt.query_map([id], |r| Ok((r.get(0)?, r.get(1)?))).unwrap().map(|r| r.unwrap()).collect()
    }

    fn segments_of(conn: &Connection, id: &str) -> Option<String> {
        conn.query_row("SELECT transcript_segments FROM objects WHERE id = ?1", [id], |r| r.get(0)).unwrap()
    }

    /// A transcribe job that ends with the desktop's words queues exactly one timing job
    /// for the memo, marked `auto` (no run's). Finishing again, a re-push asking again, or
    /// a failed transcription adds none.
    #[test]
    fn v0_31_33_a_desktop_transcript_queues_exactly_one_timing_job() {
        let v = TestVault::new();
        let id = pending_memo(&v.conn);
        queue_desktop_transcript(&v.conn, &id).unwrap();
        let job_id: String = v
            .conn
            .query_row("SELECT id FROM sync_jobs WHERE object_id = ?1", [&id], |r| r.get(0))
            .unwrap();
        assert!(timing_jobs(&v.conn, &id).is_empty(), "none before the transcript");

        let outcome = write_desktop_transcript(&v.conn, &id, "Water the fern.", 2000);
        finish_transcribe_job(&v.conn, &job_id, &id, outcome);
        assert_eq!(timing_jobs(&v.conn, &id), vec![("pending".to_string(), 1)], "one job, the app's own");

        // The same job finishing twice, or a second transcription while it waits: still one.
        finish_transcribe_job(&v.conn, &job_id, &id, Ok(()));
        insert_job(&v.conn, &id, "transcribe").unwrap();
        let second: String = v
            .conn
            .query_row(
                "SELECT id FROM sync_jobs WHERE object_id = ?1 AND job_type = 'transcribe' AND status = 'pending'",
                [&id],
                |r| r.get(0),
            )
            .unwrap();
        finish_transcribe_job(&v.conn, &second, &id, Ok(()));
        assert_eq!(timing_jobs(&v.conn, &id).len(), 1, "idx_sync_jobs_dedup keeps one waiting");

        // A transcription that failed queues nothing.
        let failed = pending_memo(&v.conn);
        insert_job(&v.conn, &failed, "transcribe").unwrap();
        let fj: String = v
            .conn
            .query_row("SELECT id FROM sync_jobs WHERE object_id = ?1", [&failed], |r| r.get(0))
            .unwrap();
        finish_transcribe_job(&v.conn, &fj, &failed, Err("no speech found".to_string()));
        assert!(timing_jobs(&v.conn, &failed).is_empty());
    }

    /// A `'user'` transcript is never written by the desktop and never gets a timing job:
    /// an edit has no timings on purpose (ADR-0054).
    #[test]
    fn v0_31_33_no_timing_job_for_a_user_transcript() {
        let v = TestVault::new();
        let id = draft_memo(&v.conn, "My own words.");
        v.conn
            .execute(
                "INSERT INTO attachments (id, object_id, file_path, mime_type, created_at)                  VALUES (?1, ?2, 'attachments/u.m4a', 'audio/mp4', 1)",
                params![Uuid::now_v7().to_string(), id],
            )
            .unwrap();
        v.conn.execute("UPDATE objects SET transcript_by = 'user' WHERE id = ?1", [&id]).unwrap();
        insert_job(&v.conn, &id, "transcribe").unwrap();
        let job_id: String = v
            .conn
            .query_row("SELECT id FROM sync_jobs WHERE object_id = ?1", [&id], |r| r.get(0))
            .unwrap();

        let outcome = write_desktop_transcript(&v.conn, &id, "Whisper's words.", 2000);
        finish_transcribe_job(&v.conn, &job_id, &id, outcome);
        assert!(timing_jobs(&v.conn, &id).is_empty(), "no timings for the user's words");
        let (_, _, content, by) = clocks(&v.conn, &id);
        assert_eq!(by.as_deref(), Some("user"));
        assert_eq!(content.as_deref(), Some(wrap_plain_text("My own words.").as_str()));
    }

    /// New desktop words clear the timings the old words had (a phone draft's), so no
    /// screen draws lines that time other words; the timing job fills them later. The
    /// same words keep theirs, and then no timing job is needed.
    #[test]
    fn v0_31_33_new_desktop_words_leave_no_timings_until_the_job_finds_them() {
        let v = TestVault::new();
        let id = draft_memo(&v.conn, "I'm going to go.");
        let draft_timings = r#"[{"startMs":0,"endMs":900,"text":"I'm going to go."}]"#;
        v.conn
            .execute("UPDATE objects SET transcript_segments = ?1 WHERE id = ?2", params![draft_timings, id])
            .unwrap();
        write_desktop_transcript(&v.conn, &id, "Queue growth test. Water the fern.", 2000).unwrap();
        assert_eq!(segments_of(&v.conn, &id), None, "the draft's timings left with its words");

        let same = draft_memo(&v.conn, "Water the fern.");
        v.conn
            .execute(
                "INSERT INTO attachments (id, object_id, file_path, mime_type, created_at)                  VALUES (?1, ?2, 'attachments/s.m4a', 'audio/mp4', 1)",
                params![Uuid::now_v7().to_string(), same],
            )
            .unwrap();
        let kept = r#"[{"startMs":0,"endMs":1200,"text":"Water the fern."}]"#;
        v.conn.execute("UPDATE objects SET transcript_segments = ?1 WHERE id = ?2", params![kept, same]).unwrap();
        insert_job(&v.conn, &same, "transcribe").unwrap();
        let job_id: String = v
            .conn
            .query_row("SELECT id FROM sync_jobs WHERE object_id = ?1", [&same], |r| r.get(0))
            .unwrap();
        let outcome = write_desktop_transcript(&v.conn, &same, "Water the fern.", 2000);
        finish_transcribe_job(&v.conn, &job_id, &same, outcome);
        assert_eq!(segments_of(&v.conn, &same).as_deref(), Some(kept), "same words, same timings");
        assert!(timing_jobs(&v.conn, &same).is_empty(), "nothing left to time");
    }

    // ── One-tap AI setup: waking jobs that waited for a model ────────────────

    fn put_failed(conn: &Connection, object_id: &str, job_type: &str, status: &str, reason: &str, at: i64) -> String {
        let id = uuid::Uuid::now_v7().to_string();
        conn.execute(
            "INSERT INTO sync_jobs (id, object_id, job_type, status, attempts, created_at, last_error, last_failed_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![id, object_id, job_type, status, if status == "failed" { 3 } else { 1 }, now_ms(), reason, at],
        )
        .unwrap();
        id
    }

    fn find_job_row(conn: &Connection, id: &str) -> Option<(String, i64, Option<String>)> {
        conn.query_row("SELECT status, attempts, last_error FROM sync_jobs WHERE id = ?1", [id], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?))
        })
        .optional()
        .unwrap()
    }

    /// Installing the audio slot brings back exactly the transcriptions that failed
    /// for want of it — with their reason kept until they succeed — and nothing else.
    #[test]
    fn v0_37_installing_the_audio_slot_wakes_only_its_jobs() {
        let v = TestVault::new();
        let memo = make_object(&v.conn, "voice_memo", "memo");
        let other = make_object(&v.conn, "voice_memo", "memo 2");
        let note = make_note(&v.conn, "n", "hello");
        clear_jobs(&v.conn);
        let missing = put_failed(&v.conn, &memo, "transcribe", "failed", crate::models_host::AUDIO_MODEL_MISSING, 1);
        let crashed = put_failed(&v.conn, &other, "transcribe", "failed", "whisper-server exited: 0xc0000005", 1);
        let unrelated = put_failed(&v.conn, &note, "embed_text", "failed", "the model fell over", 1);
        let retag = put_failed(&v.conn, &note, crate::sync::retag::RETAG_JOB, "failed", GENERATIVE_MISSING, 1);

        let n = wake_waiting_jobs(&v.conn, ReadyResources { audio: true, generative: false }).unwrap();
        assert_eq!(n, 1);
        let (status, attempts, err) = find_job_row(&v.conn, &missing).unwrap();
        assert_eq!((status.as_str(), attempts), ("pending", 0), "a fresh budget");
        assert_eq!(err.as_deref(), Some(crate::models_host::AUDIO_MODEL_MISSING), "only success clears it");
        assert_eq!(find_job_row(&v.conn, &crashed).unwrap().0, "failed", "a crash is not cured by an install");
        assert_eq!(find_job_row(&v.conn, &unrelated).unwrap().0, "failed", "unrelated errors stay visible");
        assert_eq!(find_job_row(&v.conn, &retag).unwrap().0, "failed", "the generative model is still missing");

        // Nothing ready ⇒ nothing changes.
        assert_eq!(wake_waiting_jobs(&v.conn, ReadyResources::default()).unwrap(), 0);
        // The generative model lands ⇒ the re-tag job comes back.
        assert_eq!(wake_waiting_jobs(&v.conn, ReadyResources { audio: false, generative: true }).unwrap(), 1);
        assert_eq!(find_job_row(&v.conn, &retag).unwrap().0, "pending");
    }

    /// A job still `pending` after a slot-missing attempt gets its attempts back too,
    /// and memo-timing jobs wake with transcriptions.
    #[test]
    fn v0_37_pending_and_timing_jobs_get_a_fresh_budget() {
        let v = TestVault::new();
        let memo = make_object(&v.conn, "voice_memo", "memo");
        clear_jobs(&v.conn);
        let pending = put_failed(&v.conn, &memo, "transcribe", "pending", crate::models_host::AUDIO_ENGINE_MISSING, 1);
        let timing = put_failed(&v.conn, &memo, crate::memo_timings::TIMING_JOB, "failed", TRANSCRIBER_START_FAILED, 1);
        assert_eq!(wake_waiting_jobs(&v.conn, ReadyResources { audio: true, generative: false }).unwrap(), 2);
        assert_eq!(find_job_row(&v.conn, &pending).unwrap().1, 0);
        assert_eq!(find_job_row(&v.conn, &timing).unwrap().0, "pending");
    }

    /// The dedup index allows a failed row beside a pending twin; waking the failed one
    /// must not collide with it (v0.28.2's rollback), and two failed duplicates leave one.
    #[test]
    fn v0_37_waking_survives_a_pending_twin_and_duplicates() {
        let v = TestVault::new();
        let memo = make_object(&v.conn, "voice_memo", "memo");
        clear_jobs(&v.conn);
        let reason = crate::models_host::AUDIO_ENGINE_MISSING;
        let older = put_failed(&v.conn, &memo, "transcribe", "failed", reason, 1);
        let newer = put_failed(&v.conn, &memo, "transcribe", "failed", reason, 2);
        put_job(&v.conn, &memo, "transcribe", "pending", 0);

        let n = wake_waiting_jobs(&v.conn, ReadyResources { audio: true, generative: false })
            .expect("must not roll back on the twin");
        assert_eq!(n, 1);
        assert!(find_job_row(&v.conn, &older).is_none(), "the older duplicate goes");
        assert_eq!(find_job_row(&v.conn, &newer).unwrap().0, "pending", "the newest reason is kept");
        let rows: i64 = v
            .conn
            .query_row("SELECT COUNT(*) FROM sync_jobs WHERE object_id = ?1", [&memo], |r| r.get(0))
            .unwrap();
        assert_eq!(rows, 1);
    }

    // ── v0.39 (ADR-0057): a drawing is read, not its coordinates ─────────────────────

    use crate::test_support::make_drawing;

    #[test]
    fn v0_39_a_drawings_embed_input_has_its_words_not_its_json() {
        let v = TestVault::new();
        let id = make_drawing(&v.conn, "House plan", crate::test_support::DRAWING_SCENE);
        let input = embed_input_for(&v.conn, &id).unwrap().unwrap();
        assert_eq!(input, "House plan
Ground floor
Fridge goes here
to sink
Kitchen layout plan");
        for json in ["\"points\"", "\"seed\"", "strokeColor", "isDeleted", "OLD LABEL ERASED", "{", "["] {
            assert!(!input.contains(json), "{json} reached the input: {input}");
        }
        let digits = input.chars().filter(|c| c.is_ascii_digit()).count();
        assert_eq!(digits, 0, "no coordinates");
        assert!(input.chars().count() < crate::sync::config::EMBED_MAX_CHARS, "the oversized scene's input fits the cut");

        // `content_text` (the search index) is the same string.
        enqueue_embed(&v.conn, &id).unwrap();
        let fts: String = v.conn.query_row("SELECT content_text FROM objects WHERE id = ?1", [&id], |r| r.get(0)).unwrap();
        assert_eq!(fts, input);

        // An untitled sketch with no words has nothing to embed until its picture is read.
        let sketch = make_drawing(&v.conn, "", r#"[{"type":"freedraw","x":0,"y":0,"points":[[0,0],[1.5,2.25]]}]"#);
        assert_eq!(embed_input_for(&v.conn, &sketch).unwrap(), None);
    }

    #[test]
    fn v0_39_a_drawings_reading_joins_its_text_and_queues_the_rest() {
        let v = TestVault::new();
        let id = make_drawing(&v.conn, "", r#"[{"type":"freedraw","x":0,"y":0,"points":[[0,0],[1,2]]}]"#);
        v.conn.execute("UPDATE objects SET ai_title = NULL WHERE id = ?1", [&id]).unwrap();
        add_picture(&v.conn, &id, "pic", None);
        // A photo in the same drawing, never captioned.
        v.conn
            .execute(
                "INSERT INTO attachments (id, object_id, file_path, mime_type, created_at, drawing_file_id)                  VALUES ('photo', ?1, 'attachments/photo.jpg', 'image/jpeg', 0, 'f1')",
                [&id],
            )
            .unwrap();
        v.conn.execute("DELETE FROM sync_jobs", []).unwrap();
        enqueue_enrichment(&v.conn, &id).unwrap();
        let pending = |t: &str| -> i64 {
            v.conn
                .query_row(
                    "SELECT COUNT(*) FROM sync_jobs WHERE object_id = ?1 AND job_type = ?2 AND status = 'pending'",
                    params![id, t],
                    |r| r.get(0),
                )
                .unwrap()
        };
        assert_eq!(pending("caption"), 1, "an unread picture queues its reading");

        v.conn.execute("DELETE FROM sync_jobs", []).unwrap();
        store_caption(&v.conn, "canvas_drawing", &id, Some("pic"), "Words:
hello world
Shows: A cell with a nucleus.").unwrap();
        let (pic, photo): (Option<String>, Option<String>) = v
            .conn
            .query_row(
                "SELECT (SELECT extracted_text FROM attachments WHERE id = 'pic'),                         (SELECT extracted_text FROM attachments WHERE id = 'photo')",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(pic.as_deref(), Some("Words:
hello world
Shows: A cell with a nucleus."), "stored as returned");
        assert_eq!(photo, None);
        let content: String = v.conn.query_row("SELECT content FROM objects WHERE id = ?1", [&id], |r| r.get(0)).unwrap();
        assert!(content.starts_with('['), "a drawing's content is never overwritten by its reading");

        assert_eq!(
            embed_input_for(&v.conn, &id).unwrap().as_deref(),
            Some("hello world
A cell with a nucleus."),
            "the reading, labels stripped"
        );
        assert_eq!(pending("embed_text"), 1);
        assert_eq!(pending("title_summary"), 1, "an untitled drawing is titled from its reading");
        assert_eq!(pending("caption"), 0, "read, so no new caption job");
    }

    #[test]
    fn v0_39_image_and_note_prompts_are_unchanged() {
        use crate::ai::prompts::{caption_prompt, drawing_read_prompt};
        assert_eq!(prompt_for("image", Some(" photo.png "), false), caption_prompt(Some("photo.png")));
        assert_eq!(prompt_for("image", None, false), caption_prompt(None));
        assert_eq!(
            prompt_for("note", Some("Trip"), true),
            caption_prompt(Some("appears in a note titled \"Trip\""))
        );
        assert_eq!(prompt_for("note", Some("  "), true), caption_prompt(None));
        assert_eq!(prompt_for("canvas_drawing", Some("House"), true), drawing_read_prompt(Some("House")));
        assert_eq!(prompt_for("canvas_drawing", None, true), drawing_read_prompt(None));
    }

    // ── v0.39 fix round 1 ─────────────────────────────────────────────────────────────

    fn job_count(conn: &Connection, id: &str, job_type: &str, status: &str) -> i64 {
        conn.query_row(
            "SELECT COUNT(*) FROM sync_jobs WHERE object_id = ?1 AND job_type = ?2 AND status = ?3",
            params![id, job_type, status],
            |r| r.get(0),
        )
        .unwrap()
    }

    /// A picture of the drawing as it is now (rendered from its current fingerprint).
    fn add_picture(conn: &Connection, drawing: &str, att: &str, reading: Option<&str>) {
        let content: Option<String> = conn.query_row("SELECT content FROM objects WHERE id = ?1", [drawing], |r| r.get(0)).unwrap();
        let fp = crate::commands::drawings::fingerprint_in(conn, drawing, content.as_deref()).unwrap().unwrap();
        conn.execute(
            "INSERT INTO attachments (id, object_id, file_path, mime_type, created_at, rendered_from, extracted_text) \
             VALUES (?1, ?2, ?3, 'image/png', 0, ?4, ?5)",
            params![att, drawing, format!("attachments/{att}.png"), fp, reading],
        )
        .unwrap();
    }

    fn attempts_of(conn: &Connection, job: &str) -> (String, i64) {
        conn.query_row("SELECT status, attempts FROM sync_jobs WHERE id = ?1", [job], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap()
    }

    const SKETCH: &str = r#"[{"type":"freedraw","x":0,"y":0,"points":[[0,0],[1.5,2.25]]}]"#;

    /// Review P2-1: an untitled sketch upgraded from v0.38 has no words to embed; the
    /// coordinates it was indexed and embedded from must go, not linger.
    #[test]
    fn v0_39_a_drawing_with_nothing_to_embed_loses_its_old_json_text_and_vector() {
        let v = TestVault::new();
        let id = make_drawing(&v.conn, "", SKETCH);
        v.conn
            .execute(
                "UPDATE objects SET title = NULL, content_text = ?1, embedded_hash = 'old' WHERE id = ?2",
                params![format!("{SKETCH} strokeColor"), id],
            )
            .unwrap();
        write_embedding(&v.conn, &id, &embedding_vec(&[(0, 1.0)])).unwrap();

        enqueue_backlog(&v.conn).unwrap();

        let (text, hash): (Option<String>, Option<String>) = v
            .conn
            .query_row("SELECT content_text, embedded_hash FROM objects WHERE id = ?1", [&id], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap();
        assert_eq!((text, hash), (None, None));
        let vectors: i64 = v
            .conn
            .query_row("SELECT COUNT(*) FROM object_embeddings_text WHERE object_id = ?1", [&id], |r| r.get(0))
            .unwrap();
        assert_eq!(vectors, 0, "no coordinate vector left for search or Sync");
        let hits: i64 = v
            .conn
            .query_row("SELECT COUNT(*) FROM fts_objects WHERE fts_objects MATCH 'strokeColor'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(hits, 0);
    }

    /// Review P2-3: the picture is replaced while the model reads the old one. The old job
    /// still holds the pending slot, so the new picture's `caption` is swallowed; finishing
    /// the old job must leave work for the new picture (fix round 2: the same job, kept
    /// pending with a fresh budget, rather than done plus a successor).
    #[test]
    fn v0_39_a_picture_replaced_mid_read_still_gets_read() {
        let v = TestVault::new();
        let id = make_drawing(&v.conn, "d", SKETCH);
        add_picture(&v.conn, &id, "a", None);
        v.conn.execute("DELETE FROM sync_jobs", []).unwrap();
        enqueue_enrichment(&v.conn, &id).unwrap();
        let job: String = v
            .conn
            .query_row("SELECT id FROM sync_jobs WHERE object_id = ?1 AND job_type = 'caption'", [&id], |r| r.get(0))
            .unwrap();
        // Claimed (still pending) when the editor saves picture B over A.
        v.conn.execute("DELETE FROM attachments WHERE id = 'a'", []).unwrap();
        add_picture(&v.conn, &id, "b", None);
        enqueue_enrichment(&v.conn, &id).unwrap();
        assert_eq!(job_count(&v.conn, &id, "caption", "pending"), 1, "B's job was swallowed by A's");

        store_caption(&v.conn, "canvas_drawing", &id, Some("a"), "Shows: the old picture.").unwrap();
        finish_caption_job(&v.conn, &job, &id, Some("a"), Ok(()));

        assert_eq!(attempts_of(&v.conn, &job), ("pending".to_string(), 0), "kept for picture B");
        assert_eq!(job_count(&v.conn, &id, "caption", "done"), 0);
        // A failed read of the current picture is charged to it, and queues no twin.
        finish_caption_job(&v.conn, &job, &id, Some("b"), Err("model failed".to_string()));
        assert_eq!(attempts_of(&v.conn, &job), ("pending".to_string(), 1), "the same job, retried");
        assert_eq!(v.conn.query_row::<i64, _, _>("SELECT COUNT(*) FROM sync_jobs WHERE job_type = 'caption'", [], |r| r.get(0)).unwrap(), 1);
    }

    /// Review P2-4: every new reading re-queues the summary, even when the drawing already
    /// has an AI title; the user's title is never touched.
    #[test]
    fn v0_39_a_new_reading_requeues_the_summary() {
        let v = TestVault::new();
        let id = make_drawing(&v.conn, "My sketch", SKETCH);
        v.conn
            .execute("UPDATE objects SET ai_title = 'Drawing', ai_summary = 'A drawing.', ai_enriched_by = 'desktop' WHERE id = ?1", [&id])
            .unwrap();
        add_picture(&v.conn, &id, "p", None);
        v.conn.execute("DELETE FROM sync_jobs", []).unwrap();

        store_caption(&v.conn, "canvas_drawing", &id, Some("p"), "Words: none\nShows: A cell with a nucleus.").unwrap();
        assert_eq!(job_count(&v.conn, &id, "title_summary", "pending"), 1);
        let input = summary_input(&v.conn, &id).unwrap().unwrap();
        assert!(input.contains("A cell with a nucleus."), "the next summary reads the picture: {input}");

        // Applying it keeps the user's title.
        let job: String = v
            .conn
            .query_row("SELECT id FROM sync_jobs WHERE job_type = 'title_summary'", [], |r| r.get(0))
            .unwrap();
        apply_summary_answer(&v.conn, &job, &id, &input, "Cell sketch", "A cell with a nucleus.");
        let (title, ai_title): (Option<String>, Option<String>) = v
            .conn
            .query_row("SELECT title, ai_title FROM objects WHERE id = ?1", [&id], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap();
        assert_eq!(title.as_deref(), Some("My sketch"));
        assert_eq!(ai_title.as_deref(), Some("Cell sketch"));
    }

    /// Review P2-4: a summary made from the old reading lands after a newer reading. It is
    /// dropped, and the newer input gets its own summary.
    #[test]
    fn v0_39_a_summary_of_an_older_reading_is_not_applied() {
        let v = TestVault::new();
        let id = make_drawing(&v.conn, "", SKETCH);
        add_picture(&v.conn, &id, "p1", None);
        store_caption(&v.conn, "canvas_drawing", &id, Some("p1"), "Shows: A house.").unwrap();
        v.conn.execute("UPDATE objects SET ai_title = 'House', ai_enriched_by = 'desktop' WHERE id = ?1", [&id]).unwrap();
        let job: String = v
            .conn
            .query_row("SELECT id FROM sync_jobs WHERE object_id = ?1 AND job_type = 'title_summary' AND status = 'pending'", [&id], |r| r.get(0))
            .unwrap();
        let sent = summary_input(&v.conn, &id).unwrap().unwrap(); // claimed with "A house."
        // The drawing is redrawn and read again while that answer is in flight.
        v.conn.execute("DELETE FROM attachments WHERE id = 'p1'", []).unwrap();
        add_picture(&v.conn, &id, "p2", None);
        store_caption(&v.conn, "canvas_drawing", &id, Some("p2"), "Shows: A boat.").unwrap();
        assert_eq!(job_count(&v.conn, &id, "title_summary", "pending"), 1, "swallowed by the claimed job");

        apply_summary_answer(&v.conn, &job, &id, &sent, "Small house", "A house.");
        let ai_title: Option<String> = v.conn.query_row("SELECT ai_title FROM objects WHERE id = ?1", [&id], |r| r.get(0)).unwrap();
        assert_eq!(ai_title.as_deref(), Some("House"), "the stale answer is dropped");
        assert_eq!(attempts_of(&v.conn, &job), ("pending".to_string(), 0), "the job stays for the boat");
        assert_eq!(job_count(&v.conn, &id, "title_summary", "done"), 0);
    }

    /// Review P2-8: a caption whose follow-up work fails is rolled back and fails its job,
    /// so the retry reads it again.
    #[test]
    fn v0_39_a_caption_commits_with_its_follow_up_work() {
        let v = TestVault::new();
        let id = make_drawing(&v.conn, "d", SKETCH);
        add_picture(&v.conn, &id, "p", None);
        v.conn.execute("DELETE FROM sync_jobs", []).unwrap();
        v.conn
            .execute_batch("CREATE TEMP TRIGGER no_jobs BEFORE INSERT ON sync_jobs BEGIN SELECT RAISE(ABORT, 'disk full'); END;")
            .unwrap();
        assert!(store_caption(&v.conn, "canvas_drawing", &id, Some("p"), "Shows: A tree.").is_err());
        let reading: Option<String> = v.conn.query_row("SELECT extracted_text FROM attachments WHERE id = 'p'", [], |r| r.get(0)).unwrap();
        assert_eq!(reading, None, "rolled back, so the retry isn't skipped");

        v.conn.execute_batch("DROP TRIGGER temp.no_jobs").unwrap();
        store_caption(&v.conn, "canvas_drawing", &id, Some("p"), "Shows: A tree.").unwrap();
        let reading: Option<String> = v.conn.query_row("SELECT extracted_text FROM attachments WHERE id = 'p'", [], |r| r.get(0)).unwrap();
        assert_eq!(reading.as_deref(), Some("Shows: A tree."));
        assert_eq!(job_count(&v.conn, &id, "embed_text", "pending"), 1);
    }

    /// Review P2-8: a failed lookup of the picture is the job's error, not "nothing to do".
    #[test]
    fn v0_39_a_failed_picture_lookup_fails_the_caption_job() {
        let v = TestVault::new();
        let id = make_drawing(&v.conn, "d", SKETCH);
        add_picture(&v.conn, &id, "p", None);
        assert_eq!(drawing_caption_target(&v.conn, &id).unwrap().map(|t| t.0).as_deref(), Some("p"));
        v.conn.execute_batch("ALTER TABLE attachments RENAME COLUMN rendered_from TO gone").unwrap();
        assert!(drawing_caption_target(&v.conn, &id).is_err());
    }

    /// Review P2-9: short, permanently refused, short in one batch, through to the jobs.
    #[test]
    fn v0_39_a_refused_input_fails_only_its_own_job() {
        let v = TestVault::new();
        let ids: Vec<String> = (0..3).map(|i| make_note(&v.conn, &format!("n{i}"), "words")).collect();
        v.conn.execute("DELETE FROM sync_jobs", []).unwrap();
        let mut batch = Vec::new();
        for id in &ids {
            insert_job(&v.conn, id, "embed_text").unwrap();
            let job: String = v.conn.query_row("SELECT id FROM sync_jobs WHERE object_id = ?1", [id], |r| r.get(0)).unwrap();
            batch.push((job, id.clone(), embed_input_for(&v.conn, id).unwrap().unwrap()));
        }
        let outcomes = vec![
            Ok(embedding_vec(&[(0, 1.0)])),
            Err("llama-server /v1/embeddings returned 500: too large to process".to_string()),
            Ok(embedding_vec(&[(1, 1.0)])),
        ];
        assert_eq!(apply_embed_outcomes(&v.conn, &batch, Ok(outcomes)), 2);

        assert_eq!(job_count(&v.conn, &ids[0], "embed_text", "done"), 1);
        assert_eq!(job_count(&v.conn, &ids[2], "embed_text", "done"), 1);
        let (status, attempts, err): (String, i64, Option<String>) = v
            .conn
            .query_row("SELECT status, attempts, last_error FROM sync_jobs WHERE object_id = ?1", [&ids[1]], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?))
            })
            .unwrap();
        assert_eq!((status.as_str(), attempts), ("pending", 1));
        assert!(err.unwrap().contains("too large"));
        for (i, id) in ids.iter().enumerate() {
            let n: i64 = v
                .conn
                .query_row("SELECT COUNT(*) FROM object_embeddings_text WHERE object_id = ?1", [id], |r| r.get(0))
                .unwrap();
            assert_eq!(n, if i == 1 { 0 } else { 1 });
        }
    }

    // ── v0.39 fix round 2 ─────────────────────────────────────────────────────────────

    fn house() -> String {
        serde_json::json!([{"id":"h","type":"rectangle","x":0,"y":0,"width":40,"height":40,"strokeColor":"#000"}]).to_string()
    }

    fn set_content(conn: &Connection, id: &str, content: &str) {
        conn.execute("UPDATE objects SET content = ?1 WHERE id = ?2", params![content, id]).unwrap();
        enqueue_embed(conn, id).unwrap();
        enqueue_enrichment(conn, id).unwrap();
    }

    fn ai_fields(conn: &Connection, id: &str) -> (Option<String>, Option<String>, Option<String>, i64) {
        conn.query_row(
            "SELECT ai_title, ai_summary, ai_source, synced_at FROM objects WHERE id = ?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get::<_, Option<i64>>(3)?.unwrap_or(0))),
        )
        .unwrap()
    }

    fn fts_hits(conn: &Connection, word: &str) -> i64 {
        conn.query_row("SELECT COUNT(*) FROM fts_objects WHERE fts_objects MATCH ?1", [word], |r| r.get(0)).unwrap()
    }

    /// Settle the pending `title_summary` as if the model answered.
    fn run_summary(conn: &Connection, id: &str, title: &str, summary: &str) {
        let job: String = conn
            .query_row("SELECT id FROM sync_jobs WHERE object_id = ?1 AND job_type = 'title_summary' AND status = 'pending'", [id], |r| r.get(0))
            .unwrap();
        let input = summary_input(conn, id).unwrap().unwrap();
        apply_summary_answer(conn, &job, id, &input, title, summary);
    }

    /// Review R5: a captioned and summarised house; erase it, Undo, then draw something else.
    #[test]
    fn v0_39_retiring_a_reading_retires_the_summary_made_from_it() {
        let v = TestVault::new();
        let id = make_drawing(&v.conn, "", &house());
        v.conn.execute("UPDATE objects SET title = NULL WHERE id = ?1", [&id]).unwrap();
        add_picture(&v.conn, &id, "p", None);
        store_caption(&v.conn, "canvas_drawing", &id, Some("p"), "Words: none\nShows: A house.").unwrap();
        run_summary(&v.conn, &id, "House sketch", "A small house.");
        let (title, _, from, _) = ai_fields(&v.conn, &id);
        assert_eq!(title.as_deref(), Some("House sketch"));
        assert!(from.is_some(), "made from the reading");
        assert!(fts_hits(&v.conn, "house") > 0);

        // Erase everything.
        let before = ai_fields(&v.conn, &id).3;
        set_content(&v.conn, &id, &serde_json::json!([{"id":"h","type":"rectangle","x":0,"y":0,"isDeleted":true}]).to_string());
        let (title, summary, from, synced) = ai_fields(&v.conn, &id);
        assert_eq!((title, summary, from), (None, None, None), "the machine title and summary go");
        assert!(synced > before, "and the phone hears it");
        assert_eq!(fts_hits(&v.conn, "house"), 0, "nothing searchable says house");

        // Undo: the same scene, so the same reading, and a summary from it is queued.
        set_content(&v.conn, &id, &house());
        assert!(summary_input(&v.conn, &id).unwrap().unwrap().contains("A house."));
        assert_eq!(job_count(&v.conn, &id, "title_summary", "pending"), 1);
        run_summary(&v.conn, &id, "House sketch", "A small house.");
        assert!(ai_fields(&v.conn, &id).2.is_some());

        // A different drawing: the house reading is not reused, and its summary goes.
        let boat = serde_json::json!([{"id":"b","type":"ellipse","x":0,"y":0,"width":90,"height":30,"strokeColor":"#00f"}]).to_string();
        set_content(&v.conn, &id, &boat);
        assert_eq!(embed_input_for(&v.conn, &id).unwrap(), None, "no reading of the boat yet");
        assert_eq!(ai_fields(&v.conn, &id).0, None);
        assert_eq!(fts_hits(&v.conn, "house"), 0);
        // The user's own title is never touched.
        v.conn.execute("UPDATE objects SET title = 'Mine' WHERE id = ?1", [&id]).unwrap();
        set_content(&v.conn, &id, &house());
        let title: Option<String> = v.conn.query_row("SELECT title FROM objects WHERE id = ?1", [&id], |r| r.get(0)).unwrap();
        assert_eq!(title.as_deref(), Some("Mine"));
    }

    /// Review R4: the embedding of an input that changed while the model ran is not written.
    #[test]
    fn v0_39_an_embedding_of_an_outdated_input_is_not_written() {
        let v = TestVault::new();
        let id = make_drawing(&v.conn, "Kitchen", SKETCH);
        v.conn.execute("DELETE FROM sync_jobs", []).unwrap();
        insert_job(&v.conn, &id, "embed_text").unwrap();
        let job: String = v.conn.query_row("SELECT id FROM sync_jobs", [], |r| r.get(0)).unwrap();
        let sent = embed_input_for(&v.conn, &id).unwrap().unwrap();
        let vectors = |c: &Connection| -> i64 {
            c.query_row("SELECT COUNT(*) FROM object_embeddings_text WHERE object_id = ?1", [&id], |r| r.get(0)).unwrap()
        };

        // Renamed while the model ran: nothing written, the job kept for the new input.
        v.conn.execute("UPDATE objects SET title = 'Pantry' WHERE id = ?1", [&id]).unwrap();
        enqueue_embed(&v.conn, &id).unwrap(); // swallowed by the claimed job
        let batch = vec![(job.clone(), id.clone(), sent.clone())];
        assert_eq!(apply_embed_outcomes(&v.conn, &batch, Ok(vec![Ok(embedding_vec(&[(0, 1.0)]))])), 0);
        assert_eq!(vectors(&v.conn), 0);
        assert_eq!(attempts_of(&v.conn, &job), ("pending".to_string(), 0));

        // Emptied while the model ran (untitled, no words): stays cleared, job finished.
        v.conn.execute("UPDATE objects SET title = NULL WHERE id = ?1", [&id]).unwrap();
        enqueue_embed(&v.conn, &id).unwrap();
        assert_eq!(apply_embed_outcomes(&v.conn, &batch, Ok(vec![Ok(embedding_vec(&[(0, 1.0)]))])), 0);
        assert_eq!(vectors(&v.conn), 0);
        let hash: Option<String> = v.conn.query_row("SELECT embedded_hash FROM objects WHERE id = ?1", [&id], |r| r.get(0)).unwrap();
        assert_eq!(hash, None, "the edit's clear stands");
        assert_eq!(attempts_of(&v.conn, &job), ("pending".to_string(), 0), "superseded: the next drain finds nothing to do");
    }

    /// Review R7: a stale summary answer leaves its claim pending — no successor insert to
    /// fail — and the work survives closing and reopening the Vault.
    #[test]
    fn v0_39_a_superseded_summary_survives_a_failed_insert_and_a_reopen() {
        let mut v = TestVault::new();
        let id = make_drawing(&v.conn, "House", &house());
        v.conn.execute("DELETE FROM sync_jobs", []).unwrap();
        insert_job(&v.conn, &id, "title_summary").unwrap();
        let job: String = v.conn.query_row("SELECT id FROM sync_jobs", [], |r| r.get(0)).unwrap();
        let sent = summary_input(&v.conn, &id).unwrap().unwrap();
        v.conn.execute("UPDATE objects SET title = 'Cottage' WHERE id = ?1", [&id]).unwrap();
        // Any new job row would fail, as a full disk or an exit between commits would.
        v.conn
            .execute_batch("CREATE TEMP TRIGGER no_jobs BEFORE INSERT ON sync_jobs BEGIN SELECT RAISE(ABORT, 'disk full'); END;")
            .unwrap();
        apply_summary_answer(&v.conn, &job, &id, &sent, "House", "A house.");

        let path = v.vault_path().join("test.db");
        drop(std::mem::replace(&mut v.conn, Connection::open_in_memory().unwrap()));
        v.conn = crate::db::open(&path).unwrap();
        assert_eq!(attempts_of(&v.conn, &job), ("pending".to_string(), 0), "the claim is still the work");
        let input = summary_input(&v.conn, &id).unwrap().unwrap();
        apply_summary_answer(&v.conn, &job, &id, &input, "Cottage", "A cottage.");
        assert_eq!(attempts_of(&v.conn, &job).0, "done");
        assert_eq!(ai_fields(&v.conn, &id).0.as_deref(), Some("Cottage"));
    }

    /// Review R8: picture A's third failed read lands after B replaced it. B gets its own
    /// budget instead of inheriting A's spent one.
    #[test]
    fn v0_39_a_replacement_picture_gets_its_own_retry_budget() {
        let v = TestVault::new();
        let id = make_drawing(&v.conn, "d", SKETCH);
        add_picture(&v.conn, &id, "a", None);
        v.conn.execute("DELETE FROM sync_jobs", []).unwrap();
        insert_job(&v.conn, &id, "caption").unwrap();
        let job: String = v.conn.query_row("SELECT id FROM sync_jobs", [], |r| r.get(0)).unwrap();
        v.conn.execute("UPDATE sync_jobs SET attempts = 2 WHERE id = ?1", [&job]).unwrap();
        // B replaces A during the third call, which then fails.
        v.conn.execute("DELETE FROM attachments WHERE id = 'a'", []).unwrap();
        add_picture(&v.conn, &id, "b", None);
        finish_caption_job(&v.conn, &job, &id, Some("a"), Err("model failed".to_string()));
        assert_eq!(attempts_of(&v.conn, &job), ("pending".to_string(), 2), "superseded: not charged, not finished");
        let batch = claim_bound(&v.conn, &mut String::new());
        assert_eq!(batch[0].2.as_deref(), Some("b"));
        assert_eq!(attempts_of(&v.conn, &job), ("pending".to_string(), 0), "B runs, with all its attempts");

        // The same for a summary whose input changed while its third call failed.
        v.conn.execute("DELETE FROM sync_jobs", []).unwrap();
        insert_job(&v.conn, &id, "title_summary").unwrap();
        let job: String = v.conn.query_row("SELECT id FROM sync_jobs", [], |r| r.get(0)).unwrap();
        v.conn.execute("UPDATE sync_jobs SET attempts = 2 WHERE id = ?1", [&job]).unwrap();
        let sent = summary_input(&v.conn, &id).unwrap().unwrap();
        v.conn.execute("UPDATE objects SET title = 'renamed' WHERE id = ?1", [&id]).unwrap();
        fail_summary(&v.conn, &job, &id, &sent, "model failed".to_string());
        assert_eq!(attempts_of(&v.conn, &job), ("pending".to_string(), 2), "not charged");
        let batch = claim_summary_batch(&v.conn, &mut String::new()).unwrap().0;
        assert_eq!(attempts_of(&v.conn, &job), ("pending".to_string(), 0), "the renamed input's own budget");
        // An unchanged input's failure is charged as before.
        let sent = batch[0].2.clone();
        fail_summary(&v.conn, &job, &id, &sent, "model failed".to_string());
        assert_eq!(attempts_of(&v.conn, &job), ("pending".to_string(), 1));
    }

    /// Review R10: a summary already attempted in this drain is not claimed again, however
    /// often its drawing changes, so the phase ends and captions run.
    #[test]
    fn v0_39_an_attempted_summary_waits_for_the_next_drain() {
        let v = TestVault::new();
        let busy = make_drawing(&v.conn, "Busy", &house());
        let other = make_drawing(&v.conn, "Other", &house());
        v.conn.execute("DELETE FROM sync_jobs", []).unwrap();
        insert_job(&v.conn, &busy, "title_summary").unwrap();
        add_picture(&v.conn, &other, "p", None);
        insert_job(&v.conn, &other, "caption").unwrap();

        let mut seen = String::new();
        let first = claim_summary_batch(&v.conn, &mut seen).unwrap().0;
        assert_eq!(first.len(), 1);
        let (job, _, sent) = first[0].clone();
        // The drawing keeps changing while each answer is in flight.
        for n in 0..3 {
            v.conn.execute("UPDATE objects SET title = ?1 WHERE id = ?2", params![format!("Busy {n}"), busy]).unwrap();
            apply_summary_answer(&v.conn, &job, &busy, &sent, "x", "y");
            assert!(claim_summary_batch(&v.conn, &mut seen).unwrap().0.is_empty(), "not again in this drain");
        }
        assert_eq!(attempts_of(&v.conn, &job).0, "pending", "kept for the next drain");
        assert_eq!(job_count(&v.conn, &other, "caption", "pending"), 1, "the caption phase has its work");
        // The next drain starts with an empty set and picks it up.
        assert_eq!(claim_summary_batch(&v.conn, &mut String::new()).unwrap().0.len(), 1);
    }

    // ── v0.39 fix round 3 ─────────────────────────────────────────────────────────────

    fn job_row(conn: &Connection, job: &str) -> (String, i64, Option<String>) {
        find_job_row(conn, job).unwrap()
    }

    /// Claim a caption batch and bind each job as the drain does at dispatch.
    fn claim_bound(conn: &Connection, cursor: &mut String) -> Vec<(String, String, Option<String>)> {
        claim_caption_batch(conn, cursor)
            .unwrap()
            .into_iter()
            .filter_map(|(job, obj)| bind_caption_attempt(conn, &job, &obj).unwrap().map(|rev| (job, obj, rev)))
            .collect()
    }

    fn only_job(conn: &Connection, id: &str, job_type: &str) -> String {
        conn.query_row("SELECT id FROM sync_jobs WHERE object_id = ?1 AND job_type = ?2", params![id, job_type], |r| r.get(0))
            .unwrap()
    }

    /// Review F6: a note edited during its third failed embed call isn't charged for the old
    /// text, its new text gets a full budget, and its neighbour is charged normally.
    #[test]
    fn v0_39_a_failed_embed_call_charges_only_unchanged_inputs() {
        let v = TestVault::new();
        let edited = make_note(&v.conn, "draft", "first words");
        let steady = make_note(&v.conn, "steady", "same words");
        v.conn.execute("DELETE FROM sync_jobs", []).unwrap();
        let mut batch = Vec::new();
        for id in [&edited, &steady] {
            insert_job(&v.conn, id, "embed_text").unwrap();
            let job = only_job(&v.conn, id, "embed_text");
            let input = embed_input_for(&v.conn, id).unwrap().unwrap();
            begin_attempt(&v.conn, &job, Some(&hash_input(&input))).unwrap();
            v.conn.execute("UPDATE sync_jobs SET attempts = 2 WHERE id = ?1", [&job]).unwrap();
            batch.push((job, id.clone(), input));
        }
        v.conn.execute("UPDATE objects SET content = 'second words' WHERE id = ?1", [&edited]).unwrap();

        apply_embed_outcomes(&v.conn, &batch, Err("llama-server unreachable".to_string()));

        assert_eq!(job_row(&v.conn, &batch[0].0).0, "pending", "the edited note's job waits for its new text");
        assert_eq!(job_row(&v.conn, &batch[0].0).1, 2, "uncharged");
        assert_eq!(job_row(&v.conn, &batch[1].0).0, "failed", "the steady note used its third attempt");
        let input = embed_input_for(&v.conn, &edited).unwrap().unwrap();
        begin_attempt(&v.conn, &batch[0].0, Some(&hash_input(&input))).unwrap();
        assert_eq!(job_row(&v.conn, &batch[0].0).1, 0, "the new text's own budget");
    }

    /// Review F6 (the second half): an Object of any type left with nothing to embed loses
    /// its old vector, not only a drawing.
    #[test]
    fn v0_39_an_emptied_note_loses_its_old_vector() {
        let v = TestVault::new();
        let id = make_note(&v.conn, "", "");
        v.conn.execute("UPDATE objects SET title = NULL, content = NULL, content_text = 'old', embedded_hash = 'h' WHERE id = ?1", [&id]).unwrap();
        write_embedding(&v.conn, &id, &embedding_vec(&[(0, 1.0)])).unwrap();
        enqueue_embed(&v.conn, &id).unwrap();
        let n: i64 = v.conn.query_row("SELECT COUNT(*) FROM object_embeddings_text WHERE object_id = ?1", [&id], |r| r.get(0)).unwrap();
        assert_eq!(n, 0);
    }

    /// Review F7: a summary of typed words (no reading behind it) goes when the words are
    /// erased.
    #[test]
    fn v0_39_a_typed_only_summary_goes_when_the_drawing_is_emptied() {
        let v = TestVault::new();
        let label = serde_json::json!([{"id":"t","type":"text","x":0,"y":0,"text":"House","originalText":"House"}]).to_string();
        let id = make_drawing(&v.conn, "", &label);
        v.conn.execute("UPDATE objects SET title = NULL WHERE id = ?1", [&id]).unwrap();
        v.conn.execute("DELETE FROM sync_jobs", []).unwrap();
        insert_job(&v.conn, &id, "title_summary").unwrap();
        run_summary(&v.conn, &id, "House", "A house label.");
        assert_eq!(ai_fields(&v.conn, &id).2.as_deref(), Some("words"), "made from typed words");
        assert!(fts_hits(&v.conn, "house") > 0);

        set_content(&v.conn, &id, &serde_json::json!([{"id":"t","type":"text","x":0,"y":0,"text":"House","isDeleted":true}]).to_string());
        let (title, summary, _, _) = ai_fields(&v.conn, &id);
        assert_eq!((title, summary), (None, None));
        assert_eq!(fts_hits(&v.conn, "house"), 0);
    }

    /// Review F10: when the job's end can't be written, the claim is not reported done: the
    /// row stays pending with the reason, and the work runs again after a reopen.
    #[test]
    fn v0_39_a_finish_that_cannot_be_written_leaves_the_claim_pending() {
        let mut v = TestVault::new();
        let id = make_drawing(&v.conn, "House", &house());
        add_picture(&v.conn, &id, "p", None);
        v.conn.execute("DELETE FROM sync_jobs", []).unwrap();
        insert_job(&v.conn, &id, "caption").unwrap();
        insert_job(&v.conn, &id, "title_summary").unwrap();
        let caption = only_job(&v.conn, &id, "caption");
        let summary = only_job(&v.conn, &id, "title_summary");
        v.conn
            .execute_batch(
                "CREATE TEMP TRIGGER no_done BEFORE UPDATE OF status ON sync_jobs WHEN NEW.status = 'done' \
                 BEGIN SELECT RAISE(ABORT, 'disk full'); END;",
            )
            .unwrap();
        assert_eq!(finish_caption_job(&v.conn, &caption, &id, Some("p"), Ok(())), None, "surfaced, not success");
        let (status, _, error) = job_row(&v.conn, &caption);
        assert_eq!(status, "pending");
        assert!(error.unwrap().contains("disk full"));

        let input = summary_input(&v.conn, &id).unwrap().unwrap();
        apply_summary_answer(&v.conn, &summary, &id, &input, "Title", "Summary");
        assert_eq!(job_row(&v.conn, &summary).0, "pending");
        assert_eq!(ai_fields(&v.conn, &id).0, None, "the summary rolled back with its job's end");

        let path = v.vault_path().join("test.db");
        drop(std::mem::replace(&mut v.conn, Connection::open_in_memory().unwrap()));
        v.conn = crate::db::open(&path).unwrap();
        assert_eq!(finish_caption_job(&v.conn, &caption, &id, Some("p"), Ok(())), Some(Settled::Marked));
        apply_summary_answer(&v.conn, &summary, &id, &input, "Title", "Summary");
        assert_eq!(job_row(&v.conn, &caption).0, "done");
        assert_eq!(job_row(&v.conn, &summary).0, "done");
    }

    /// Review F11: picture A fails twice, then B replaces it **between** attempts. B's claim
    /// starts a fresh budget, so B's first failure is its first, not A's third.
    #[test]
    fn v0_39_a_replacement_between_attempts_starts_a_fresh_budget() {
        let v = TestVault::new();
        let id = make_drawing(&v.conn, "d", SKETCH);
        add_picture(&v.conn, &id, "a", None);
        v.conn.execute("DELETE FROM sync_jobs", []).unwrap();
        insert_job(&v.conn, &id, "caption").unwrap();
        let job = only_job(&v.conn, &id, "caption");
        for _ in 0..2 {
            let batch = claim_bound(&v.conn, &mut String::new());
            finish_caption_job(&v.conn, &job, &id, batch[0].2.as_deref(), Err("model failed".to_string()));
        }
        assert_eq!(job_row(&v.conn, &job).1, 2);
        v.conn.execute("DELETE FROM attachments WHERE id = 'a'", []).unwrap();
        add_picture(&v.conn, &id, "b", None);
        enqueue_enrichment(&v.conn, &id).unwrap(); // swallowed by the pending job
        let batch = claim_bound(&v.conn, &mut String::new());
        assert_eq!(batch[0].2.as_deref(), Some("b"));
        finish_caption_job(&v.conn, &job, &id, Some("b"), Err("model failed".to_string()));
        assert_eq!(job_row(&v.conn, &job), ("pending".to_string(), 1, Some("model failed".to_string())));
        // The same budget kept for an unchanged picture.
        let batch = claim_bound(&v.conn, &mut String::new());
        finish_caption_job(&v.conn, &job, &id, batch[0].2.as_deref(), Err("model failed".to_string()));
        assert_eq!(job_row(&v.conn, &job).1, 2);
    }

    /// Review F13: a caption superseded in a drain isn't claimed again in it, so the phase
    /// ends (and the phases after it run) while other captions are still read.
    #[test]
    fn v0_39_a_superseded_caption_waits_for_the_next_drain() {
        let v = TestVault::new();
        let busy = make_drawing(&v.conn, "busy", SKETCH);
        let other = make_drawing(&v.conn, "other", &house());
        v.conn.execute("DELETE FROM sync_jobs", []).unwrap();
        add_picture(&v.conn, &busy, "b1", None);
        add_picture(&v.conn, &other, "o1", None);
        insert_job(&v.conn, &busy, "caption").unwrap();
        insert_job(&v.conn, &other, "caption").unwrap();
        let mut cursor = String::new();
        let batch = claim_bound(&v.conn, &mut cursor);
        assert_eq!(batch.len(), 2);
        for (job, obj, rev) in batch {
            if obj == busy {
                // Re-rendered while the model read it.
                v.conn.execute("DELETE FROM attachments WHERE id = 'b1'", []).unwrap();
                add_picture(&v.conn, &busy, "b2", None);
                assert_eq!(finish_caption_job(&v.conn, &job, &obj, rev.as_deref(), Ok(())), Some(Settled::Superseded));
            } else {
                assert_eq!(finish_caption_job(&v.conn, &job, &obj, rev.as_deref(), Ok(())), Some(Settled::Marked));
            }
        }
        assert!(claim_bound(&v.conn, &mut cursor).is_empty(), "the phase ends");
        assert_eq!(job_count(&v.conn, &busy, "caption", "pending"), 1, "kept for the next drain");
        assert_eq!(claim_bound(&v.conn, &mut String::new()).len(), 1);
    }

    /// Review F14: one drawing that can't be read fails its own summary job; the healthy
    /// summary is still claimed and the drain goes on.
    #[test]
    fn v0_39_an_unreadable_object_fails_only_its_own_summary() {
        let v = TestVault::new();
        let bad = make_drawing(&v.conn, "bad", SKETCH);
        let good = make_drawing(&v.conn, "good", SKETCH);
        v.conn.execute("DELETE FROM sync_jobs", []).unwrap();
        insert_job(&v.conn, &bad, "title_summary").unwrap();
        insert_job(&v.conn, &good, "title_summary").unwrap();
        v.conn.execute("UPDATE objects SET content = X'00FF' WHERE id = ?1", [&bad]).unwrap();
        let batch = claim_summary_batch(&v.conn, &mut String::new()).expect("the claim survives").0;
        assert_eq!(batch.iter().map(|b| b.1.clone()).collect::<Vec<_>>(), vec![good.clone()]);
        let (status, attempts, error) = job_row(&v.conn, &only_job(&v.conn, &bad, "title_summary"));
        assert_eq!((status.as_str(), attempts), ("pending", 1));
        assert!(error.unwrap().contains("reading the Object"));
    }

    /// Review F19: leading jobs with nothing to summarise are finished and skipped in the same
    /// claim; a fifth with input is still returned.
    #[test]
    fn v0_39_empty_summaries_dont_end_the_phase() {
        let v = TestVault::new();
        let mut empties = Vec::new();
        for _ in 0..4 {
            let id = make_drawing(&v.conn, "", SKETCH);
            v.conn.execute("UPDATE objects SET title = NULL WHERE id = ?1", [&id]).unwrap();
            empties.push(id);
        }
        let healthy = make_drawing(&v.conn, "Kitchen", SKETCH);
        v.conn.execute("DELETE FROM sync_jobs", []).unwrap();
        for id in empties.iter().chain([&healthy]) {
            insert_job(&v.conn, id, "title_summary").unwrap();
        }
        let batch = claim_summary_batch(&v.conn, &mut String::new()).unwrap().0;
        assert_eq!(batch.iter().map(|b| b.1.clone()).collect::<Vec<_>>(), vec![healthy]);
        for id in &empties {
            assert_eq!(job_count(&v.conn, id, "title_summary", "done"), 1);
        }
    }

    // ── v0.39 fix round 4 ─────────────────────────────────────────────────────────────

    /// Review F7 (round 4): a summary made from typed words goes when the words are erased,
    /// even though the user's title is kept and still gives the drawing an input.
    #[test]
    fn v0_39_an_erased_word_takes_its_summary_with_it_under_a_kept_title() {
        let v = TestVault::new();
        let label = serde_json::json!([{"id":"t","type":"text","x":0,"y":0,"text":"House","originalText":"House"}]).to_string();
        let id = make_drawing(&v.conn, "Sketch", &label);
        v.conn.execute("DELETE FROM sync_jobs", []).unwrap();
        insert_job(&v.conn, &id, "title_summary").unwrap();
        run_summary(&v.conn, &id, "House", "A house label.");
        assert_eq!(ai_fields(&v.conn, &id).2.as_deref(), Some("words"));

        set_content(&v.conn, &id, &serde_json::json!([{"id":"t","type":"text","x":0,"y":0,"text":"House","isDeleted":true}]).to_string());
        let (ai_title, ai_summary, source, _) = ai_fields(&v.conn, &id);
        assert_eq!((ai_title, ai_summary, source), (None, None, None), "the summary of the erased word goes");
        let title: Option<String> = v.conn.query_row("SELECT title FROM objects WHERE id = ?1", [&id], |r| r.get(0)).unwrap();
        assert_eq!(title.as_deref(), Some("Sketch"));
        assert_eq!(fts_hits(&v.conn, "house"), 0);
        assert_eq!(job_count(&v.conn, &id, "title_summary", "pending"), 1, "summarised again from the title");
    }

    /// Reviews F11/G6: a caption job's picture and budget are bound when it is dispatched, not
    /// when its batch was claimed. A picture published while an earlier slot is read is the
    /// one the later slot reads, on that picture's own budget; a claim finished meanwhile is
    /// not run.
    #[test]
    fn v0_39_a_later_slot_binds_the_picture_it_is_dispatched_with() {
        let v = TestVault::new();
        let x = make_drawing(&v.conn, "x", SKETCH);
        let y = make_drawing(&v.conn, "y", &house());
        v.conn.execute("DELETE FROM sync_jobs", []).unwrap();
        add_picture(&v.conn, &x, "xa", None);
        add_picture(&v.conn, &y, "ya", None);
        insert_job(&v.conn, &x, "caption").unwrap();
        insert_job(&v.conn, &y, "caption").unwrap();
        let jy = only_job(&v.conn, &y, "caption");
        v.conn.execute("UPDATE sync_jobs SET attempts = 2, attempt_rev = 'ya' WHERE id = ?1", [&jy]).unwrap();

        let batch = claim_caption_batch(&v.conn, &mut String::new()).unwrap();
        assert_eq!(batch.iter().map(|b| b.1.clone()).collect::<Vec<_>>(), vec![x.clone(), y.clone()]);
        // Slot 1 is read; meanwhile y is rendered again.
        let rx = bind_caption_attempt(&v.conn, &batch[0].0, &x).unwrap().unwrap();
        v.conn.execute("DELETE FROM attachments WHERE id = 'ya'", []).unwrap();
        add_picture(&v.conn, &y, "yb", None);
        finish_caption_job(&v.conn, &batch[0].0, &x, rx.as_deref(), Ok(()));

        let ry = bind_caption_attempt(&v.conn, &jy, &y).unwrap().unwrap();
        assert_eq!(ry.as_deref(), Some("yb"), "bound to the picture it will read");
        let bound: (Option<String>, i64) =
            v.conn.query_row("SELECT attempt_rev, attempts FROM sync_jobs WHERE id = ?1", [&jy], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        assert_eq!(bound, (Some("yb".to_string()), 0), "with yb's own budget");
        finish_caption_job(&v.conn, &jy, &y, ry.as_deref(), Err("model failed".to_string()));
        assert_eq!(job_row(&v.conn, &jy), ("pending".to_string(), 1, Some("model failed".to_string())));
        let object = crate::commands::objects::fetch_one(&v.conn, &y).unwrap();
        let state = crate::commands::drawings::reading_of(&v.conn, &object).unwrap();
        assert!(state.pending && !state.failed, "still being read, not failed");

        // A claim finished elsewhere before its dispatch is not run.
        v.conn.execute("UPDATE sync_jobs SET status = 'done' WHERE id = ?1", [&jy]).unwrap();
        assert_eq!(bind_caption_attempt(&v.conn, &jy, &y).unwrap(), None);
    }

    /// Review G7: the embed claim pages by job id, so jobs tried in this drain and left
    /// pending (superseded) don't hide the jobs behind them.
    #[test]
    fn v0_39_the_embed_claim_pages_past_jobs_already_tried() {
        let v = TestVault::new();
        let ids: Vec<String> = ["one", "two", "three"].iter().map(|t| make_note(&v.conn, t, &format!("{t} words"))).collect();
        v.conn.execute("DELETE FROM sync_jobs", []).unwrap();
        for id in &ids {
            insert_job(&v.conn, id, "embed_text").unwrap();
        }
        let mut cursor = String::new();
        let (first, more) = claim_embed_batch(&v.conn, &mut cursor, 2).unwrap();
        assert_eq!(first.len(), 2);
        assert!(more);
        // Both attempts are superseded: left pending, uncharged.
        for (job, _, _) in &first {
            assert_eq!(attempts_of(&v.conn, job), ("pending".to_string(), 0));
        }
        let (second, more) = claim_embed_batch(&v.conn, &mut cursor, 2).unwrap();
        assert_eq!(second.iter().map(|b| b.1.clone()).collect::<Vec<_>>(), vec![ids[2].clone()]);
        assert!(!more);
        assert!(claim_embed_batch(&v.conn, &mut cursor, 2).unwrap().0.is_empty(), "the phase ends");
        assert_eq!(claim_embed_batch(&v.conn, &mut String::new(), 2).unwrap().0.len(), 2, "the next drain starts over");
    }

    /// Review G9: one summary claim works through one page under one hold of the lock; a
    /// writer that gets the lock between pages is seen by the next claim of the same drain.
    #[test]
    fn v0_39_a_summary_claim_holds_the_lock_for_one_page_only() {
        let v = TestVault::new();
        let mut empties = Vec::new();
        for _ in 0..(CLAIM_PAGE + 2) {
            let id = make_drawing(&v.conn, "", SKETCH);
            v.conn.execute("UPDATE objects SET title = NULL WHERE id = ?1", [&id]).unwrap();
            empties.push(id);
        }
        v.conn.execute("DELETE FROM sync_jobs", []).unwrap();
        for id in &empties {
            insert_job(&v.conn, id, "title_summary").unwrap();
        }
        let finished = |conn: &Connection| -> i64 {
            conn.query_row("SELECT COUNT(*) FROM sync_jobs WHERE job_type = 'title_summary' AND status = 'done'", [], |r| r.get(0)).unwrap()
        };
        let mut cursor = String::new();
        let (batch, more) = claim_summary_batch(&v.conn, &mut cursor).unwrap();
        assert!(batch.is_empty());
        assert!(more, "a page of finished claims means claim again");
        assert_eq!(finished(&v.conn), CLAIM_PAGE as i64, "one page, not the whole run");

        // A writer between pages.
        let healthy = make_drawing(&v.conn, "Kitchen", SKETCH);
        insert_job(&v.conn, &healthy, "title_summary").unwrap();
        let (batch, more) = claim_summary_batch(&v.conn, &mut cursor).unwrap();
        assert_eq!(batch.iter().map(|b| b.1.clone()).collect::<Vec<_>>(), vec![healthy]);
        assert!(!more);
        assert_eq!(finished(&v.conn), (CLAIM_PAGE + 2) as i64);
    }

    /// Review F16: a plain scene save doesn't re-arm this picture's failed caption; "Retry
    /// failed" does, and a new picture gets its own job.
    #[test]
    fn v0_39_a_failed_caption_is_rearmed_only_by_retry_or_a_new_picture() {
        let v = TestVault::new();
        let id = make_drawing(&v.conn, "d", &house());
        add_picture(&v.conn, &id, "p", None);
        v.conn.execute("DELETE FROM sync_jobs", []).unwrap();
        insert_job(&v.conn, &id, "caption").unwrap();
        let job = only_job(&v.conn, &id, "caption");
        for _ in 0..3 {
            let batch = claim_bound(&v.conn, &mut String::new());
            finish_caption_job(&v.conn, &job, &id, batch[0].2.as_deref(), Err("model failed".to_string()));
        }
        assert_eq!(job_row(&v.conn, &job).0, "failed");

        set_content(&v.conn, &id, &house()); // the editor's first save on reopening
        assert_eq!(job_count(&v.conn, &id, "caption", "pending"), 0, "no silent re-arm");

        assert_eq!(crate::commands::drawings::drawings_with_failed_captions(&v.conn).unwrap(), vec![id.clone()]);
        retry_failed(&v.conn).unwrap();
        assert_eq!(job_row(&v.conn, &job).0, "pending", "Retry failed re-arms it");

        v.conn.execute("UPDATE sync_jobs SET status = 'failed' WHERE id = ?1", [&job]).unwrap();
        v.conn.execute("DELETE FROM attachments WHERE id = 'p'", []).unwrap();
        add_picture(&v.conn, &id, "q", None);
        enqueue_enrichment(&v.conn, &id).unwrap();
        assert_eq!(job_count(&v.conn, &id, "caption", "pending"), 1, "a new picture is read");
    }
}
