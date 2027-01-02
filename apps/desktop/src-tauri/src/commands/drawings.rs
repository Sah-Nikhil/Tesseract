//! v0.39 (ADR-0057): a Canvas Drawing's picture and the photos dropped into it, both kept as
//! ordinary `attachments` rows of the drawing (migration 0026).
//!
//! - **The picture** (`rendered_from` set): a PNG the desktop frontend renders from the
//!   drawing with Excalidraw's export, because Rust can't render Excalidraw. The captioning
//!   model reads it (`jobs::caption_one`'s drawing branch) and the reading lands in the
//!   picture's `extracted_text`, which `jobs::embed_input_for` adds to the drawing's text.
//!   `rendered_from` is the shape fingerprint (`drawing::drawing_fingerprint`) the picture
//!   was made from: a drawing needs a new picture only when its fingerprint differs.
//! - **A photo** (`drawing_file_id` set): Excalidraw holds a dropped image as base64 in its
//!   `files`, which the editor never stored, so the photo was lost on reload. Each one is now
//!   a file in the Vault, keyed by Excalidraw's `fileId`.
//!
//! Every write puts its bytes in `attachments/<id>.<uuid>.part` with no database lock, then
//! takes the lock for one short transaction that writes the row and renames the file into
//! place before the commit (v0.33's import pattern), so the orphan sweep
//! (`trash::sweep_orphans`) never sees a finished file without its row, and a write never
//! holds the lock while a file is written.

use crate::commands::attachments::{ext_for_mime, is_safe_component, resolve_attachment, upload_mime};
use crate::commands::objects::{next_watermark, now_ms};
use crate::models::TesseractObject;
use crate::drawing::{drawing_fingerprint, has_live_elements};
use crate::vault::AppState;
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use crate::AppHandle;
use tauri::{ipc::Response, Emitter, Manager, State};
use uuid::Uuid;

/// Fix round 3 (reviews F8, F16; contract A): the event a mounted drawing editor listens for.
/// Sent whenever a drawing's reading state may have changed: a picture stored or replaced, a
/// caption finished (read, failed or superseded), "Retry failed" re-arming a drawing's caption,
/// a late photo stored. Payload `{ "id": "<drawing id>" }`; the editor re-reads `get_object`.
pub const DRAWING_READING_CHANGED: &str = "drawing-reading-changed";

pub(crate) fn emit_reading_changed(app: &AppHandle, id: &str) {
    if let Err(e) = app.emit(DRAWING_READING_CHANGED, serde_json::json!({ "id": id })) {
        eprintln!("[tesseract] could not announce drawing {id}'s reading: {e}");
    }
}

/// Drawings whose caption has failed for good, so "Retry failed" re-arms it (contract A).
pub(crate) fn drawings_with_failed_captions(conn: &Connection) -> rusqlite::Result<Vec<String>> {
    let mut stmt = conn.prepare(
        "SELECT DISTINCT j.object_id FROM sync_jobs j JOIN objects o ON o.id = j.object_id          WHERE j.job_type = 'caption' AND j.status = 'failed' AND o.type = 'canvas_drawing' AND o.deleted_at IS NULL",
    )?;
    let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
    rows.collect()
}

/// `drawings_needing_picture`'s answer: a drawing the frontend should render, and the
/// fingerprint to send back with the picture.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DrawingNeedingPicture {
    pub id: String,
    pub fingerprint: String,
}

/// `drawing_files`' answer: one stored photo of a drawing. `file_path` is absolute (the
/// frontend passes it to `convertFileSrc`, like every attachment listing).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DrawingFile {
    pub file_id: String,
    pub mime_type: String,
    pub file_path: String,
}

/// `get_object`'s answer: the Object, plus a drawing's reading for the desktop to show
/// (v0.39 Part 2 step 7). Only `get_object` carries these two fields; every other read path
/// (and so the phone's pull) stays byte-for-byte what it was.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ObjectWithReading {
    #[serde(flatten)]
    pub object: TesseractObject,
    /// The picture's `extracted_text` as the captioning model returned it (`Words:` then
    /// `Shows:`). `null` for anything but a drawing, and for a drawing not read yet.
    pub drawing_reading: Option<String>,
    /// A reading of the drawing as it is now is expected but not stored yet: it has live
    /// elements, and either has no picture, a picture of an earlier version, or an unread
    /// picture whose caption hasn't failed for good; and the captioning model is installed
    /// (`get_object` checks that). `false` for every other type.
    pub drawing_reading_pending: bool,
    /// Fix round 2 (review R15): the current picture's caption job failed for good (attempts
    /// used up). `drawingReadingPending` is then `false`; "Retry failed" makes it pending again.
    pub drawing_reading_failed: bool,
}

/// The `content` of a live drawing. An Object that doesn't exist, is in the Trash or isn't
/// a drawing is an error: every command here is about one drawing the editor has open.
fn live_drawing_content(conn: &Connection, id: &str) -> Result<Option<String>, String> {
    let row: Option<(String, Option<String>, Option<i64>)> = conn
        .query_row(
            "SELECT type, content, deleted_at FROM objects WHERE id = ?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    match row {
        None => Err("the drawing no longer exists".to_string()),
        Some((t, _, _)) if t != "canvas_drawing" => Err("not a drawing".to_string()),
        Some((_, _, Some(_))) => Err("the drawing is in the Trash".to_string()),
        Some((_, content, None)) => Ok(content),
    }
}

/// The Excalidraw `fileId`s of the photos stored for a drawing.
fn stored_file_ids(conn: &Connection, drawing_id: &str) -> rusqlite::Result<HashSet<String>> {
    let mut stmt = conn
        .prepare("SELECT drawing_file_id FROM attachments WHERE object_id = ?1 AND drawing_file_id IS NOT NULL")?;
    let rows = stmt.query_map([drawing_id], |r| r.get::<_, String>(0))?;
    rows.collect()
}

/// The reading that belongs to the drawing **as it is now**: its picture's `extracted_text`
/// when that picture was rendered from the current fingerprint, with that fingerprint.
///
/// Fix round 2 (review R5): a reading is reused only for the scene it was made from. An Undo
/// back to that scene brings it back; erasing, or drawing something else, does not (before,
/// any live element revived the old reading, so an erased house redrawn as a boat still read
/// "a house"). Used by `get_object`, `jobs::embed_input_for` and the summary bookkeeping.
pub(crate) fn current_reading(
    conn: &Connection,
    drawing_id: &str,
    content: Option<&str>,
) -> rusqlite::Result<Option<(String, String)>> {
    let Some(content) = content else { return Ok(None) };
    if !has_live_elements(content) {
        return Ok(None);
    }
    let Some(fp) = drawing_fingerprint(content, &stored_file_ids(conn, drawing_id)?) else {
        return Ok(None);
    };
    let reading: Option<String> = conn
        .query_row(
            "SELECT extracted_text FROM attachments \
             WHERE object_id = ?1 AND rendered_from = ?2 AND extracted_text IS NOT NULL",
            params![drawing_id, fp],
            |r| r.get(0),
        )
        .optional()?;
    Ok(reading.map(|r| (fp, r)))
}

/// The fingerprint of a drawing's `content` as stored with this Vault's photos (fix round 1,
/// review P2-6): which of its live photos are stored is part of what the picture shows. Every
/// caller — the startup list, the single check, the render source and the save's recheck —
/// goes through this one function.
pub(crate) fn fingerprint_in(conn: &Connection, drawing_id: &str, content: Option<&str>) -> Result<Option<String>, String> {
    let Some(content) = content else { return Ok(None) };
    Ok(drawing_fingerprint(content, &stored_file_ids(conn, drawing_id).map_err(|e| e.to_string())?))
}

/// The fingerprint a drawing's stored content has now.
fn current_fingerprint(conn: &Connection, id: &str) -> Result<Option<String>, String> {
    let content = live_drawing_content(conn, id)?;
    fingerprint_in(conn, id, content.as_deref())
}

/// The drawing's picture: `(id, file_path, rendered_from, extracted_text)`.
pub(crate) fn picture_of(
    conn: &Connection,
    drawing_id: &str,
) -> rusqlite::Result<Option<(String, String, String, Option<String>)>> {
    conn.query_row(
        "SELECT id, file_path, rendered_from, extracted_text FROM attachments \
         WHERE object_id = ?1 AND rendered_from IS NOT NULL",
        [drawing_id],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
    )
    .optional()
}

/// The new fingerprint when a drawing needs a (new) picture: it has live elements, and its
/// picture was made from something else or doesn't exist.
fn needs_picture(fingerprint: Option<String>, rendered_from: Option<&str>) -> Option<String> {
    fingerprint.filter(|f| Some(f.as_str()) != rendered_from)
}

pub(crate) fn needs_picture_core(conn: &Connection, id: &str) -> Result<Option<String>, String> {
    Ok(picture_source_core(conn, id)?.map(|s| s.fingerprint))
}

/// `drawing_picture_source`'s answer (fix round 1, review P2-7): the scene to render and the
/// fingerprint of exactly that scene, read under one lock, so a render can never carry one
/// version's fingerprint with another version's picture.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DrawingPictureSource {
    pub fingerprint: String,
    pub content: String,
}

/// The same rule as `drawing_needs_picture`, with the content it was computed from. The
/// caller holds the database lock for the whole call.
pub(crate) fn picture_source_core(conn: &Connection, id: &str) -> Result<Option<DrawingPictureSource>, String> {
    let Some(content) = live_drawing_content(conn, id)? else { return Ok(None) };
    let fp = fingerprint_in(conn, id, Some(&content))?;
    let pic = picture_of(conn, id).map_err(|e| e.to_string())?;
    Ok(needs_picture(fp, pic.as_ref().map(|p| p.2.as_str()))
        .map(|fingerprint| DrawingPictureSource { fingerprint, content }))
}

/// How many drawings `drawings_needing_picture` reads under one hold of the database lock.
pub(crate) const PICTURE_LIST_PAGE: usize = 16;

/// The startup list's page query. `INDEXED BY` (fix round 3, review F15): without statistics
/// SQLite picks `idx_objects_type` and sorts every drawing id in a temp B-tree on every page.
const LIVE_DRAWING_PAGE_SQL: &str = "SELECT id FROM objects INDEXED BY idx_objects_live_drawings \
     WHERE type = 'canvas_drawing' AND deleted_at IS NULL AND id > ?1 ORDER BY id LIMIT ?2";

/// One page of the startup list: live drawings with an id after `after`, in id order, at most
/// `page` of them, each with the fingerprint it needs a picture for (if any). Returns the
/// last id read, so the caller can ask for the next page; `None` when there were none left.
pub(crate) fn needing_picture_page(
    conn: &Connection,
    after: &str,
    page: usize,
) -> Result<(Vec<DrawingNeedingPicture>, Option<String>), String> {
    let ids: Vec<String> = {
        let mut stmt = conn
            .prepare(LIVE_DRAWING_PAGE_SQL)
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![after, page as i64], |r| r.get::<_, String>(0))
            .map_err(|e| e.to_string())?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(|e| e.to_string())?
    };
    let mut out = Vec::new();
    for id in &ids {
        if let Some(fingerprint) = needs_picture_core(conn, id)? {
            out.push(DrawingNeedingPicture { id: id.clone(), fingerprint });
        }
    }
    Ok((out, ids.last().cloned()))
}

/// The startup list, a page at a time (fix round 2, review R11): the database lock is taken
/// for one page of at most `PICTURE_LIST_PAGE` drawings and released before the next, so a
/// Vault with many large sketches never holds the lock (or every scene in memory) for the
/// whole scan, and an editor save or a phone request lands between pages. `between_pages`
/// runs with the lock released (a test hook; the command passes a no-op).
pub(crate) fn drawings_needing_picture_paged(
    db: &Mutex<Option<Connection>>,
    page: usize,
    mut between_pages: impl FnMut(),
) -> Result<Vec<DrawingNeedingPicture>, String> {
    let mut out = Vec::new();
    let mut after = String::new();
    loop {
        let (found, last) = {
            let guard = db.lock().unwrap();
            let conn = guard.as_ref().ok_or("vault not initialized")?;
            needing_picture_page(conn, &after, page)?
        };
        out.extend(found);
        match last {
            Some(id) => after = id,
            None => return Ok(out),
        }
        between_pages();
    }
}

/// The whole startup list against one connection (tests and callers already holding it).
#[cfg(test)]
pub(crate) fn drawings_needing_picture_core(conn: &Connection) -> Result<Vec<DrawingNeedingPicture>, String> {
    let mut out = Vec::new();
    let mut after = String::new();
    loop {
        let (found, last) = needing_picture_page(conn, &after, PICTURE_LIST_PAGE)?;
        out.extend(found);
        match last {
            Some(id) => after = id,
            None => return Ok(out),
        }
    }
}

/// A drawing's reading state for `get_object` (fix round 2 contract, reviews R5, R6, R15).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct ReadingState {
    /// The reading of the drawing as it is now (`current_reading`), else `None`.
    pub reading: Option<String>,
    /// A reading of the current scene is expected and not stored yet. The caller also requires
    /// the captioning model to be installed.
    pub pending: bool,
    /// The current picture's caption failed for good; `pending` is then `false`.
    pub failed: bool,
}

/// `get_object`'s reading fields for a drawing; all empty for other types and for a drawing
/// with nothing live in it (fix round 1, review P2-2).
///
/// - `reading`: only when the picture was rendered from the current fingerprint.
/// - `pending`: no picture, a picture of an earlier version (the frontend renders on leaving
///   the editor and at startup, so a new one is on its way), or an unread current picture.
///   Following it is how an editor reopened before its leave render landed still sees the
///   new reading arrive (review R6).
/// - `failed`: the current picture is unread, a `caption` job for the drawing has failed for
///   good and none is pending (review R15). "Retry failed" puts the job back to pending.
pub(crate) fn reading_of(conn: &Connection, object: &TesseractObject) -> Result<ReadingState, String> {
    if object.r#type != "canvas_drawing" {
        return Ok(ReadingState::default());
    }
    let Some(fp) = fingerprint_in(conn, &object.id, object.content.as_deref())? else {
        return Ok(ReadingState::default()); // nothing live: nothing to read
    };
    let pic = picture_of(conn, &object.id).map_err(|e| e.to_string())?;
    match pic {
        Some((_, _, from, Some(reading))) if from == fp => Ok(ReadingState { reading: Some(reading), ..Default::default() }),
        Some((pic_id, _, from, None)) if from == fp => {
            // Fix round 3 (review F16): failed means *this* picture's read failed for good
            // (`attempt_rev` is the picture id it was spent on), and nothing is pending.
            let failed: bool = conn
                .query_row(
                    "SELECT EXISTS (SELECT 1 FROM sync_jobs WHERE object_id = ?1 AND job_type = 'caption' AND status = 'failed' \
                                    AND (attempt_rev = ?2 OR attempt_rev IS NULL)) \
                     AND NOT EXISTS (SELECT 1 FROM sync_jobs WHERE object_id = ?1 AND job_type = 'caption' AND status = 'pending')",
                    params![object.id, pic_id],
                    |r| r.get(0),
                )
                .map_err(|e| e.to_string())?;
            Ok(ReadingState { reading: None, pending: !failed, failed })
        }
        // No picture, or one of an earlier version: a render is on its way.
        _ => Ok(ReadingState { reading: None, pending: true, failed: false }),
    }
}

/// A drawing's reading state as stored, for telling whether a write changed it; `None` for
/// any other Object or one that doesn't exist (out-of-scope note of review r3: a scene-only
/// save can make a different reading current, or none).
pub(crate) fn reading_snapshot(conn: &Connection, id: &str) -> Result<Option<ReadingState>, String> {
    match crate::commands::objects::fetch_one(conn, id) {
        Ok(object) if object.r#type == "canvas_drawing" => Ok(Some(reading_of(conn, &object)?)),
        Ok(_) => Ok(None),
        Err(e) if e == "not found" => Ok(None),
        Err(e) => Err(e),
    }
}

/// Bytes written under a temp name, not yet recorded.
struct Staged {
    attachment_id: String,
    /// Vault-relative final path, as stored in the row.
    rel: String,
    dest: PathBuf,
    part: PathBuf,
}

impl Staged {
    fn discard(&self) {
        let _ = std::fs::remove_file(&self.part);
        let _ = std::fs::remove_file(&self.dest);
    }
}

/// Write `bytes` to `attachments/<id>.<uuid>.part`, with no lock held. A `.part` has no row,
/// and the orphan sweep leaves a young one alone (`trash::ORPHAN_PART_MIN_AGE`).
fn stage(vault: &Path, ext: &str, bytes: &[u8]) -> Result<Staged, String> {
    let attachment_id = Uuid::now_v7().to_string();
    if !is_safe_component(&attachment_id) || !is_safe_component(ext) {
        return Err("invalid attachment name".to_string());
    }
    let dir = vault.join("attachments");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let rel = format!("attachments/{attachment_id}.{ext}");
    let dest = vault.join(&rel);
    let part = dir.join(format!("{attachment_id}.{}.part", Uuid::now_v7()));
    let staged = Staged { attachment_id, rel, dest, part };
    if let Err(e) = std::fs::write(&staged.part, bytes) {
        staged.discard();
        return Err(e.to_string());
    }
    Ok(staged)
}

/// Run `record` in one transaction and rename the staged file into place before the
/// commit. Any failure, or `record` answering `false` (nothing to write), removes the file.
fn record_staged(
    conn: &Connection,
    staged: &Staged,
    record: impl FnOnce(&Connection) -> Result<bool, String>,
) -> Result<bool, String> {
    let result = (|| {
        let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
        if !record(&tx)? {
            return Ok(false);
        }
        std::fs::rename(&staged.part, &staged.dest).map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(true)
    })();
    if !matches!(result, Ok(true)) {
        staged.discard();
    }
    result
}

const PNG_SIGNATURE: &[u8] = b"\x89PNG\r\n\x1a\n";

/// `save_drawing_picture`, against the shared database slot so the lock can be released
/// while the file is written.
///
/// `false`, with nothing written, when the drawing's stored content no longer has
/// `fingerprint` (it changed after the frontend rendered it; the next check renders again).
/// Otherwise the old picture's row is replaced by the new one in one transaction, with its
/// reading cleared, a `caption` job is queued, and the old file is deleted after the commit.
pub(crate) fn save_picture_core(
    db: &Mutex<Option<Connection>>,
    vault: &Path,
    id: &str,
    fingerprint: &str,
    bytes: &[u8],
) -> Result<bool, String> {
    if !bytes.starts_with(PNG_SIGNATURE) {
        return Err("the drawing's picture is not a PNG".to_string());
    }
    {
        let guard = db.lock().unwrap();
        let conn = guard.as_ref().ok_or("vault not initialized")?;
        if current_fingerprint(conn, id)?.as_deref() != Some(fingerprint) {
            return Ok(false);
        }
    }
    let staged = stage(vault, "png", bytes)?;
    let mut old_files: Vec<String> = Vec::new();
    let saved = {
        let guard = db.lock().unwrap();
        let Some(conn) = guard.as_ref() else {
            staged.discard();
            return Err("vault not initialized".to_string());
        };
        // Checked again under the lock: the drawing may have been edited while the file
        // was written.
        record_staged(conn, &staged, |tx| {
            if current_fingerprint(tx, id)?.as_deref() != Some(fingerprint) {
                return Ok(false);
            }
            if let Some((old_id, old_rel, _, _)) = picture_of(tx, id).map_err(|e| e.to_string())? {
                tx.execute("DELETE FROM attachments WHERE id = ?1", [&old_id])
                    .map_err(|e| e.to_string())?;
                old_files.push(old_rel);
            }
            tx.execute(
                "INSERT INTO attachments (id, object_id, file_path, mime_type, created_at, rendered_from) \
                 VALUES (?1, ?2, ?3, 'image/png', ?4, ?5)",
                params![staged.attachment_id, id, staged.rel, now_ms(), fingerprint],
            )
            .map_err(|e| e.to_string())?;
            // The `canvas_drawing` arm queues `caption` for a picture with no reading.
            crate::jobs::enqueue_enrichment(tx, id).map_err(|e| e.to_string())?;
            Ok(true)
        })?
    };
    if saved {
        for rel in old_files {
            let _ = std::fs::remove_file(vault.join(&rel)); // best-effort; the orphan sweep is the backstop
        }
    }
    Ok(saved)
}

/// Excalidraw's `fileId` is a SHA-1 hex digest or a nanoid: letters, digits, `_` and `-`.
/// It never reaches a path (the file is named by a new UUID), but it is checked as a token
/// anyway, with the same allowlist as an attachment id.
fn is_safe_file_id(file_id: &str) -> bool {
    file_id.len() <= 128 && is_safe_component(file_id) && !file_id.contains('.')
}

/// `save_drawing_file`: store one photo of a drawing. A `file_id` already stored for this
/// drawing is a no-op (Excalidraw's ids are content hashes, so the bytes are the same).
pub(crate) fn save_file_core(
    db: &Mutex<Option<Connection>>,
    vault: &Path,
    drawing_id: &str,
    file_id: &str,
    mime_type: &str,
    bytes: &[u8],
) -> Result<bool, String> {
    if !is_safe_file_id(file_id) {
        return Err("invalid drawing file id".to_string());
    }
    let mime = upload_mime(Some(mime_type));
    if !mime.starts_with("image/") {
        return Err(format!("a drawing's file must be an image, not {mime}"));
    }
    let ext = ext_for_mime(&mime).to_string();
    if !is_safe_component(&ext) {
        return Err("invalid image type".to_string());
    }
    let stored = |conn: &Connection| -> Result<bool, String> {
        conn.query_row(
            "SELECT EXISTS (SELECT 1 FROM attachments WHERE object_id = ?1 AND drawing_file_id = ?2)",
            params![drawing_id, file_id],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())
    };
    {
        let guard = db.lock().unwrap();
        let conn = guard.as_ref().ok_or("vault not initialized")?;
        live_drawing_content(conn, drawing_id)?;
        if stored(conn)? {
            return Ok(false);
        }
    }
    let staged = stage(vault, &ext, bytes)?;
    let guard = db.lock().unwrap();
    let Some(conn) = guard.as_ref() else {
        staged.discard();
        return Err("vault not initialized".to_string());
    };
    record_staged(conn, &staged, |tx| {
        let content = live_drawing_content(tx, drawing_id)?;
        let reading_before = current_reading(tx, drawing_id, content.as_deref()).map_err(|e| e.to_string())?;
        // Two saves of one photo can overlap (the editor sends on every change); the
        // second one to get here writes nothing.
        if stored(tx)? {
            return Ok(false);
        }
        tx.execute(
            "INSERT INTO attachments (id, object_id, file_path, mime_type, created_at, drawing_file_id) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![staged.attachment_id, drawing_id, staged.rel, mime, now_ms(), file_id],
        )
        .map_err(|e| e.to_string())?;
        // Fix round 3 (review F8): a stored photo can change the fingerprint (a live image
        // whose file was missing), retiring the placeholder picture's reading. Its search
        // text, embedding and machine summary follow in the same transaction, as after a scene
        // save, instead of waiting for a render that may never succeed.
        // Fix round 4 (review F8): the vector made from the retired reading goes too. Until the
        // new input is embedded the drawing is found by its words only, never by what the
        // placeholder picture showed (the embedder may be down for a long time).
        if reading_before.is_some()
            && current_reading(tx, drawing_id, content.as_deref()).map_err(|e| e.to_string())?.is_none()
        {
            tx.execute("DELETE FROM object_embeddings_text WHERE object_id = ?1", [drawing_id])
                .map_err(|e| e.to_string())?;
            tx.execute("UPDATE objects SET embedded_hash = NULL WHERE id = ?1", [drawing_id])
                .map_err(|e| e.to_string())?;
        }
        crate::jobs::enqueue_embed(tx, drawing_id).map_err(|e| e.to_string())?;
        crate::jobs::enqueue_enrichment(tx, drawing_id).map_err(|e| e.to_string())?;
        Ok(true)
    })
}

pub(crate) fn drawing_files_core(conn: &Connection, vault: &Path, drawing_id: &str) -> Result<Vec<DrawingFile>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT drawing_file_id, COALESCE(mime_type, 'application/octet-stream'), file_path \
             FROM attachments WHERE object_id = ?1 AND drawing_file_id IS NOT NULL \
             ORDER BY created_at, id",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([drawing_id], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?))
        })
        .map_err(|e| e.to_string())?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| e.to_string())?;
    Ok(rows
        .into_iter()
        .map(|(file_id, mime_type, rel)| DrawingFile {
            file_id,
            mime_type,
            file_path: resolve_attachment(vault, &rel),
        })
        .collect())
}

/// v0.39 Part 1 step 4: every live drawing's machine-written title and summary were made
/// from its scene JSON ("A rectangle drawing with specific coordinates…"). They are cleared
/// and `title_summary` is queued, so they are written again from the drawing's title, its
/// typed text and, once read, its picture. Cleared rather than only re-queued: a drawing with
/// no title and no typed text has no text until its picture is read, and the job then writes
/// nothing, which would keep the JSON summary. Never `ai_enriched_by = 'user'` (reserved,
/// nothing sets it yet). Each cleared row moves `synced_at`, because the phone shows the title
/// (src-tauri CLAUDE.md, "a new write picks its clock").
///
/// Fix round 1 (review P2-5): run **inside migration 26's transaction** (`db::apply_migration`),
/// so the pass and the schema version commit together. Run after the commit, a pass cut short
/// left the rest of the drawings with their JSON summaries for good: the version said it was
/// done, and their AI titles kept ordinary enrichment away. A failure now fails the migration,
/// which rolls back and runs again at the next open.
pub(crate) fn resummarise_drawings(conn: &Connection) -> Result<usize, String> {
    let ids: Vec<String> = {
        let mut stmt = conn
            .prepare(
                "SELECT id FROM objects WHERE type = 'canvas_drawing' AND deleted_at IS NULL                  AND ai_enriched_by IS NOT 'user'",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt.query_map([], |r| r.get::<_, String>(0)).map_err(|e| e.to_string())?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(|e| e.to_string())?
    };
    for id in &ids {
        conn.execute(
            "UPDATE objects SET ai_title = NULL, ai_summary = NULL, synced_at = ?2              WHERE id = ?1 AND (ai_title IS NOT NULL OR ai_summary IS NOT NULL)",
            params![id, next_watermark(conn)?],
        )
        .map_err(|e| e.to_string())?;
        crate::jobs::insert_job(conn, id, "title_summary").map_err(|e| e.to_string())?;
    }
    Ok(ids.len())
}

fn vault_of(state: &AppState) -> Result<PathBuf, String> {
    state.vault.lock().unwrap().clone().ok_or_else(|| "vault not initialized".to_string())
}

/// Live drawings that need a (new) picture: the startup render pass's list. Off the UI
/// thread, a page of drawings per hold of the database lock (review R11).
#[tauri::command]
pub async fn drawings_needing_picture(app: AppHandle) -> Result<Vec<DrawingNeedingPicture>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        drawings_needing_picture_paged(&state.db, PICTURE_LIST_PAGE, || {})
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The fingerprint to render with when this drawing needs a (new) picture, else `null`. The
/// editor asks on leaving, so leaving an unchanged drawing renders nothing.
#[tauri::command]
pub fn drawing_needs_picture(state: State<AppState>, id: String) -> Result<Option<String>, String> {
    let guard = state.db.lock().unwrap();
    let conn = guard.as_ref().ok_or("vault not initialized")?;
    needs_picture_core(conn, &id)
}

/// The scene to render and its fingerprint, from one snapshot, or `null` when the drawing
/// needs no picture (fix round 1, review P2-7).
#[tauri::command]
pub fn drawing_picture_source(state: State<AppState>, id: String) -> Result<Option<DrawingPictureSource>, String> {
    let guard = state.db.lock().unwrap();
    let conn = guard.as_ref().ok_or("vault not initialized")?;
    picture_source_core(conn, &id)
}

/// Store a rendered picture. `false` when the drawing changed since `fingerprint`.
#[tauri::command]
pub async fn save_drawing_picture(
    app: AppHandle,
    id: String,
    fingerprint: String,
    bytes: Vec<u8>,
) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let vault = vault_of(&state)?;
        let saved = save_picture_core(&state.db, &vault, &id, &fingerprint, &bytes)?;
        if saved {
            emit_reading_changed(&app, &id);
        }
        Ok(saved)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Store one photo dropped into a drawing (JS args `drawingId`, `fileId`, `mimeType`,
/// `bytes`). An id already stored is a no-op.
#[tauri::command]
pub async fn save_drawing_file(
    app: AppHandle,
    drawing_id: String,
    file_id: String,
    mime_type: String,
    bytes: Vec<u8>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let vault = vault_of(&state)?;
        if save_file_core(&state.db, &vault, &drawing_id, &file_id, &mime_type, &bytes)? {
            emit_reading_changed(&app, &drawing_id);
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Fix round 5: the most a file dropped from the OS may weigh before it is read. The editor
/// scales a photo down to 1440 px and then refuses anything over Excalidraw's 4 MiB
/// (`PHOTO_MAX_BYTES` in `lib/drawingPhotos.ts`); this only keeps a huge file from being read
/// into memory and sent to the webview at all.
pub(crate) const DROPPED_PHOTO_MAX_BYTES: u64 = 64 * 1024 * 1024;

/// The image types the editor adds as photos (`isPhotoFile` / `DROP_IMAGE_TYPES` in the
/// frontend), by extension, lower case. `jfif` is a JPEG; Windows often saves web images so.
const DROPPED_PHOTO_EXTS: &[&str] = &["png", "jpg", "jpeg", "jfif", "gif", "webp", "bmp", "svg", "ico", "avif"];

/// `read_dropped_photo`: the bytes of an image file dropped on the Drawing editor from the OS.
///
/// With `dragDropEnabled` on (the Canvas import needs it), Windows hands a drop to Tauri as
/// paths, never to the page as `File`s, so the editor asks for the bytes here and then stores
/// the photo through `save_drawing_file` like any other: stored first, then placed. Only an
/// absolute path to a regular file with an image extension, at most `max` bytes, is read.
pub(crate) fn read_dropped_photo_core(path: &Path, max: u64) -> Result<Vec<u8>, String> {
    use std::io::Read;
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    if !path.is_absolute() {
        return Err(format!("{name}: not a dropped file"));
    }
    let ext = path.extension().and_then(|e| e.to_str()).map(str::to_ascii_lowercase).unwrap_or_default();
    if !DROPPED_PHOTO_EXTS.contains(&ext.as_str()) {
        return Err(format!("{name} isn't a photo"));
    }
    let meta = std::fs::metadata(path).map_err(|e| format!("{name}: {e}"))?;
    if !meta.is_file() {
        return Err(format!("{name} isn't a file"));
    }
    let too_big = || format!("{name} is larger than {} MB", max / (1024 * 1024));
    if meta.len() > max {
        return Err(too_big());
    }
    // Read at most one byte past the limit, in case the file grew since `metadata`.
    let mut bytes = Vec::with_capacity(meta.len() as usize);
    std::fs::File::open(path)
        .and_then(|f| f.take(max + 1).read_to_end(&mut bytes))
        .map_err(|e| format!("{name}: {e}"))?;
    if bytes.len() as u64 > max {
        return Err(too_big());
    }
    Ok(bytes)
}

/// Read an image file dropped on the Drawing editor (JS arg `path`). Raw bytes, so the webview
/// gets an `ArrayBuffer`, not a JSON array of numbers.
#[tauri::command]
pub async fn read_dropped_photo(path: String) -> Result<Response, String> {
    tauri::async_runtime::spawn_blocking(move || read_dropped_photo_core(Path::new(&path), DROPPED_PHOTO_MAX_BYTES))
        .await
        .map_err(|e| e.to_string())?
        .map(Response::new)
}

/// A drawing's stored photos, with absolute paths.
#[tauri::command]
pub fn drawing_files(state: State<AppState>, drawing_id: String) -> Result<Vec<DrawingFile>, String> {
    let vault = vault_of(&state)?;
    let guard = state.db.lock().unwrap();
    let conn = guard.as_ref().ok_or("vault not initialized")?;
    drawing_files_core(conn, &vault, &drawing_id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::{make_drawing, make_object, TestVault, FAKE_PNG};
    use serde_json::json;

    fn rect(x: f64) -> String {
        json!([{"id":"r","type":"rectangle","x":x,"y":0,"width":40,"height":40,"strokeColor":"#000"},
               {"id":"e","type":"ellipse","x":100,"y":0,"width":40,"height":40,"strokeColor":"#000"}])
        .to_string()
    }

    /// The shared slot the commands lock, holding the TestVault's connection. Declare it
    /// after the TestVault so it is dropped (and the file closed) first.
    fn slot(v: &mut TestVault) -> Mutex<Option<Connection>> {
        Mutex::new(Some(std::mem::replace(&mut v.conn, Connection::open_in_memory().unwrap())))
    }

    fn with<R>(db: &Mutex<Option<Connection>>, f: impl FnOnce(&Connection) -> R) -> R {
        f(db.lock().unwrap().as_ref().unwrap())
    }

    fn count(conn: &Connection, sql: &str, id: &str) -> i64 {
        conn.query_row(sql, [id], |r| r.get(0)).unwrap()
    }

    fn files_in(vault: &Path) -> Vec<String> {
        let mut names: Vec<String> = std::fs::read_dir(vault.join("attachments"))
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().to_string())
            .collect();
        names.sort();
        names
    }

    #[test]
    fn v0_39_save_drawing_picture_refuses_a_stale_fingerprint() {
        let mut v = TestVault::new();
        let id = make_drawing(&v.conn, "Plan", &rect(0.0));
        let vault = v.vault_path().to_path_buf();
        let db = slot(&mut v);
        let stale = with(&db, |c| needs_picture_core(c, &id)).unwrap().unwrap();
        // The drawing changes after the frontend rendered it.
        with(&db, |c| c.execute("UPDATE objects SET content = ?1 WHERE id = ?2", params![rect(60.0), id])).unwrap();

        assert!(!save_picture_core(&db, &vault, &id, &stale, FAKE_PNG).unwrap());
        assert_eq!(with(&db, |c| count(c, "SELECT COUNT(*) FROM attachments WHERE object_id = ?1", &id)), 0);
        assert!(files_in(&vault).is_empty(), "nothing written, not even a .part");
        assert!(save_picture_core(&db, &vault, &id, "nonsense", FAKE_PNG).is_ok_and(|saved| !saved));
        assert!(save_picture_core(&db, &vault, &id, &stale, b"GIF89a").is_err(), "only a PNG is a picture");
    }

    #[test]
    fn v0_39_save_drawing_picture_replaces_the_previous_picture_and_queues_caption() {
        let mut v = TestVault::new();
        let id = make_drawing(&v.conn, "Plan", &rect(0.0));
        let vault = v.vault_path().to_path_buf();
        let db = slot(&mut v);

        let fp1 = with(&db, |c| needs_picture_core(c, &id)).unwrap().expect("never rendered");
        assert!(save_picture_core(&db, &vault, &id, &fp1, FAKE_PNG).unwrap());
        let (pic1, rel1, from1, reading1) = with(&db, |c| picture_of(c, &id)).unwrap().unwrap();
        assert_eq!(from1, fp1);
        assert_eq!(reading1, None);
        assert!(vault.join(&rel1).exists());
        assert_eq!(files_in(&vault).len(), 1, "no .part left behind");
        let captions = |db: &Mutex<Option<Connection>>| {
            with(db, |c| count(c, "SELECT COUNT(*) FROM sync_jobs WHERE object_id = ?1 AND job_type = 'caption' AND status = 'pending'", &id))
        };
        assert_eq!(captions(&db), 1, "the caption job row exists");
        assert_eq!(with(&db, |c| needs_picture_core(c, &id)).unwrap(), None, "read nothing new until it changes");

        // A reading lands, then the drawing changes and is rendered again.
        with(&db, |c| c.execute("UPDATE attachments SET extracted_text = 'Words: none' WHERE id = ?1", [&pic1])).unwrap();
        with(&db, |c| c.execute("DELETE FROM sync_jobs", [])).unwrap();
        with(&db, |c| c.execute("UPDATE objects SET content = ?1 WHERE id = ?2", params![rect(60.0), id])).unwrap();
        let fp2 = with(&db, |c| needs_picture_core(c, &id)).unwrap().expect("changed");
        assert_ne!(fp1, fp2);
        assert!(save_picture_core(&db, &vault, &id, &fp2, FAKE_PNG).unwrap());

        let (pic2, rel2, from2, reading2) = with(&db, |c| picture_of(c, &id)).unwrap().unwrap();
        assert_ne!(pic1, pic2);
        assert_eq!(from2, fp2);
        assert_eq!(reading2, None, "the old reading went with the old picture");
        assert_eq!(
            with(&db, |c| count(c, "SELECT COUNT(*) FROM attachments WHERE object_id = ?1", &id)),
            1,
            "one picture per drawing"
        );
        assert!(!vault.join(&rel1).exists(), "the old picture's file is deleted");
        assert!(vault.join(&rel2).exists());
        assert_eq!(captions(&db), 1);
    }

    #[test]
    fn v0_39_drawings_needing_picture_lists_exactly_the_unread_and_changed() {
        let mut v = TestVault::new();
        let unrendered = make_drawing(&v.conn, "new", &rect(0.0));
        let current = make_drawing(&v.conn, "current", &rect(0.0));
        let changed = make_drawing(&v.conn, "changed", &rect(0.0));
        let empty = make_drawing(&v.conn, "empty", "[]");
        let erased = make_drawing(&v.conn, "erased", r#"[{"type":"rectangle","x":0,"y":0,"isDeleted":true}]"#);
        let trashed = make_drawing(&v.conn, "trashed", &rect(0.0));
        v.conn.execute("UPDATE objects SET deleted_at = 1 WHERE id = ?1", [&trashed]).unwrap();
        let _note = make_object(&v.conn, "note", "a note");
        let vault = v.vault_path().to_path_buf();
        let db = slot(&mut v);

        for id in [&current, &changed] {
            let fp = with(&db, |c| needs_picture_core(c, id)).unwrap().unwrap();
            assert!(save_picture_core(&db, &vault, id, &fp, FAKE_PNG).unwrap());
        }
        with(&db, |c| c.execute("UPDATE objects SET content = ?1 WHERE id = ?2", params![rect(77.0), changed])).unwrap();

        let mut listed: Vec<DrawingNeedingPicture> = with(&db, drawings_needing_picture_core).unwrap();
        listed.sort_by(|a, b| a.id.cmp(&b.id));
        let mut want = vec![
            DrawingNeedingPicture { id: unrendered.clone(), fingerprint: drawing_fingerprint(&rect(0.0), &HashSet::new()).unwrap() },
            DrawingNeedingPicture { id: changed.clone(), fingerprint: drawing_fingerprint(&rect(77.0), &HashSet::new()).unwrap() },
        ];
        want.sort_by(|a, b| a.id.cmp(&b.id));
        assert_eq!(listed, want);

        assert_eq!(with(&db, |c| needs_picture_core(c, &empty)).unwrap(), None, "nothing to read");
        assert_eq!(with(&db, |c| needs_picture_core(c, &erased)).unwrap(), None);
        assert!(with(&db, |c| needs_picture_core(c, &trashed)).is_err());

        // The wire shape the frontend codes against.
        assert_eq!(
            serde_json::to_value(&listed[0]).unwrap(),
            json!({ "id": listed[0].id, "fingerprint": listed[0].fingerprint })
        );
    }

    #[test]
    fn v0_39_a_drawing_photo_is_stored_once_and_listed_with_an_absolute_path() {
        let mut v = TestVault::new();
        let id = make_drawing(&v.conn, "with photo", &rect(0.0));
        let vault = v.vault_path().to_path_buf();
        let db = slot(&mut v);
        let file_id = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";

        save_file_core(&db, &vault, &id, file_id, "image/jpeg", b"jpeg one").unwrap();
        save_file_core(&db, &vault, &id, file_id, "image/jpeg", b"jpeg two").unwrap();
        assert_eq!(
            with(&db, |c| count(c, "SELECT COUNT(*) FROM attachments WHERE object_id = ?1", &id)),
            1,
            "a second save of one fileId is a no-op"
        );
        assert_eq!(files_in(&vault).len(), 1, "and leaves no file behind");

        let files = with(&db, |c| drawing_files_core(c, &vault, &id)).unwrap();
        assert_eq!(files.len(), 1);
        assert_eq!(files[0].file_id, file_id);
        assert_eq!(files[0].mime_type, "image/jpeg");
        assert!(Path::new(&files[0].file_path).is_absolute());
        assert!(files[0].file_path.ends_with(".jpg"));
        assert_eq!(std::fs::read(&files[0].file_path).unwrap(), b"jpeg one");
        assert_eq!(
            serde_json::to_value(&files[0]).unwrap(),
            json!({ "fileId": file_id, "mimeType": "image/jpeg", "filePath": files[0].file_path })
        );

        // A photo is never the drawing's picture, and never captioned.
        assert_eq!(with(&db, |c| picture_of(c, &id)).unwrap(), None);
        with(&db, |c| crate::jobs::enqueue_enrichment(c, &id)).unwrap();
        assert_eq!(
            with(&db, |c| count(c, "SELECT COUNT(*) FROM sync_jobs WHERE object_id = ?1 AND job_type = 'caption'", &id)),
            0
        );
    }

    #[test]
    fn v0_39_save_drawing_file_refuses_bad_input() {
        let mut v = TestVault::new();
        let id = make_drawing(&v.conn, "d", &rect(0.0));
        let note = make_object(&v.conn, "note", "n");
        let vault = v.vault_path().to_path_buf();
        let db = slot(&mut v);
        for bad in ["../x", r"..\x", "a/b", "a.b", "", ".."] {
            assert!(save_file_core(&db, &vault, &id, bad, "image/png", b"x").is_err(), "fileId {bad:?}");
        }
        assert!(save_file_core(&db, &vault, &id, "f1", "application/pdf", b"x").is_err(), "not an image");
        assert!(save_file_core(&db, &vault, &id, "f1", r"image/..\..\evil", b"x").is_err(), "a traversal in the type");
        assert!(save_file_core(&db, &vault, &note, "f1", "image/png", b"x").is_err(), "not a drawing");
        assert!(files_in(&vault).is_empty());
    }

    /// Fix round 5: a photo dropped from Explorer is read by path. Only an absolute path to an
    /// image file within the limit is read; anything else is refused with its name.
    #[test]
    fn v0_39_read_dropped_photo_reads_an_image_and_refuses_the_rest() {
        let dir = std::env::temp_dir().join(format!("tesseract_drop_{}", Uuid::now_v7()));
        std::fs::create_dir_all(dir.join("folder.png")).unwrap();
        std::fs::write(dir.join("Photo.PNG"), FAKE_PNG).unwrap();
        std::fs::write(dir.join("notes.pdf"), b"%PDF").unwrap();
        std::fs::write(dir.join("big.jpg"), vec![0u8; 101]).unwrap();
        std::fs::write(dir.join("edge.jpg"), vec![0u8; 100]).unwrap();
        std::fs::write(dir.join("web.JFIF"), FAKE_PNG).unwrap();

        assert_eq!(read_dropped_photo_core(&dir.join("Photo.PNG"), 100).unwrap(), FAKE_PNG, "upper-case extension");
        assert_eq!(read_dropped_photo_core(&dir.join("edge.jpg"), 100).unwrap().len(), 100, "exactly the limit");
        assert_eq!(read_dropped_photo_core(&dir.join("web.JFIF"), 100).unwrap(), FAKE_PNG, "a .jfif is a JPEG");
        let err = |p: &Path| read_dropped_photo_core(p, 100).unwrap_err();
        assert!(err(&dir.join("notes.pdf")).contains("notes.pdf isn't a photo"));
        assert!(err(&dir.join("big.jpg")).contains("big.jpg is larger than"));
        assert!(err(&dir.join("folder.png")).contains("isn't a file"));
        assert!(err(&dir.join("missing.png")).starts_with("missing.png:"));
        assert!(err(Path::new("relative/photo.png")).contains("not a dropped file"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    fn fp_now(conn: &Connection, id: &str) -> String {
        let content: Option<String> = conn.query_row("SELECT content FROM objects WHERE id = ?1", [id], |r| r.get(0)).unwrap();
        fingerprint_in(conn, id, content.as_deref()).unwrap().unwrap()
    }

    fn state(reading: Option<&str>, pending: bool, failed: bool) -> ReadingState {
        ReadingState { reading: reading.map(str::to_string), pending, failed }
    }

    /// Fix round 2 contract (reviews R5, R6, R15): reading only for the current scene; pending
    /// whenever a reading of the current scene is expected; failed when its caption gave up.
    #[test]
    fn v0_39_get_object_carries_the_reading_only_for_drawings() {
        let v = TestVault::new();
        let id = make_drawing(&v.conn, "d", &rect(0.0));
        let note = make_object(&v.conn, "note", "n");
        let obj = |id: &str| crate::commands::objects::fetch_one(&v.conn, id).unwrap();
        assert_eq!(reading_of(&v.conn, &obj(&id)).unwrap(), state(None, true, false), "no picture yet: a render is due");
        v.conn
            .execute(
                "INSERT INTO attachments (id, object_id, file_path, mime_type, created_at, rendered_from) \
                 VALUES ('pic', ?1, 'attachments/pic.png', 'image/png', 0, ?2)",
                params![id, fp_now(&v.conn, &id)],
            )
            .unwrap();
        assert_eq!(reading_of(&v.conn, &obj(&id)).unwrap(), state(None, true, false), "read pending");

        // The caption gave up (R15), then "Retry failed" puts it back.
        v.conn.execute("DELETE FROM sync_jobs", []).unwrap();
        v.conn
            .execute(
                "INSERT INTO sync_jobs (id, object_id, job_type, status, attempts, created_at) VALUES ('j', ?1, 'caption', 'failed', 3, 0)",
                [&id],
            )
            .unwrap();
        assert_eq!(reading_of(&v.conn, &obj(&id)).unwrap(), state(None, false, true), "failed, not pending");
        v.conn.execute("UPDATE sync_jobs SET status = 'pending', attempts = 0 WHERE id = 'j'", []).unwrap();
        assert_eq!(reading_of(&v.conn, &obj(&id)).unwrap(), state(None, true, false), "retried: pending again");

        v.conn.execute("UPDATE attachments SET extracted_text = 'Words: Hi\nShows: A wave.' WHERE id = 'pic'", []).unwrap();
        assert_eq!(
            reading_of(&v.conn, &obj(&id)).unwrap(),
            state(Some("Words: Hi\nShows: A wave."), false, false),
            "raw, as the model returned it"
        );

        // A different scene: the old reading isn't shown, and a new one is expected (R5, R6).
        v.conn.execute("UPDATE objects SET content = ?1 WHERE id = ?2", params![rect(60.0), id]).unwrap();
        assert_eq!(reading_of(&v.conn, &obj(&id)).unwrap(), state(None, true, false));
        assert_eq!(reading_of(&v.conn, &obj(&note)).unwrap(), state(None, false, false));

        let wire = serde_json::to_value(ObjectWithReading {
            object: obj(&note),
            drawing_reading: None,
            drawing_reading_pending: false,
            drawing_reading_failed: false,
        })
        .unwrap();
        assert_eq!(wire["drawingReading"], serde_json::Value::Null);
        assert_eq!(wire["drawingReadingPending"], json!(false));
        assert_eq!(wire["drawingReadingFailed"], json!(false));
        assert_eq!(wire["type"], json!("note"), "the Object's own fields stay at the top level");
    }

    #[test]
    fn v0_39_the_one_time_pass_clears_json_summaries_and_requeues_them() {
        let v = TestVault::new();
        let drawing = make_drawing(&v.conn, "", &rect(0.0));
        let trashed = make_drawing(&v.conn, "", &rect(0.0));
        let note = make_object(&v.conn, "note", "n");
        for id in [&drawing, &trashed, &note] {
            v.conn
                .execute(
                    "UPDATE objects SET ai_title = 'A rectangle with coordinates', ai_summary = 'strokeColor', \
                     ai_enriched_by = 'desktop', synced_at = 0 WHERE id = ?1",
                    [id],
                )
                .unwrap();
        }
        v.conn.execute("UPDATE objects SET deleted_at = 1 WHERE id = ?1", [&trashed]).unwrap();
        v.conn.execute("DELETE FROM sync_jobs", []).unwrap();

        resummarise_drawings(&v.conn).unwrap();

        let fields = |id: &str| -> (Option<String>, Option<String>, i64) {
            v.conn
                .query_row("SELECT ai_title, ai_summary, synced_at FROM objects WHERE id = ?1", [id], |r| {
                    Ok((r.get(0)?, r.get(1)?, r.get(2)?))
                })
                .unwrap()
        };
        let (t, s, synced) = fields(&drawing);
        assert_eq!((t, s), (None, None));
        assert!(synced > 0, "the phone shows the title, so the pull must see it change");
        let jobs = |id: &str| count(&v.conn, "SELECT COUNT(*) FROM sync_jobs WHERE object_id = ?1 AND job_type = 'title_summary'", id);
        assert_eq!(jobs(&drawing), 1);
        assert_eq!(fields(&trashed).0.as_deref(), Some("A rectangle with coordinates"), "a trashed drawing is left");
        assert_eq!(fields(&note).0.as_deref(), Some("A rectangle with coordinates"), "only drawings");
        assert_eq!(jobs(&note), 0);
    }

    /// The pass runs once, from `db::open`, for a Vault older than migration 0026.
    #[test]
    fn v0_39_db_open_runs_the_drawing_pass_once_on_upgrade() {
        let mut v = TestVault::at_version(25);
        // Raw SQL: `insert_object` runs today's queries, which need today's schema.
        let id = "d1".to_string();
        v.conn
            .execute(
                "INSERT INTO objects (id, type, content, source, created_at, modified_at, ai_title) \
                 VALUES (?1, 'canvas_drawing', ?2, 'test', 0, 0, 'json title')",
                params![id, rect(0.0)],
            )
            .unwrap();
        let path = v.vault_path().join("test.db");
        drop(std::mem::replace(&mut v.conn, Connection::open_in_memory().unwrap()));

        let conn = crate::db::open(&path).unwrap();
        let title: Option<String> = conn.query_row("SELECT ai_title FROM objects WHERE id = ?1", [&id], |r| r.get(0)).unwrap();
        assert_eq!(title, None, "cleared on the upgrade");
        conn.execute("UPDATE objects SET ai_title = 'a fresh title' WHERE id = ?1", [&id]).unwrap();
        drop(conn);

        let conn = crate::db::open(&path).unwrap();
        let title: Option<String> = conn.query_row("SELECT ai_title FROM objects WHERE id = ?1", [&id], |r| r.get(0)).unwrap();
        assert_eq!(title.as_deref(), Some("a fresh title"), "and never again");
    }
    // ── Fix round 1 ──────────────────────────────────────────────────────────────────────

    /// Review P2-5: a pass cut short rolls back with migration 26 and runs again whole.
    #[test]
    fn v0_39_an_interrupted_drawing_pass_runs_again_at_the_next_open() {
        let mut v = TestVault::at_version(25);
        for id in ["d1", "d2"] {
            v.conn
                .execute(
                    "INSERT INTO objects (id, type, content, source, created_at, modified_at, ai_title, ai_summary) \
                     VALUES (?1, 'canvas_drawing', ?2, 'test', 0, 0, 'json title', 'strokeColor')",
                    params![id, rect(0.0)],
                )
                .unwrap();
        }
        // The second drawing's write fails, as a shutdown or a full disk would.
        v.conn
            .execute_batch(
                "CREATE TEMP TRIGGER boom BEFORE UPDATE OF ai_title ON objects WHEN OLD.id = 'd2' \
                 BEGIN SELECT RAISE(ABORT, 'interrupted'); END;",
            )
            .unwrap();
        assert!(crate::db::run_migrations_to(&mut v.conn, 26).is_err());
        let version = |c: &Connection| -> i64 { c.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap() };
        let title = |c: &Connection, id: &str| -> Option<String> {
            c.query_row("SELECT ai_title FROM objects WHERE id = ?1", [id], |r| r.get(0)).unwrap()
        };
        assert_eq!(version(&v.conn), 25, "the version waits for the pass");
        assert_eq!(title(&v.conn, "d1").as_deref(), Some("json title"), "the half-done pass rolled back");

        v.conn.execute_batch("DROP TRIGGER temp.boom").unwrap();
        crate::db::run_migrations_to(&mut v.conn, 26).unwrap();
        assert_eq!(version(&v.conn), 26);
        for id in ["d1", "d2"] {
            assert_eq!(title(&v.conn, id), None, "{id} cleared");
            assert_eq!(
                count(&v.conn, "SELECT COUNT(*) FROM sync_jobs WHERE object_id = ?1 AND job_type = 'title_summary'", id),
                1
            );
        }
    }

    /// Review P2-6: a picture rendered before a live photo's file was stored shows a
    /// placeholder; storing the file makes the drawing need a new picture.
    #[test]
    fn v0_39_storing_a_live_photo_makes_the_drawing_need_a_new_picture() {
        let mut v = TestVault::new();
        let scene = json!([{"id":"i","type":"image","x":0,"y":0,"width":40,"height":40,"fileId":"f1"}]).to_string();
        let id = make_drawing(&v.conn, "photo", &scene);
        let vault = v.vault_path().to_path_buf();
        let db = slot(&mut v);
        let before = with(&db, |c| needs_picture_core(c, &id)).unwrap().unwrap();
        assert!(save_picture_core(&db, &vault, &id, &before, FAKE_PNG).unwrap());
        assert_eq!(with(&db, |c| needs_picture_core(c, &id)).unwrap(), None);

        save_file_core(&db, &vault, &id, "f1", "image/png", b"photo").unwrap();
        let after = with(&db, |c| needs_picture_core(c, &id)).unwrap().expect("re-render with the photo");
        assert_ne!(before, after);
        let listed = with(&db, drawings_needing_picture_core).unwrap();
        assert_eq!(listed, vec![DrawingNeedingPicture { id: id.clone(), fingerprint: after.clone() }]);
        assert!(!save_picture_core(&db, &vault, &id, &before, FAKE_PNG).unwrap(), "the placeholder picture is stale");
        assert!(save_picture_core(&db, &vault, &id, &after, FAKE_PNG).unwrap());
    }

    /// Review P2-7: the scene to render and its fingerprint come from one read.
    #[test]
    fn v0_39_drawing_picture_source_pairs_the_scene_with_its_fingerprint() {
        let v = TestVault::new();
        let id = make_drawing(&v.conn, "d", &rect(0.0));
        let src = picture_source_core(&v.conn, &id).unwrap().expect("never rendered");
        assert_eq!(src.content, rect(0.0));
        assert_eq!(Some(src.fingerprint.clone()), drawing_fingerprint(&src.content, &HashSet::new()));
        assert_eq!(needs_picture_core(&v.conn, &id).unwrap(), Some(src.fingerprint.clone()), "the same rule");
        assert_eq!(
            serde_json::to_value(&src).unwrap(),
            json!({ "fingerprint": src.fingerprint, "content": src.content })
        );
        v.conn
            .execute(
                "INSERT INTO attachments (id, object_id, file_path, mime_type, created_at, rendered_from) \
                 VALUES ('pic', ?1, 'attachments/pic.png', 'image/png', 0, ?2)",
                params![id, src.fingerprint],
            )
            .unwrap();
        assert_eq!(picture_source_core(&v.conn, &id).unwrap(), None, "current picture: nothing to render");
        let empty = make_drawing(&v.conn, "e", "[]");
        assert_eq!(picture_source_core(&v.conn, &empty).unwrap(), None);
    }

    /// Review P2-2: erasing a read drawing to nothing hides its reading from the desktop and
    /// from search; an undo brings it back.
    #[test]
    fn v0_39_an_erased_drawing_no_longer_reads_as_its_old_picture() {
        let v = TestVault::new();
        let id = make_drawing(&v.conn, "", &rect(0.0));
        v.conn
            .execute(
                "INSERT INTO attachments (id, object_id, file_path, mime_type, created_at, rendered_from, extracted_text) \
                 VALUES ('pic', ?1, 'attachments/pic.png', 'image/png', 0, ?2, 'Words: none\nShows: A house.')",
                params![id, fp_now(&v.conn, &id)],
            )
            .unwrap();
        let obj = |c: &Connection| crate::commands::objects::fetch_one(c, &id).unwrap();
        crate::jobs::enqueue_embed(&v.conn, &id).unwrap();
        assert_eq!(reading_of(&v.conn, &obj(&v.conn)).unwrap().reading.as_deref(), Some("Words: none\nShows: A house."));

        let erased = json!([{"id":"r","type":"rectangle","x":0,"y":0,"isDeleted":true}]).to_string();
        v.conn.execute("UPDATE objects SET content = ?1 WHERE id = ?2", params![erased, id]).unwrap();
        crate::jobs::enqueue_embed(&v.conn, &id).unwrap();
        assert_eq!(reading_of(&v.conn, &obj(&v.conn)).unwrap(), ReadingState::default(), "nothing shown");
        let text: Option<String> = v.conn.query_row("SELECT content_text FROM objects WHERE id = ?1", [&id], |r| r.get(0)).unwrap();
        assert!(!text.unwrap_or_default().contains("house"), "and not searched");
        let hits: i64 = v.conn.query_row("SELECT COUNT(*) FROM fts_objects WHERE fts_objects MATCH 'house'", [], |r| r.get(0)).unwrap();
        assert_eq!(hits, 0);

        v.conn.execute("UPDATE objects SET content = ?1 WHERE id = ?2", params![rect(0.0), id]).unwrap();
        crate::jobs::enqueue_embed(&v.conn, &id).unwrap();
        assert!(reading_of(&v.conn, &obj(&v.conn)).unwrap().reading.is_some(), "undo brings it back");
    }

    /// Review R11: the startup list takes the lock a page at a time, so a foreground write
    /// lands between pages, and the list still covers every drawing.
    #[test]
    fn v0_39_the_startup_picture_list_releases_the_lock_between_pages() {
        let mut v = TestVault::new();
        let ids: Vec<String> = (0..5).map(|i| make_drawing(&v.conn, &format!("d{i}"), &rect(i as f64 * 50.0))).collect();
        let db = slot(&mut v);
        let mut pauses = 0;
        let listed = drawings_needing_picture_paged(&db, 2, || {
            // Would deadlock if the scan still held the lock.
            let guard = db.try_lock().expect("the lock is free between pages");
            let conn = guard.as_ref().unwrap();
            conn.execute("UPDATE objects SET title = 'saved meanwhile' WHERE id = ?1", [&ids[0]]).unwrap();
            pauses += 1;
        })
        .unwrap();
        assert_eq!(pauses, 3, "5 drawings in pages of 2: three pauses before the empty page");
        let mut got: Vec<String> = listed.into_iter().map(|d| d.id).collect();
        got.sort();
        let mut want = ids.clone();
        want.sort();
        assert_eq!(got, want);
        let title: Option<String> = with(&db, |c| c.query_row("SELECT title FROM objects WHERE id = ?1", [&ids[0]], |r| r.get(0)).unwrap());
        assert_eq!(title.as_deref(), Some("saved meanwhile"));
    }

    // ── Fix round 3 ──────────────────────────────────────────────────────────────────────

    /// Review F8: a late photo that changes the fingerprint retires the placeholder picture's
    /// reading in search, the embedding queue and the machine summary at once.
    #[test]
    fn v0_39_a_late_photo_refreshes_the_drawing_at_once() {
        let mut v = TestVault::new();
        let scene = json!([{"id":"i","type":"image","x":0,"y":0,"width":40,"height":40,"fileId":"f1"}]).to_string();
        let id = make_drawing(&v.conn, "", &scene);
        v.conn.execute("UPDATE objects SET title = NULL WHERE id = ?1", [&id]).unwrap();
        let fp = fp_now(&v.conn, &id);
        v.conn
            .execute(
                "INSERT INTO attachments (id, object_id, file_path, mime_type, created_at, rendered_from, extracted_text) \
                 VALUES ('pic', ?1, 'attachments/pic.png', 'image/png', 0, ?2, 'Shows: A grey placeholder.')",
                params![id, fp],
            )
            .unwrap();
        crate::jobs::enqueue_embed(&v.conn, &id).unwrap();
        v.conn
            .execute(
                "UPDATE objects SET ai_title = 'Grey placeholder', ai_summary = 'A grey box.', ai_source = ?2, synced_at = 1 WHERE id = ?1",
                params![id, format!("reading:{fp}")],
            )
            .unwrap();
        v.conn.execute("DELETE FROM sync_jobs", []).unwrap();
        let vault = v.vault_path().to_path_buf();
        let db = slot(&mut v);

        assert!(save_file_core(&db, &vault, &id, "f1", "image/png", b"photo").unwrap(), "stored");
        let (text, title, synced): (Option<String>, Option<String>, i64) = with(&db, |c| {
            c.query_row("SELECT content_text, ai_title, synced_at FROM objects WHERE id = ?1", [&id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
                .unwrap()
        });
        assert!(!text.unwrap_or_default().contains("grey"), "search no longer says placeholder");
        assert_eq!(title, None, "nor does the machine title");
        assert!(synced > 1, "and the phone hears it");
        let hits: i64 = with(&db, |c| c.query_row("SELECT COUNT(*) FROM fts_objects WHERE fts_objects MATCH 'grey'", [], |r| r.get(0)).unwrap());
        assert_eq!(hits, 0);
        assert!(!save_file_core(&db, &vault, &id, "f1", "image/png", b"photo").unwrap(), "a second save stores nothing");
    }

    // ── Fix round 4 ──────────────────────────────────────────────────────────────────────

    /// Review F8 (round 4): a late photo retires the placeholder's reading even when a kept
    /// title still gives the drawing something to embed: the vector made from that reading
    /// goes at once and the drawing is queued to be embedded again.
    #[test]
    fn v0_39_a_late_photo_drops_the_vector_of_the_retired_reading() {
        let mut v = TestVault::new();
        let scene = json!([{"id":"i","type":"image","x":0,"y":0,"width":40,"height":40,"fileId":"f1"}]).to_string();
        let id = make_drawing(&v.conn, "Plan", &scene);
        let fp = fp_now(&v.conn, &id);
        v.conn
            .execute(
                "INSERT INTO attachments (id, object_id, file_path, mime_type, created_at, rendered_from, extracted_text) \
                 VALUES ('pic', ?1, 'attachments/pic.png', 'image/png', 0, ?2, 'Shows: A grey placeholder.')",
                params![id, fp],
            )
            .unwrap();
        crate::test_support::seed_embedding(&v.conn, &id, &crate::test_support::embedding_vec(&[(0, 1.0)]));
        v.conn.execute("UPDATE objects SET embedded_hash = 'of the placeholder' WHERE id = ?1", [&id]).unwrap();
        v.conn.execute("DELETE FROM sync_jobs", []).unwrap();
        let vault = v.vault_path().to_path_buf();
        let db = slot(&mut v);

        assert!(save_file_core(&db, &vault, &id, "f1", "image/png", b"photo").unwrap());
        with(&db, |c| {
            assert_eq!(count(c, "SELECT COUNT(*) FROM object_embeddings_text WHERE object_id = ?1", &id), 0, "the vector goes");
            let (hash, title): (Option<String>, Option<String>) =
                c.query_row("SELECT embedded_hash, title FROM objects WHERE id = ?1", [&id], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
            assert_eq!(hash, None);
            assert_eq!(title.as_deref(), Some("Plan"), "the user's title stays");
            assert_eq!(
                count(c, "SELECT COUNT(*) FROM sync_jobs WHERE object_id = ?1 AND job_type = 'embed_text' AND status = 'pending'", &id),
                1,
                "embedded again from what is current"
            );
        });
    }

    /// Out-of-scope note of review r3: a scene-only save that changes which reading is current
    /// (away from a read scene, or an Undo back to it) is reported, so the open editor hears it;
    /// other saves are not.
    #[test]
    fn v0_39_a_scene_only_save_reports_a_changed_reading() {
        use crate::commands::objects::update_object_core;
        use crate::models::ObjectPatch;
        let v = TestVault::new();
        let id = make_drawing(&v.conn, "Plan", &rect(0.0));
        let fp = fp_now(&v.conn, &id);
        v.conn
            .execute(
                "INSERT INTO attachments (id, object_id, file_path, mime_type, created_at, rendered_from, extracted_text) \
                 VALUES ('pic', ?1, 'attachments/pic.png', 'image/png', 0, ?2, 'Shows: two shapes.')",
                params![id, fp],
            )
            .unwrap();
        let scene = |content: String| ObjectPatch { content: Some(content), ..Default::default() };
        let changed = |patch: &ObjectPatch, id: &str| update_object_core(&v.conn, id, patch, None).unwrap().1;

        assert!(changed(&scene(rect(60.0)), &id), "moved away from the read scene");
        assert!(changed(&scene(rect(0.0)), &id), "Undo: the reading is current again");
        assert!(!changed(&scene(rect(0.0)), &id), "the same scene again");
        assert!(!changed(&ObjectPatch { title: Some(Some("Renamed".to_string())), ..Default::default() }, &id), "a rename");
        let note = make_object(&v.conn, "note", "a note");
        assert!(!changed(&scene("other words".to_string()), &note), "not a drawing");
    }

    /// Review F15: the startup page query seeks the live-drawing index by id, with no
    /// temporary sort.
    #[test]
    fn v0_39_the_picture_list_pages_by_index() {
        let v = TestVault::new();
        let plan: Vec<String> = {
            let mut st = v
                .conn
                .prepare(&format!("EXPLAIN QUERY PLAN {LIVE_DRAWING_PAGE_SQL}"))
                .unwrap();
            st.query_map(params!["", 16], |r| r.get::<_, String>(3)).unwrap().map(|r| r.unwrap()).collect()
        };
        let plan = plan.join(" | ");
        assert!(plan.contains("idx_objects_live_drawings"), "{plan}");
        assert!(!plan.contains("TEMP B-TREE"), "{plan}");
    }

}
