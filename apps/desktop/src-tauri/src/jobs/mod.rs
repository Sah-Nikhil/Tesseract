//! Job pipeline (v0.4 embeddings + v0.5 enrichment). Opportunistic drain, slot-
//! grouped so heavy models load once per batch (v0.5 D5): extract_text (no model)
//! → embed_text (embedding slot) → title_summary (generative) → caption (captioning).
//! Background jobs write only AI-owned fields (ai_title/ai_summary/content-derived
//! text, D2); tags and Collection names happen inside Sync only.

use crate::commands::objects::now_ms;
use crate::models_host::{llama_server_path, text_model_path, TextEmbedder};
use crate::sync::config;
use crate::vault::AppState;
use rusqlite::{params, Connection, OptionalExtension};
use sha2::{Digest, Sha256};
use std::sync::atomic::Ordering;
use tauri::{AppHandle, Manager};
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
    let row: Option<(String, Option<String>, Option<String>, String)> = conn
        .query_row(
            "SELECT type, title, content, content_format FROM objects WHERE id = ?1 AND deleted_at IS NULL",
            [object_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()?;
    let Some((type_, title, content, content_format)) = row else {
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
        "bookmark" | "website" => format!("{t} {}", content.as_deref().unwrap_or("").trim()),
        // v0.5: image captions and PDF extracted text land in `content`, unifying
        // these types into text space (D4/D12).
        "image" | "canvas_drawing" | "pdf" | "voice_memo" => {
            format!("{t}\n{}", content.as_deref().unwrap_or("").trim())
        }
        _ => return Ok(None),
    };
    let s = s.trim().to_string();
    Ok(if s.is_empty() { None } else { Some(s) })
}

fn insert_job(conn: &Connection, object_id: &str, job_type: &str) -> rusqlite::Result<()> {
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
    let has_content = content.as_deref().map(|c| !c.trim().is_empty()).unwrap_or(false);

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
    Ok(())
}

/// Store a text embedding (JSON array form — sqlite-vec parses it).
pub fn write_embedding(conn: &Connection, object_id: &str, vec: &[f32]) -> Result<(), String> {
    let json = serde_json::to_string(vec).map_err(|e| e.to_string())?;
    conn.execute(
        "INSERT OR REPLACE INTO object_embeddings_text(object_id, embedding) VALUES (?1, ?2)",
        params![object_id, json],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// Store an image embedding (v0.7.5 — same JSON-array convention as text).
pub fn write_image_embedding(conn: &Connection, object_id: &str, vec: &[f32]) -> Result<(), String> {
    let json = serde_json::to_string(vec).map_err(|e| e.to_string())?;
    conn.execute(
        "INSERT OR REPLACE INTO object_embeddings_image(object_id, embedding) VALUES (?1, ?2)",
        params![object_id, json],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// v0.10 D6a/D11: shared by the desktop IPC command and `GET /health`'s `pendingJobs`.
pub(crate) fn pending_count_core(conn: &Connection) -> Result<i64, String> {
    conn.query_row(
        "SELECT COUNT(*) FROM sync_jobs WHERE status = 'pending'",
        [],
        |r| r.get(0),
    )
    .map_err(|e| e.to_string())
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

fn mark(conn: &Connection, job_id: &str, ok: bool) {
    if ok {
        let _ = conn.execute("UPDATE sync_jobs SET status='done' WHERE id=?1", [job_id]);
    } else {
        let _ = conn.execute(
            "UPDATE sync_jobs SET attempts = attempts + 1, \
             status = CASE WHEN attempts + 1 >= ?2 THEN 'failed' ELSE 'pending' END WHERE id = ?1",
            params![job_id, config::MAX_ATTEMPTS],
        );
    }
}

/// Drain all pending jobs, slot-grouped. Returns count of embeddings written (the
/// number Sync's summary reports). Guarded to a single concurrent drain.
pub async fn drain_embeddings(app: &AppHandle) -> Result<usize, String> {
    let state = app.state::<AppState>();
    if state.draining.swap(true, Ordering::SeqCst) {
        return Ok(0);
    }
    let res = drain_inner(app).await;
    app.state::<AppState>().draining.store(false, Ordering::SeqCst);
    res
}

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
                    mark(conn, &job_id, true);
                }
                _ => mark(conn, &job_id, false),
            }
        }
    }

    // Phase 0b — fetch_link_preview (v0.17.2, ADR-0022). Network, no model, so it
    // sits beside extract_text rather than in a model slot. Gated on the Settings
    // switch *here* rather than at enqueue time: jobs queued while it was off stay
    // pending and drain the first time it's on, which is the behaviour you want when
    // you flip it after pasting a batch of links.
    if crate::vault::read_config(app).map(|c| c.fetch_link_previews).unwrap_or(false) {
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
                            mark(conn, &job_id, false);
                        }
                        continue;
                    }
                };

                let fetched = crate::link_preview::fetch_preview(url.trim()).await;

                let guard = state.db.lock().unwrap();
                let conn = guard.as_ref().ok_or("vault not initialized")?;
                match fetched {
                    Ok(f) if f.title.is_some() || f.image.is_some() => {
                        let applied =
                            crate::link_preview::apply_preview(conn, &vault, &obj_id, &f);
                        if applied.is_ok() {
                            // The card's displayed name changed ⇒ its embedding input did.
                            let _ = enqueue_embed(conn, &obj_id);
                        }
                        mark(conn, &job_id, applied.is_ok());
                    }
                    // A page with no OG tags and no <title> is a *successful* fetch
                    // that found nothing. Retrying finds the same nothing twice more
                    // and burns the attempt budget, so this is done, not failed.
                    Ok(_) => mark(conn, &job_id, true),
                    Err(_) => mark(conn, &job_id, false),
                }
            }
        }
    }

    // Phase 1 — embed_text.
    let mut total = 0usize;
    if ensure_embedder(app).await {
        loop {
            let batch: Vec<(String, String, String)> = {
                let guard = state.db.lock().unwrap();
                let conn = guard.as_ref().ok_or("vault not initialized")?;
                let claimed = claim(conn, "embed_text", config::EMBED_BATCH)?;
                let mut out = Vec::new();
                for (job_id, obj_id) in claimed {
                    match embed_input_for(conn, &obj_id).map_err(|e| e.to_string())? {
                        Some(input) => out.push((job_id, obj_id, input)),
                        None => mark(conn, &job_id, true),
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
                        write_embedding(conn, obj_id, vec)?;
                        conn.execute(
                            "UPDATE objects SET embedded_hash = ?1 WHERE id = ?2",
                            params![hash_input(input), obj_id],
                        )
                        .map_err(|e| e.to_string())?;
                        mark(conn, job_id, true);
                        total += 1;
                    }
                }
                Err(e) => {
                    for (job_id, _, _) in &batch {
                        mark(conn, job_id, false);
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

    Ok(total)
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
                    None => mark(conn, &job_id, false), // attachment not written yet — retry next drain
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
                    mark(conn, job_id, true);
                }
            }
            Err(e) => {
                for (job_id, _, _) in &batch {
                    mark(conn, job_id, false);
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
                    None => mark(conn, &job_id, true),
                }
            }
            out
        };
        if batch.is_empty() {
            break;
        }
        for (job_id, obj_id, input) in batch {
            let result = {
                let g = state.generative.lock().await;
                let chat = g.as_ref().ok_or("generative gone")?;
                chat.complete_json(
                    crate::ai::prompts::TITLE_SUMMARY_SYSTEM,
                    &input,
                    crate::ai::prompts::TITLE_SUMMARY_SCHEMA,
                )
                .await
            };
            let guard = state.db.lock().unwrap();
            let conn = guard.as_ref().ok_or("vault not initialized")?;
            match result {
                Ok(v) => {
                    let title = v.get("title").and_then(|t| t.as_str()).unwrap_or("");
                    let summary = v.get("summary").and_then(|s| s.as_str()).unwrap_or("");
                    // D11: ai_title only — never touches the user-owned `title`.
                    conn.execute(
                        "UPDATE objects SET ai_title = ?1, ai_summary = ?2 WHERE id = ?3",
                        params![title, summary, obj_id],
                    )
                    .map_err(|e| e.to_string())?;
                    mark(conn, &job_id, true);
                }
                Err(_) => mark(conn, &job_id, false),
            }
        }
    }
    Ok(())
}

async fn drain_captions(app: &AppHandle) -> Result<(), String> {
    let state = app.state::<AppState>();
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
            let ok = caption_one(app, &obj_id).await;
            let guard = state.db.lock().unwrap();
            let conn = guard.as_ref().ok_or("vault not initialized")?;
            mark(conn, &job_id, ok);
        }
    }
    Ok(())
}

/// Caption an image Object (→ content, D4) or a Note's image attachments
/// (→ attachments.extracted_text, ADR-0001). Chains a re-embed either way.
///
/// v0.14 D9: also fetches `objects.title` so the captioner gets filename/note-title
/// context — otherwise the model never sees a name like `hackerhut.png` at all.
async fn caption_one(app: &AppHandle, obj_id: &str) -> bool {
    let state = app.state::<AppState>();

    // Gather targets: (attachment_id or None, abs path, mime)
    let (type_, title, vault, targets): (
        String,
        Option<String>,
        std::path::PathBuf,
        Vec<(Option<String>, String, String)>,
    ) = {
        let guard = state.db.lock().unwrap();
        let Some(conn) = guard.as_ref() else { return false };
        let Some(vault) = state.vault.lock().unwrap().clone() else { return false };
        let Ok((type_, title)): rusqlite::Result<(String, Option<String>)> = conn.query_row(
            "SELECT type, title FROM objects WHERE id = ?1",
            [obj_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        ) else {
            return false;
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
                return false;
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
        return true; // nothing to do counts as done
    }

    for (att_id, rel_path, mime) in targets {
        let abs = vault.join(&rel_path);
        let Ok(bytes) = std::fs::read(&abs) else { return false };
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
            let Some(cap) = c.as_ref() else { return false };
            cap.caption(&bytes, &mime, &prompt).await
        };
        let Ok(text) = caption else { return false };

        let guard = state.db.lock().unwrap();
        let Some(conn) = guard.as_ref() else { return false };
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
            return false;
        }
        let _ = enqueue_embed(conn, obj_id);
        if type_ == "image" {
            let _ = enqueue_enrichment(conn, obj_id); // now has content ⇒ title/summary
        }
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::{embedding_vec, make_note, make_object, TestVault};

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
}
