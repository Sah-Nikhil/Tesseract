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
        "image" | "canvas_drawing" | "pdf" => {
            format!("{t}\n{}", content.as_deref().unwrap_or("").trim())
        }
        _ => return Ok(None),
    };
    let s = s.trim().to_string();
    Ok(if s.is_empty() { None } else { Some(s) })
}

pub(crate) fn insert_job(conn: &Connection, object_id: &str, job_type: &str) -> rusqlite::Result<()> {
    // UNIQUE(object_id, job_type) WHERE pending ⇒ OR IGNORE dedupes storms.
    conn.execute(
        "INSERT OR IGNORE INTO sync_jobs (id, object_id, job_type, status, attempts, created_at) \
         VALUES (?1, ?2, ?3, 'pending', 0, ?4)",
        params![Uuid::now_v7().to_string(), object_id, job_type, now_ms()],
    )?;
    Ok(())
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
        return Ok(());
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
    let row: Option<(String, Option<String>, Option<String>, Option<String>)> = conn
        .query_row(
            "SELECT type, content, ai_title, ai_enriched_by FROM objects WHERE id = ?1 AND deleted_at IS NULL",
            [object_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()?;
    let Some((type_, content, ai_title, ai_enriched_by)) = row else {
        return Ok(());
    };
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
pub fn enqueue_transcriptions(conn: &Connection, now: i64) -> rusqlite::Result<usize> {
    let cutoff = now - config::TRANSCRIBE_ABANDONED_AFTER_MS;
    let ids: Vec<String> = {
        let mut stmt = conn.prepare(
            "SELECT o.id FROM objects o \
             WHERE o.type = 'voice_memo' AND o.deleted_at IS NULL \
             AND (o.content IS NULL OR TRIM(o.content) = '') \
             AND o.modified_at < ?1 \
             AND EXISTS (SELECT 1 FROM attachments a WHERE a.object_id = o.id \
                         AND COALESCE(a.mime_type,'') LIKE 'audio/%')",
        )?;
        let rows = stmt.query_map([cutoff], |r| r.get::<_, String>(0))?;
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
pub(crate) fn write_desktop_transcript(
    conn: &Connection,
    obj_id: &str,
    text: &str,
    now: i64,
) -> Result<(), String> {
    let row: Option<(Option<String>, Option<String>)> = conn
        .query_row(
            "SELECT content, transcript_by FROM objects WHERE id = ?1",
            [obj_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let Some((stored, by)) = row else {
        return Err("the memo no longer exists".to_string());
    };
    if by.as_deref() == Some("user") {
        return Ok(());
    }
    let unchanged = stored.as_deref().map(flatten_tiptap).as_deref() == Some(text.trim());
    if unchanged {
        let watermark = crate::commands::objects::next_watermark(conn)?;
        conn.execute(
            "UPDATE objects SET transcript_by = 'desktop', synced_at = ?1 \
             WHERE id = ?2 AND transcript_by IS NOT 'user'",
            params![watermark, obj_id],
        )
    } else {
        conn.execute(
            "UPDATE objects SET content = ?1, transcript_by = 'desktop', transcript_segments = NULL, \
               modified_at = MAX(?2, modified_at + 1) \
             WHERE id = ?3 AND transcript_by IS NOT 'user'",
            params![wrap_plain_text(text), now, obj_id],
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
fn finish_transcribe_job(conn: &Connection, job_id: &str, obj_id: &str, outcome: Result<(), String>) {
    let succeeded = outcome.is_ok();
    mark(conn, job_id, outcome);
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
    match outcome {
        Ok(()) => {
            let _ = conn.execute(
                "UPDATE sync_jobs SET status='done', last_error=NULL WHERE id=?1",
                [job_id],
            );
        }
        Err(e) => {
            let msg: String = e.chars().take(ERROR_MAX_CHARS).collect();
            let _ = conn.execute(
                "UPDATE sync_jobs SET attempts = attempts + 1, \
                 status = CASE WHEN attempts + 1 >= ?2 THEN 'failed' ELSE 'pending' END, \
                 last_error = ?3, last_failed_at = ?4 WHERE id = ?1",
                params![job_id, config::MAX_ATTEMPTS, msg, now_ms()],
            );
        }
    }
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
    let n = tx.execute(
        &format!("UPDATE sync_jobs SET status = 'pending', attempts = 0 WHERE status = 'failed' AND {LIVE_JOB_SQL}"),
        [],
    )?;
    tx.commit()?;
    Ok(n)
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
pub fn retry_failed_on_launch(conn: &Connection) -> usize {
    match retry_failed(conn) {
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
    // v0.19.5: `seen` closes a head-of-line hole. A job that fails stays `pending`
    // until it burns MAX_ATTEMPTS, so re-claiming within the same pass would hand
    // back the same failing job forever. The old code avoided that only by aborting
    // the entire drain on the first failure — which is exactly what let one
    // un-writable embedding starve every job behind it and every later phase.
    let mut total = 0usize;
    let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();
    if ensure_embedder(app).await {
        loop {
            let batch: Vec<(String, String, String)> = {
                let guard = state.db.lock().unwrap();
                let conn = guard.as_ref().ok_or("vault not initialized")?;
                let claimed = claim(conn, "embed_text", config::EMBED_BATCH)?;
                let mut out = Vec::new();
                for (job_id, obj_id) in claimed {
                    if !seen.insert(job_id.clone()) {
                        continue; // already attempted this pass — leave it for the next drain
                    }
                    match embed_input_for(conn, &obj_id).map_err(|e| e.to_string())? {
                        Some(input) => out.push((job_id, obj_id, input)),
                        None => mark(conn, &job_id, Ok(())),
                    }
                }
                out
            };
            if batch.is_empty() {
                break;
            }
            let inputs: Vec<String> = batch.iter().map(|(_, _, i)| i.clone()).collect();
            let vectors = {
                let g = state.embedder.lock().await;
                let emb = g.as_ref().ok_or("embedder gone")?;
                emb.embed(&inputs).await
            };
            let guard = state.db.lock().unwrap();
            let conn = guard.as_ref().ok_or("vault not initialized")?;
            match vectors {
                Ok(vs) => {
                    for ((job_id, obj_id, input), vec) in batch.iter().zip(vs.iter()) {
                        // v0.19.5: **one job's failure is that job's failure.** These
                        // writes used to be `?`, so a single un-writable row aborted
                        // the whole drain — leaving the other 14 jobs in the batch
                        // unmarked and un-embedded, and phases 1b–5 unrun, on every
                        // pass forever. The job is marked failed and the loop moves
                        // on; three strikes and `claim` stops offering it.
                        let written = write_embedding(conn, obj_id, vec).and_then(|()| {
                            conn.execute(
                                "UPDATE objects SET embedded_hash = ?1 WHERE id = ?2",
                                params![hash_input(input), obj_id],
                            )
                            .map(|_| ())
                            .map_err(|e| e.to_string())
                        });
                        match written {
                            Ok(()) => {
                                mark(conn, job_id, Ok(()));
                                total += 1;
                            }
                            Err(e) => {
                                eprintln!("[tesseract] embed write failed for {obj_id}: {e}");
                                mark(conn, job_id, Err(format!("storing the embedding failed: {e}")));
                            }
                        }
                    }
                }
                // A failure of the embedding *call* is different: it takes out the
                // whole batch at once and is almost always the model being down, so
                // there is nothing to be gained by continuing this phase.
                Err(e) => {
                    for (job_id, _, _) in &batch {
                        mark(conn, job_id, Err(format!("embedding failed: {e}")));
                    }
                    return Err(format!("embedding failed: {e}"));
                }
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
    let _ = drain_memo_timings(app).await;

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
            mark(conn, &job_id, Err("the generative model is not installed".to_string()));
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
    let waiting = {
        let guard = state.db.lock().unwrap();
        guard
            .as_ref()
            .is_some_and(|c| crate::sync::retag::run_waiting(c) || crate::memo_timings::jobs_waiting(c))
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

    loop {
        let batch: Vec<(String, String, String)> = {
            let guard = state.db.lock().unwrap();
            let conn = guard.as_ref().ok_or("vault not initialized")?;
            let claimed = claim(conn, "title_summary", 4)?;
            let mut out = Vec::new();
            for (job_id, obj_id) in claimed {
                match embed_input_for(conn, &obj_id).map_err(|e| e.to_string())? {
                    Some(input) => {
                        let clipped: String = input.chars().take(12_000).collect();
                        out.push((job_id, obj_id, clipped));
                    }
                    None => mark(conn, &job_id, Ok(())),
                }
            }
            out
        };
        if batch.is_empty() {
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
                (job_id, obj_id, result)
            }
        ));
        while let Some((job_id, obj_id, result)) = answers.next().await {
            let guard = state.db.lock().unwrap();
            let conn = guard.as_ref().ok_or("vault not initialized")?;
            match result {
                Ok(v) => {
                    let title = v.get("title").and_then(|t| t.as_str()).unwrap_or("");
                    let summary = v.get("summary").and_then(|s| s.as_str()).unwrap_or("");
                    // D11: ai_title only — never touches the user-owned `title`.
                    apply_title_summary(conn, &obj_id, title, summary)?;
                    mark(conn, &job_id, Ok(()));
                }
                Err(e) => mark(conn, &job_id, Err(format!("the generative model failed: {e}"))),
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
                    Err("the transcription engine could not be started".to_string()),
                );
            }
            return Ok(());
        }
    }
    make_room_for(app, "transcription").await;

    loop {
        // One at a time, not a batch: whisper is the heaviest slot in the app and a
        // 28-minute memo is a single job that runs for minutes. Claiming four would
        // only make the failure blast radius bigger.
        let batch = {
            let guard = state.db.lock().unwrap();
            let conn = guard.as_ref().ok_or("vault not initialized")?;
            claim(conn, "transcribe", 1)?
        };
        let Some((job_id, obj_id)) = batch.into_iter().next() else {
            break;
        };
        let outcome = transcribe_one(app, &obj_id).await;
        let guard = state.db.lock().unwrap();
        let conn = guard.as_ref().ok_or("vault not initialized")?;
        finish_transcribe_job(conn, &job_id, &obj_id, outcome);
    }
    Ok(())
}

/// v0.31.31 (ADR-0054): run memo-timing jobs one at a time, read fresh each time (so a
/// Cancel is never outrun), until none are left or `TIMING_PHASE_BUDGET_MS` is spent.
/// A missing audio slot fails each waiting job with the reason (ADR-0030).
///
/// v0.31.33: runs a run's jobs and those queued after a desktop transcript alike, and,
/// like `drain_retags`, never while `sync_running` is set: a Sync's drain skips it and a
/// background drain stops at the next job once a Sync starts.
async fn drain_memo_timings(app: &AppHandle) -> Result<(), String> {
    use crate::memo_timings;
    let state = app.state::<AppState>();
    if state.sync_running.load(Ordering::SeqCst) {
        return Ok(());
    }
    {
        let guard = state.db.lock().unwrap();
        let conn = guard.as_ref().ok_or("vault not initialized")?;
        if !memo_timings::jobs_waiting(conn) {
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
            t.is_none().then(|| "the transcription engine could not be started".to_string())
        }
    };
    if let Some(reason) = unavailable {
        let guard = state.db.lock().unwrap();
        let conn = guard.as_ref().ok_or("vault not initialized")?;
        let mut seen = std::collections::HashSet::new();
        while let Some((job_id, _)) = memo_timings::next_job(conn, &seen)? {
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
            memo_timings::next_job(conn, &seen)?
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

/// The rest of `transcribe_one`, once the audio is decoded.
async fn transcribe_decoded(app: &AppHandle, obj_id: &str, pcm: crate::ai::audio::Pcm) -> Result<(), String> {
    let state = app.state::<AppState>();
    // v0.31.33: the plain transcript, timestamps off (`Transcriber::transcribe`).
    let transcript = {
        let guard = state.transcriber.lock().await;
        let t = guard.as_ref().ok_or("the transcription slot is not loaded")?;
        t.transcribe(&pcm).await?
    };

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
    write_desktop_transcript(conn, obj_id, &transcript, now_ms())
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

    loop {
        let batch = {
            let guard = state.db.lock().unwrap();
            let conn = guard.as_ref().ok_or("vault not initialized")?;
            claim(conn, "caption", 4)?
        };
        if batch.is_empty() {
            break;
        }
        for (job_id, obj_id) in batch {
            let outcome = caption_one(app, &obj_id).await;
            let guard = state.db.lock().unwrap();
            let conn = guard.as_ref().ok_or("vault not initialized")?;
            mark(conn, &job_id, outcome);
        }
    }
    Ok(())
}

/// Caption an image Object (→ content, D4) or a Note's image attachments
/// (→ attachments.extracted_text, ADR-0001). Chains a re-embed either way.
///
/// v0.14 D9: also fetches `objects.title` so the captioner gets filename/note-title
/// context — otherwise the model never sees a name like `hackerhut.png` at all.
async fn caption_one(app: &AppHandle, obj_id: &str) -> Result<(), String> {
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
        // v0.14 D9: image Object ⇒ context is its title (= original filename);
        // inline note attachment ⇒ context names the note it's embedded in.
        let context: Option<String> = match &att_id {
            None => title.as_deref().map(str::trim).filter(|t| !t.is_empty()).map(str::to_string),
            Some(_) => title
                .as_deref()
                .map(str::trim)
                .filter(|t| !t.is_empty())
                .map(|t| format!("appears in a note titled \"{t}\"")),
        };
        let prompt = crate::ai::prompts::caption_prompt(context.as_deref());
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
        let ok = match &att_id {
            // Inline note image: extracted_text only — never an Object (ADR-0001).
            Some(aid) => conn
                .execute(
                    "UPDATE attachments SET extracted_text = ?1 WHERE id = ?2",
                    params![text, aid],
                )
                .is_ok(),
            // Image Object: caption becomes content → joins text space (D4).
            None => conn
                .execute(
                    "UPDATE objects SET content = ?1 WHERE id = ?2",
                    params![text, obj_id],
                )
                .is_ok(),
        };
        if !ok {
            return Err("storing the caption failed".to_string());
        }
        let _ = enqueue_embed(conn, obj_id);
        if type_ == "image" {
            let _ = enqueue_enrichment(conn, obj_id); // now has content ⇒ title/summary
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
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
}
