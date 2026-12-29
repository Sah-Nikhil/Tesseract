use crate::models::{
    BookmarkExt, ContactExt, IncomingObject, NewObject, ObjectPatch, Tag, TaskExt, TesseractObject,
};
use crate::vault::AppState;
use rusqlite::{params, Connection, OptionalExtension, Row, ToSql};
use std::collections::HashMap;
use tauri::State;
use uuid::Uuid;

/// Column list, in the exact order `row_to_object` reads. Every query reuses this.
pub(crate) const COLS: &str = "id, type, title, ai_title, ai_summary, content, source, \
    created_at, modified_at, primary_collection_id, pinned, list_pinned, \
    canvas_id, canvas_x, canvas_y, deleted_at, ai_enriched_by, content_format, duration_ms, \
    box_placed, filed_by_user, transcript_by, transcript_segments, desktop_transcribe_error";

/// v0.20.2 (ADR-0028, migration 0012): **the mobile pull cursor, and it is not
/// `modified_at`.**
///
/// `modified_at` is the content clock — it moves when an Object's text changes, and
/// the desktop's own lists sort by it. Filing does not change content, so no filing
/// writer touches it, and for twelve versions that meant a filed Object never
/// re-entered `GET /objects?since=` and the phone's Folder view drifted for good.
/// `synced_at` is the second clock: "mobile-visible state changed here, without a
/// content edit". The watermark is the later of the two.
///
/// This exact string is what migration 0012's expression index is built on. Write it
/// any other way — reorder the arguments, add a space — and the pull silently falls
/// back to a full table scan.
pub(crate) const SYNC_WATERMARK: &str = "MAX(modified_at, synced_at)";

/// A strictly-increasing value for `synced_at`, for the filing writers.
///
/// Not simply `now_ms()`: a Sync pass files dozens of Objects inside the same
/// millisecond, and the pull pages with an exclusive `>`, so a page boundary landing
/// in the middle of a tied group would drop the rest of that group forever. Handing
/// out `max(now_ms(), current_max + 1)` makes ties unreachable among filing writes.
///
/// It can therefore run slightly ahead of wall clock during a burst. That is the
/// safe direction: the phone stores `serverTime` as its cursor, so those rows ride
/// one extra pull and upsert idempotently. Re-pulling a row costs nothing; skipping
/// one is the bug this exists to prevent.
/// One row's pull watermark, for the pagination cursor.
///
/// A separate lookup rather than a 22nd column on the page query on purpose:
/// `row_to_object` reads strictly by column index, and appending a field only the
/// HTTP handler wants is exactly the `row_to_collection` index trap this crate has
/// already been bitten by (see `src-tauri/CLAUDE.md`). It runs once per *page*, not
/// per row, and hits the primary key.
pub(crate) fn watermark_of(conn: &Connection, id: &str) -> Result<i64, String> {
    conn.query_row(
        &format!("SELECT {SYNC_WATERMARK} FROM objects WHERE id = ?1"),
        [id],
        |r| r.get(0),
    )
    .map_err(|e| e.to_string())
}

pub(crate) fn next_watermark(conn: &Connection) -> Result<i64, String> {
    next_watermark_sql(conn).map_err(|e| e.to_string())
}

/// v0.37.2 (review B1): a `synced_at` strictly above any `serverTime` a pull has already
/// handed out. A pull answers with the wall clock T read under the database lock
/// (`server::handlers::list_objects_page`), and the phone's next pull asks for rows strictly
/// above T. `next_watermark` can return T itself to a write landing in that same millisecond
/// after the lock is released (when every stored watermark is below T), and that write is then
/// never pulled. Flooring at `now + 1` closes it. Used by `jobs::refresh_desktop_transcribe_error`
/// only; the older writers keep `next_watermark` (`docs/records/KNOWN_ISSUES.md`, v0.37.2).
pub(crate) fn next_watermark_after(conn: &Connection, now: i64) -> rusqlite::Result<i64> {
    let current: i64 = conn.query_row(
        &format!("SELECT IFNULL(MAX({SYNC_WATERMARK}), 0) FROM objects"),
        [],
        |r| r.get(0),
    )?;
    Ok(std::cmp::max(now + 1, current + 1))
}

/// `next_watermark` for callers that return `rusqlite::Result` (the tag-link writers).
fn next_watermark_sql(conn: &Connection) -> rusqlite::Result<i64> {
    let current: i64 = conn.query_row(
        &format!("SELECT IFNULL(MAX({SYNC_WATERMARK}), 0) FROM objects"),
        [],
        |r| r.get(0),
    )?;
    Ok(std::cmp::max(now_ms(), current + 1))
}

/// v0.31.30 (ADR-0053): **a tag-link writer moves `synced_at`.**
///
/// The phone renders an Object's tags (the memo bubble since v0.30.6, Browse's Tags
/// since v0.31.30) and learns them only from the pull, which carries each row's
/// current `object_tags`. A write to `object_tags` that moved no clock left the phone
/// with the tags the row had when it was last pulled, for good on a pinned or
/// hand-filed Object (Sync re-stamps only the Objects it manages). So every function
/// that inserts or deletes `object_tags` rows calls one of these two for the Objects
/// it touched; `v0_31_30_every_tag_link_writer_moves_synced_at` scans the crate for a
/// writer that doesn't. Never `modified_at`: a tag is not a content edit (ADR-0028).
///
/// One watermark per Object, so the pull never sees a tie it has to page through.
pub(crate) fn touch_tag_links(conn: &Connection, object_ids: &[&str]) -> rusqlite::Result<()> {
    for id in object_ids {
        conn.execute(
            "UPDATE objects SET synced_at = ?1 WHERE id = ?2",
            params![next_watermark_sql(conn)?, id],
        )?;
    }
    Ok(())
}

/// Every Object carrying `tag_id` (a merge or a vocabulary-wide delete). One watermark
/// for the batch, as `merge_collections_core` does: the pull's `(watermark, id)`
/// cursor resumes inside a tied group. Call it while the links still exist.
pub(crate) fn touch_tag_members(conn: &Connection, tag_id: &str) -> rusqlite::Result<usize> {
    conn.execute(
        "UPDATE objects SET synced_at = ?1 \
         WHERE id IN (SELECT object_id FROM object_tags WHERE tag_id = ?2)",
        params![next_watermark_sql(conn)?, tag_id],
    )
}

/// ADR-0004's fixed Object Type enum. **This list is the enforcement point.**
///
/// Until v0.17 the only runtime guard was a CHECK constraint on `objects.type`.
/// Migration 0007 removed it, because widening it for a 15th type meant rebuilding
/// a 22-column table with 8 FK dependants and a rowid-keyed FTS index — on desktop
/// AND mobile, in the same release, or the phone's next pull would hit a constraint
/// failure and wedge its sync loop permanently. See `0007_custom_canvas.sql`'s
/// header and ADR-0004's v0.17 revision.
///
/// This is strictly more coverage than the CHECK had, not less: the shared TS
/// `ObjectType` union is compile-time only and never constrained JSON arriving over
/// HTTP, so `POST /objects` from the phone previously reached SQL unvalidated by
/// anything but that CHECK. Both write funnels — `insert_object` (desktop capture)
/// and `upsert_object_core` (mobile push) — now check here.
///
/// Keep in sync with `packages/shared/src/schema.ts`'s `ObjectType`.
pub(crate) const OBJECT_TYPES: &[&str] = &[
    "note",
    "voice_memo",
    "pdf",
    "image",
    "video",
    "bookmark",
    "website",
    "canvas_drawing",
    "task",
    "project",
    "contact",
    "idea",
    "code_snippet",
    "research_paper",
    "custom_canvas", // v0.17, ADR-0020
];

/// Reject an Object Type outside ADR-0004's enum, with a message that names the
/// offending value (the old CHECK could only say "CHECK constraint failed: objects").
pub(crate) fn validate_object_type(t: &str) -> rusqlite::Result<()> {
    if OBJECT_TYPES.contains(&t) {
        return Ok(());
    }
    Err(rusqlite::Error::SqliteFailure(
        rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CONSTRAINT),
        Some(format!(
            "unknown object type '{t}' (ADR-0004 fixed enum: {})",
            OBJECT_TYPES.join(", ")
        )),
    ))
}

pub(crate) fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as i64
}

pub(crate) fn row_to_object(row: &Row) -> rusqlite::Result<TesseractObject> {
    Ok(TesseractObject {
        id: row.get(0)?,
        r#type: row.get(1)?,
        title: row.get(2)?,
        ai_title: row.get(3)?,
        ai_summary: row.get(4)?,
        content: row.get(5)?,
        source: row.get(6)?,
        created_at: row.get(7)?,
        modified_at: row.get(8)?,
        primary_collection_id: row.get(9)?,
        pinned: row.get::<_, i64>(10)? != 0,
        list_pinned: row.get::<_, i64>(11)? != 0,
        canvas_id: row.get(12)?,
        canvas_x: row.get(13)?,
        canvas_y: row.get(14)?,
        deleted_at: row.get(15)?,
        ai_enriched_by: row.get(16)?,
        content_format: row.get(17)?,
        duration_ms: row.get(18)?,
        // v0.19.1: read by the card menu, which shows "Pin"/"Unpin" for a card in a
        // box based on whether the box is holding its position (ADR-0023).
        box_placed: row.get::<_, i64>(19)? != 0,
        // v0.19.4 (ADR-0024): the user chose this Object's Collection, so Sync leaves
        // the membership alone. Read by the card menu and Inspector to distinguish
        // "you filed this" from "you pinned this" — two claims the UI showed as one.
        filed_by_user: row.get::<_, i64>(20)? != 0,
        // v0.31.10 (ADR-0049): who made a voice memo's transcript. The phone reads it
        // on the pull to drop its "Draft" label once the desktop's transcript lands.
        transcript_by: row.get(21)?,
        // v0.31.31 (ADR-0054): JSON in the column. A value that doesn't parse reads as
        // no segments rather than failing the whole read: the line view is a convenience.
        transcript_segments: row
            .get::<_, Option<String>>(22)?
            .and_then(|s| serde_json::from_str(&s).ok()),
        // v0.37.2 (migration 0035): the desktop's reason for a failed transcription, or NULL.
        desktop_transcribe_error: row.get(23)?,
        // v0.37 (N-a): only the pull and the push answer attach it.
        transcript_version: None,
        // v0.37.1: only `fetch_one` and the pull attach it (`transcript_originals_for_objects`).
        transcript_original: None,
        transcript_original_stale: None,
        transcript_user_edit: None,
        transcript_view: None,
        // v0.15 Part A2: only `list_since_core`'s post-processing pass populates
        // these — every other caller through this row mapper gets `None`.
        tags: None,
        ext_task: None,
        ext_contact: None,
        ext_bookmark: None,
        // v0.20.2: same rule — only the list paths that draw a thumbnail populate it.
        thumbnail_path: None,
    })
}

/// v0.20.2: batched image-attachment lookup for list rows that draw a thumbnail.
///
/// Batched for the same reason `tags_for_objects` is: a folder holding forty images
/// must cost one query, not forty. `mime_type LIKE 'image/%'` is the filter that
/// keeps a PDF or an audio file out — a list row puts this straight into an `<img>`,
/// so "the primary attachment" (what a canvas card uses) is the wrong set.
pub(crate) fn thumbnails_for_objects(
    conn: &Connection,
    vault: &std::path::Path,
    ids: &[String],
) -> rusqlite::Result<HashMap<String, String>> {
    let mut out = HashMap::new();
    if ids.is_empty() {
        return Ok(out);
    }
    let placeholders = vec!["?"; ids.len()].join(",");
    let sql = format!(
        "SELECT object_id, file_path FROM attachments \
         WHERE object_id IN ({placeholders}) AND mime_type LIKE 'image/%' \
         AND rendered_from IS NULL AND drawing_file_id IS NULL \
         ORDER BY created_at"
    );
    let mut stmt = conn.prepare(&sql)?;
    let bind: Vec<&dyn ToSql> = ids.iter().map(|i| i as &dyn ToSql).collect();
    let rows = stmt.query_map(bind.as_slice(), |r| {
        Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
    })?;
    for row in rows {
        let (object_id, rel) = row?;
        // ORDER BY created_at + `or_insert` = the oldest image wins, matching
        // `list_canvas_objects_core`'s `LIMIT 1` choice of primary attachment.
        out.entry(object_id)
            .or_insert_with(|| crate::commands::attachments::resolve_attachment(vault, &rel));
    }
    Ok(out)
}

/// Attach `thumbnail_path` to every `image` row in a list. The two folder-content
/// paths and the Recent shelf all call this — a screen that renders `ContentRow`
/// must populate it or half its rows silently lose their picture.
pub(crate) fn attach_thumbnails(
    conn: &Connection,
    vault: &std::path::Path,
    rows: &mut [TesseractObject],
) -> Result<(), String> {
    let ids: Vec<String> = rows.iter().filter(|o| o.r#type == "image").map(|o| o.id.clone()).collect();
    if ids.is_empty() {
        return Ok(());
    }
    let mut by_id = thumbnails_for_objects(conn, vault, &ids).map_err(|e| e.to_string())?;
    for o in rows.iter_mut() {
        if o.r#type == "image" {
            o.thumbnail_path = by_id.remove(&o.id);
        }
    }
    Ok(())
}

/// v0.18.2: the user's comment on a link, for one Object. Cheap single-row lookup —
/// the batched twin (`ext_bookmarks_for_objects`) is what the list paths use.
pub(crate) fn bookmark_comment(conn: &Connection, id: &str) -> rusqlite::Result<Option<String>> {
    conn.query_row(
        "SELECT comment FROM object_ext_bookmark WHERE object_id = ?1",
        [id],
        |r| r.get::<_, Option<String>>(0),
    )
    .optional()
    .map(Option::flatten)
}

pub(crate) fn fetch_one(conn: &Connection, id: &str) -> Result<TesseractObject, String> {
    let mut object: TesseractObject = conn
        .query_row(&format!("SELECT {COLS} FROM objects WHERE id = ?1"), [id], row_to_object)
        .map_err(|e| match e {
            rusqlite::Error::QueryReturnedNoRows => "not found".to_string(),
            _ => e.to_string(),
        })?;
    // v0.18.2: attached here, not only on the sync pull — `get_object` backs the
    // Inspector, which is where a comment is read and edited.
    if object.r#type == "bookmark" || object.r#type == "website" {
        object.ext_bookmark =
            Some(BookmarkExt::from_comment(bookmark_comment(conn, id).map_err(|e| e.to_string())?));
    }
    // v0.37.1: a memo's original, for the memo screen and the push answer.
    if object.r#type == "voice_memo" {
        object.transcript_original = Some(
            transcript_originals_for_objects(conn, std::slice::from_ref(&object.id)).map_err(|e| e.to_string())?.remove(id),
        );
        // Round 8: a stale original is served as `null` with the mark.
        object.transcript_original_stale =
            stale_original_ids(conn, std::slice::from_ref(&object.id)).map_err(|e| e.to_string())?.contains(id).then_some(true);
        // v0.37.1 round 4: the kept edit and the view.
        let (edit, view) = user_edit_and_view(conn, id)?;
        object.transcript_user_edit = Some(edit);
        object.transcript_view = Some(view);
    }
    Ok(object)
}

/// Insert one Object (id + timestamps owned here). Shared by `create_object` and
/// the canvas-drop path. Returns the new id.
pub(crate) fn insert_object(conn: &Connection, input: &NewObject) -> rusqlite::Result<String> {
    // v0.35 review: the row and the Note version it starts with commit together.
    crate::db::in_savepoint(conn, || insert_object_inner(conn, input))
}

fn insert_object_inner(conn: &Connection, input: &NewObject) -> rusqlite::Result<String> {
    validate_object_type(&input.r#type)?; // v0.17: was `objects.type`'s CHECK
    let id = Uuid::now_v7().to_string();
    let now = now_ms();
    let content_format = input.content_format.as_deref().unwrap_or("tiptap");
    conn.execute(
        "INSERT INTO objects (id, type, title, content, source, created_at, modified_at, \
         canvas_id, canvas_x, canvas_y, content_format, content_source) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6, ?7, ?8, ?9, ?10, 'desktop')",
        params![
            id,
            input.r#type,
            input.title,
            input.content,
            input.source,
            now,
            input.canvas_id,
            input.canvas_x,
            input.canvas_y,
            content_format
        ],
    )?;
    // v0.35 (ADR-0055): a Note created with content starts its history with it, so the
    // first edit can be undone too. Nothing for an empty Note or another type.
    crate::commands::versions::record_version_if_due(conn, &id, crate::commands::versions::VersionSource::Desktop)?;
    crate::jobs::enqueue_embed(conn, &id)?; // v0.4: queue text embedding
    crate::jobs::enqueue_embed_image(conn, &id)?; // v0.7.5: queue image embedding
    crate::jobs::enqueue_enrichment(conn, &id)?; // v0.5: caption/extract/title jobs
    Ok(id)
}

macro_rules! with_conn {
    ($state:expr, $conn:ident => $body:block) => {{
        let guard = $state.db.lock().unwrap();
        let $conn = guard.as_ref().ok_or("vault not initialized")?;
        $body
    }};
}

#[tauri::command]
pub fn create_object(
    state: State<AppState>,
    input: NewObject,
) -> Result<TesseractObject, String> {
    with_conn!(state, conn => {
        let id = insert_object(conn, &input).map_err(|e| e.to_string())?;
        fetch_one(conn, &id)
    })
}

#[tauri::command]
/// v0.39 (ADR-0057): with a drawing's reading (`drawingReading`, `drawingReadingPending`),
/// which only this command carries; `fetch_one` and every other read path are unchanged.
pub fn get_object(
    app: tauri::AppHandle,
    state: State<AppState>,
    id: String,
) -> Result<crate::commands::drawings::ObjectWithReading, String> {
    // A reading can only arrive when the captioning model is installed; without it the
    // caption job waits forever, and "Not read yet" would never go away (plan § Part 2
    // step 7: show nothing then). Checked outside the DB lock: it only looks at files.
    let captioner_installed =
        crate::ai::installed_model(&app, crate::ai::slots::Slot::Captioning).is_some();
    with_conn!(state, conn => {
        let object = fetch_one(conn, &id)?;
        let state = crate::commands::drawings::reading_of(conn, &object)?;
        Ok(crate::commands::drawings::ObjectWithReading {
            object,
            drawing_reading: state.reading,
            drawing_reading_pending: state.pending && captioner_installed,
            drawing_reading_failed: state.failed,
        })
    })
}

/// v0.37 (ADR-0058, 2026-12-08): "Transcribe again" on an incomplete memo — the desktop's
/// own Whisper on the uploaded recording (`jobs::queue_retranscribe`). The queue's 20 s loop
/// picks the job up; its result clears the Incomplete mark.
#[tauri::command]
pub fn transcribe_memo_again(state: State<AppState>, id: String) -> Result<(), String> {
    with_conn!(state, conn => { crate::jobs::queue_retranscribe(conn, &id) })
}

/// Shared by the desktop IPC command and (future) list endpoints. Trash exclusion
/// from v0.1 onward so v0.8.5 needn't audit old queries (ADR-0014).
pub(crate) fn list_objects_core(
    conn: &Connection,
    object_type: Option<&str>,
) -> Result<Vec<TesseractObject>, String> {
    let mut sql = format!("SELECT {COLS} FROM objects WHERE deleted_at IS NULL");
    if object_type.is_some() {
        sql.push_str(" AND type = ?1");
    }
    sql.push_str(" ORDER BY list_pinned DESC, modified_at DESC");

    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let rows = match object_type {
        Some(t) => stmt.query_map([t], row_to_object),
        None => stmt.query_map([], row_to_object),
    }
    .map_err(|e| e.to_string())?;

    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn list_objects(
    state: State<AppState>,
    object_type: Option<String>,
) -> Result<Vec<TesseractObject>, String> {
    with_conn!(state, conn => { list_objects_core(conn, object_type.as_deref()) })
}

/// v0.10 D11: the shared PATCH body — the exact logic behind both the desktop IPC
/// `update_object` command and the HTTP `PATCH /objects/:id` handler (which layers
/// its own LWW staleness check on top before calling this). `deleted`/`pinned` are
/// the v0.10 additions to `ObjectPatch` (ADR-0002/ADR-0014's field-update tricks).
pub(crate) fn patch_object_core(
    conn: &Connection,
    id: &str,
    patch: &ObjectPatch,
) -> Result<TesseractObject, String> {
    patch_object_core_from(conn, id, patch, crate::commands::versions::VersionSource::Desktop)
}

/// v0.35 (ADR-0055): `patch_object_core` with the edit's origin named, for the Note
/// version it may record. The HTTP `PATCH /objects/:id` handler passes `Phone`; every
/// desktop caller goes through `patch_object_core` (`Desktop`).
pub(crate) fn patch_object_core_from(
    conn: &Connection,
    id: &str,
    patch: &ObjectPatch,
    source: crate::commands::versions::VersionSource,
) -> Result<TesseractObject, String> {
    // v0.35 review (ADR-0055): the content write, `modified_at` and the Note version it
    // records are one unit. Without this a failed version insert left the new content
    // committed and the version missing for good.
    crate::db::in_savepoint(conn, || patch_object_inner(conn, id, patch, source))
}

fn patch_object_inner(
    conn: &Connection,
    id: &str,
    patch: &ObjectPatch,
    source: crate::commands::versions::VersionSource,
) -> Result<TesseractObject, String> {
    // Review r24 (P3): whether a title-only patch really renamed the Note. A same-title patch
    // records nothing, or a deferred phone rename would be recorded under the Desktop label.
    let mut renamed = false;
    if let Some(title) = &patch.title {
        // ADR-0055 Amendment 8 (review r23 P3): a rename on its own makes its writer the
        // Note's latest writer, so a later checkpoint labels the renamed version by who renamed
        // it (`content_source` is read only by `versions::writer_source`). Only a real change.
        if patch.content.is_none() {
            renamed = conn
                .execute(
                    "UPDATE objects SET content_source = ?1 WHERE id = ?2 AND title IS NOT ?3",
                    params![source.content_source(), id, title],
                )
                .map_err(|e| e.to_string())?
                > 0;
        }
        conn.execute("UPDATE objects SET title = ?1 WHERE id = ?2", params![title, id])
            .map_err(|e| e.to_string())?;
    }
    if let Some(content) = &patch.content {
        // v0.37.1 round 9 (review finding 4): a voice memo's words written here follow the one
        // rule a push follows (`original_for_words`): its original is kept, current only while
        // these words are words it already has or one of the original's shown forms, stale
        // otherwise, so no re-derive puts the original's words back over them.
        let stale = patched_original_stale(conn, id, content)?;
        // v0.35 review: `content_source` remembers who wrote this body, so a later
        // checkpoint labels it by its writer, not by whoever left the Note.
        conn.execute(
            "UPDATE objects SET content = ?1, content_source = ?3 WHERE id = ?2",
            params![content, id, source.content_source()],
        )
        .map_err(|e| e.to_string())?;
        if let Some(stale) = stale {
            conn.execute("UPDATE objects SET transcript_original_stale = ?2 WHERE id = ?1", params![id, i64::from(stale)])
                .map_err(|e| e.to_string())?;
        }
    }
    if let Some(list_pinned) = patch.list_pinned {
        conn.execute("UPDATE objects SET list_pinned = ?1 WHERE id = ?2", params![i64::from(list_pinned), id])
            .map_err(|e| e.to_string())?;
    }
    if let Some(pinned) = patch.pinned {
        conn.execute("UPDATE objects SET pinned = ?1 WHERE id = ?2", params![i64::from(pinned), id])
            .map_err(|e| e.to_string())?;
    }
    if let Some(deleted) = patch.deleted {
        // v0.17: routed through the shared cores so this path — which is also the
        // HTTP `PATCH /objects/:id {deleted:true}` handler's body (D11) — inherits
        // the recursive Custom Canvas behaviour instead of orphaning children.
        if deleted {
            delete_object_core(conn, id)?;
        } else {
            crate::trash::restore_object_core(conn, id)?;
        }
    }
    conn.execute("UPDATE objects SET modified_at = ?1 WHERE id = ?2", params![now_ms(), id])
        .map_err(|e| e.to_string())?;
    // v0.35 (ADR-0055): a Note's content edit may leave a version (every 5 minutes).
    if patch.content.is_some() {
        crate::commands::versions::record_version_if_due(conn, id, source).map_err(|e| e.to_string())?;
        // Keep the retry marker in the same transaction as a desktop body write. This covers
        // failed editor reconciliation and saves made by keep_desktop_typing without an editor.
        if source == crate::commands::versions::VersionSource::Phone {
            crate::commands::relationships::queue_if_markdown(conn, id, now_ms()).map_err(|e| e.to_string())?;
        } else {
            crate::commands::relationships::queue_if_note(conn, id, now_ms()).map_err(|e| e.to_string())?;
        }
    } else if renamed {
        // v0.36 (ADR-0055 Amendment 8): a rename on its own may leave a version too.
        crate::commands::versions::record_version_if_due(conn, id, source).map_err(|e| e.to_string())?;
    }
    crate::jobs::enqueue_embed(conn, id).map_err(|e| e.to_string())?; // re-embed if changed (D9)
    crate::jobs::enqueue_enrichment(conn, id).map_err(|e| e.to_string())?; // v0.5
    fetch_one(conn, id)
}

/// v0.36 review (P2-1): the error a based desktop save gets when the phone changed the body
/// since the save's base. The note editors turn it into "Changed on your phone". Mirrored as
/// `NOTE_CHANGED_ELSEWHERE` in `apps/desktop/src/lib/api.ts`.
pub(crate) const NOTE_CHANGED_ELSEWHERE: &str = "note-changed-elsewhere";

/// v0.36 review (P2-1): what a desktop save says its text was based on — lowercase hex
/// SHA-256 of the stored body's UTF-8 bytes (`contentHash` in `lib/phoneEdits.ts`; an absent
/// body hashes as the empty string).
pub(crate) fn content_hash(content: &str) -> String {
    use sha2::{Digest, Sha256};
    Sha256::digest(content.as_bytes()).iter().map(|b| format!("{b:02x}")).collect()
}

/// v0.36 review (P2-1): `patch_object_core` for a desktop save that names its base. Refused
/// with [`NOTE_CHANGED_ELSEWHERE`] (nothing written) when the patch writes content, the
/// stored body is no longer the one the base names, and the new body differs from it. The
/// check and the write share one savepoint, so no other write can land between them (the
/// database lock is held across both anyway). `base: None` is the old behaviour (titles, pins,
/// drawings).
///
/// Fix round 16 (full pass A2): a full compare-and-swap, whoever wrote the stored body. Before,
/// only a phone-written body was protected, so a Canvas card's stale queued save could replace
/// the typing a Notes editor had just kept with `keep_desktop_typing` (which leaves a desktop
/// body), with no copy of it anywhere. Each editor's own saves still pass: every confirmed save
/// moves the editor's base to the body it stored. The deliberate overwrites
/// (`keep_desktop_typing`, restores) don't come through here; they checkpoint first.
pub(crate) fn patch_object_core_based(
    conn: &Connection,
    id: &str,
    patch: &ObjectPatch,
    base: Option<&str>,
) -> Result<TesseractObject, String> {
    // No base, or no content written: exactly the old path.
    if base.is_none() || patch.content.is_none() {
        return patch_object_core(conn, id, patch);
    }
    crate::db::in_savepoint(conn, || {
        if let (Some(base), Some(new)) = (base, patch.content.as_deref()) {
            let stored: Option<String> = conn
                .query_row("SELECT content FROM objects WHERE id = ?1", [id], |r| r.get(0))
                .map_err(|e| match e {
                    rusqlite::Error::QueryReturnedNoRows => "not found".to_string(),
                    e => e.to_string(),
                })?;
            let stored = stored.unwrap_or_default();
            if stored != new && content_hash(&stored) != base {
                return Err(NOTE_CHANGED_ELSEWHERE.to_string());
            }
        }
        patch_object_inner(conn, id, patch, crate::commands::versions::VersionSource::Desktop)
    })
}

#[tauri::command]
pub fn update_object(
    app: tauri::AppHandle,
    state: State<AppState>,
    id: String,
    patch: ObjectPatch,
    base: Option<String>,
) -> Result<TesseractObject, String> {
    let (object, reading_changed) = with_conn!(state, conn => { update_object_core(conn, &id, &patch, base.as_deref())? });
    // After the database lock is released.
    if reading_changed {
        crate::commands::drawings::emit_reading_changed(&app, &id);
    }
    Ok(object)
}

/// `update_object` without the event: the patched Object, and whether the patch changed a
/// drawing's reading state. v0.39 fix round 4: a drawing's scene save can change which
/// reading is current (an Undo back to a read scene, or away from it); an open editor hears
/// it like any other change to its reading (`drawing-reading-changed`).
pub(crate) fn update_object_core(
    conn: &Connection,
    id: &str,
    patch: &ObjectPatch,
    base: Option<&str>,
) -> Result<(TesseractObject, bool), String> {
    let before = if patch.content.is_some() { crate::commands::drawings::reading_snapshot(conn, id)? } else { None };
    let object = patch_object_core_based(conn, id, patch, base)?;
    let changed = before.is_some() && crate::commands::drawings::reading_snapshot(conn, id)? != before;
    Ok((object, changed))
}

/// v0.15 Part A2: batched tag lookup for the sync pull — one query for a whole
/// page of ids rather than N+1 per object (mirrors `commands::tags::tags_for_object`'s
/// join, `IN (...)`-batched). Every id gets an entry, empty vec if untagged, so a
/// caller can always fully reconcile (a tag removed on desktop must still clear on
/// the phone, not just an addition).
pub(crate) fn tags_for_objects(conn: &Connection, ids: &[String]) -> rusqlite::Result<HashMap<String, Vec<Tag>>> {
    let mut out: HashMap<String, Vec<Tag>> = ids.iter().map(|id| (id.clone(), Vec::new())).collect();
    if ids.is_empty() {
        return Ok(out);
    }
    let placeholders = vec!["?"; ids.len()].join(",");
    let sql = format!(
        "SELECT ot.object_id, t.id, t.name FROM object_tags ot \
         JOIN tags t ON t.id = ot.tag_id \
         WHERE ot.object_id IN ({placeholders}) ORDER BY t.name"
    );
    let mut stmt = conn.prepare(&sql)?;
    let bind: Vec<&dyn ToSql> = ids.iter().map(|i| i as &dyn ToSql).collect();
    let rows = stmt.query_map(bind.as_slice(), |r| {
        Ok((r.get::<_, String>(0)?, Tag { id: r.get(1)?, name: r.get(2)? }))
    })?;
    for row in rows {
        let (object_id, tag) = row?;
        out.entry(object_id).or_default().push(tag);
    }
    Ok(out)
}

/// v0.15 Part A2: batched `object_ext_task` lookup, keyed by object id. Only
/// called with `type = 'task'` ids — a missing entry means no ext row exists (the
/// ext tables have no writer yet; this stays `None` for every real object today).
pub(crate) fn ext_tasks_for_objects(conn: &Connection, ids: &[String]) -> rusqlite::Result<HashMap<String, TaskExt>> {
    let mut out = HashMap::new();
    if ids.is_empty() {
        return Ok(out);
    }
    let placeholders = vec!["?"; ids.len()].join(",");
    let sql =
        format!("SELECT object_id, status, due_date FROM object_ext_task WHERE object_id IN ({placeholders})");
    let mut stmt = conn.prepare(&sql)?;
    let bind: Vec<&dyn ToSql> = ids.iter().map(|i| i as &dyn ToSql).collect();
    let rows = stmt.query_map(bind.as_slice(), |r| {
        Ok((r.get::<_, String>(0)?, TaskExt { status: r.get(1)?, due_date: r.get(2)? }))
    })?;
    for row in rows {
        let (object_id, ext) = row?;
        out.insert(object_id, ext);
    }
    Ok(out)
}

/// v0.18.2: batched `object_ext_bookmark` lookup, keyed by object id. Called with
/// `bookmark`/`website` ids. A missing entry means no comment has been written.
///
/// v0.31.3: a row can now hold only the page's description (migration 0019); those
/// rows are skipped, so every reader (the canvas, the phone's pull) sees exactly what it
/// saw before: no entry means no comment.
pub(crate) fn ext_bookmarks_for_objects(
    conn: &Connection,
    ids: &[String],
) -> rusqlite::Result<HashMap<String, BookmarkExt>> {
    let mut out = HashMap::new();
    if ids.is_empty() {
        return Ok(out);
    }
    let placeholders = vec!["?"; ids.len()].join(",");
    let sql = format!(
        "SELECT object_id, comment FROM object_ext_bookmark \
         WHERE object_id IN ({placeholders}) AND comment IS NOT NULL"
    );
    let mut stmt = conn.prepare(&sql)?;
    let bind: Vec<&dyn ToSql> = ids.iter().map(|i| i as &dyn ToSql).collect();
    let rows =
        stmt.query_map(bind.as_slice(), |r| Ok((r.get::<_, String>(0)?, BookmarkExt::from_comment(r.get(1)?))))?;
    for row in rows {
        let (object_id, ext) = row?;
        out.insert(object_id, ext);
    }
    Ok(out)
}

/// v0.18.2: write (or clear, with `None`) a link's comment. `None`/empty stores NULL,
/// never `""`, so "has a comment" is one condition everywhere (`comment IS NOT NULL`).
///
/// v0.31.3: the row can also hold the page's description (migration 0019), so clearing
/// the comment deletes the row only when there is no description left in it. And the
/// comment is now part of the bookmark's embedding input, so a change re-embeds it.
pub(crate) fn set_bookmark_comment_core(
    conn: &Connection,
    object_id: &str,
    comment: Option<&str>,
) -> Result<(), String> {
    write_bookmark_comment(conn, object_id, comment)?;
    // Local changes must advance even when the phone clock is ahead.
    conn.execute("UPDATE objects SET modified_at = MAX(?1, modified_at + 1) WHERE id = ?2", params![now_ms(), object_id])
        .map_err(|e| e.to_string())?;
    Ok(())
}

fn write_bookmark_comment(conn: &Connection, object_id: &str, comment: Option<&str>) -> Result<(), String> {
    let trimmed = comment.map(str::trim).filter(|c| !c.is_empty());
    match trimmed {
        Some(c) => conn.execute(
            "INSERT INTO object_ext_bookmark (object_id, comment) VALUES (?1, ?2) \
             ON CONFLICT(object_id) DO UPDATE SET comment = excluded.comment",
            params![object_id, c],
        ),
        None => conn
            .execute("UPDATE object_ext_bookmark SET comment = NULL WHERE object_id = ?1", [object_id])
            .and_then(|_| {
                conn.execute(
                    "DELETE FROM object_ext_bookmark WHERE object_id = ?1 AND page_description IS NULL",
                    [object_id],
                )
            }),
    }
    .map_err(|e| e.to_string())?;
    crate::jobs::enqueue_embed(conn, object_id).map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn set_bookmark_comment(
    state: State<AppState>,
    object_id: String,
    comment: Option<String>,
) -> Result<(), String> {
    with_conn!(state, c => { set_bookmark_comment_core(c, &object_id, comment.as_deref()) })
}

/// v0.31.31: save a voice memo's transcript as the user edited it — v0.18's postponed
/// "own save path" (plan D4). Not `update_object`: that path is fine on its own, but
/// the note editor that feeds it re-derives the title from the first line, and a
/// memo's title must survive an edit. This writes `content` (one paragraph per
/// non-empty line of `text`) and nothing the user named.
///
/// - **`transcript_by` becomes `'user'`** (ADR-0049: user edits win over both devices).
///   From then on `write_desktop_transcript` writes nothing over it and the push's
///   `KEEP_TRANSCRIPT` keeps it against any phone push, whatever `modifiedAt` says.
/// - A content edit, so `modified_at` moves, as `MAX(now, modified_at + 1)` for the
///   same reason `write_desktop_transcript` gives: the phone's last-write-wins must see
///   the edit as newer than whatever the phone last pushed on its own clock.
/// - Same paragraphs as stored ⇒ no write at all: saving without a change must not claim
///   the machine's words as the user's.
/// - A pending `transcribe` (or `segment_memo`) job for the memo is dropped: its result
///   could only be thrown away now. A running one finishes and writes nothing.
/// - `content_text` (search) and the embedding follow at once through `enqueue_embed`,
///   and enrichment is asked as for any content edit (`patch_object_core`'s pair). A
///   draft memo's held title and tags are released by this too: the user's text is final.
/// - v0.31.31 (the user's 1b): `title_summary` runs again, so the AI title and summary
///   describe the corrected words; and the timings are cleared (ADR-0054).
pub(crate) fn set_memo_transcript_core(
    conn: &Connection,
    id: &str,
    text: &str,
    now: i64,
) -> Result<TesseractObject, String> {
    // v0.37.2 (review round 2, should-fix 1): the edit, the job changes it makes and the phone's
    // cleared reason commit together, or none of them does (and the same text can be saved again).
    crate::db::in_savepoint(conn, || set_memo_transcript_inner(conn, id, text, now))
}

fn set_memo_transcript_inner(conn: &Connection, id: &str, text: &str, now: i64) -> Result<TesseractObject, String> {
    let row: Option<(String, Option<String>, Option<i64>)> = conn
        .query_row(
            "SELECT type, content, deleted_at FROM objects WHERE id = ?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let Some((kind, stored, deleted_at)) = row else {
        return Err("this memo no longer exists".to_string());
    };
    if kind != "voice_memo" {
        return Err("only a voice memo's transcript can be edited here".to_string());
    }
    if deleted_at.is_some() {
        return Err("this memo is in the Trash".to_string());
    }
    let paragraphs: Vec<&str> = text.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
    if paragraphs.is_empty() {
        return Err("a transcript can't be empty".to_string());
    }
    let unchanged = stored.as_deref().map(crate::jobs::doc_paragraphs).unwrap_or_default() == paragraphs;
    if unchanged {
        // v0.37.2: repairs the phone's reason if an earlier save left it behind.
        crate::jobs::refresh_desktop_transcribe_error(conn, id).map_err(|e| e.to_string())?;
        return fetch_one(conn, id);
    }
    // v0.37.1 round 6 (B-1): an edit teaches nothing by itself. The memo screen asks first
    // (`memo_spelling_suggestions`, before this save) and `learn_spelling` stores a yes.
    // v0.31.31 (ADR-0054): an edit clears the timings — no line can be trusted to match
    // the audio after it.
    // v0.37 (review of 2026-12-09, S1): the edit is also a transcript version
    // (`phone_transcript_at`, which orders every transcript write the phone sends). A phone
    // transcript push older than this edit (a hand edit made offline earlier, a late re-run)
    // then never replaces it, even through the transcript-only update a push that loses
    // last-write-wins still gets; a phone hand edit made after it still lands.
    // S2: and the edit stops the Incomplete flag's clock: the words are the user's now.
    conn.execute(
        "UPDATE objects SET content = ?1, content_format = 'tiptap', transcript_by = 'user', \
           transcript_segments = NULL, modified_at = MAX(?2, modified_at + 1), \
           transcript_user_edit = ?4, transcript_view = NULL, \
           phone_transcript_at = MAX(COALESCE(phone_transcript_at, 0), ?2, modified_at + 1), \
           transcript_flagged_at = NULL \
         WHERE id = ?3",
        params![crate::jobs::wrap_paragraphs(&paragraphs), now, id, paragraphs.join("\n")],
    )
    .map_err(|e| e.to_string())?;
    conn.execute(
        "DELETE FROM sync_jobs WHERE object_id = ?1 AND job_type IN ('transcribe', 'segment_memo') \
         AND status = 'pending'",
        [id],
    )
    .map_err(|e| e.to_string())?;
    crate::jobs::enqueue_embed(conn, id).map_err(|e| e.to_string())?;
    crate::jobs::enqueue_enrichment(conn, id).map_err(|e| e.to_string())?;
    // v0.31.31 (1b, the user's decision): the AI title and summary are made again from
    // the edited words, even when the desktop already wrote them (`enqueue_enrichment`
    // alone wouldn't). `title` is never touched (`apply_title_summary` writes `ai_*`).
    crate::jobs::insert_job(conn, id, "title_summary").map_err(|e| e.to_string())?;
    // v0.37.2 (review S1): the memo is the user's now (`'user'`), so the phone is no longer told
    // that the desktop gave up on it.
    crate::jobs::refresh_desktop_transcribe_error(conn, id).map_err(|e| e.to_string())?;
    fetch_one(conn, id)
}

#[tauri::command]
pub fn set_memo_transcript(state: State<AppState>, id: String, text: String) -> Result<TesseractObject, String> {
    with_conn!(state, c => { set_memo_transcript_core(c, &id, &text, now_ms()) })
}

/// v0.37.1 round 6: one learned spelling, as the memo screen and Settings show it.
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LearnedSpelling {
    pub word: String,
    pub latin: String,
}

/// v0.37.1 round 6 (the user's decision of 2026-12-13, B-1 option c): the corrections the
/// user's edit of a memo makes that look like spelling fixes, asked about after the save ("Always
/// write <word> as '<spelling>'?"). Called before `set_memo_transcript`, while the memo still
/// shows its derived Latin. Stores nothing.
#[tauri::command]
pub fn memo_spelling_suggestions(state: State<AppState>, id: String, text: String) -> Result<Vec<LearnedSpelling>, String> {
    with_conn!(state, c => {
        let paragraphs: Vec<&str> = text.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
        Ok(crate::ai::romanize::memo_spelling_suggestions(c, &id, &paragraphs.join(" "))?
            .into_iter()
            .map(|(word, latin)| LearnedSpelling { word, latin })
            .collect())
    })
}

/// v0.37.1 round 6: the user said yes. Applies to memos transcribed from now on; the phone gets
/// it at its next sync.
#[tauri::command]
pub fn learn_spelling(state: State<AppState>, word: String, latin: String) -> Result<(), String> {
    with_conn!(state, c => { crate::ai::romanize::learn_spelling(c, &word, &latin, now_ms()).map(|_| ()) })
}

/// v0.37.1 round 6: delete a learned spelling (Settings); the delete syncs as a tombstone.
#[tauri::command]
pub fn forget_spelling(state: State<AppState>, word: String) -> Result<(), String> {
    with_conn!(state, c => { crate::ai::romanize::forget_spelling(c, &word, now_ms()).map(|_| ()) })
}

/// v0.37.1 round 6: the learned spellings, newest first (Settings).
#[tauri::command]
pub fn list_learned_spellings(state: State<AppState>) -> Result<Vec<LearnedSpelling>, String> {
    with_conn!(state, c => {
        Ok(crate::ai::romanize::list_learned_spellings(c)?
            .into_iter()
            .map(|o| LearnedSpelling { word: o.word, latin: o.latin })
            .collect())
    })
}

/// v0.37.1 round 4 (the user's decision of 2026-12-12): "Show the original Devanagari" / "Back
/// to my edit" on an edited Hindi memo. Nothing is replaced: the edit is kept
/// (`transcript_user_edit`; an edit from before round 4 is copied from the words it showed the
/// first time), and the view decides which the memo shows (`rederive_one`). A user choice, so it
/// moves `modified_at` and reaches the phone.
pub(crate) fn set_transcript_view_core(conn: &Connection, id: &str, view: &str, now: i64) -> Result<TesseractObject, String> {
    let view = match view {
        "original" => Some("original"),
        "edit" => None,
        other => return Err(format!("unknown view: {other}")),
    };
    let row: Option<(Option<String>, Option<String>, Option<String>)> = conn
        .query_row(
            "SELECT content, transcript_user_edit, transcript_original FROM objects \
             WHERE id = ?1 AND type = 'voice_memo' AND transcript_by = 'user' AND deleted_at IS NULL \
             AND transcript_original_stale = 0",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let Some((content, kept, original)) = row else {
        return Err("only an edited voice memo has an edit and an original to choose between".to_string());
    };
    if !original.as_deref().and_then(crate::ai::romanize::TranscriptOriginal::parse).is_some_and(|o| crate::ai::romanize::has_devanagari(&o.text)) {
        return Err("this memo has no original to show".to_string());
    }
    let kept = kept.unwrap_or_else(|| crate::jobs::doc_paragraphs(content.as_deref().unwrap_or("")).join("\n"));
    conn.execute(
        "UPDATE objects SET transcript_user_edit = ?1, transcript_view = ?2, modified_at = MAX(?3, modified_at + 1) \
         WHERE id = ?4",
        params![kept, view, now, id],
    )
    .map_err(|e| e.to_string())?;
    crate::ai::romanize::rederive_one(conn, id, crate::ai::romanize::current_script(conn))?;
    crate::jobs::enqueue_embed(conn, id).map_err(|e| e.to_string())?;
    fetch_one(conn, id)
}

#[tauri::command]
pub fn set_transcript_view(state: State<AppState>, id: String, view: String) -> Result<TesseractObject, String> {
    with_conn!(state, c => { set_transcript_view_core(c, &id, &view, now_ms()) })
}

/// v0.15 Part A2: batched `object_ext_contact` lookup, keyed by object id. Only
/// called with `type = 'contact'` ids.
pub(crate) fn ext_contacts_for_objects(
    conn: &Connection,
    ids: &[String],
) -> rusqlite::Result<HashMap<String, ContactExt>> {
    let mut out = HashMap::new();
    if ids.is_empty() {
        return Ok(out);
    }
    let placeholders = vec!["?"; ids.len()].join(",");
    let sql = format!(
        "SELECT object_id, email, phone, handle FROM object_ext_contact WHERE object_id IN ({placeholders})"
    );
    let mut stmt = conn.prepare(&sql)?;
    let bind: Vec<&dyn ToSql> = ids.iter().map(|i| i as &dyn ToSql).collect();
    let rows = stmt.query_map(bind.as_slice(), |r| {
        Ok((r.get::<_, String>(0)?, ContactExt { email: r.get(1)?, phone: r.get(2)?, handle: r.get(3)? }))
    })?;
    for row in rows {
        let (object_id, ext) = row?;
        out.insert(object_id, ext);
    }
    Ok(out)
}

/// v0.10 D7: rows changed since `since` (exclusive), **including soft-deleted**
/// (that's how a phone learns about Trash state — ADR-0014), oldest first, capped
/// at `limit`. Deliberately does NOT filter `deleted_at IS NULL` — every other list
/// query in this codebase does; this is the one exception, by design.
///
/// v0.15 Part A2: also attaches each row's tags + type-specific extension data
/// (batched, not N+1) — this is the mobile pull payload's only consumer of these
/// fields; `row_to_object` itself always leaves them `None` so every other caller
/// (desktop UI list/get/create/update, canvas/tag listing) is unaffected.
///
/// v0.20.2 (ADR-0028): filters on `SYNC_WATERMARK`, not `modified_at` — see that
/// constant for why the two clocks are separate. The cursor is also a composite
/// `(watermark, id)` pair now: `since_id` breaks a watermark tie so a page boundary
/// inside a group of equal watermarks resumes *within* the group instead of stepping
/// over the rest of it. `next_watermark` makes ties unreachable for filing writes,
/// but a bulk import can still stamp hundreds of rows with one `modified_at`, and
/// that data already exists in every Vault.
///
/// **An empty `since_id` keeps `since` strictly exclusive**, which is the durable
/// contract every stored cursor relies on (the phone persists `serverTime` and starts
/// each run with no tiebreaker). The tie clause is opt-in, reached only while paging
/// *within* one run — without that guard, a caught-up client re-pulls its whole
/// newest watermark group on every sync.
/// The pull's SQL, on its own so `v0_31_1_the_pull_uses_the_watermark_index` can ask
/// SQLite how it plans exactly this text.
fn list_since_sql() -> String {
    format!(
        "SELECT {COLS} FROM objects \
         WHERE {SYNC_WATERMARK} > ?1 OR (?2 <> '' AND {SYNC_WATERMARK} = ?1 AND id > ?2) \
         ORDER BY {SYNC_WATERMARK} ASC, id ASC LIMIT ?3"
    )
}

pub(crate) fn list_since_core(
    conn: &Connection,
    since: i64,
    since_id: &str,
    limit: i64,
) -> Result<Vec<TesseractObject>, String> {
    let sql = list_since_sql();
    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let mut rows: Vec<TesseractObject> = stmt
        .query_map(params![since, since_id, limit], row_to_object)
        .map_err(|e| e.to_string())?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| e.to_string())?;

    let ids: Vec<String> = rows.iter().map(|o| o.id.clone()).collect();
    let mut tags_by_id = tags_for_objects(conn, &ids).map_err(|e| e.to_string())?;
    let task_ids: Vec<String> = rows.iter().filter(|o| o.r#type == "task").map(|o| o.id.clone()).collect();
    let mut tasks_by_id = ext_tasks_for_objects(conn, &task_ids).map_err(|e| e.to_string())?;
    let contact_ids: Vec<String> = rows.iter().filter(|o| o.r#type == "contact").map(|o| o.id.clone()).collect();
    let mut contacts_by_id = ext_contacts_for_objects(conn, &contact_ids).map_err(|e| e.to_string())?;
    // v0.18.2: the phone renders a link's comment beside it, so it has to ride the pull.
    let bookmark_ids: Vec<String> = rows
        .iter()
        .filter(|o| o.r#type == "bookmark" || o.r#type == "website")
        .map(|o| o.id.clone())
        .collect();
    let mut bookmarks_by_id = ext_bookmarks_for_objects(conn, &bookmark_ids).map_err(|e| e.to_string())?;

    // v0.37 (review of 2026-12-09, N-a): the version of each user-edited memo transcript.
    let memo_ids: Vec<String> = rows.iter().filter(|o| o.r#type == "voice_memo").map(|o| o.id.clone()).collect();
    let mut versions_by_id = transcript_versions_for_objects(conn, &memo_ids).map_err(|e| e.to_string())?;
    // v0.37.1: and each memo's original, from which the phone re-derives its copy.
    let mut originals_by_id = transcript_originals_for_objects(conn, &memo_ids).map_err(|e| e.to_string())?;
    let stale_ids = stale_original_ids(conn, &memo_ids).map_err(|e| e.to_string())?;

    for o in &mut rows {
        o.transcript_version = versions_by_id.remove(&o.id);
        // Fix round 1 (B1): every voice memo says, null included, so the phone can tell "no
        // original" from an older desktop that says nothing.
        if o.r#type == "voice_memo" {
            o.transcript_original = Some(originals_by_id.remove(&o.id));
            o.transcript_original_stale = stale_ids.contains(&o.id).then_some(true);
            let (edit, view) = user_edit_and_view(conn, &o.id)?;
            o.transcript_user_edit = Some(edit);
            o.transcript_view = Some(view);
        }
        o.tags = Some(tags_by_id.remove(&o.id).unwrap_or_default());
        o.ext_task = tasks_by_id.remove(&o.id);
        o.ext_bookmark = bookmarks_by_id.remove(&o.id);
        o.ext_contact = contacts_by_id.remove(&o.id);
    }

    Ok(rows)
}

/// v0.37 (review of 2026-12-09, N-a): `objects.phone_transcript_at` for the voice memos among
/// `ids` whose transcript is the user's — the version of the words the phone stores and sends
/// back (`transcriptVersion`). Batched like `tags_for_objects`.
pub(crate) fn transcript_versions_for_objects(
    conn: &Connection,
    ids: &[String],
) -> rusqlite::Result<HashMap<String, i64>> {
    let mut out = HashMap::new();
    if ids.is_empty() {
        return Ok(out);
    }
    let placeholders = vec!["?"; ids.len()].join(",");
    let sql = format!(
        "SELECT id, phone_transcript_at FROM objects WHERE id IN ({placeholders}) \
         AND type = 'voice_memo' AND transcript_by = 'user' AND phone_transcript_at IS NOT NULL"
    );
    let mut stmt = conn.prepare(&sql)?;
    let bind: Vec<&dyn ToSql> = ids.iter().map(|i| i as &dyn ToSql).collect();
    let rows = stmt.query_map(bind.as_slice(), |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))?;
    for row in rows {
        let (id, v) = row?;
        out.insert(id, v);
    }
    Ok(out)
}

/// v0.37.1 round 4: a memo's kept edit and view (`None` = the edit).
pub(crate) fn user_edit_and_view(conn: &Connection, id: &str) -> Result<(Option<String>, Option<String>), String> {
    conn.query_row("SELECT transcript_user_edit, transcript_view FROM objects WHERE id = ?1", [id], |r| {
        Ok((r.get(0)?, r.get(1)?))
    })
    .optional()
    .map_err(|e| e.to_string())
    .map(|r| r.unwrap_or((None, None)))
}

/// v0.37.1 round 8: the voice memos among `ids` whose original is stale (served as `null` with
/// `transcriptOriginalStale: true`). v0.40: only a Devanagari one. The mark explains why the Hindi script setting no
/// longer changes the memo, which an English original (kept for its clean version) never did.
pub(crate) fn stale_original_ids(conn: &Connection, ids: &[String]) -> rusqlite::Result<std::collections::HashSet<String>> {
    if ids.is_empty() {
        return Ok(std::collections::HashSet::new());
    }
    let placeholders = vec!["?"; ids.len()].join(",");
    let sql = format!(
        "SELECT id FROM objects WHERE id IN ({placeholders}) AND type = 'voice_memo' \
         AND transcript_original IS NOT NULL AND transcript_original_stale = 1 \
         AND NOT (json_valid(transcript_original) AND json_extract(transcript_original, '$.clean') IS NOT NULL \
                  AND json_extract(transcript_original, '$.text') NOT GLOB '*[\u{0900}-\u{097F}]*')"
    );
    let mut stmt = conn.prepare(&sql)?;
    let bind: Vec<&dyn ToSql> = ids.iter().map(|i| i as &dyn ToSql).collect();
    let rows = stmt.query_map(bind.as_slice(), |r| r.get::<_, String>(0))?;
    rows.collect()
}

/// v0.37.1 (ADR-0060, 2026-12-10): `objects.transcript_original` for the voice memos among
/// `ids` that have one (well-formed, with Devanagari). Batched like `tags_for_objects`.
pub(crate) fn transcript_originals_for_objects(
    conn: &Connection,
    ids: &[String],
) -> rusqlite::Result<HashMap<String, crate::ai::romanize::TranscriptOriginal>> {
    let mut out = HashMap::new();
    if ids.is_empty() {
        return Ok(out);
    }
    let placeholders = vec!["?"; ids.len()].join(",");
    let sql = format!(
        "SELECT id, transcript_original FROM objects WHERE id IN ({placeholders}) \
         AND type = 'voice_memo' AND transcript_original IS NOT NULL AND transcript_original_stale = 0"
    );
    let mut stmt = conn.prepare(&sql)?;
    let bind: Vec<&dyn ToSql> = ids.iter().map(|i| i as &dyn ToSql).collect();
    let rows = stmt.query_map(bind.as_slice(), |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
    for row in rows {
        let (id, raw) = row?;
        if let Some(o) = crate::ai::romanize::TranscriptOriginal::parse(&raw) {
            out.insert(id, o);
        }
    }
    Ok(out)
}

/// v0.37.1 round 9: what a push leaves of a voice memo's original.
pub(crate) struct IncomingOriginal {
    /// The original stored with the pushed transcript (`None`: the memo has none).
    pub column: Option<String>,
    /// Whether it no longer matches the memo's words.
    pub stale: bool,
    /// The original the push itself carried (well-formed, with Devanagari, not marked stale by
    /// the phone), as stored; `None` when it carried none. Round 9 (review finding 2): only this
    /// is compared by the Incomplete mark's "already accepted" test, never a retained original.
    pub supplied: Option<String>,
}

/// v0.37.1 round 8 (the principle after four data-losing comparisons): the original a push
/// leaves, and whether it is stale. **A push never deletes an original.** Only an original the
/// phone explicitly carries replaces it (and clears the stale mark); one carried without pinned
/// spellings that is the same text keeps the stored pins (review finding 2: a round-6 phone drops
/// them). `null` or nothing (an older phone, one that never had it, one whose copy is stale) keeps
/// the stored original, current or stale by [`original_for_words`]; the phone's own stale mark
/// marks it stale. Any other type keeps the row's original columns as they are (round 9: a type
/// change is no reason to delete it; `upsert_object_inner` leaves them alone).
pub(crate) fn incoming_original(conn: &Connection, input: &IncomingObject) -> Result<IncomingOriginal, String> {
    use crate::ai::romanize::TranscriptOriginal;
    let none = IncomingOriginal { column: None, stale: false, supplied: None };
    if input.r#type != "voice_memo" {
        return Ok(none);
    }
    type Row = (Option<String>, i64, Option<String>, Option<String>, Option<String>, Option<String>, Option<String>);
    let row: Option<Row> = conn
        .query_row(
            "SELECT transcript_original, transcript_original_stale, content, transcript_user_edit, transcript_segments, type, \
             transcript_by FROM objects WHERE id = ?1",
            [&input.id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let (stored_raw, stored_stale, stored_content, stored_edit, stored_segments, stored_type, stored_by) =
        row.unwrap_or((None, 0, None, None, None, None, None));
    let stored = stored_raw.as_deref().and_then(TranscriptOriginal::parse);
    let pushed_stale = input.transcript_original_stale == Some(true);
    if let (Some(Some(o)), false) = (&input.transcript_original, pushed_stale) {
        let same = stored.as_ref().filter(|s| s.text == o.text);
        let spellings = o.spellings.clone().or_else(|| same.and_then(|s| s.spellings.clone()));
        // v0.40: the stored clean version is the newer one: the phone knows it at most as it last pulled it (perhaps
        // before the model was done, or before "Transcribe again" at Fast took it away), and an older phone pushes
        // the original without it. Two cases are the phone's to say (review R4, S2), each for its own
        // transcript: this desktop has none (an older version of it dropped the phone's), and an incomplete
        // transcript, which the model never went over, sent again at another level (at Fast without one).
        let phones = same.is_some_and(|s| match stored_by.as_deref() {
            None => s.clean.is_none(),
            Some("mobile_partial") => true,
            _ => false,
        });
        let clean = same.filter(|_| !phones).map_or_else(|| o.clean.clone(), |s| s.clean.clone());
        // Round 11 (review of round 10, finding 4): the same recognizer text pushed without lines
        // (the phone pulled it before this desktop timed it) keeps the lines stored for it.
        // Round 12 (review of round 11, finding 7): pushed with an empty list of lines too. The
        // same recognizer text has the same timings; an empty list is a phone that has none.
        let segments = o
            .segments
            .clone()
            .filter(|s| !s.is_empty())
            .or_else(|| same.and_then(|s| s.segments.clone()))
            .or_else(|| o.segments.clone());
        // v0.40: `parse` decides what is an original, as it will when the column is read back.
        let column = TranscriptOriginal { text: o.text.clone(), segments: segments.filter(|s| !s.is_empty()), spellings, clean }.column()?;
        if TranscriptOriginal::parse(&column).is_some() {
            return Ok(IncomingOriginal { column: Some(column.clone()), stale: false, supplied: Some(column) });
        }
        // An "original" with no Devanagari and no clean version is no original: read like `null` below.
    }
    let Some(stored) = stored else { return Ok(none) };
    if pushed_stale {
        return Ok(IncomingOriginal { column: Some(stored.column()?), stale: true, supplied: None });
    }
    let words = input.content.as_deref().map(crate::jobs::flatten_tiptap).unwrap_or_default();
    let stored_words = StoredWords {
        // Round 10 (review of round 9, finding 2): the body of a row that isn't a voice memo (a
        // note it became) is no transcript. A memo returning with the note's words brings new
        // words, not an echo, so the unrelated original it kept is marked stale, never derived
        // over them.
        content: stored_content.as_deref().filter(|_| stored_type.as_deref().is_none_or(|t| t == "voice_memo")),
        // Round 11 (review of round 10, finding 6): nor the memo's kept hand edit: across a type
        // change, words matching it are the note's body coming back, not that edit.
        edit: stored_edit.as_deref().filter(|_| stored_type.as_deref().is_none_or(|t| t == "voice_memo")),
        segments: stored_segments.as_deref(),
        stale: stored_stale != 0,
    };
    let pushed_segments = input.transcript_segments.as_ref().map(|s| s.as_deref().unwrap_or(&[]));
    let (column, stale) = original_for_words(conn, &stored, &stored_words, &words, pushed_segments)?;
    Ok(IncomingOriginal { column: Some(column), stale, supplied: None })
}

/// v0.37.1 round 9: the stale mark a voice memo's original takes when `content` (Tiptap JSON)
/// is written as its words by a `PATCH`; `None` for a row with no original (or not a memo).
pub(crate) fn patched_original_stale(conn: &Connection, id: &str, content: &str) -> Result<Option<bool>, String> {
    type Row = (String, Option<String>, i64, Option<String>, Option<String>, Option<String>);
    let row: Option<Row> = conn
        .query_row(
            "SELECT type, transcript_original, transcript_original_stale, content, transcript_user_edit, transcript_segments \
             FROM objects WHERE id = ?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let Some((kind, raw, stale, stored_content, edit, segments)) = row else { return Ok(None) };
    let Some(original) = raw.as_deref().and_then(crate::ai::romanize::TranscriptOriginal::parse) else { return Ok(None) };
    if kind != "voice_memo" {
        return Ok(None);
    }
    let row = StoredWords { content: stored_content.as_deref(), edit: edit.as_deref(), segments: segments.as_deref(), stale: stale != 0 };
    let (_, stale) = original_for_words(conn, &original, &row, &crate::jobs::flatten_tiptap(content), None)?;
    Ok(Some(stale))
}

/// What a voice memo row holds beside its original, for [`original_for_words`].
pub(crate) struct StoredWords<'a> {
    /// The stored body (Tiptap JSON).
    pub content: Option<&'a str>,
    /// The kept hand edit.
    pub edit: Option<&'a str>,
    /// The stored shown lines (JSON).
    pub segments: Option<&'a str>,
    /// The stored stale mark.
    pub stale: bool,
}

/// v0.37.1 round 9: the one rule every write of a voice memo's words from a peer follows (the
/// push upsert, the transcript-only fallback, a peer `PATCH`): the stored original is kept, and
/// stays current only when the new words (plain text) are words this desktop already has — its
/// transcript or kept edit — or one of the original's shown forms. Lines: different times on
/// lines this desktop already had are a different transcript (round 8, finding 3: stale); lines
/// added to words that had none are a timing pass (round 9, finding 5: still current, and an
/// untimed original takes them, `time_original_by_lines`). Anything else marks it stale; a stale
/// mark stays until an original replaces it. Returns the column and the mark.
pub(crate) fn original_for_words(
    conn: &Connection,
    stored: &crate::ai::romanize::TranscriptOriginal,
    row: &StoredWords<'_>,
    words: &str,
    lines: Option<&[crate::models::TranscriptSegment]>,
) -> Result<(String, bool), String> {
    let squash = |s: &str| s.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase();
    let echo = squash(words);
    let same_words = !echo.is_empty()
        && (row.content.map(crate::jobs::flatten_tiptap).is_some_and(|c| squash(&c) == echo)
            || row.edit.is_some_and(|e| squash(e) == echo));
    let overrides = crate::ai::romanize::load_overrides(conn);
    let matches = same_words || stored.represents(words, &overrides);
    let had: Vec<crate::models::TranscriptSegment> =
        row.segments.and_then(|s| serde_json::from_str(s).ok()).unwrap_or_default();
    let (column, timings_changed) = match lines {
        Some(new) if had.is_empty() && !new.is_empty() => {
            let timed = if matches && !row.stale { crate::ai::romanize::time_original_by_lines(stored, new, &overrides) } else { None };
            (timed.as_ref().unwrap_or(stored).column()?, false)
        }
        Some(new) => (stored.column()?, !had.is_empty() && !crate::ai::romanize::same_timings(new, &had)),
        None => (stored.column()?, false),
    };
    Ok((column, row.stale || !matches || timings_changed))
}

/// v0.37.1 round 10 (review of round 10, finding 3): whether a voice memo push is a hand edit
/// (`'user'`) with no `transcriptVersion` whose words differ from hand-edited words stored here.
///
/// Only one kind of phone sends that now (ADR-0059 refuses every phone without the protocol): a
/// phone whose edit was made before its migration 17 (the words' version column) and still waits
/// to be pushed. Migration 17 leaves such a row's version empty, because its `modified_at` may be
/// a later rename's. The push then won last-write-wins by that rename's clock and replaced a
/// newer edit made here. Neither side can tell which edit is newer, so neither is lost: the
/// stored words stay (`KEEP_TRANSCRIPT`'s `?27`), and the phone's are kept as a Note
/// (`preserve_unapplied_phone_edit`). The same words, whatever their spacing, are no conflict.
pub(crate) fn legacy_edit_conflict(conn: &Connection, input: &IncomingObject, user_version: Option<i64>) -> Result<bool, String> {
    if input.r#type != "voice_memo" || input.transcript_by.as_deref() != Some("user") || user_version.is_some() {
        return Ok(false);
    }
    let stored: Option<(String, Option<String>, Option<String>, Option<String>)> = conn
        .query_row("SELECT type, transcript_by, content, transcript_user_edit FROM objects WHERE id = ?1", [&input.id], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
        })
        .optional()
        .map_err(|e| e.to_string())?;
    let Some((kind, Some(by), Some(content), kept_edit)) = stored else { return Ok(false) };
    if kind != "voice_memo" || by != "user" {
        return Ok(false);
    }
    let squash = |s: &str| s.split_whitespace().collect::<Vec<_>>().join(" ");
    let pushed = input.content.as_deref().map(crate::jobs::flatten_tiptap).unwrap_or_default();
    // Round 11: the stored kept edit is these words too. A memo showing its original displays
    // other words than the edit it keeps, and the same edit coming back is no conflicting one.
    if kept_edit.as_deref().is_some_and(|e| squash(e) == squash(&pushed)) {
        return Ok(false);
    }
    Ok(squash(&crate::jobs::flatten_tiptap(&content)) != squash(&pushed))
}

/// v0.37.1 round 12 (review of round 11, finding 4): an unversioned hand edit (an older phone, or
/// an upgraded phone's edit from before its migration 17) whose words are the hand edit already
/// stored here: the same words, whatever their spacing, shown or kept. It carries no version of
/// its own, only the row's clock, which a later rename or pin moved; taken as the words' version
/// it advanced `phone_transcript_at` past a genuine edit made on another phone meanwhile, and that
/// edit was then refused as older. Such a push leaves the words' version where it is.
pub(crate) fn repeats_stored_edit(conn: &Connection, input: &IncomingObject, user_version: Option<i64>) -> Result<bool, String> {
    if input.r#type != "voice_memo" || input.transcript_by.as_deref() != Some("user") || user_version.is_some() {
        return Ok(false);
    }
    let stored: Option<(String, Option<String>, Option<String>, Option<String>)> = conn
        .query_row("SELECT type, transcript_by, content, transcript_user_edit FROM objects WHERE id = ?1", [&input.id], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
        })
        .optional()
        .map_err(|e| e.to_string())?;
    let Some((kind, Some(by), content, kept_edit)) = stored else { return Ok(false) };
    if kind != "voice_memo" || by != "user" {
        return Ok(false);
    }
    let squash = |s: &str| s.split_whitespace().collect::<Vec<_>>().join(" ");
    let pushed = squash(&input.content.as_deref().map(crate::jobs::flatten_tiptap).unwrap_or_default());
    Ok(kept_edit.as_deref().is_some_and(|e| squash(e) == pushed)
        || content.as_deref().is_some_and(|c| squash(&crate::jobs::flatten_tiptap(c)) == pushed))
}

/// The title of the Note an unapplied phone edit is kept in.
pub(crate) fn unapplied_edit_title(memo_title: Option<&str>) -> String {
    let memo = memo_title.map(str::trim).filter(|t| !t.is_empty()).unwrap_or("Voice memo");
    format!("Phone edit not applied: {memo}")
}

/// Round 10 (finding 3): the phone's words of a conflicting unversioned edit
/// (`legacy_edit_conflict`), as a new Note that syncs to every device: a sentence saying what
/// happened, then the words. Once per memo and words: a retried push finds the Note already
/// there (even if the user has since deleted it) and adds nothing.
///
/// Round 11 (review of round 10, finding 5): "already there" is a receipt
/// (`unapplied_edit_receipts`, migration 0033) keyed by the memo and the refused words, written in
/// the same savepoint as the Note (`upsert_object_core`). Round 10 looked for a Note with the same
/// title and body, so a Note the user had renamed, edited or deleted was made again on a retry,
/// and two memos with the same title and words shared one Note.
fn preserve_unapplied_phone_edit(conn: &Connection, input: &IncomingObject) -> Result<(), String> {
    let words = input.content.as_deref().map(crate::jobs::flatten_tiptap).unwrap_or_default();
    let stored: Option<(Option<String>, Option<String>)> = conn
        .query_row("SELECT title, content FROM objects WHERE id = ?1", [&input.id], |r| Ok((r.get(0)?, r.get(1)?)))
        .optional()
        .map_err(|e| e.to_string())?;
    let (memo_title, stored_content) = stored.unwrap_or((None, None));
    let squash = |s: &str| s.split_whitespace().collect::<Vec<_>>().join(" ");
    // Applied after all (nothing kept the stored words): nothing to preserve.
    if stored_content.as_deref().map(crate::jobs::flatten_tiptap).is_some_and(|c| squash(&c) == squash(&words)) {
        return Ok(());
    }
    let receipt_words = squash(&words);
    let receipted: bool = conn
        .query_row(
            "SELECT 1 FROM unapplied_edit_receipts WHERE memo_id = ?1 AND edit_words = ?2",
            params![input.id, receipt_words],
            |_| Ok(()),
        )
        .optional()
        .map_err(|e| e.to_string())?
        .is_some();
    if receipted {
        return Ok(());
    }
    let title = unapplied_edit_title(memo_title.as_deref());
    let note_line = format!(
        "This edit of the voice memo \u{201c}{}\u{201d} was made on your phone before it was updated. \
         The desktop has another edit of the memo's words, and there is no way to tell which is newer, \
         so the memo keeps the desktop's words. Your phone's words are below.",
        memo_title.as_deref().map(str::trim).filter(|t| !t.is_empty()).unwrap_or("Voice memo")
    );
    let mut paragraphs: Vec<&str> = vec![note_line.as_str()];
    paragraphs.extend(words.lines().map(str::trim).filter(|l| !l.is_empty()));
    let content = crate::jobs::wrap_paragraphs(&paragraphs);
    let note_id = insert_object_inner(
        conn,
        &NewObject {
            r#type: "note".to_string(),
            title: Some(title),
            content: Some(content),
            source: "capture_stream".to_string(),
            canvas_id: None,
            canvas_x: None,
            canvas_y: None,
            content_format: Some("tiptap".to_string()),
        },
    )
    .map_err(|e| e.to_string())?;
    conn.execute(
        "INSERT INTO unapplied_edit_receipts (memo_id, edit_words, note_id, created_at) VALUES (?1, ?2, ?3, ?4)",
        params![input.id, receipt_words, note_id, now_ms()],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// v0.37.1 round 4: the kept edit and the view a push stores (before `KEEP_TRANSCRIPT`).
///
/// - The edit: a string is stored as said. `null` or absent (an older phone, or one that never
///   had the edit: round 2's NEW-1 rule) keep the stored edit while the pushed words are still
///   that edit or the original (either script) — a rename, a pin, an echo, the original shown —
///   and clear it for new words.
/// - The view: a v0.37.1 phone's value (`null` = the edit, `"original"`) is stored as said, under
///   the row's last-write-wins. Absent (an older phone) keeps the stored view on the same words.
pub(crate) fn incoming_user_edit_and_view(
    conn: &Connection,
    input: &IncomingObject,
) -> Result<(Option<String>, Option<String>), String> {
    use crate::ai::romanize::TranscriptOriginal;
    if input.r#type != "voice_memo" {
        return Ok((None, None));
    }
    let stored: Option<(Option<String>, Option<String>, Option<String>)> = conn
        .query_row(
            "SELECT transcript_user_edit, transcript_view, transcript_original FROM objects WHERE id = ?1",
            [&input.id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let (stored_edit, stored_view, stored_original) = stored.unwrap_or((None, None, None));
    let words = input.content.as_deref().map(crate::jobs::flatten_tiptap).unwrap_or_default();
    let squash = |s: &str| s.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase();
    let same_words = stored_edit.as_deref().is_some_and(|e| squash(e) == squash(&words))
        || stored_original
            .as_deref()
            .and_then(TranscriptOriginal::parse)
            .is_some_and(|o| o.represents(&words, &crate::ai::romanize::load_overrides(conn)));
    let edit = match &input.transcript_user_edit {
        Some(Some(e)) if !e.trim().is_empty() => Some(e.clone()),
        _ => stored_edit.filter(|_| same_words),
    };
    let view = match &input.transcript_view {
        Some(v) => v.clone().filter(|v| v == "original"),
        None => stored_view.filter(|_| same_words),
    };
    Ok((edit, view))
}

/// v0.10 D8: `POST /objects` — idempotent upsert by client-generated UUIDv7 id. A
/// retried identical push (same `modifiedAt`) is a no-op, not a duplicate; a
/// genuinely newer push from the same id overwrites (`>=` so the identical-retry
/// case still "wins" against itself).
pub(crate) fn upsert_object_core(
    conn: &Connection,
    input: &IncomingObject,
) -> Result<TesseractObject, String> {
    // v0.35 review (ADR-0055): the push and the Note version it records commit together.
    // A version insert that failed after the content had committed made the phone's retry
    // see unchanged content and skip recording for good.
    crate::db::in_savepoint(conn, || {
        let object = upsert_object_inner(conn, input)?;
        // v0.45.1 (ADR-0066): it was purged here and a phone still had something of it that never
        // arrived. It lives again, so no phone may be told to erase it.
        conn.execute("DELETE FROM object_tombstones WHERE object_id = ?1", [&input.id]).map_err(|e| e.to_string())?;
        crate::memo_cleanup::serve_again_if_newer(conn, input)?;
        Ok(object)
    })
}


fn upsert_object_inner(conn: &Connection, input: &IncomingObject) -> Result<TesseractObject, String> {
    // v0.17: the phone's push is the path that most needs this — `IncomingObject`
    // types `type` as a bare String, and until 0007 removed it, `objects.type`'s
    // CHECK was the only thing standing between arbitrary JSON and the table.
    validate_object_type(&input.r#type).map_err(|e| e.to_string())?;
    let content_format = input.content_format.as_deref().unwrap_or("tiptap");

    // v0.17 §7.2: "the phone must never inject into a Custom Canvas". A push whose
    // `canvasId` names anything other than the Inbox is COERCED to `None`, not
    // rejected: a 4xx here would wedge the phone's sync loop forever (it retries the
    // same page before advancing its cursor), which is the exact failure class
    // migration 0007 dropped the `objects.type` CHECK to avoid. `None` is the safe
    // value — the upsert COALESCEs it, so a Custom Canvas child that round-trips
    // through the phone keeps the canvas the desktop gave it, while a genuinely new
    // push falls through to `ensure_inbox`'s grid below. An unknown canvas id is
    // coerced the same way, which also removes an FK-failure path.
    let canvas_id: Option<String> = match &input.canvas_id {
        Some(cid) => {
            let is_inbox: bool = conn
                .query_row(
                    "SELECT COUNT(*) FROM canvases WHERE id = ?1 AND kind = 'inbox'",
                    [cid],
                    |r| r.get::<_, i64>(0),
                )
                .map_err(|e| e.to_string())?
                > 0;
            if is_inbox {
                Some(cid.clone())
            } else {
                None
            }
        }
        None => None,
    };
    // v0.31.10 (ADR-0049): a desktop (or user) transcript is never replaced by a phone
    // draft, **whatever `modified_at` says**: the phone's title step can finish, and push
    // again with a newer clock, after the desktop wrote. So the guard is a CASE on the
    // stored owner, not part of the LWW `WHERE`. An absent `transcriptBy` counts as a
    // draft here (an older build, or a push that just didn't carry it); only a `'user'`
    // push may replace a `'desktop'` transcript, and nothing replaces a `'user'` one.
    // v0.31.11 (ADR-0050): `'desktop_pending'` counts as a draft too. That push carries
    // no transcript at all, so letting it through would blank the desktop's and put the
    // memo back to "waiting" after the desktop had already transcribed it.
    // v0.37 (ADR-0058, 2026-12-08): and `'mobile_partial'` (an incomplete Phone-mode
    // transcript) never replaces the desktop's either.
    const KEEP_TRANSCRIPT: &str = "((objects.type = 'voice_memo' AND excluded.type = 'voice_memo' AND ( \
            (objects.transcript_by = 'desktop' \
              AND COALESCE(excluded.transcript_by, 'mobile_draft') IN ('mobile_draft', 'desktop_pending', 'mobile_partial')) \
            OR (objects.transcript_by = 'user' AND COALESCE(excluded.transcript_by, '') <> 'user') \
            OR (objects.transcript_by = 'user' AND excluded.transcript_by IS 'user' \
                AND ?20 IS NOT NULL AND ?20 <= COALESCE(objects.phone_transcript_at, 0)))) \
         OR ?27)";
    // v0.37.1 round 12 (review of round 11, finding 5): transcript ownership is a voice memo's. A
    // row that is a Note here keeps the `transcript_by` of the memo it once was, and a memo coming
    // back from it with new words and no owner kept the Note's body and skipped the stale mark on
    // its original. A Note pushed over a memo is a Note's body too, never a transcript to keep. So
    // the stored transcript is kept only from memo to memo.
    // v0.37 (review of 2026-12-09, N-a): the last clause. A `'user'` push whose words are not
    // newer than the stored `'user'` words (`?20`, the push's `transcriptVersion`, against
    // `phone_transcript_at`, the version of the stored words) keeps them, even when the push
    // wins last-write-wins because of a later rename or pin: the newest edit of the words wins,
    // whichever device made it. A push without a version (an older phone) keeps the old rule.
    // v0.37: the same guard for the transcript-only update below, against the pushed
    // owner `?3` instead of `excluded`.
    // Round 10 (review of round 10, finding 3): `?27` / `?11`, an unversioned edit's conflict
    // (`legacy_edit_conflict`), keeps the stored words on both paths.
    // Round 11 (review of round 10, finding 3): and everything that belongs to them. Wherever the
    // stored hand edit is kept (or a refused unversioned edit), `phone_transcript_at` — the version
    // of the stored words — does not move, so a refused push never makes a genuine edit made
    // meanwhile look older; a refused unversioned edit leaves the view as it was too.
    const KEEP_TRANSCRIPT_PARAM: &str = "((transcript_by = 'desktop' \
           AND COALESCE(?3, 'mobile_draft') IN ('mobile_draft', 'desktop_pending', 'mobile_partial')) \
         OR (transcript_by = 'user' AND COALESCE(?3, '') <> 'user') \
         OR ?11)";
    // v0.37 (review of 2026-12-09, N2): the Incomplete mark arriving again on the very words
    // this desktop already accepted (auto-accept serves the memo unmarked) is a phone that has
    // not pulled the acceptance yet, pushing a rename or a pin with its local mark. It is not a
    // new cut-short transcript, so it does not flag the memo again; the phone's next pull
    // clears its own mark. New cut-short words (a re-run that stopped early again) are flagged.
    // v0.37.1 fix round 1 (B3): "the very words" are the recognizer's, not the displayed ones.
    // Two different originals can display alike (पिता and पीता are both "pita"), and one
    // original displays differently in each script, so when both sides have an original their
    // texts are compared; the displayed content only when either has none (an older peer).
    // Round 10 (review of round 9, finding 4): a stored original counts only while current. A
    // stale one belongs to earlier words, so matching it says nothing about the words the
    // desktop accepted; the displayed content decides then.
    const PARTIAL_ALREADY_ACCEPTED: &str = "(excluded.transcript_by IS 'mobile_partial' \
           AND objects.transcript_by IS NULL \
           AND CASE WHEN objects.transcript_original IS NOT NULL AND objects.transcript_original_stale = 0 \
                         AND ?26 IS NOT NULL \
                    THEN json_extract(objects.transcript_original, '$.text') IS json_extract(?26, '$.text') \
                    ELSE objects.content IS excluded.content END)";
    const PARTIAL_ALREADY_ACCEPTED_PARAM: &str = "(?3 IS 'mobile_partial' AND transcript_by IS NULL \
           AND CASE WHEN transcript_original IS NOT NULL AND transcript_original_stale = 0 AND ?10 IS NOT NULL \
                    THEN json_extract(transcript_original, '$.text') IS json_extract(?10, '$.text') \
                    ELSE content IS ?2 END)";
    // v0.31.31 (ADR-0054): the segments go with the content they time. Kept wherever the
    // content is kept; cleared by a `'user'` push (an edit has no timings); set from the
    // push when it carried the field (`null` clears); otherwise left as they were (an
    // older phone never sends them).
    // v0.37 (review of 2026-12-09, N-a): the version of a pushed `'user'` transcript's words;
    // `None` for any other push (its version is `modifiedAt`, as before) or an older phone.
    let user_version: Option<i64> =
        if input.transcript_by.as_deref() == Some("user") { input.transcript_version } else { None };
    let segments_sent = input.transcript_segments.is_some();
    let segments_json = match &input.transcript_segments {
        Some(Some(segs)) => crate::jobs::segments_json(segs)?,
        _ => None,
    };
    // v0.37 (ADR-0060): the memo's speech languages, in a safe shape; `None` when the push
    // carried none (an older phone, any other type), which the COALESCE below keeps as is.
    let speech_languages = input
        .speech_languages
        .as_deref()
        .and_then(crate::ai::transcribe::speech_languages_column);
    // v0.37.1 (ADR-0060, 2026-12-10): the recognizer's own text, stored wherever the pushed
    // transcript is (`incoming_original_column`): what a v0.37.1 phone says (an original, or
    // `null` for none), or — for an older phone that says nothing — the stored original while
    // the pushed words are still one of its shown forms (fix round 1, B1). Round 9: `supplied` is
    // only what the push itself carried, for `PARTIAL_ALREADY_ACCEPTED` (review finding 2).
    let IncomingOriginal { column: original_json, stale: original_stale, supplied: supplied_original } =
        incoming_original(conn, input)?;
    // v0.37.1 round 4: the user's kept edit and the memo's view (`incoming_user_edit_and_view`).
    let (user_edit, view) = incoming_user_edit_and_view(conn, input)?;
    // Round 10 (review of round 10, finding 3): a hand edit with no version against other hand-
    // edited words stored here. Kept here, and the phone's words kept as a Note after the write.
    let legacy_conflict = legacy_edit_conflict(conn, input, user_version)?;
    // Round 12 (review of round 11, finding 4): the same hand edit again, with no version: the
    // words' version stays (`?28` / `?12`).
    let repeated_edit = repeats_stored_edit(conn, input, user_version)?;
    // Round 7 (review S1): a memo edited before round 4 has no kept edit. The phone's first
    // "Show the original" fills it from the words it shows and sends it at the same transcript
    // version, which `KEEP_TRANSCRIPT` refuses as no newer than the stored edit. Filling an empty
    // kept edit with the very words this desktop shows is safe at any version, so it is taken.
    let init_edit: Option<String> = if input.r#type == "voice_memo" {
        let stored: Option<(Option<String>, Option<String>)> = conn
            .query_row("SELECT transcript_user_edit, content FROM objects WHERE id = ?1", [&input.id], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .optional()
            .map_err(|e| e.to_string())?;
        let squash = |s: &str| s.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase();
        match (stored, &user_edit) {
            (Some((None, Some(content))), Some(e)) if squash(&crate::jobs::flatten_tiptap(&content)) == squash(e) => Some(e.clone()),
            _ => None,
        }
    } else {
        None
    };
    // v0.31.31: what the push replaces, to tell an applied phone edit (1b below).
    // v0.36 (ADR-0055 Amendment 8): and its title, so a phone rename alone leaves a version.
    // v0.37: and who owned it, to tell an incomplete transcript being completed or kept.
    let prior: Option<(Option<String>, Option<String>, Option<String>)> = conn
        .query_row("SELECT content, title, transcript_by FROM objects WHERE id = ?1", [&input.id], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?))
        })
        .optional()
        .map_err(|e| e.to_string())?;
    let row_existed = prior.is_some();
    let (prior_content, prior_title, prior_by) = prior.unwrap_or((None, None, None));
    let sql = format!(
        "INSERT INTO objects (id, type, title, content, source, created_at, modified_at, \
         canvas_id, canvas_x, canvas_y, ai_title, ai_summary, ai_enriched_by, content_format, duration_ms, \
         transcript_by, transcript_segments, speech_languages, phone_transcript_at, transcript_original, \
         transcript_user_edit, transcript_view, transcript_original_stale) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, \
                 CASE WHEN ?16 IS 'user' THEN NULL ELSE ?17 END, ?19, \
                 CASE WHEN ?2 = 'voice_memo' THEN ?7 END, ?21, ?22, ?23, ?25) \
         ON CONFLICT(id) DO UPDATE SET \
         type = excluded.type, title = excluded.title, \
         content = CASE WHEN {KEEP_TRANSCRIPT} THEN objects.content ELSE excluded.content END, \
         transcript_original = CASE WHEN excluded.type <> 'voice_memo' THEN objects.transcript_original \
                                    WHEN {KEEP_TRANSCRIPT} THEN objects.transcript_original \
                                    ELSE excluded.transcript_original END, \
         transcript_original_stale = CASE WHEN excluded.type <> 'voice_memo' THEN objects.transcript_original_stale \
                                          WHEN {KEEP_TRANSCRIPT} THEN objects.transcript_original_stale \
                                          ELSE excluded.transcript_original_stale END, \
         transcript_user_edit = CASE WHEN excluded.type <> 'voice_memo' THEN objects.transcript_user_edit \
                                     WHEN {KEEP_TRANSCRIPT} THEN COALESCE(objects.transcript_user_edit, ?24) \
                                     ELSE excluded.transcript_user_edit END, \
         transcript_view = CASE WHEN excluded.type <> 'voice_memo' THEN objects.transcript_view \
                                WHEN ?27 THEN objects.transcript_view \
                                ELSE excluded.transcript_view END, \
         transcript_segments = CASE WHEN excluded.type <> 'voice_memo' THEN objects.transcript_segments \
                                    WHEN {KEEP_TRANSCRIPT} THEN objects.transcript_segments \
                                    WHEN excluded.transcript_by IS 'user' THEN NULL \
                                    WHEN ?18 THEN excluded.transcript_segments \
                                    ELSE objects.transcript_segments END, \
         transcript_by = CASE WHEN {KEEP_TRANSCRIPT} THEN objects.transcript_by \
                              WHEN objects.type <> 'voice_memo' AND excluded.type = 'voice_memo' THEN excluded.transcript_by \
                              WHEN excluded.transcript_by IS NULL AND objects.transcript_by IS 'mobile_partial' THEN NULL \
                              WHEN {PARTIAL_ALREADY_ACCEPTED} THEN NULL \
                              ELSE COALESCE(excluded.transcript_by, objects.transcript_by) END, \
         phone_transcript_at = CASE WHEN excluded.type <> 'voice_memo' THEN objects.phone_transcript_at \
                                    WHEN ?27 OR ?28 OR (objects.transcript_by IS 'user' AND {KEEP_TRANSCRIPT}) \
                                         THEN objects.phone_transcript_at \
                                    ELSE MAX(COALESCE(objects.phone_transcript_at, 0), COALESCE(?20, excluded.modified_at)) END, \
         source = excluded.source, modified_at = excluded.modified_at, \
         canvas_id = COALESCE(excluded.canvas_id, objects.canvas_id), \
         canvas_x = COALESCE(excluded.canvas_x, objects.canvas_x), \
         canvas_y = COALESCE(excluded.canvas_y, objects.canvas_y), \
         ai_title = CASE WHEN objects.ai_enriched_by = 'desktop' THEN objects.ai_title \
                         ELSE COALESCE(excluded.ai_title, objects.ai_title) END, \
         ai_summary = CASE WHEN objects.ai_enriched_by = 'desktop' THEN objects.ai_summary \
                           ELSE COALESCE(excluded.ai_summary, objects.ai_summary) END, \
         ai_enriched_by = CASE WHEN objects.ai_enriched_by = 'desktop' THEN objects.ai_enriched_by \
                               ELSE COALESCE(excluded.ai_enriched_by, objects.ai_enriched_by) END, \
         duration_ms = COALESCE(excluded.duration_ms, objects.duration_ms), \
         speech_languages = COALESCE(excluded.speech_languages, objects.speech_languages) \
         WHERE excluded.modified_at >= objects.modified_at"
    );
    let lww_applied = conn.execute(
        &sql,
        params![
            input.id,
            input.r#type,
            input.title,
            input.content,
            input.source,
            input.created_at,
            input.modified_at,
            canvas_id,
            input.canvas_x,
            input.canvas_y,
            input.ai_title,
            input.ai_summary,
            input.ai_enriched_by,
            content_format,
            input.duration_ms,
            input.transcript_by,
            segments_json,
            segments_sent,
            speech_languages,
            user_version,
            original_json,
            user_edit,
            view,
            init_edit,
            i64::from(original_stale),
            supplied_original,
            legacy_conflict,
            repeated_edit,
        ],
    )
    .map_err(|e| e.to_string())?;
    // v0.37 (ADR-0058, 2026-12-08): a voice memo's transcript is the phone's to set (unless
    // `KEEP_TRANSCRIPT` keeps the desktop's or the user's), ordered by the phone's own clock
    // (`phone_transcript_at`), not by the row's last-write-wins one. Without this, a rename
    // made here after the capture refused the phone's later transcript push outright — a
    // complete re-run or "Keep this text" never cleared the Incomplete mark — while letting
    // the phone's push win the row by clock would take back the title the user typed here.
    // So when the upsert above refused the row, the transcript fields alone are applied if
    // this push is newer than the last phone transcript; title and everything else stay.
    if lww_applied == 0 && row_existed && input.r#type == "voice_memo" {
        let tsql = format!(
            "UPDATE objects SET \
               content = CASE WHEN {KEEP_TRANSCRIPT_PARAM} THEN content ELSE ?2 END, \
               transcript_original = CASE WHEN {KEEP_TRANSCRIPT_PARAM} THEN transcript_original ELSE ?7 END, \
               transcript_original_stale = CASE WHEN {KEEP_TRANSCRIPT_PARAM} THEN transcript_original_stale ELSE ?9 END, \
               transcript_user_edit = CASE WHEN {KEEP_TRANSCRIPT_PARAM} THEN transcript_user_edit ELSE ?8 END, \
               transcript_segments = CASE WHEN {KEEP_TRANSCRIPT_PARAM} THEN transcript_segments \
                                          WHEN ?3 IS 'user' THEN NULL WHEN ?5 THEN ?4 \
                                          ELSE transcript_segments END, \
               transcript_by = CASE WHEN {KEEP_TRANSCRIPT_PARAM} THEN transcript_by \
                                    WHEN ?3 IS NULL AND transcript_by IS 'mobile_partial' THEN NULL \
                                    WHEN {PARTIAL_ALREADY_ACCEPTED_PARAM} THEN NULL \
                                    ELSE COALESCE(?3, transcript_by) END, \
               phone_transcript_at = CASE WHEN ?11 OR ?12 OR (transcript_by IS 'user' AND {KEEP_TRANSCRIPT_PARAM}) \
                                          THEN phone_transcript_at ELSE ?6 END \
             WHERE id = ?1 AND type = 'voice_memo' AND ?6 > COALESCE(phone_transcript_at, 0)"
        );
        conn.execute(
            &tsql,
            params![
                input.id,
                input.content,
                input.transcript_by,
                segments_json,
                segments_sent,
                user_version.unwrap_or(input.modified_at),
                original_json,
                user_edit,
                i64::from(original_stale),
                supplied_original,
                legacy_conflict,
                repeated_edit
            ],
        )
        .map_err(|e| e.to_string())?;
    }
    // v0.37.1 round 9 (review finding 3): an original the phone explicitly carries for the very
    // edit this desktop keeps replaces a stale one, whatever the transcript versions say:
    // `KEEP_TRANSCRIPT` keeps an equal-version edit, and with it the stale mark, though the
    // phone's original is the one those words were made from.
    // Round 10 (review of round 9, finding 1): only for a version of those words at least as new
    // as the stored one (`phone_transcript_at`). An obsolete push (an older `transcriptVersion`
    // carrying the same edit string) once replaced the stored original, its timings and pins,
    // with its own; a push without a version (a peer that never sends one) has no evidence of
    // being the same edit, so it never recovers anything.
    if let (Some(supplied), "voice_memo", Some("user"), Some(Some(edit)), Some(version)) = (
        &supplied_original,
        input.r#type.as_str(),
        input.transcript_by.as_deref(),
        &input.transcript_user_edit,
        user_version,
    ) {
        conn.execute(
            "UPDATE objects SET transcript_original = ?2, transcript_original_stale = 0 \
             WHERE id = ?1 AND type = 'voice_memo' AND transcript_by = 'user' AND transcript_original_stale = 1 \
               AND transcript_user_edit = ?3 AND ?4 >= COALESCE(phone_transcript_at, 0)",
            params![input.id, supplied, edit, version],
        )
        .map_err(|e| e.to_string())?;
    }
    // Round 10 (review of round 10, finding 3): the phone's words this push did not apply are
    // kept as a Note, never dropped.
    if legacy_conflict {
        preserve_unapplied_phone_edit(conn, input)?;
    }
    // v0.37.1 (ADR-0060, 2026-12-10): the stored transcript in this Vault's Hindi script. The
    // phone derived the pushed one in its own copy of the setting, which can lag this one by a
    // probe; re-deriving here (no clock moves) keeps the desktop's copy in its own script.
    if input.r#type == "voice_memo" {
        // v0.37.1 round 6 (review N-7): a v0.37 phone's Devanagari memo (no original, never
        // edited by hand) gets its original now, so it follows the setting at once.
        crate::ai::romanize::backfill_one(conn, &input.id)?;
        crate::ai::romanize::rederive_one(conn, &input.id, crate::ai::romanize::current_script(conn))?;
    }
    // v0.37: the auto-accept clock (`jobs::accept_stale_partials`) counts from when this
    // desktop first saw the Incomplete mark; any other owner clears it.
    let now_by: Option<String> = conn
        .query_row("SELECT transcript_by FROM objects WHERE id = ?1", [&input.id], |r| r.get(0))
        .optional()
        .map_err(|e| e.to_string())?
        .flatten();
    let partial_now = now_by.as_deref() == Some("mobile_partial");
    conn.execute(
        "UPDATE objects SET transcript_flagged_at = CASE WHEN ?2 THEN COALESCE(transcript_flagged_at, ?3) ELSE NULL END \
         WHERE id = ?1",
        params![input.id, partial_now, now_ms()],
    )
    .map_err(|e| e.to_string())?;
    // v0.35 (ADR-0055): a phone edit of a Note may leave a version. Only when the push
    // really changed the stored content: a stale push the LWW `WHERE` refused must not
    // record the desktop's own unrecorded edit under the phone's name.
    let (stored_content, stored_title): (Option<String>, Option<String>) = conn
        .query_row("SELECT content, title FROM objects WHERE id = ?1", [&input.id], |r| Ok((r.get(0)?, r.get(1)?)))
        .map_err(|e| e.to_string())?;
    if stored_content != prior_content {
        conn.execute("UPDATE objects SET content_source = 'phone' WHERE id = ?1", [&input.id])
            .map_err(|e| e.to_string())?;
        crate::commands::versions::record_version_if_due(conn, &input.id, crate::commands::versions::VersionSource::Phone)
            .map_err(|e| e.to_string())?;
        // Amendment 3: as for the phone's PATCH, a pushed markdown body's links wait for
        // the desktop's drain.
        crate::commands::relationships::queue_if_markdown(conn, &input.id, now_ms()).map_err(|e| e.to_string())?;
    } else if stored_title != prior_title {
        // v0.36 (ADR-0055 Amendment 8): a phone rename alone may leave a version too, and makes
        // the phone the Note's latest writer, so a deferred checkpoint labels it Phone (r23 P3).
        conn.execute("UPDATE objects SET content_source = 'phone' WHERE id = ?1", [&input.id])
            .map_err(|e| e.to_string())?;
        crate::commands::versions::record_version_if_due(conn, &input.id, crate::commands::versions::VersionSource::Phone)
            .map_err(|e| e.to_string())?;
    }
    // v0.31.31 (1b): a transcript the user edited on the phone, applied here, is
    // re-titled and re-summarised like a desktop edit (`set_memo_transcript_core`), so the
    // AI title and summary describe the corrected words. Only when the push changed the
    // stored words: a rename of an edited memo re-sends `'user'` with the same content.
    if input.transcript_by.as_deref() == Some("user") {
        let (by, content): (Option<String>, Option<String>) = conn
            .query_row(
                "SELECT transcript_by, content FROM objects WHERE id = ?1",
                [&input.id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(|e| e.to_string())?;
        if by.as_deref() == Some("user") && content != prior_content && content == input.content {
            crate::jobs::insert_job(conn, &input.id, "title_summary").map_err(|e| e.to_string())?;
            // As on a desktop edit: a pending desktop transcribe could only be thrown away.
            conn.execute(
                "DELETE FROM sync_jobs WHERE object_id = ?1 AND job_type = 'transcribe' AND status = 'pending'",
                [&input.id],
            )
            .map_err(|e| e.to_string())?;
        }
    }
    // v0.31.10 (ADR-0049): a draft memo's title, tags and embedding wait for the
    // desktop's own transcript; the `transcribe` job enqueues them when it ends, on
    // success or failure. Decided on the row as stored, so a draft push the guard above
    // refused is enriched like any other push.
    let held = crate::jobs::queue_desktop_transcript(conn, &input.id).map_err(|e| e.to_string())?;
    if !held {
        crate::jobs::enqueue_embed(conn, &input.id).map_err(|e| e.to_string())?;
        // v0.37: `enqueue_enrichment` itself holds the title while the memo is Incomplete.
        crate::jobs::enqueue_enrichment(conn, &input.id).map_err(|e| e.to_string())?;
        // v0.37 (ADR-0058, 2026-12-08): a title and summary are never made from flagged text,
        // and when the phone completes or keeps it they are made (again) from what is final.
        // `enqueue_enrichment` alone skips a memo that already has an AI title, so this asks
        // for one outright when either
        //  - the Incomplete mark was just cleared (completed or kept), or
        //  - the phone's push changed the words of a memo the desktop had already titled —
        //    which covers memos titled from cut-short text pushed before the mark existed.
        let now_content: Option<String> = conn
            .query_row("SELECT content FROM objects WHERE id = ?1", [&input.id], |r| r.get(0))
            .optional()
            .map_err(|e| e.to_string())?
            .flatten();
        let words_changed = prior_content.is_some() && now_content != prior_content;
        let mark_cleared = prior_by.as_deref() == Some("mobile_partial") && !partial_now;
        if input.r#type == "voice_memo"
            && !partial_now
            && now_by.as_deref() != Some("user")
            && (mark_cleared || (words_changed && crate::jobs::has_ai_title(conn, &input.id).map_err(|e| e.to_string())?))
        {
            crate::jobs::insert_job(conn, &input.id, "title_summary").map_err(|e| e.to_string())?;
        }
    }
    crate::jobs::enqueue_embed_image(conn, &input.id).map_err(|e| e.to_string())?;
    // v0.11 D8: the phone doesn't know Canvas geometry, the desktop does — a
    // `canvasId`-less push (the common case, Capture Stream) lands on the Inbox.
    // `ensure_inbox` already backfills every `canvas_id IS NULL` row into a grid
    // slot (v0.3 D2), so a plain re-run after insert covers this row for free.
    if canvas_id.is_none() {
        crate::commands::canvas::ensure_inbox(conn).map_err(|e| e.to_string())?;
    }

    // v0.18.2: a link's comment, written on the phone. `None` is "this client didn't
    // send one", never "clear it" — the same COALESCE-don't-clobber rule
    // `duration_ms` follows, so an older build (or any push that omits the field)
    // can't wipe a comment written on the desktop. Clearing is an explicit
    // `set_bookmark_comment(id, None)` on either side.
    if lww_applied != 0 {
        if let Some(comment) = input.comment.as_deref() {
            write_bookmark_comment(conn, &input.id, Some(comment))?;
        }
    }

    // v0.12 D4/D6: apply mobile's draft tags additively, never pinning (molding is
    // capture-time initialization, not a Sync re-categorization — D6's reconciliation
    // with CONTEXT.md's "Sync is the only process that mutates Tags"). Gated on the
    // row's *current* state (post-upsert) rather than `input` alone, so the same
    // desktop-wins guard above also protects tags: a stale mobile_draft retry can't
    // re-apply draft tags onto an object the desktop has already refined.
    if let Some(names) = &input.draft_tags {
        let current_state: Option<String> = conn
            .query_row("SELECT ai_enriched_by FROM objects WHERE id = ?1", [&input.id], |r| r.get(0))
            .optional()
            .map_err(|e| e.to_string())?
            .flatten();
        if current_state.as_deref() == Some("mobile_draft") {
            let mut linked = 0usize;
            for raw in names {
                let name = crate::sync::normalize_tag(raw);
                if name.is_empty() {
                    continue;
                }
                let existing_id: Option<String> = conn
                    .query_row("SELECT id FROM tags WHERE name = ?1 COLLATE NOCASE", [&name], |r| r.get(0))
                    .optional()
                    .map_err(|e| e.to_string())?;
                let tag_id = match existing_id {
                    Some(id) => id,
                    None => {
                        let id = Uuid::now_v7().to_string();
                        conn.execute("INSERT INTO tags (id, name) VALUES (?1, ?2)", params![id, name])
                            .map_err(|e| e.to_string())?;
                        id
                    }
                };
                // v0.14 D7: mobile-drafted tags are AI-sourced provenance (ungrounded,
                // per D4/D6, but still AI-originated, not human-authored).
                //
                // v0.19.4 (ADR-0024): skipped if the user has removed this exact tag
                // from this Object before — an AI write never overrides a human's
                // deletion, on any path.
                linked += conn
                    .execute(
                        "INSERT OR IGNORE INTO object_tags (object_id, tag_id, source) \
                         SELECT ?1, ?2, 'ai' WHERE NOT EXISTS ( \
                            SELECT 1 FROM object_tag_optouts WHERE object_id = ?1 AND tag_id = ?2)",
                        params![input.id, tag_id],
                    )
                    .map_err(|e| e.to_string())?;
            }
            // v0.31.30 (ADR-0053): the phone that pushed this has the drafts only in its
            // own `draft_tags`; the re-pull puts them in its `object_tags` too.
            if linked > 0 {
                touch_tag_links(conn, &[&input.id]).map_err(|e| e.to_string())?;
            }
        }
    }

    let mut object = fetch_one(conn, &input.id)?;
    // v0.37 (N-a): the push answer carries the words' version too, so a phone that adopts the
    // row (`desktopKeptItsTranscript`) sends the right one with its next push.
    object.transcript_version = transcript_versions_for_objects(conn, std::slice::from_ref(&input.id))
        .map_err(|e| e.to_string())?
        .remove(&input.id);
    // v0.15.3: `IncomingObject` itself carries no `primaryCollectionId` (mobile never
    // sets Collection membership via push), so this checks the row's post-upsert
    // state, not `input` — that's what actually covers a mobile push landing on an
    // object already filed into a box by an earlier desktop Sync: if this push
    // carries its own canvas_x/y (mobile rarely does, but the field exists), that
    // member may now sit outside the box's last-known bounds. Grow-only, no-op if
    // the Collection has no bounds yet.
    if let Some(cid) = &object.primary_collection_id {
        crate::commands::canvas::ensure_box_fits(conn, cid)?;
    }
    Ok(object)
}

/// v0.8.5 D1/D2: soft delete — sets `deleted_at` AND bumps `modified_at` (the trick
/// that lets `deleted_at` ride the `?since=modified_at` sync pull for free, ADR-0014).
/// Signature unchanged from v0.1's hard delete, so every existing call site becomes
/// "Move to Trash" automatically. Permanent removal is `trash::purge_object_now`/
/// the opportunistic `purge_trash` job, past the 15-day window.
///
/// v0.17: **recursive for a `custom_canvas` host.** Soft-deleting a Custom Canvas
/// also soft-deletes every Object on its canvas, and every Object on any canvas
/// nested below it, with the SAME `deleted_at` — that shared timestamp is what
/// `restore_object_core` uses to bring back exactly this subtree and nothing else.
/// Without it, children become unreachable-but-alive: invisible on every Canvas,
/// still in Search. Not an FK cascade — that is for hard deletes (ADR-0014).
///
/// `AND deleted_at IS NULL` matters: a child already trashed on its own (earlier,
/// with a different timestamp) keeps its own `deleted_at`, so restoring the host
/// doesn't silently un-trash it.
pub(crate) fn delete_object_core(conn: &Connection, id: &str) -> Result<(), String> {
    let now = now_ms();
    let mut ids = vec![id.to_string()];
    ids.extend(crate::commands::canvas::descendant_object_ids(conn, id)?);

    // v0.18.4: which boxes are about to lose a member — read BEFORE the soft-delete,
    // because `compact_box` counts live members and a trashed one is already invisible
    // to it. Deduped: trashing a Custom Canvas can take several members of the same
    // Collection with it, and re-packing that box once is enough.
    let mut affected: Vec<String> = Vec::new();
    for oid in &ids {
        let cid: Option<String> = conn
            .query_row("SELECT primary_collection_id FROM objects WHERE id = ?1", [oid], |r| r.get(0))
            .optional()
            .map_err(|e| e.to_string())?
            .flatten();
        if let Some(cid) = cid {
            if !affected.contains(&cid) {
                affected.push(cid);
            }
        }
    }

    for oid in &ids {
        conn.execute(
            "UPDATE objects SET deleted_at = ?1, modified_at = ?1 WHERE id = ?2 AND deleted_at IS NULL",
            params![now, oid],
        )
        .map_err(|e| e.to_string())?;
    }

    for cid in &affected {
        crate::commands::canvas::layout_box(conn, cid)?;
    }
    Ok(())
}

#[tauri::command]
pub fn delete_object(state: State<AppState>, id: String) -> Result<(), String> {
    with_conn!(state, conn => { delete_object_core(conn, &id) })
}

/// v0.4: pin / un-pin an Object for Sync (ADR-0002). Pinned ⇒ Sync never re-files it.
///
/// **v0.19.1 (ADR-0023): pinning also holds the card's spot inside its box.** This is
/// now the ONLY gesture that does - a box arranges every unpinned member and sizes
/// itself around the pinned ones. The two effects belong to one control on purpose:
/// "I have decided about this card" is a single idea, and giving layout its own
/// invisible second claim (v0.19 set it from any drag inside the box) produced cards
/// that silently stopped moving with no way to tell why.
///
/// `set_box_placed` re-lays the card's box, so un-pinning returns the card to the grid
/// immediately rather than at some later membership change.
///
/// **v0.19.4 (ADR-0024): this is the ONLY writer of `pinned` in the codebase**, and
/// the only gesture that excludes an Object from Sync. Filing and tagging used to
/// write it as a side effect; both now record their own narrower claim instead
/// (`filed_by_user` and `object_tag_optouts`). If a future call site needs "Sync
/// should skip this", check whether it actually means one of those two first — the
/// whole point of this release is that `pinned` stopped being the catch-all.
#[tauri::command]
pub fn set_pinned(state: State<AppState>, id: String, pinned: bool) -> Result<(), String> {
    with_conn!(state, conn => {
        conn.execute("UPDATE objects SET pinned = ?1 WHERE id = ?2", params![i64::from(pinned), id])
            .map_err(|e| e.to_string())?;
        crate::commands::canvas::set_box_placed(conn, &id, pinned)?;
        Ok(())
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::{make_object, TestVault};

    #[test]
    fn v0_31_1_the_pull_uses_the_watermark_index() {
        // KNOWN_ISSUES § v0.20.2: migration 0012's index and `SYNC_WATERMARK` must be
        // spelled alike, or the pull quietly becomes a full-table scan — slow, never
        // wrong, so nothing else would notice. Ask SQLite, don't compare strings.
        let v = TestVault::new();
        let plan: Vec<String> = v
            .conn
            .prepare(&format!("EXPLAIN QUERY PLAN {}", list_since_sql()))
            .unwrap()
            .query_map(params![0_i64, "", 10_i64], |r| r.get::<_, String>(3))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap();
        assert!(
            plan.iter().any(|d| d.contains("idx_objects_sync_watermark")),
            "the pull no longer uses its index: {plan:?}"
        );
    }

    #[test]
    fn v0_1_insert_object_ids_are_uuidv7_ordered() {
        let v = TestVault::new();
        let id1 = make_object(&v.conn, "note", "first");
        let id2 = make_object(&v.conn, "note", "second");
        assert!(id2 > id1, "UUIDv7 ids should sort lexicographically by creation order");
    }

    #[test]
    fn v0_1_create_fetch_roundtrip() {
        let v = TestVault::new();
        let id = insert_object(
            &v.conn,
            &NewObject {
                r#type: "note".to_string(),
                title: Some("Ferrari strategy".to_string()),
                content: Some("early pit stop".to_string()),
                source: "inbox".to_string(),
                canvas_id: None,
                canvas_x: None,
                canvas_y: None,
                content_format: None,
            },
        )
        .unwrap();
        let obj = fetch_one(&v.conn, &id).unwrap();
        assert_eq!(obj.r#type, "note");
        assert_eq!(obj.title.as_deref(), Some("Ferrari strategy"));
        assert_eq!(obj.content.as_deref(), Some("early pit stop"));
        assert_eq!(obj.source, "inbox");
    }

    #[test]
    fn v0_13_content_format_defaults_and_roundtrips() {
        let v = TestVault::new();
        let default_id = insert_object(
            &v.conn,
            &NewObject {
                r#type: "note".to_string(),
                title: Some("Tiptap note".to_string()),
                content: Some("{}".to_string()),
                source: "note_editor".to_string(),
                canvas_id: None,
                canvas_x: None,
                canvas_y: None,
                content_format: None,
            },
        )
        .unwrap();
        assert_eq!(fetch_one(&v.conn, &default_id).unwrap().content_format, "tiptap");

        let md_id = insert_object(
            &v.conn,
            &NewObject {
                r#type: "note".to_string(),
                title: Some("Markdown note".to_string()),
                content: Some("# Hello".to_string()),
                source: "note_editor".to_string(),
                canvas_id: None,
                canvas_x: None,
                canvas_y: None,
                content_format: Some("markdown".to_string()),
            },
        )
        .unwrap();
        assert_eq!(fetch_one(&v.conn, &md_id).unwrap().content_format, "markdown");
    }

    #[test]
    fn v0_1_unknown_object_type_rejected() {
        let v = TestVault::new();
        let result = insert_object(
            &v.conn,
            &NewObject {
                r#type: "bogus_type".to_string(),
                title: None,
                content: None,
                source: "inbox".to_string(),
                canvas_id: None,
                canvas_x: None,
                canvas_y: None,
                content_format: None,
            },
        );
        // v0.17: this was enforced by `objects.type`'s CHECK until migration 0007
        // removed it; `validate_object_type` is the enforcement point now (ADR-0004
        // revision). The assertion is unchanged on purpose — the guarantee is the
        // same, only the layer moved.
        assert!(result.is_err(), "ADR-0004's fixed type enum should reject unknown types");
        assert!(
            result.unwrap_err().to_string().contains("bogus_type"),
            "the error should name the offending type — the old CHECK could not"
        );
    }

    /// v0.17: the mobile push path. This is the one that had NO runtime guard other
    /// than the dropped CHECK — `IncomingObject.type` is a bare String fed straight
    /// from JSON, and the shared TS union never applied to it.
    #[test]
    fn v0_17_upsert_rejects_unknown_object_type() {
        let v = TestVault::new();
        let result = upsert_object_core(
            &v.conn,
            &IncomingObject {
                id: "pushed".to_string(),
                r#type: "bogus_type".to_string(),
                source: "capture_stream".to_string(),
                created_at: 1,
                modified_at: 1,
                ..Default::default()
            },
        );
        assert!(result.is_err(), "an unknown type must not reach SQL via the phone push");

        // ...and the 15th type is accepted, end to end through the same funnel.
        upsert_object_core(
            &v.conn,
            &IncomingObject {
                id: "canvas-host".to_string(),
                r#type: "custom_canvas".to_string(),
                source: "inbox".to_string(),
                created_at: 1,
                modified_at: 1,
                ..Default::default()
            },
        )
        .unwrap();
    }

    /// v0.17 §7.2: "the phone must never inject into a Custom Canvas". A push naming
    /// a non-Inbox canvas is coerced onto the Inbox rather than rejected — a 4xx here
    /// would wedge the phone's sync loop forever.
    #[test]
    fn v0_17_mobile_push_to_custom_canvas_lands_on_inbox() {
        let v = TestVault::new();
        let inbox = crate::commands::canvas::ensure_inbox(&v.conn).unwrap();
        let card =
            crate::commands::canvas::create_custom_canvas_core(&v.conn, "Marathon", &inbox, 0.0, 0.0).unwrap();
        let custom_canvas: String = v
            .conn
            .query_row(
                "SELECT canvas_id FROM object_ext_canvas WHERE object_id = ?1",
                [&card.object.id],
                |r| r.get(0),
            )
            .unwrap();

        let pushed = upsert_object_core(
            &v.conn,
            &IncomingObject {
                id: uuid::Uuid::now_v7().to_string(),
                r#type: "note".to_string(),
                title: Some("From phone".to_string()),
                source: "capture_stream".to_string(),
                created_at: 100,
                modified_at: 100,
                canvas_id: Some(custom_canvas.clone()),
                ..Default::default()
            },
        )
        .unwrap();

        assert_eq!(pushed.canvas_id.as_deref(), Some(inbox.as_str()));
        assert_ne!(pushed.canvas_id.as_deref(), Some(custom_canvas.as_str()));
        assert!(pushed.canvas_x.is_some(), "and it gets a real Inbox grid slot, like any canvas-less push");

        // A desktop-created Custom Canvas child that round-trips through the phone
        // keeps the canvas the desktop gave it (the coerced None COALESCEs away).
        let child = make_object(&v.conn, "note", "child");
        v.conn
            .execute("UPDATE objects SET canvas_id = ?1 WHERE id = ?2", params![custom_canvas, child])
            .unwrap();
        let echoed = upsert_object_core(
            &v.conn,
            &IncomingObject {
                id: child.clone(),
                r#type: "note".to_string(),
                title: Some("edited on phone".to_string()),
                source: "capture_stream".to_string(),
                created_at: 100,
                modified_at: now_ms(),
                canvas_id: Some(custom_canvas.clone()),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(echoed.canvas_id.as_deref(), Some(custom_canvas.as_str()));
        assert_eq!(echoed.title.as_deref(), Some("edited on phone"));
    }

    #[test]
    fn v0_1_extension_tables_exist() {
        let v = TestVault::new();
        v.conn
            .query_row("SELECT COUNT(*) FROM object_ext_task", [], |r| r.get::<_, i64>(0))
            .unwrap();
        v.conn
            .query_row("SELECT COUNT(*) FROM object_ext_contact", [], |r| r.get::<_, i64>(0))
            .unwrap();
    }

    #[test]
    fn v0_1_patch_updates_title_and_modified_at() {
        let v = TestVault::new();
        let id = make_object(&v.conn, "note", "Original");
        let before = now_ms();
        let patched = patch_object_core(
            &v.conn,
            &id,
            &ObjectPatch {
                title: Some(Some("Updated".to_string())),
                content: None,
                list_pinned: None,
                pinned: None,
                deleted: None,
            },
        )
        .unwrap();
        let after = now_ms();
        assert_eq!(patched.title.as_deref(), Some("Updated"));
        assert!(
            patched.modified_at >= before && patched.modified_at <= after,
            "patch should stamp modified_at to now"
        );
    }

    /// v0.31.1: the Inspector and the card's Rename dialog clear a name by sending
    /// `{ "title": null }`. Parsed as a plain `Option<String>` that was the same as
    /// leaving the key out, so the rename stayed while the UI said "Title cleared".
    #[test]
    fn v0_31_1_a_null_title_clears_the_rename() {
        let v = TestVault::new();
        let id = make_object(&v.conn, "bookmark", "My name for it");
        v.conn
            .execute("UPDATE objects SET ai_title = 'Fetched title' WHERE id = ?1", [&id])
            .unwrap();

        let clear: ObjectPatch = serde_json::from_str(r#"{ "title": null }"#).unwrap();
        let patched = patch_object_core(&v.conn, &id, &clear).unwrap();
        assert_eq!(patched.title, None, "null must clear the title");
        assert_eq!(patched.ai_title.as_deref(), Some("Fetched title"), "the fetched title is untouched");
    }

    #[test]
    fn v0_31_1_an_absent_title_leaves_the_rename_alone() {
        let v = TestVault::new();
        let id = make_object(&v.conn, "note", "Keep me");
        let unrelated: ObjectPatch = serde_json::from_str(r#"{ "listPinned": true }"#).unwrap();
        let patched = patch_object_core(&v.conn, &id, &unrelated).unwrap();
        assert_eq!(patched.title.as_deref(), Some("Keep me"));

        let set: ObjectPatch = serde_json::from_str(r#"{ "title": "New" }"#).unwrap();
        assert_eq!(set.title, Some(Some("New".to_string())));
        assert_eq!(serde_json::from_str::<ObjectPatch>("{}").unwrap().title, None);
    }

    #[test]
    fn v0_2_list_objects_pinned_first_then_modified() {
        let v = TestVault::new();
        let a = make_object(&v.conn, "note", "A");
        let b = make_object(&v.conn, "note", "B");
        let c = make_object(&v.conn, "note", "C");
        v.conn.execute("UPDATE objects SET modified_at = 100 WHERE id = ?1", [&a]).unwrap();
        v.conn
            .execute("UPDATE objects SET modified_at = 300, list_pinned = 1 WHERE id = ?1", [&b])
            .unwrap();
        v.conn.execute("UPDATE objects SET modified_at = 200 WHERE id = ?1", [&c]).unwrap();

        let list = list_objects_core(&v.conn, None).unwrap();
        let ids: Vec<&str> = list.iter().map(|o| o.id.as_str()).collect();
        assert_eq!(
            ids,
            vec![b.as_str(), c.as_str(), a.as_str()],
            "list_pinned rows sort first regardless of recency; within a group, most-recently-modified first"
        );
    }

    #[test]
    fn v0_10_list_since_includes_soft_deleted() {
        let v = TestVault::new();
        let id = make_object(&v.conn, "note", "A");
        let since = now_ms() - 1;
        patch_object_core(&v.conn, &id, &ObjectPatch { deleted: Some(true), ..Default::default() }).unwrap();

        let rows = list_since_core(&v.conn, since, "", 10).unwrap();
        assert!(rows.iter().any(|o| o.id == id), "list_since must include soft-deleted rows (D7/ADR-0014)");
    }

    #[test]
    fn v0_10_list_since_exclusive_ascending_capped() {
        let v = TestVault::new();
        let a = make_object(&v.conn, "note", "A");
        let b = make_object(&v.conn, "note", "B");
        let c = make_object(&v.conn, "note", "C");
        v.conn.execute("UPDATE objects SET modified_at = 100 WHERE id = ?1", [&a]).unwrap();
        v.conn.execute("UPDATE objects SET modified_at = 200 WHERE id = ?1", [&b]).unwrap();
        v.conn.execute("UPDATE objects SET modified_at = 300 WHERE id = ?1", [&c]).unwrap();

        let rows = list_since_core(&v.conn, 100, "", 10).unwrap();
        let ids: Vec<&str> = rows.iter().map(|o| o.id.as_str()).collect();
        assert_eq!(ids, vec![b.as_str(), c.as_str()], "since is exclusive; results ascending by modified_at");

        let capped = list_since_core(&v.conn, 100, "", 1).unwrap();
        assert_eq!(capped.len(), 1);
        assert_eq!(capped[0].id, b);
    }

    // --- v0.20.2 (ADR-0028): the pull cursor is not the edit clock ---

    /// The reported bug, at its narrowest. An Object whose *filing* changed must
    /// re-enter the `?since=` window even though its content clock never moved —
    /// that is the whole reason the phone's Folder view drifted from the desktop's.
    #[test]
    fn v0_20_2_filing_alone_re_enters_the_pull_window() {
        let v = TestVault::new();
        let id = make_object(&v.conn, "note", "A");
        v.conn
            .execute(
                "INSERT INTO collections (id, name, created_by, created_at) \
                 VALUES ('c1', 'HackerHut', 'user', 1)",
                [],
            )
            .unwrap();
        // Pin the content clock somewhere in the past and pull past it, exactly as a
        // phone that is already fully caught up would.
        v.conn.execute("UPDATE objects SET modified_at = 100 WHERE id = ?1", [&id]).unwrap();
        assert!(
            list_since_core(&v.conn, 100, "", 10).unwrap().is_empty(),
            "precondition: the phone is caught up on content"
        );

        crate::commands::canvas::assign_to_collection_core(&v.conn, &id, Some("c1")).unwrap();

        let rows = list_since_core(&v.conn, 100, "", 10).unwrap();
        assert_eq!(rows.len(), 1, "filing must make the row visible to the pull again");
        assert_eq!(rows[0].primary_collection_id.as_deref(), Some("c1"));
        assert_eq!(
            rows[0].modified_at, 100,
            "and it must do so WITHOUT re-dating the Object — the desktop's lists sort on this"
        );
    }

    /// The other half of the same rule: `synced_at` must stay out of the content
    /// clock, or every Sync run reshuffles the Timeline, Notes, Recent and Search.
    #[test]
    fn v0_20_2_filing_does_not_reorder_the_desktop_lists() {
        let v = TestVault::new();
        let older = make_object(&v.conn, "note", "older");
        let newer = make_object(&v.conn, "note", "newer");
        v.conn.execute("UPDATE objects SET modified_at = 100 WHERE id = ?1", [&older]).unwrap();
        v.conn.execute("UPDATE objects SET modified_at = 200 WHERE id = ?1", [&newer]).unwrap();
        v.conn
            .execute(
                "INSERT INTO collections (id, name, created_by, created_at) \
                 VALUES ('c1', 'HackerHut', 'user', 1)",
                [],
            )
            .unwrap();

        crate::commands::canvas::assign_to_collection_core(&v.conn, &older, Some("c1")).unwrap();

        let ids: Vec<String> =
            list_objects_core(&v.conn, None).unwrap().into_iter().map(|o| o.id).collect();
        assert_eq!(
            ids,
            vec![newer.clone(), older.clone()],
            "filing the older Object must not float it above the newer one"
        );
    }

    /// Rows sharing one watermark must not be split across a page boundary and lost.
    /// Before the composite cursor this silently dropped `b`: the page ended at
    /// watermark 100, the next `since=100` was exclusive, and everything else at 100
    /// was stepped over forever.
    #[test]
    fn v0_20_2_tied_watermarks_survive_a_page_boundary() {
        let v = TestVault::new();
        let mut ids = vec![
            make_object(&v.conn, "note", "A"),
            make_object(&v.conn, "note", "B"),
            make_object(&v.conn, "note", "C"),
        ];
        ids.sort(); // the cursor's tiebreaker is `id ASC`
        for id in &ids {
            v.conn.execute("UPDATE objects SET modified_at = 100 WHERE id = ?1", [id]).unwrap();
        }

        // Page through at one row each, the way the phone does on `nextCursor`. The
        // first page carries no tiebreaker, so `since = 0` stays exclusive.
        let mut seen: Vec<String> = Vec::new();
        let mut since = 0i64;
        let mut since_id = String::new();
        loop {
            let page = list_since_core(&v.conn, since, &since_id, 1).unwrap();
            let Some(last) = page.last() else { break };
            since = watermark_of(&v.conn, &last.id).unwrap();
            since_id = last.id.clone();
            seen.extend(page.into_iter().map(|o| o.id));
        }
        assert_eq!(seen, ids, "every tied row must be delivered exactly once, in id order");
    }

    /// `next_watermark` is what keeps a bulk filing pass off a single millisecond.
    #[test]
    fn v0_20_2_next_watermark_is_strictly_increasing() {
        let v = TestVault::new();
        let id = make_object(&v.conn, "note", "A");
        // Park the row far in the future: `now_ms()` cannot be the answer here, so
        // this fails unless the max-based branch is doing the work.
        let future = now_ms() + 60_000;
        v.conn.execute("UPDATE objects SET synced_at = ?1 WHERE id = ?2", params![future, &id]).unwrap();

        let first = next_watermark(&v.conn).unwrap();
        assert!(first > future, "must clear the highest existing watermark, not just the clock");
        v.conn.execute("UPDATE objects SET synced_at = ?1 WHERE id = ?2", params![first, &id]).unwrap();
        assert!(next_watermark(&v.conn).unwrap() > first, "and keep climbing");
    }

    /// Deleting a Collection returns its members to Unfiled — a membership change the
    /// phone renders, and one that also moves no content clock.
    #[test]
    fn v0_20_2_unfiling_by_collection_delete_reaches_the_pull() {
        let v = TestVault::new();
        let id = make_object(&v.conn, "note", "A");
        v.conn
            .execute(
                "INSERT INTO collections (id, name, created_by, created_at) \
                 VALUES ('c1', 'Tesseract', 'user', 1)",
                [],
            )
            .unwrap();
        crate::commands::canvas::assign_to_collection_core(&v.conn, &id, Some("c1")).unwrap();
        let caught_up = watermark_of(&v.conn, &id).unwrap();

        crate::commands::canvas::delete_collection_core(&v.conn, "c1", true).unwrap();

        let rows = list_since_core(&v.conn, caught_up, "", 10).unwrap();
        assert_eq!(rows.len(), 1, "a member returned to Unfiled must ride the next pull");
        assert_eq!(rows[0].primary_collection_id, None);
    }

    #[test]
    fn v0_10_upsert_identical_retry_is_noop() {
        let v = TestVault::new();
        let incoming = IncomingObject {
            id: uuid::Uuid::now_v7().to_string(),
            r#type: "note".to_string(),
            title: Some("A".to_string()),
            content: None,
            source: "capture_stream".to_string(),
            created_at: 100,
            modified_at: 100,
            canvas_id: None,
            canvas_x: None,
            canvas_y: None,
            ..Default::default()
        };
        upsert_object_core(&v.conn, &incoming).unwrap();
        let result = upsert_object_core(&v.conn, &incoming).unwrap(); // identical retry
        assert_eq!(result.title.as_deref(), Some("A"));

        let count: i64 =
            v.conn.query_row("SELECT COUNT(*) FROM objects WHERE id = ?1", [&incoming.id], |r| r.get(0)).unwrap();
        assert_eq!(count, 1, "a retried identical push is a no-op, not a duplicate row");
    }

    #[test]
    fn v0_10_upsert_older_push_loses_lww() {
        let v = TestVault::new();
        let id = uuid::Uuid::now_v7().to_string();
        let newer = IncomingObject {
            id: id.clone(),
            r#type: "note".to_string(),
            title: Some("New".to_string()),
            content: None,
            source: "capture_stream".to_string(),
            created_at: 100,
            modified_at: 300,
            canvas_id: None,
            canvas_x: None,
            canvas_y: None,
            ..Default::default()
        };
        upsert_object_core(&v.conn, &newer).unwrap();

        let older = IncomingObject { title: Some("Old".to_string()), modified_at: 200, ..newer };
        let result = upsert_object_core(&v.conn, &older).unwrap();
        assert_eq!(result.title.as_deref(), Some("New"), "an older modified_at push must lose to the existing newer row (LWW)");
    }

    /// v0.11 D8: a phone push with no `canvasId` (the common case — Capture Stream
    /// doesn't know Canvas geometry) must land on the Inbox in a grid slot, not stay
    /// canvas-less.
    #[test]
    fn v0_11_upsert_without_canvas_id_lands_on_inbox() {
        let v = TestVault::new();
        let inbox_id = crate::commands::canvas::ensure_inbox(&v.conn).unwrap();
        let incoming = IncomingObject {
            id: uuid::Uuid::now_v7().to_string(),
            r#type: "note".to_string(),
            title: Some("From phone".to_string()),
            content: None,
            source: "capture_stream".to_string(),
            created_at: 100,
            modified_at: 100,
            canvas_id: None,
            canvas_x: None,
            canvas_y: None,
            ..Default::default()
        };
        let result = upsert_object_core(&v.conn, &incoming).unwrap();
        assert_eq!(result.canvas_id.as_deref(), Some(inbox_id.as_str()));
        assert!(result.canvas_x.is_some() && result.canvas_y.is_some());
    }

    /// v0.11 D8 regression: a retried identical push (same id, still no `canvasId` —
    /// the client always sends the same payload) must NOT re-grid the object into a
    /// different slot each time. `COALESCE` on the upsert preserves the placement
    /// `ensure_inbox` already assigned on the first call.
    #[test]
    fn v0_11_upsert_retry_preserves_canvas_placement() {
        let v = TestVault::new();
        crate::commands::canvas::ensure_inbox(&v.conn).unwrap();
        let incoming = IncomingObject {
            id: uuid::Uuid::now_v7().to_string(),
            r#type: "note".to_string(),
            title: Some("From phone".to_string()),
            content: None,
            source: "capture_stream".to_string(),
            created_at: 100,
            modified_at: 100,
            canvas_id: None,
            canvas_x: None,
            canvas_y: None,
            ..Default::default()
        };
        let first = upsert_object_core(&v.conn, &incoming).unwrap();
        let retry = upsert_object_core(&v.conn, &incoming).unwrap(); // identical replay
        assert_eq!(first.canvas_x, retry.canvas_x, "a retried push must not jump to a new grid slot");
        assert_eq!(first.canvas_y, retry.canvas_y);
    }

    /// v0.12 D4: a mobile-drafted push writes ai_title/ai_summary/ai_enriched_by and
    /// applies its draft tags additively, without pinning the object.
    #[test]
    fn v0_12_upsert_applies_mobile_draft_fields_and_tags() {
        let v = TestVault::new();
        let incoming = IncomingObject {
            id: uuid::Uuid::now_v7().to_string(),
            r#type: "voice_memo".to_string(),
            title: Some("Voice memo (0:42)".to_string()),
            content: Some("thoughts on ferrari strategy".to_string()),
            source: "capture_stream".to_string(),
            created_at: 100,
            modified_at: 100,
            ai_title: Some("Ferrari's early pit call".to_string()),
            ai_summary: Some("Pitted too early under the safety car.".to_string()),
            ai_enriched_by: Some("mobile_draft".to_string()),
            draft_tags: Some(vec!["F1".to_string(), "Strategy".to_string()]),
            ..Default::default()
        };
        let result = upsert_object_core(&v.conn, &incoming).unwrap();
        assert_eq!(result.ai_title.as_deref(), Some("Ferrari's early pit call"));
        assert_eq!(result.ai_enriched_by.as_deref(), Some("mobile_draft"));
        assert!(!result.pinned, "molding-time tags must not pin the object (D6)");

        let tag_count: i64 = v
            .conn
            .query_row(
                "SELECT COUNT(*) FROM object_tags ot JOIN tags t ON t.id = ot.tag_id \
                 WHERE ot.object_id = ?1 AND t.name IN ('f1', 'strategy')",
                [&incoming.id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(tag_count, 2, "draft tags are normalized (lowercase-kebab) and inserted");

        // v0.14 D7: mobile draft tags are AI-sourced provenance.
        let ai_sourced: i64 = v
            .conn
            .query_row(
                "SELECT COUNT(*) FROM object_tags WHERE object_id = ?1 AND source = 'ai'",
                [&incoming.id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(ai_sourced, 2, "D7: mobile draft tags must carry source='ai'");
    }

    /// v0.16.1: `durationMs` survives the push, and a later push that omits it (an
    /// older client, or any edit that doesn't re-send it) must COALESCE rather than
    /// blank the stored value — the phone is the only writer of this column.
    #[test]
    fn v0_16_1_upsert_stores_duration_and_never_clears_it() {
        let v = TestVault::new();
        let id = uuid::Uuid::now_v7().to_string();
        let with_duration = IncomingObject {
            id: id.clone(),
            r#type: "voice_memo".to_string(),
            content: Some("transcript".to_string()),
            source: "capture_stream".to_string(),
            created_at: 100,
            modified_at: 100,
            duration_ms: Some(42_000),
            ..Default::default()
        };
        let stored = upsert_object_core(&v.conn, &with_duration).unwrap();
        assert_eq!(stored.duration_ms, Some(42_000));

        let without = IncomingObject {
            modified_at: 200,
            duration_ms: None,
            ..with_duration
        };
        let after = upsert_object_core(&v.conn, &without).unwrap();
        assert_eq!(
            after.duration_ms,
            Some(42_000),
            "a push that omits durationMs must not blank the stored length"
        );
    }

    /// v0.37 (ADR-0060): the phone's push carries a memo's speech languages
    /// (`speechLanguages`, fixed at capture); the desktop stores them and the transcribe job
    /// decodes in them. A push without the field (an older phone, a later rename) never
    /// clears them, and a memo that never had them decodes in English as before.
    #[test]
    fn v0_37_the_push_stores_a_memo_speech_languages() {
        let v = TestVault::new();
        let stored = |id: &str| -> Option<String> {
            v.conn.query_row("SELECT speech_languages FROM objects WHERE id = ?1", [id], |r| r.get(0)).unwrap()
        };
        // The wire format, so the camelCase field name is what is tested.
        let push = |id: &str, modified_at: i64, langs: Option<&str>| -> IncomingObject {
            let field = langs.map(|l| format!(r#","speechLanguages":{l}"#)).unwrap_or_default();
            serde_json::from_str(&format!(
                r#"{{"id":"{id}","type":"voice_memo","title":null,"content":null,"source":"capture_stream","createdAt":100,"modifiedAt":{modified_at}{field}}}"#
            ))
            .unwrap()
        };

        let both = uuid::Uuid::now_v7().to_string();
        upsert_object_core(&v.conn, &push(&both, 100, Some(r#"["en","hi"]"#))).unwrap();
        assert_eq!(stored(&both).as_deref(), Some(r#"["en","hi"]"#));
        assert_eq!(crate::jobs::memo_decode_language(&v.conn, &both).unwrap(), "auto");
        // A later push that omits the field keeps them (COALESCE).
        upsert_object_core(&v.conn, &push(&both, 200, None)).unwrap();
        assert_eq!(stored(&both).as_deref(), Some(r#"["en","hi"]"#), "an omitted field must not clear them");

        let hindi = uuid::Uuid::now_v7().to_string();
        upsert_object_core(&v.conn, &push(&hindi, 100, Some(r#"["hi"]"#))).unwrap();
        assert_eq!(crate::jobs::memo_decode_language(&v.conn, &hindi).unwrap(), "hi");

        // An older phone sends nothing: NULL, decoded in English as before.
        let old = uuid::Uuid::now_v7().to_string();
        upsert_object_core(&v.conn, &push(&old, 100, None)).unwrap();
        assert_eq!(stored(&old), None);
        assert_eq!(crate::jobs::memo_decode_language(&v.conn, &old).unwrap(), "en");

        // Junk is never stored as a language list.
        let junk = uuid::Uuid::now_v7().to_string();
        upsert_object_core(&v.conn, &push(&junk, 100, Some(r#"["EN","x y"]"#))).unwrap();
        assert_eq!(stored(&junk), None);
    }

    /// v0.18.2: a link's comment is user content — separate from the title, readable
    /// on every path that renders a bookmark, and never clobbered by a push that
    /// simply doesn't carry one.
    #[test]
    fn v0_18_2_bookmark_comment_round_trips_and_is_never_blanked_by_a_push() {
        let v = TestVault::new();
        let id = uuid::Uuid::now_v7().to_string();
        let pushed = IncomingObject {
            id: id.clone(),
            r#type: "bookmark".to_string(),
            title: Some("Ferrari strategy".to_string()),
            content: Some("https://example.com/a".to_string()),
            source: "capture_stream".to_string(),
            created_at: 100,
            modified_at: 100,
            comment: Some("the pit-stop maths in §3 is the interesting bit".to_string()),
            ..Default::default()
        };
        upsert_object_core(&v.conn, &pushed).unwrap();

        // `get_object` backs the Inspector — it must carry the comment, and the
        // title must be untouched by it (they are different fields, the whole point).
        let got = fetch_one(&v.conn, &id).unwrap();
        assert_eq!(got.title.as_deref(), Some("Ferrari strategy"));
        assert_eq!(
            got.ext_bookmark.as_ref().and_then(|b| b.comment.as_deref()),
            Some("the pit-stop maths in §3 is the interesting bit"),
        );

        // A stale push cannot replace the comment or move the stored revision backwards.
        let stale = IncomingObject { id: id.clone(), r#type: "bookmark".into(), modified_at: 99, comment: Some("stale".into()), ..Default::default() };
        upsert_object_core(&v.conn, &stale).unwrap();
        assert_eq!(bookmark_comment(&v.conn, &id).unwrap().as_deref(), Some("the pit-stop maths in §3 is the interesting bit"));
        let revision: i64 = v.conn.query_row("SELECT modified_at FROM objects WHERE id = ?1", [&id], |r| r.get(0)).unwrap();
        assert_eq!(revision, pushed.modified_at);

        // A later push with no comment field must not wipe it (same rule as duration).
        let without = IncomingObject { modified_at: 200, comment: None, ..pushed };
        upsert_object_core(&v.conn, &without).unwrap();
        assert_eq!(
            fetch_one(&v.conn, &id).unwrap().ext_bookmark.and_then(|b| b.comment).as_deref(),
            Some("the pit-stop maths in §3 is the interesting bit"),
            "a push that omits the comment must not blank it",
        );

        // v0.31.17: but an empty one is the phone's explicit clear, and it does.
        let cleared = IncomingObject { modified_at: 250, comment: Some(String::new()), ..without };
        upsert_object_core(&v.conn, &cleared).unwrap();
        assert_eq!(
            fetch_one(&v.conn, &id).unwrap().ext_bookmark.and_then(|b| b.comment),
            None,
            "a comment cleared on the phone must clear on the desktop",
        );
        set_bookmark_comment_core(&v.conn, &id, Some("the pit-stop maths in §3 is the interesting bit")).unwrap();

        // Clearing is explicit, and stores no empty-string row.
        set_bookmark_comment_core(&v.conn, &id, Some("   ")).unwrap();
        assert_eq!(fetch_one(&v.conn, &id).unwrap().ext_bookmark.and_then(|b| b.comment), None);
        let rows: i64 = v
            .conn
            .query_row("SELECT COUNT(*) FROM object_ext_bookmark WHERE object_id = ?1", [&id], |r| r.get(0))
            .unwrap();
        assert_eq!(rows, 0, "a blank comment deletes the row rather than storing \"\"");
    }

    #[test]
    fn bookmark_comment_local_edit_advances_a_future_revision() {
        let v = TestVault::new();
        let id = crate::test_support::make_object(&v.conn, "bookmark", "");
        let future = now_ms() + 1_000_000;
        v.conn.execute("UPDATE objects SET modified_at = ?1 WHERE id = ?2", params![future, id]).unwrap();
        set_bookmark_comment_core(&v.conn, &id, Some("desktop edit")).unwrap();
        let revision: i64 = v.conn.query_row("SELECT modified_at FROM objects WHERE id = ?1", [&id], |r| r.get(0)).unwrap();
        assert_eq!(revision, future + 1);
    }

    /// v0.31.3: the row can also hold the page's description. Clearing the comment keeps
    /// the description (and the row); a description-only row reads as "no comment" on
    /// every path; and a comment change re-embeds the bookmark, because the comment is
    /// now part of its embedding input.
    #[test]
    fn v0_31_3_a_comment_and_a_page_description_share_the_row() {
        let v = TestVault::new();
        let id = crate::test_support::make_object(&v.conn, "bookmark", "");
        v.conn
            .execute("UPDATE objects SET title = NULL, content = 'https://example.com/talk' WHERE id = ?1", [&id])
            .unwrap();
        v.conn
            .execute(
                "INSERT INTO object_ext_bookmark (object_id, page_description) VALUES (?1, 'A talk on memory.')",
                [&id],
            )
            .unwrap();

        // A description-only row is not a comment, on the single and the batched path.
        assert_eq!(bookmark_comment(&v.conn, &id).unwrap(), None);
        assert!(ext_bookmarks_for_objects(&v.conn, std::slice::from_ref(&id)).unwrap().is_empty());

        let embed_jobs = || -> i64 {
            v.conn
                .query_row(
                    "SELECT COUNT(*) FROM sync_jobs WHERE object_id = ?1 AND job_type = 'embed_text' AND status = 'pending'",
                    [&id],
                    |r| r.get(0),
                )
                .unwrap()
        };
        v.conn.execute("DELETE FROM sync_jobs WHERE object_id = ?1", [&id]).unwrap();
        set_bookmark_comment_core(&v.conn, &id, Some("for the study group")).unwrap();
        assert_eq!(embed_jobs(), 1, "saving a comment re-embeds the bookmark");
        assert_eq!(bookmark_comment(&v.conn, &id).unwrap().as_deref(), Some("for the study group"));

        set_bookmark_comment_core(&v.conn, &id, None).unwrap();
        let (comment, description): (Option<String>, Option<String>) = v
            .conn
            .query_row(
                "SELECT comment, page_description FROM object_ext_bookmark WHERE object_id = ?1",
                [&id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!((comment, description.as_deref()), (None, Some("A talk on memory.")), "clearing keeps the description");

        v.conn.execute("UPDATE object_ext_bookmark SET page_description = NULL WHERE object_id = ?1", [&id]).unwrap();
        set_bookmark_comment_core(&v.conn, &id, None).unwrap();
        let rows: i64 = v
            .conn
            .query_row("SELECT COUNT(*) FROM object_ext_bookmark WHERE object_id = ?1", [&id], |r| r.get(0))
            .unwrap();
        assert_eq!(rows, 0, "with neither left, the row goes");
    }

    /// v0.18.2: the bug class v0.17's stress test found — an ext field a card reads
    /// but only the sync pull populates. The canvas list feeds `BookmarkCard`.
    #[test]
    fn v0_18_2_canvas_listing_attaches_bookmark_comments() {
        let v = TestVault::new();
        let canvas_id = crate::commands::canvas::ensure_inbox(&v.conn).unwrap();
        let link = insert_object(
            &v.conn,
            &NewObject {
                r#type: "bookmark".to_string(),
                title: None,
                content: Some("https://example.com/a".to_string()),
                source: "inbox".to_string(),
                canvas_id: Some(canvas_id.clone()),
                canvas_x: Some(10.0),
                canvas_y: Some(10.0),
                content_format: None,
            },
        )
        .unwrap();
        let note = make_object(&v.conn, "note", "not a link");
        v.conn
            .execute("UPDATE objects SET canvas_id = ?1 WHERE id = ?2", params![canvas_id, note])
            .unwrap();
        set_bookmark_comment_core(&v.conn, &link, Some("worth re-reading")).unwrap();

        let listed =
            crate::commands::canvas::list_canvas_objects_core(&v.conn, v.vault_path(), &canvas_id).unwrap();
        let card = listed.iter().find(|c| c.object.id == link).expect("link card");
        assert_eq!(
            card.object.ext_bookmark.as_ref().and_then(|b| b.comment.as_deref()),
            Some("worth re-reading"),
        );
        let other = listed.iter().find(|c| c.object.id == note).expect("note card");
        assert!(other.object.ext_bookmark.is_none(), "a note must never get a bookmark ext");
    }

    /// v0.12 D5: once the desktop pass has refined an object (`ai_enriched_by='desktop'`),
    /// a stale/retried mobile_draft push must not downgrade it — desktop wins on conflict.
    #[test]
    fn v0_12_upsert_never_downgrades_desktop_refined_object() {
        let v = TestVault::new();
        let id = uuid::Uuid::now_v7().to_string();
        let draft = IncomingObject {
            id: id.clone(),
            r#type: "voice_memo".to_string(),
            title: Some("Voice memo".to_string()),
            content: Some("transcript".to_string()),
            source: "capture_stream".to_string(),
            created_at: 100,
            modified_at: 100,
            ai_title: Some("Draft title".to_string()),
            ai_enriched_by: Some("mobile_draft".to_string()),
            draft_tags: Some(vec!["draft-tag".to_string()]),
            ..Default::default()
        };
        upsert_object_core(&v.conn, &draft).unwrap(); // draft-tag applied here, correctly (still mobile_draft)

        // Desktop refines it (bypasses the HTTP layer, mirrors drain_title_summary +
        // suggest_tags_pass's replace-not-merge step, which clears the ungrounded
        // draft tag before applying its own grounded pick and flipping the state).
        v.conn.execute("DELETE FROM object_tags WHERE object_id = ?1", [&id]).unwrap();
        v.conn
            .execute(
                "UPDATE objects SET ai_title = 'Refined title', ai_enriched_by = 'desktop' WHERE id = ?1",
                [&id],
            )
            .unwrap();

        // A stale retry of the original mobile_draft push arrives late (same modified_at, so LWW alone wouldn't reject it).
        let result = upsert_object_core(&v.conn, &draft).unwrap();
        assert_eq!(result.ai_title.as_deref(), Some("Refined title"), "desktop refinement must survive a stale mobile_draft retry");
        assert_eq!(result.ai_enriched_by.as_deref(), Some("desktop"));

        let tag_count: i64 = v
            .conn
            .query_row(
                "SELECT COUNT(*) FROM object_tags ot JOIN tags t ON t.id = ot.tag_id \
                 WHERE ot.object_id = ?1 AND t.name = 'draft-tag'",
                [&id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(tag_count, 0, "a stale draft-tag push must not re-apply once the object is desktop-refined");
    }

    // --- v0.31.10 (ADR-0049): the phone drafts a short memo, the desktop finalises it ---

    /// A voice memo push as the phone sends it; `by` is its `transcriptBy`.
    fn memo_push(id: &str, modified_at: i64, words: &str, by: Option<&str>) -> IncomingObject {
        IncomingObject {
            id: id.to_string(),
            r#type: "voice_memo".to_string(),
            title: Some("Voice memo (0:05)".to_string()),
            content: Some(crate::jobs::wrap_plain_text(words)),
            source: "capture_stream".to_string(),
            created_at: 100,
            modified_at,
            duration_ms: Some(5_000),
            transcript_by: by.map(str::to_string),
            ..Default::default()
        }
    }

    fn jobs_of(conn: &Connection, id: &str, job_type: &str) -> i64 {
        conn.query_row(
            "SELECT COUNT(*) FROM sync_jobs WHERE object_id = ?1 AND job_type = ?2 AND status = 'pending'",
            params![id, job_type],
            |r| r.get(0),
        )
        .unwrap()
    }

    fn upload_audio(v: &TestVault, object_id: &str) {
        // v0.31.21: the two halves the streaming upload uses, in its order.
        let id = uuid::Uuid::now_v7().to_string();
        let (rel, abs) =
            crate::commands::attachments::attachment_dest(v.vault_path(), &id, "audio/mp4").unwrap();
        std::fs::write(&abs, b"not really aac").unwrap();
        crate::commands::attachments::record_attachment(&v.conn, &id, object_id, &rel, &abs, "audio/mp4")
            .unwrap();
    }

    /// Exit criterion 6: a draft push arriving after the desktop wrote never brings the
    /// draft back, even with a later `modifiedAt` (the phone's title step finishing
    /// late), and a push from an older build that omits `transcriptBy` doesn't either.
    /// The rest of the push still applies.
    #[test]
    fn v0_31_10_a_later_draft_push_never_replaces_the_desktop_transcript() {
        let v = TestVault::new();
        let id = uuid::Uuid::now_v7().to_string();
        upsert_object_core(&v.conn, &memo_push(&id, 100, "I'm going to go.", Some("mobile_draft"))).unwrap();
        crate::jobs::write_desktop_transcript(&v.conn, &id, "Queue growth test. Water the fern.", now_ms())
            .unwrap();
        let desktop = fetch_one(&v.conn, &id).unwrap();
        assert_eq!(desktop.transcript_by.as_deref(), Some("desktop"));

        let mut late = memo_push(&id, desktop.modified_at + 60_000, "I'm going to go.", Some("mobile_draft"));
        late.title = Some("Fern reminder".to_string());
        let after = upsert_object_core(&v.conn, &late).unwrap();
        assert_eq!(after.content, desktop.content, "the draft must not come back");
        assert_eq!(after.transcript_by.as_deref(), Some("desktop"));
        assert_eq!(after.title.as_deref(), Some("Fern reminder"), "the newer push's other fields still apply");

        let old_build = memo_push(&id, after.modified_at + 1, "I'm going to go.", None);
        let after = upsert_object_core(&v.conn, &old_build).unwrap();
        assert_eq!(after.content, desktop.content, "an absent transcriptBy is treated as a draft");
        assert_eq!(after.transcript_by.as_deref(), Some("desktop"));

        // A 'user' transcript is kept the same way, and a plain final push (NULL on a
        // row that is NULL) still replaces content under ordinary last-write-wins.
        v.conn.execute("UPDATE objects SET transcript_by = 'user' WHERE id = ?1", [&id]).unwrap();
        let after = upsert_object_core(&v.conn, &memo_push(&id, after.modified_at + 1, "x", Some("mobile_draft")))
            .unwrap();
        assert_eq!(after.content, desktop.content);
        assert_eq!(after.transcript_by.as_deref(), Some("user"));

        let other = uuid::Uuid::now_v7().to_string();
        upsert_object_core(&v.conn, &memo_push(&other, 100, "first", None)).unwrap();
        let replaced = upsert_object_core(&v.conn, &memo_push(&other, 200, "second", None)).unwrap();
        assert_eq!(replaced.content.as_deref(), Some(crate::jobs::wrap_plain_text("second").as_str()));
        assert_eq!(replaced.transcript_by, None);
    }

    /// The `transcribe` job is enqueued once the audio is on the desktop, and not
    /// before; a second upload or re-push doesn't duplicate it; a re-push after the
    /// audio arrived enqueues it too; a final (full-window) memo gets none.
    #[test]
    fn v0_31_10_a_draft_is_transcribed_once_its_audio_arrives() {
        let v = TestVault::new();
        let id = uuid::Uuid::now_v7().to_string();
        upsert_object_core(&v.conn, &memo_push(&id, 100, "draft words", Some("mobile_draft"))).unwrap();
        assert_eq!(jobs_of(&v.conn, &id, "transcribe"), 0, "no audio yet, nothing to transcribe");

        upload_audio(&v, &id);
        assert_eq!(jobs_of(&v.conn, &id, "transcribe"), 1, "the audio upload enqueues it");
        upload_audio(&v, &id);
        upsert_object_core(&v.conn, &memo_push(&id, 200, "draft words", Some("mobile_draft"))).unwrap();
        assert_eq!(jobs_of(&v.conn, &id, "transcribe"), 1, "enqueued once, not per upload or push");

        // The re-push path: audio already here when the draft push lands.
        v.conn.execute("DELETE FROM sync_jobs WHERE object_id = ?1", [&id]).unwrap();
        upsert_object_core(&v.conn, &memo_push(&id, 300, "draft words", Some("mobile_draft"))).unwrap();
        assert_eq!(jobs_of(&v.conn, &id, "transcribe"), 1, "a re-push after the audio arrived enqueues it");

        // Exit criterion 3: a memo the phone did on the full window is final.
        let fin = uuid::Uuid::now_v7().to_string();
        upsert_object_core(&v.conn, &memo_push(&fin, 100, "a long memo", None)).unwrap();
        upload_audio(&v, &fin);
        upsert_object_core(&v.conn, &memo_push(&fin, 200, "a long memo", None)).unwrap();
        assert_eq!(jobs_of(&v.conn, &fin, "transcribe"), 0, "a final transcript is not redone");
    }

    /// v0.37.2 (ADR-0061): Both is retired, but a phone that has not been updated keeps
    /// capturing in it and pushing short-window drafts for weeks. A v0.37.2 desktop (whose
    /// own setting can no longer say `both`) still holds such a memo's title, transcribes it
    /// once its audio is here, replaces the draft with its own transcript, and keeps that
    /// against a late draft push: the server side of ADR-0049 is unchanged.
    #[test]
    fn v0_37_2_an_older_phones_draft_is_still_finalised() {
        let v = TestVault::new();
        let id = uuid::Uuid::now_v7().to_string();
        upsert_object_core(&v.conn, &memo_push(&id, 100, "I'm going to go.", Some("mobile_draft"))).unwrap();
        upload_audio(&v, &id);
        assert_eq!(jobs_of(&v.conn, &id, "transcribe"), 1, "the desktop transcribes the draft");
        assert_eq!(jobs_of(&v.conn, &id, "title_summary"), 0, "no title from the draft");
        assert_eq!(fetch_one(&v.conn, &id).unwrap().transcript_by.as_deref(), Some("mobile_draft"));

        crate::jobs::write_desktop_transcript(&v.conn, &id, "Queue growth test. Water the fern.", now_ms()).unwrap();
        let desktop = fetch_one(&v.conn, &id).unwrap();
        assert_eq!(desktop.transcript_by.as_deref(), Some("desktop"));
        let late = memo_push(&id, desktop.modified_at + 60_000, "I'm going to go.", Some("mobile_draft"));
        let after = upsert_object_core(&v.conn, &late).unwrap();
        assert_eq!(after.content, desktop.content, "a late draft never replaces the desktop's words");
        assert_eq!(after.transcript_by.as_deref(), Some("desktop"));

        // A new phone's push is final (no mark): nothing to redo, enriched at once.
        let fin = uuid::Uuid::now_v7().to_string();
        upsert_object_core(&v.conn, &memo_push(&fin, 100, "a short memo", None)).unwrap();
        upload_audio(&v, &fin);
        assert_eq!(jobs_of(&v.conn, &fin, "transcribe"), 0, "a Phone-mode transcript is final");
        assert_eq!(jobs_of(&v.conn, &fin, "title_summary"), 1);
    }

    /// Title, summary and embedding for a draft wait for the desktop's transcript (a
    /// final memo gets them at once), and a draft whose transcribe job failed for good
    /// is no longer held: it is enriched from the draft, with no new job beside it.
    #[test]
    fn v0_31_10_a_draft_push_holds_its_enrichment() {
        let v = TestVault::new();
        let draft = uuid::Uuid::now_v7().to_string();
        upsert_object_core(&v.conn, &memo_push(&draft, 100, "draft words", Some("mobile_draft"))).unwrap();
        upload_audio(&v, &draft);
        upsert_object_core(&v.conn, &memo_push(&draft, 200, "draft words", Some("mobile_draft"))).unwrap();
        assert_eq!(jobs_of(&v.conn, &draft, "title_summary"), 0, "no title from the draft");
        assert_eq!(jobs_of(&v.conn, &draft, "embed_text"), 0, "no embedding from the draft");

        let fin = uuid::Uuid::now_v7().to_string();
        upsert_object_core(&v.conn, &memo_push(&fin, 100, "a long memo", None)).unwrap();
        assert_eq!(jobs_of(&v.conn, &fin, "title_summary"), 1);
        assert_eq!(jobs_of(&v.conn, &fin, "embed_text"), 1);

        v.conn
            .execute(
                "UPDATE sync_jobs SET status = 'failed', last_error = 'no audio slot' \
                 WHERE object_id = ?1 AND job_type = 'transcribe'",
                [&draft],
            )
            .unwrap();
        upsert_object_core(&v.conn, &memo_push(&draft, 300, "draft words", Some("mobile_draft"))).unwrap();
        assert_eq!(jobs_of(&v.conn, &draft, "title_summary"), 1, "titled from the draft after all");
        assert_eq!(jobs_of(&v.conn, &draft, "transcribe"), 0, "no new job next to the failed one");
    }

    /// `COLS` → `row_to_object` → JSON carries the field on the Object read paths and
    /// the phone's pull, as `transcriptBy` (null when unset).
    #[test]
    fn v0_31_10_transcript_by_round_trips_through_cols() {
        let v = TestVault::new();
        let id = uuid::Uuid::now_v7().to_string();
        upsert_object_core(&v.conn, &memo_push(&id, 100, "draft words", Some("mobile_draft"))).unwrap();
        assert_eq!(fetch_one(&v.conn, &id).unwrap().transcript_by.as_deref(), Some("mobile_draft"));

        v.conn.execute("UPDATE objects SET transcript_by = 'desktop' WHERE id = ?1", [&id]).unwrap();
        let pulled = list_since_core(&v.conn, -1, "", 50).unwrap();
        let row = pulled.iter().find(|o| o.id == id).unwrap();
        assert_eq!(row.transcript_by.as_deref(), Some("desktop"));
        let listed = list_objects_core(&v.conn, Some("voice_memo")).unwrap();
        assert_eq!(listed[0].transcript_by.as_deref(), Some("desktop"));

        let json = serde_json::to_value(row).unwrap();
        assert_eq!(json["transcriptBy"], "desktop");
        let note = make_object(&v.conn, "note", "plain");
        let json = serde_json::to_value(fetch_one(&v.conn, &note).unwrap()).unwrap();
        assert!(json.get("transcriptBy").is_some_and(|b| b.is_null()), "sent as null, not omitted");
    }

    // --- v0.31.11 (ADR-0050): a memo the phone left for the desktop to transcribe ---

    /// A voice memo push as the phone sends it in `desktop` mode: no transcript, and
    /// marked `desktop_pending`.
    fn pending_push(id: &str, modified_at: i64) -> IncomingObject {
        IncomingObject { content: None, ..memo_push(id, modified_at, "", Some("desktop_pending")) }
    }

    /// The upload path, which is the usual order (the push lands first, the audio
    /// after): no job while there is nothing to transcribe, one job when the audio
    /// arrives, and still one after a second upload and a re-push. The desktop's
    /// transcript then ends the wait.
    #[test]
    fn v0_31_11_a_desktop_pending_memo_is_transcribed_when_its_audio_is_uploaded() {
        let v = TestVault::new();
        let id = uuid::Uuid::now_v7().to_string();
        let pushed = upsert_object_core(&v.conn, &pending_push(&id, 100)).unwrap();
        assert_eq!(pushed.transcript_by.as_deref(), Some("desktop_pending"));
        assert_eq!(pushed.content, None);
        assert_eq!(jobs_of(&v.conn, &id, "transcribe"), 0, "no audio yet, nothing to transcribe");

        upload_audio(&v, &id);
        assert_eq!(jobs_of(&v.conn, &id, "transcribe"), 1, "the audio upload enqueues it");
        upload_audio(&v, &id);
        upsert_object_core(&v.conn, &pending_push(&id, 200)).unwrap();
        assert_eq!(jobs_of(&v.conn, &id, "transcribe"), 1, "enqueued once, not per upload or push");
        assert_eq!(jobs_of(&v.conn, &id, "title_summary"), 0, "nothing to title until the desktop transcribes");

        crate::jobs::write_desktop_transcript(&v.conn, &id, "Water the fern.", now_ms()).unwrap();
        let done = fetch_one(&v.conn, &id).unwrap();
        assert_eq!(done.transcript_by.as_deref(), Some("desktop"), "the wait is over");
        assert_eq!(done.content.as_deref(), Some(crate::jobs::wrap_plain_text("Water the fern.").as_str()));
        assert!(done.modified_at > 200, "newer than the phone's push, so the phone's pull takes it");
    }

    /// The push path: the audio is already on the desktop when the `desktop_pending`
    /// push lands (a re-push, or the upload won the race), so the push enqueues it.
    /// Once the desktop has transcribed the memo, neither path enqueues it again.
    #[test]
    fn v0_31_11_a_desktop_pending_push_is_transcribed_when_its_audio_is_already_here() {
        let v = TestVault::new();
        let id = uuid::Uuid::now_v7().to_string();
        upsert_object_core(&v.conn, &pending_push(&id, 100)).unwrap();
        upload_audio(&v, &id);
        v.conn.execute("DELETE FROM sync_jobs WHERE object_id = ?1", [&id]).unwrap();

        upsert_object_core(&v.conn, &pending_push(&id, 200)).unwrap();
        assert_eq!(jobs_of(&v.conn, &id, "transcribe"), 1, "the push enqueues it");

        crate::jobs::write_desktop_transcript(&v.conn, &id, "Water the fern.", now_ms()).unwrap();
        assert_eq!(fetch_one(&v.conn, &id).unwrap().transcript_by.as_deref(), Some("desktop"));
        v.conn.execute("DELETE FROM sync_jobs WHERE object_id = ?1", [&id]).unwrap();
        upload_audio(&v, &id);
        upsert_object_core(&v.conn, &pending_push(&id, now_ms() + 60_000)).unwrap();
        assert_eq!(jobs_of(&v.conn, &id, "transcribe"), 0, "a transcribed memo is not redone");
    }

    /// A `desktop_pending` push carries no transcript. Arriving after the desktop
    /// wrote (the phone pushes again before it has pulled), it must not blank the
    /// transcript or put the memo back to waiting, even with a newer `modifiedAt`.
    /// The rest of the push still applies, and a `'user'` transcript is kept too.
    #[test]
    fn v0_31_11_a_desktop_pending_push_never_replaces_a_desktop_or_user_transcript() {
        let v = TestVault::new();
        let id = uuid::Uuid::now_v7().to_string();
        upsert_object_core(&v.conn, &pending_push(&id, 100)).unwrap();
        crate::jobs::write_desktop_transcript(&v.conn, &id, "Water the fern.", now_ms()).unwrap();
        let desktop = fetch_one(&v.conn, &id).unwrap();
        assert_eq!(desktop.transcript_by.as_deref(), Some("desktop"));
        assert!(desktop.content.is_some());

        let mut late = pending_push(&id, desktop.modified_at + 60_000);
        late.title = Some("Fern reminder".to_string());
        let after = upsert_object_core(&v.conn, &late).unwrap();
        assert_eq!(after.content, desktop.content, "the desktop's transcript must not be blanked");
        assert_eq!(after.transcript_by.as_deref(), Some("desktop"), "and the memo is not waiting again");
        assert_eq!(after.title.as_deref(), Some("Fern reminder"), "the newer push's other fields still apply");

        v.conn.execute("UPDATE objects SET transcript_by = 'user' WHERE id = ?1", [&id]).unwrap();
        let after = upsert_object_core(&v.conn, &pending_push(&id, after.modified_at + 1)).unwrap();
        assert_eq!(after.content, desktop.content);
        assert_eq!(after.transcript_by.as_deref(), Some("user"));

        // Not a blanket refusal: on a memo still waiting, a newer pending push applies.
        let other = uuid::Uuid::now_v7().to_string();
        upsert_object_core(&v.conn, &pending_push(&other, 100)).unwrap();
        let mut renamed = pending_push(&other, 200);
        renamed.title = Some("Voice memo (0:07)".to_string());
        let after = upsert_object_core(&v.conn, &renamed).unwrap();
        assert_eq!(after.title.as_deref(), Some("Voice memo (0:07)"));
        assert_eq!(after.transcript_by.as_deref(), Some("desktop_pending"));
    }

    // --- v0.31.31: the user edits a memo's transcript (v0.18 D4's own save path) ---

    fn content_text_of(conn: &Connection, id: &str) -> Option<String> {
        conn.query_row("SELECT content_text FROM objects WHERE id = ?1", [id], |r| r.get(0)).unwrap()
    }

    /// The edit is the user's: one paragraph per line, `'user'`, a newer `modified_at`,
    /// search text refreshed at once, and the memo's title untouched (the bug that kept
    /// the transcript read-only in v0.18). A pending desktop transcribe is dropped.
    #[test]
    fn v0_31_31_an_edited_transcript_is_the_users_and_keeps_the_title() {
        let v = TestVault::new();
        let id = uuid::Uuid::now_v7().to_string();
        let mut push = memo_push(&id, 100, "I'm going to go.", Some("mobile_draft"));
        push.title = Some("Fern reminder".to_string());
        upsert_object_core(&v.conn, &push).unwrap();
        upload_audio(&v, &id);
        assert_eq!(jobs_of(&v.conn, &id, "transcribe"), 1);

        let edited =
            set_memo_transcript_core(&v.conn, &id, "Queue growth test.\n\n  Water the fern.  \n", 50).unwrap();
        assert_eq!(
            edited.content.as_deref(),
            Some(crate::jobs::wrap_paragraphs(&["Queue growth test.", "Water the fern."]).as_str())
        );
        assert_eq!(edited.transcript_by.as_deref(), Some("user"));
        assert_eq!(edited.title.as_deref(), Some("Fern reminder"), "the title is never touched");
        assert_eq!(edited.modified_at, 101, "newer than the phone's push even with a clock behind it");
        assert!(content_text_of(&v.conn, &id).unwrap_or_default().contains("Water the fern."));
        assert_eq!(jobs_of(&v.conn, &id, "transcribe"), 0, "a transcribe could only be thrown away now");
        assert_eq!(jobs_of(&v.conn, &id, "embed_text"), 1, "the held embedding is released");
    }

    /// v0.31.31 (1b): an edit re-makes the AI title and summary even when the desktop
    /// already wrote them, and clears the timings (ADR-0054).
    #[test]
    fn v0_31_31_a_desktop_edit_retitles_and_clears_the_timings() {
        let v = TestVault::new();
        let id = uuid::Uuid::now_v7().to_string();
        upsert_object_core(&v.conn, &memo_push(&id, 100, "Water the firm.", None)).unwrap();
        v.conn
            .execute(
                "UPDATE objects SET ai_title = 'Firm watering', ai_enriched_by = 'desktop', \
                   transcript_segments = '[{\"startMs\":0,\"endMs\":900,\"text\":\"Water the firm.\"}]' WHERE id = ?1",
                [&id],
            )
            .unwrap();
        v.conn.execute("DELETE FROM sync_jobs WHERE object_id = ?1", [&id]).unwrap();
        let edited = set_memo_transcript_core(&v.conn, &id, "Water the fern.", now_ms()).unwrap();
        assert_eq!(jobs_of(&v.conn, &id, "title_summary"), 1, "titled again from the corrected words");
        assert_eq!(edited.transcript_segments, None, "an edit has no timings");
        assert_eq!(edited.title.as_deref(), Some("Voice memo (0:05)"), "the title stays");
    }

    fn timed(words: &str) -> Option<Option<Vec<crate::models::TranscriptSegment>>> {
        Some(Some(vec![crate::models::TranscriptSegment { start_ms: 0, end_ms: 900, text: words.to_string() }]))
    }

    /// v0.31.31 (ADR-0054): segments travel with the transcript they time — set by a push
    /// that sends them, kept by one that doesn't, cleared by `null` or by a `'user'` push,
    /// and kept with the desktop's transcript when a draft push is refused.
    #[test]
    fn v0_31_31_a_push_carries_segments_with_its_transcript() {
        let v = TestVault::new();
        let id = uuid::Uuid::now_v7().to_string();
        let segs = |o: &TesseractObject| o.transcript_segments.clone().map(|s| s.len());
        let first = IncomingObject { transcript_segments: timed("Water the fern."), ..memo_push(&id, 100, "Water the fern.", None) };
        assert_eq!(segs(&upsert_object_core(&v.conn, &first).unwrap()), Some(1));
        let rename = memo_push(&id, 200, "Water the fern.", None);
        assert_eq!(segs(&upsert_object_core(&v.conn, &rename).unwrap()), Some(1), "an older phone sends none: kept");
        let cleared = IncomingObject { transcript_segments: Some(None), ..memo_push(&id, 300, "Water the fern.", None) };
        assert_eq!(segs(&upsert_object_core(&v.conn, &cleared).unwrap()), None, "null clears");

        let draft_id = uuid::Uuid::now_v7().to_string();
        let draft = IncomingObject { transcript_segments: timed("draft"), ..memo_push(&draft_id, 100, "draft", Some("mobile_draft")) };
        upsert_object_core(&v.conn, &draft).unwrap();
        // v0.31.33: the desktop's transcript comes without timings; its timing job adds
        // them later (`memo_timings::apply`, over the words it read).
        crate::jobs::write_desktop_transcript(&v.conn, &draft_id, "Water the fern.", now_ms()).unwrap();
        assert_eq!(fetch_one(&v.conn, &draft_id).unwrap().transcript_segments, None, "the draft's timings left with its words");
        let words = fetch_one(&v.conn, &draft_id).unwrap().content.unwrap();
        assert!(crate::memo_timings::apply(
            &v.conn,
            &draft_id,
            &words,
            None,
            &[crate::models::TranscriptSegment { start_ms: 0, end_ms: 1200, text: "Water the fern.".into() }],
        )
        .unwrap());
        let late = IncomingObject {
            transcript_segments: timed("draft"),
            ..memo_push(&draft_id, now_ms() + 60_000, "draft", Some("mobile_draft"))
        };
        let kept = upsert_object_core(&v.conn, &late).unwrap();
        assert_eq!(kept.transcript_segments.unwrap()[0].end_ms, 1200, "the desktop's timings stay with its words");

        let user = IncomingObject { transcript_segments: timed("x"), ..memo_push(&draft_id, now_ms() + 120_000, "Edited.", Some("user")) };
        let after = upsert_object_core(&v.conn, &user).unwrap();
        assert_eq!(after.transcript_by.as_deref(), Some("user"), "a phone edit replaces a desktop transcript");
        assert_eq!(after.transcript_segments, None, "and has no timings");
    }

    /// v0.31.31 (1a, 1b): a transcript the user edited on the phone is applied, re-titled
    /// once and its pending transcribe dropped; a later rename that re-sends the same
    /// words asks for nothing.
    #[test]
    fn v0_31_31_a_phone_edit_is_applied_and_retitled_once() {
        let v = TestVault::new();
        let id = uuid::Uuid::now_v7().to_string();
        upsert_object_core(&v.conn, &memo_push(&id, 100, "I'm going to go.", Some("mobile_draft"))).unwrap();
        upload_audio(&v, &id);
        v.conn.execute("UPDATE objects SET ai_title = 'Going', ai_enriched_by = 'desktop' WHERE id = ?1", [&id]).unwrap();
        assert_eq!(jobs_of(&v.conn, &id, "transcribe"), 1);

        let edit = memo_push(&id, 200, "Water the fern.", Some("user"));
        let after = upsert_object_core(&v.conn, &edit).unwrap();
        assert_eq!(after.content.as_deref(), Some(crate::jobs::wrap_plain_text("Water the fern.").as_str()));
        assert_eq!(after.title.as_deref(), Some("Voice memo (0:05)"), "the push's own title, not one made from the words");
        assert_eq!(jobs_of(&v.conn, &id, "title_summary"), 1);
        assert_eq!(jobs_of(&v.conn, &id, "transcribe"), 0);

        v.conn.execute("UPDATE sync_jobs SET status = 'done' WHERE object_id = ?1", [&id]).unwrap();
        let rename = IncomingObject { title: Some("Fern".into()), ..memo_push(&id, 300, "Water the fern.", Some("user")) };
        upsert_object_core(&v.conn, &rename).unwrap();
        assert_eq!(jobs_of(&v.conn, &id, "title_summary"), 0, "same words: nothing to re-title");
    }

    /// ADR-0049: nothing automatic overwrites a user transcript — not the desktop's own
    /// transcribe job, not a draft push, not a push from an older build, whatever their
    /// `modifiedAt`.
    #[test]
    fn v0_31_31_nothing_automatic_overwrites_an_edited_transcript() {
        let v = TestVault::new();
        let id = uuid::Uuid::now_v7().to_string();
        upsert_object_core(&v.conn, &memo_push(&id, 100, "I'm going to go.", Some("mobile_draft"))).unwrap();
        let edited = set_memo_transcript_core(&v.conn, &id, "Water the fern.", now_ms()).unwrap();

        crate::jobs::write_desktop_transcript(&v.conn, &id, "Water the firm.", now_ms() + 1).unwrap();
        let after = fetch_one(&v.conn, &id).unwrap();
        assert_eq!(after.content, edited.content, "the desktop's transcript job writes nothing");
        assert_eq!(after.transcript_by.as_deref(), Some("user"));

        for by in [Some("mobile_draft"), Some("desktop_pending"), None] {
            let push = memo_push(&id, after.modified_at + 60_000, "I'm going to go.", by);
            let after = upsert_object_core(&v.conn, &push).unwrap();
            assert_eq!(after.content, edited.content, "a {by:?} push keeps the user's words");
            assert_eq!(after.transcript_by.as_deref(), Some("user"));
        }
    }

    /// Saving the words already stored writes nothing: the machine's transcript must not
    /// become the user's, and the memo isn't re-dated.
    #[test]
    fn v0_31_31_saving_the_same_words_writes_nothing() {
        let v = TestVault::new();
        let id = uuid::Uuid::now_v7().to_string();
        upsert_object_core(&v.conn, &memo_push(&id, 100, "Water the fern.", None)).unwrap();
        let same = set_memo_transcript_core(&v.conn, &id, "  Water the fern.\n\n", now_ms()).unwrap();
        assert_eq!(same.transcript_by, None);
        assert_eq!(same.modified_at, 100);
        assert_eq!(same.content.as_deref(), Some(crate::jobs::wrap_plain_text("Water the fern.").as_str()));
    }

    /// Only a live voice memo takes an edit, and never an empty one.
    #[test]
    fn v0_31_31_only_a_live_memo_takes_a_non_empty_edit() {
        let v = TestVault::new();
        let note = make_object(&v.conn, "note", "plain");
        assert!(set_memo_transcript_core(&v.conn, &note, "words", now_ms()).is_err());
        assert!(set_memo_transcript_core(&v.conn, "no-such-id", "words", now_ms()).is_err());

        let id = uuid::Uuid::now_v7().to_string();
        upsert_object_core(&v.conn, &memo_push(&id, 100, "Water the fern.", None)).unwrap();
        assert!(set_memo_transcript_core(&v.conn, &id, " \n\n  ", now_ms()).is_err());
        assert_eq!(fetch_one(&v.conn, &id).unwrap().transcript_by, None, "a refused edit writes nothing");

        delete_object_core(&v.conn, &id).unwrap();
        assert!(set_memo_transcript_core(&v.conn, &id, "words", now_ms()).is_err());
    }

    /// One paragraph is byte-for-byte `wrap_plain_text`'s document, and `doc_paragraphs`
    /// reads back what `wrap_paragraphs` wrote (marks split into several text nodes
    /// read as one run of words; empty blocks are dropped).
    #[test]
    fn v0_31_31_paragraph_docs_match_the_plain_text_shape() {
        use crate::jobs::{doc_paragraphs, wrap_paragraphs, wrap_plain_text};
        assert_eq!(wrap_paragraphs(&["Water the fern."]), wrap_plain_text("Water the fern."));
        assert_eq!(wrap_paragraphs(&["", "  "]), wrap_plain_text(""));
        let two = wrap_paragraphs(&[" One. ", "", "Two."]);
        assert_eq!(doc_paragraphs(&two), vec!["One.", "Two."]);
        let marked = r#"{"type":"doc","content":[{"type":"paragraph","content":[
            {"type":"text","text":"Water the "},{"type":"text","marks":[{"type":"bold"}],"text":"fern"},
            {"type":"text","text":"."}]},{"type":"paragraph","content":[]}]}"#;
        assert_eq!(doc_paragraphs(marked), vec!["Water the fern."]);
        assert_eq!(doc_paragraphs("not json"), vec!["not json"]);
    }

    #[test]
    fn v0_10_patch_core_always_bumps_modified_at() {
        let v = TestVault::new();
        let id = make_object(&v.conn, "note", "A");
        v.conn.execute("UPDATE objects SET modified_at = 1 WHERE id = ?1", [&id]).unwrap();

        let before = now_ms();
        let patched = patch_object_core(&v.conn, &id, &ObjectPatch::default()).unwrap();
        assert!(patched.modified_at >= before, "D11: the shared PATCH body always stamps modified_at, even with no fields set");
    }

    // --- v0.15 Part A2: list_since_core's tags/ext attach pass ---

    #[test]
    fn v0_15_list_since_core_includes_tags_and_task_ext() {
        let v = TestVault::new();
        let task_id = insert_object(
            &v.conn,
            &NewObject {
                r#type: "task".to_string(),
                title: Some("Ship v0.15".to_string()),
                content: None,
                source: "test".to_string(),
                canvas_id: None,
                canvas_x: None,
                canvas_y: None,
                content_format: None,
            },
        )
        .unwrap();
        v.conn
            .execute(
                "INSERT INTO object_ext_task (object_id, status, due_date) VALUES (?1, 'todo', 12345)",
                [&task_id],
            )
            .unwrap();
        crate::commands::tags::add_tag_core(&v.conn, &task_id, "ferrari").unwrap();
        let note_id = make_object(&v.conn, "note", "Untagged");

        let rows = list_since_core(&v.conn, -1, "", 10).unwrap();

        let task = rows.iter().find(|o| o.id == task_id).unwrap();
        let tags = task.tags.as_ref().expect("tags must be Some, even if empty");
        assert_eq!(tags.iter().map(|t| t.name.as_str()).collect::<Vec<_>>(), vec!["ferrari"]);
        let ext = task.ext_task.as_ref().expect("task ext row must be attached");
        assert_eq!(ext.status, "todo");
        assert_eq!(ext.due_date, Some(12345));
        assert!(task.ext_contact.is_none(), "a task object must never get a contact ext");

        let note = rows.iter().find(|o| o.id == note_id).unwrap();
        assert_eq!(
            note.tags.as_ref().expect("untagged object still gets Some(vec![])").len(),
            0,
            "empty, not None — so a tag removal on desktop can still be reconciled on the phone"
        );
        assert!(note.ext_task.is_none(), "a plain note must never get a task ext");
    }

    #[test]
    fn v0_15_list_since_core_includes_contact_ext() {
        let v = TestVault::new();
        let contact_id = insert_object(
            &v.conn,
            &NewObject {
                r#type: "contact".to_string(),
                title: Some("Jane".to_string()),
                content: None,
                source: "test".to_string(),
                canvas_id: None,
                canvas_x: None,
                canvas_y: None,
                content_format: None,
            },
        )
        .unwrap();
        v.conn
            .execute(
                "INSERT INTO object_ext_contact (object_id, email, phone, handle) VALUES (?1, 'jane@example.com', NULL, '@jane')",
                [&contact_id],
            )
            .unwrap();

        let rows = list_since_core(&v.conn, -1, "", 10).unwrap();
        let contact = rows.iter().find(|o| o.id == contact_id).unwrap();
        let ext = contact.ext_contact.as_ref().expect("contact ext row must be attached");
        assert_eq!(ext.email.as_deref(), Some("jane@example.com"));
        assert_eq!(ext.phone, None);
        assert_eq!(ext.handle.as_deref(), Some("@jane"));
        assert!(contact.ext_task.is_none(), "a contact object must never get a task ext");
    }

    /// The N+1-avoidance batching is the part most likely to introduce a
    /// HashMap-keying bug — assert two objects' distinct tag sets never leak onto
    /// each other in one `list_since_core` call.
    #[test]
    fn v0_15_list_since_core_batched_tags_do_not_cross_contaminate() {
        let v = TestVault::new();
        let a = make_object(&v.conn, "note", "A");
        let b = make_object(&v.conn, "note", "B");
        crate::commands::tags::add_tag_core(&v.conn, &a, "alpha").unwrap();
        crate::commands::tags::add_tag_core(&v.conn, &b, "beta").unwrap();

        let rows = list_since_core(&v.conn, -1, "", 10).unwrap();
        let obj_a = rows.iter().find(|o| o.id == a).unwrap();
        let obj_b = rows.iter().find(|o| o.id == b).unwrap();
        let names_a: Vec<&str> = obj_a.tags.as_ref().unwrap().iter().map(|t| t.name.as_str()).collect();
        let names_b: Vec<&str> = obj_b.tags.as_ref().unwrap().iter().map(|t| t.name.as_str()).collect();
        assert_eq!(names_a, vec!["alpha"]);
        assert_eq!(names_b, vec!["beta"]);
    }

    /// v0.31.30 (ADR-0053): a phone push whose draft tags the desktop links comes back
    /// on the next pull, so the phone's `object_tags` holds them too. A cursor taken just
    /// before the push must see the row.
    #[test]
    fn v0_31_30_a_pushed_draft_with_tags_rides_the_next_pull() {
        let v = TestVault::new();
        let cursor = now_ms();
        let incoming = IncomingObject {
            id: uuid::Uuid::now_v7().to_string(),
            r#type: "voice_memo".to_string(),
            source: "capture_stream".to_string(),
            created_at: 100,
            modified_at: 100,
            ai_enriched_by: Some("mobile_draft".to_string()),
            draft_tags: Some(vec!["F1".to_string()]),
            ..Default::default()
        };
        upsert_object_core(&v.conn, &incoming).unwrap();
        let pulled = list_since_core(&v.conn, cursor, "", 10).unwrap();
        let row = pulled.iter().find(|o| o.id == incoming.id).expect("the pushed draft rides the pull");
        let names: Vec<&str> = row.tags.as_ref().unwrap().iter().map(|t| t.name.as_str()).collect();
        assert_eq!(names, vec!["f1"]);

        // Pushed again unchanged: nothing new is linked, so nothing moves.
        let before = watermark_of(&v.conn, &incoming.id).unwrap();
        upsert_object_core(&v.conn, &incoming).unwrap();
        assert_eq!(watermark_of(&v.conn, &incoming.id).unwrap(), before);
    }

    /// v0.31.30 (ADR-0053): **every function that inserts or deletes `object_tags` rows
    /// calls `touch_tag_links` or `touch_tag_members`.** Read from the source, so a new
    /// tag-link writer that forgets the bump fails here instead of leaving phones with
    /// old tags. Test modules and comment lines are skipped.
    #[test]
    fn v0_31_30_every_tag_link_writer_moves_synced_at() {
        fn rust_files(dir: &std::path::Path, out: &mut Vec<std::path::PathBuf>) {
            for entry in std::fs::read_dir(dir).unwrap() {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    rust_files(&path, out);
                } else if path.extension().is_some_and(|e| e == "rs") {
                    out.push(path);
                }
            }
        }
        fn is_fn_header(line: &str) -> bool {
            let t = line.trim_start();
            let t = ["pub(crate) ", "pub(super) ", "pub "].iter().fold(t, |t, p| t.strip_prefix(p).unwrap_or(t));
            let t = t.strip_prefix("async ").unwrap_or(t);
            t.starts_with("fn ")
        }
        const WRITES: [&str; 4] =
            ["INTO object_tags", "DELETE FROM object_tags", "UPDATE object_tags", "UPDATE OR IGNORE object_tags"];

        let mut files = Vec::new();
        rust_files(&std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src"), &mut files);
        let mut writers = Vec::new();
        let mut missing = Vec::new();
        for file in files {
            let text = std::fs::read_to_string(&file).unwrap();
            // Up to the test module, not the first `#[cfg(test)]`: `db/mod.rs` puts one on a
            // single helper near the top and has live code after it.
            let test_mod = text
                .match_indices("#[cfg(test)]")
                .find(|(i, m)| text[i + m.len()..].trim_start().starts_with("mod "))
                .map(|(i, _)| i);
            let live = &text[..test_mod.unwrap_or(text.len())];
            let mut chunks: Vec<(String, String)> = vec![(String::new(), String::new())];
            for line in live.lines() {
                if line.trim_start().starts_with("//") {
                    continue;
                }
                if is_fn_header(line) {
                    chunks.push((line.trim().to_string(), String::new()));
                }
                let body = &mut chunks.last_mut().unwrap().1;
                body.push_str(line);
                body.push('\n');
            }
            for (header, body) in chunks {
                if WRITES.iter().any(|w| body.contains(w)) {
                    let name = format!("{}: {header}", file.file_name().unwrap().to_string_lossy());
                    if !body.contains("touch_tag_links(") && !body.contains("touch_tag_members(") {
                        missing.push(name.clone());
                    }
                    writers.push(name);
                }
            }
        }
        // The scan must be finding the writers it exists for, or it proves nothing.
        assert!(writers.len() >= 11, "found only {} tag-link writers: {writers:#?}", writers.len());
        assert!(missing.is_empty(), "tag-link writers that don't move `synced_at` (ADR-0053): {missing:#?}");
    }

    // --- v0.37 (ADR-0058, 2026-12-08 amendment): incomplete Phone-mode transcripts ---

    fn flagged_at(conn: &Connection, id: &str) -> Option<i64> {
        conn.query_row("SELECT transcript_flagged_at FROM objects WHERE id = ?1", [id], |r| r.get(0)).unwrap()
    }

    #[test]
    fn v0_37_an_incomplete_transcript_is_stored_flagged_and_never_titled() {
        let v = TestVault::new();
        let id = uuid::Uuid::now_v7().to_string();
        upsert_object_core(&v.conn, &memo_push(&id, 100, "half a sent", Some("mobile_partial"))).unwrap();
        let o = fetch_one(&v.conn, &id).unwrap();
        assert_eq!(o.transcript_by.as_deref(), Some("mobile_partial"));
        assert!(flagged_at(&v.conn, &id).is_some(), "the auto-accept clock starts when the mark arrives");
        assert_eq!(jobs_of(&v.conn, &id, "title_summary"), 0, "no title from flagged text");
        // A title job queued before the mark is finished without a call at claim time.
        assert!(crate::jobs::title_held_for_partial(&v.conn, &id).unwrap());
        // A re-push of the same partial keeps the first sighting's time.
        let first = flagged_at(&v.conn, &id);
        upsert_object_core(&v.conn, &memo_push(&id, 101, "half a sent", Some("mobile_partial"))).unwrap();
        assert_eq!(flagged_at(&v.conn, &id), first);
    }

    #[test]
    fn v0_37_completing_or_keeping_clears_the_mark_and_titles_from_final_text() {
        let v = TestVault::new();
        // Completed: new words, no mark → flag gone, title asked for.
        let id = uuid::Uuid::now_v7().to_string();
        upsert_object_core(&v.conn, &memo_push(&id, 100, "half a sent", Some("mobile_partial"))).unwrap();
        upsert_object_core(&v.conn, &memo_push(&id, 101, "half a sentence and the rest", None)).unwrap();
        let o = fetch_one(&v.conn, &id).unwrap();
        assert_eq!(o.transcript_by, None);
        assert_eq!(flagged_at(&v.conn, &id), None);
        assert_eq!(jobs_of(&v.conn, &id, "title_summary"), 1);
        assert!(!crate::jobs::title_held_for_partial(&v.conn, &id).unwrap());

        // Kept as it is: same words, no mark → title asked for even though nothing changed.
        let kept = uuid::Uuid::now_v7().to_string();
        upsert_object_core(&v.conn, &memo_push(&kept, 100, "half a sent", Some("mobile_partial"))).unwrap();
        upsert_object_core(&v.conn, &memo_push(&kept, 101, "half a sent", None)).unwrap();
        assert_eq!(fetch_one(&v.conn, &kept).unwrap().transcript_by, None);
        assert_eq!(jobs_of(&v.conn, &kept, "title_summary"), 1);

        // Before the mark existed: cut-short text pushed as final and titled; the complete
        // re-run changes the words → the title is made again from them.
        let old = uuid::Uuid::now_v7().to_string();
        upsert_object_core(&v.conn, &memo_push(&old, 100, "half a sent", None)).unwrap();
        v.conn.execute("DELETE FROM sync_jobs WHERE object_id = ?1", [&old]).unwrap();
        v.conn
            .execute("UPDATE objects SET ai_title = 'Half', ai_enriched_by = 'desktop' WHERE id = ?1", [&old])
            .unwrap();
        upsert_object_core(&v.conn, &memo_push(&old, 101, "half a sentence and the rest", None)).unwrap();
        assert_eq!(jobs_of(&v.conn, &old, "title_summary"), 1, "a titled memo whose words changed is re-titled");
        // The same words again are no refresh.
        v.conn.execute("DELETE FROM sync_jobs WHERE object_id = ?1", [&old]).unwrap();
        upsert_object_core(&v.conn, &memo_push(&old, 102, "half a sentence and the rest", None)).unwrap();
        assert_eq!(jobs_of(&v.conn, &old, "title_summary"), 0);
    }

    #[test]
    fn v0_37_a_phone_transcript_never_takes_back_a_desktop_hand_edit() {
        let v = TestVault::new();
        let id = uuid::Uuid::now_v7().to_string();
        upsert_object_core(&v.conn, &memo_push(&id, 100, "half a sent", Some("mobile_partial"))).unwrap();
        // The user renames the memo here, long after the capture (the desktop's clock).
        v.conn
            .execute("UPDATE objects SET title = 'Mine', modified_at = 50000 WHERE id = ?1", [&id])
            .unwrap();
        // The phone's complete re-run: its clock only moved one step past the capture.
        upsert_object_core(&v.conn, &memo_push(&id, 101, "half a sentence and the rest", None)).unwrap();
        let o = fetch_one(&v.conn, &id).unwrap();
        assert_eq!(o.title.as_deref(), Some("Mine"), "the hand-typed title stays");
        assert_eq!(o.content.as_deref(), Some(crate::jobs::wrap_plain_text("half a sentence and the rest").as_str()));
        assert_eq!(o.transcript_by, None, "the mark is cleared by the complete text");
        // A late retry of the partial push changes nothing.
        upsert_object_core(&v.conn, &memo_push(&id, 100, "half a sent", Some("mobile_partial"))).unwrap();
        let o = fetch_one(&v.conn, &id).unwrap();
        assert_eq!(o.content.as_deref(), Some(crate::jobs::wrap_plain_text("half a sentence and the rest").as_str()));
        assert_eq!(o.transcript_by, None);
        // The user edits the transcript here: no phone transcript replaces it, older or newer.
        v.conn
            .execute(
                "UPDATE objects SET content = ?1, transcript_by = 'user', modified_at = 60000 WHERE id = ?2",
                params![crate::jobs::wrap_plain_text("my words"), id],
            )
            .unwrap();
        for (at, by) in [(102, Some("mobile_partial")), (103, None), (70000, Some("mobile_partial")), (70001, None)] {
            upsert_object_core(&v.conn, &memo_push(&id, at, "phone words", by)).unwrap();
            let o = fetch_one(&v.conn, &id).unwrap();
            assert_eq!(o.content.as_deref(), Some(crate::jobs::wrap_plain_text("my words").as_str()), "push at {at}");
            assert_eq!(o.transcript_by.as_deref(), Some("user"));
        }
        // And a desktop transcript is kept against a partial push.
        let other = uuid::Uuid::now_v7().to_string();
        upsert_object_core(&v.conn, &memo_push(&other, 100, "draft", Some("mobile_draft"))).unwrap();
        crate::jobs::write_desktop_transcript(&v.conn, &other, "Desktop words.", now_ms()).unwrap();
        let d = fetch_one(&v.conn, &other).unwrap();
        upsert_object_core(&v.conn, &memo_push(&other, d.modified_at + 1, "Desk", Some("mobile_partial"))).unwrap();
        let after = fetch_one(&v.conn, &other).unwrap();
        assert_eq!(after.transcript_by.as_deref(), Some("desktop"));
        assert_eq!(after.content, d.content);
    }

    fn phone_transcript_at(conn: &Connection, id: &str) -> Option<i64> {
        conn.query_row("SELECT phone_transcript_at FROM objects WHERE id = ?1", [id], |r| r.get(0)).unwrap()
    }

    fn words(conn: &Connection, id: &str) -> Option<String> {
        fetch_one(conn, id).unwrap().content
    }

    /// Review of 2026-12-09, S1 (and N3): a phone hand edit made earlier than a desktop hand
    /// edit never replaces it, even through the transcript-only update a push that loses
    /// last-write-wins still gets. Before the fix the stale `'user'` push passed that update's
    /// guard (it kept a stored `'user'` transcript only against a push that was not `'user'`).
    /// Merge of `main` (2026-12-10): the push upsert now records Note versions (ADR-0055) and,
    /// for a voice memo whose push lost last-write-wins, still applies the transcript alone
    /// (ADR-0058). Neither rule may leak into the other: a refused Note push changes nothing and
    /// records no version, and a memo's transcript-only update keeps the desktop's title and is
    /// never recorded as a Note version.
    #[test]
    fn v0_37_a_refused_note_push_records_nothing_and_a_refused_memo_push_still_takes_its_words() {
        let v = TestVault::new();
        let versions = |id: &str| -> i64 {
            v.conn
                .query_row("SELECT COUNT(*) FROM object_versions WHERE object_id = ?1", [id], |r| r.get(0))
                .unwrap()
        };
        let source = |id: &str| -> Option<String> {
            v.conn.query_row("SELECT content_source FROM objects WHERE id = ?1", [id], |r| r.get(0)).unwrap()
        };

        // A Note the desktop edited after the phone's copy: the phone's older push is refused.
        let note = crate::test_support::make_note(&v.conn, "n", &crate::jobs::wrap_plain_text("desktop body"));
        let stored = fetch_one(&v.conn, &note).unwrap();
        let (note_versions, note_source) = (versions(&note), source(&note));
        upsert_object_core(
            &v.conn,
            &IncomingObject {
                id: note.clone(),
                r#type: "note".to_string(),
                title: Some("n".to_string()),
                content: Some(crate::jobs::wrap_plain_text("phone body")),
                source: "capture_stream".to_string(),
                created_at: stored.created_at,
                modified_at: stored.modified_at - 1,
                transcript_by: Some("user".to_string()),
                transcript_version: Some(stored.modified_at + 1),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(fetch_one(&v.conn, &note).unwrap().content, stored.content, "the desktop's body stays");
        assert_eq!(versions(&note), note_versions, "a refused push records no version");
        assert_eq!(source(&note), note_source, "nor names the phone as the body's writer");

        // A memo renamed here after the capture: the phone's complete re-run loses LWW, and its
        // words alone are applied.
        let memo = uuid::Uuid::now_v7().to_string();
        upsert_object_core(&v.conn, &memo_push(&memo, 100, "half a sent", Some("mobile_partial"))).unwrap();
        v.conn
            .execute("UPDATE objects SET title = 'Mine', modified_at = 50000 WHERE id = ?1", [&memo])
            .unwrap();
        upsert_object_core(&v.conn, &memo_push(&memo, 101, "half a sentence and the rest", None)).unwrap();
        let o = fetch_one(&v.conn, &memo).unwrap();
        assert_eq!(o.title.as_deref(), Some("Mine"));
        assert_eq!(o.content.as_deref(), Some(crate::jobs::wrap_plain_text("half a sentence and the rest").as_str()));
        assert_eq!(o.transcript_by, None);
        assert_eq!(versions(&memo), 0, "a memo's words are never a Note version");
    }

    #[test]
    fn v0_37_a_stale_phone_hand_edit_never_replaces_a_newer_desktop_hand_edit() {
        let v = TestVault::new();
        let id = uuid::Uuid::now_v7().to_string();
        // 1. The phone's final transcript; the first push stamps the transcript version (N3).
        upsert_object_core(&v.conn, &memo_push(&id, 1000, "phone words", None)).unwrap();
        assert_eq!(phone_transcript_at(&v.conn, &id), Some(1000), "stamped on insert");
        // 2. The phone, offline, edits the transcript at 2000 (not pushed yet).
        // 3. The user edits the same memo here at 3000.
        set_memo_transcript_core(&v.conn, &id, "DESKTOP HAND EDIT", 3000).unwrap();
        // 4. The phone comes online and pushes its older edit.
        upsert_object_core(&v.conn, &memo_push(&id, 2000, "older phone edit", Some("user"))).unwrap();
        let o = fetch_one(&v.conn, &id).unwrap();
        assert_eq!(o.content.as_deref(), Some(crate::jobs::wrap_paragraphs(&["DESKTOP HAND EDIT"]).as_str()));
        assert_eq!(o.transcript_by.as_deref(), Some("user"));
        assert_eq!(o.modified_at, 3000);
        // Nor does any later phone write made before the edit: a complete re-run one step on.
        upsert_object_core(&v.conn, &memo_push(&id, 1001, "re-run words", None)).unwrap();
        assert_eq!(words(&v.conn, &id), o.content);

        // A phone hand edit made after the desktop's still lands, even when a later rename
        // here makes its push lose last-write-wins: the user's newest words win.
        // v0.37.1 round 10 (review of round 10, finding 3): with their versions, as every phone
        // edit since migration 17 carries; an unversioned edit no longer replaces stored words
        // (`v0_37_1_round10_an_unversioned_phone_edit_never_replaces_a_stored_edit_and_is_kept`).
        let versioned = |at: i64, words: &str| IncomingObject { transcript_version: Some(at), ..memo_push(&id, at, words, Some("user")) };
        upsert_object_core(&v.conn, &versioned(3500, "newest phone edit")).unwrap();
        v.conn.execute("UPDATE objects SET modified_at = 4000, title = 'Mine' WHERE id = ?1", [&id]).unwrap();
        upsert_object_core(&v.conn, &versioned(3600, "newer still")).unwrap();
        let o = fetch_one(&v.conn, &id).unwrap();
        assert_eq!(o.content.as_deref(), Some(crate::jobs::wrap_plain_text("newer still").as_str()));
        assert_eq!(o.title.as_deref(), Some("Mine"), "the rename stays");
    }

    fn user_push(id: &str, modified_at: i64, words: &str, version: Option<i64>) -> IncomingObject {
        IncomingObject { transcript_version: version, ..memo_push(id, modified_at, words, Some("user")) }
    }

    /// Review of 2026-12-09, N-a (the user's decision: fix it): the newest edit of the words
    /// wins, whichever device made it, even when a later phone rename wins last-write-wins and
    /// carries older words. The exact scenario: offline phone word edit, later desktop word
    /// edit, phone rename, sync.
    #[test]
    fn v0_37_a_phone_rename_never_carries_older_words_over_a_newer_desktop_edit() {
        let v = TestVault::new();
        let id = uuid::Uuid::now_v7().to_string();
        upsert_object_core(&v.conn, &memo_push(&id, 1000, "phone words", None)).unwrap();
        // 1. Offline, the phone edits the words at P1 = 2000 (not pushed).
        // 2. The user edits the words here at D = 3000.
        set_memo_transcript_core(&v.conn, &id, "DESKTOP WORDS", 3000).unwrap();
        // 3. Still offline, the phone renames the memo at P2 = 4000.
        // 4. Sync: one push, the rename's clock, the P1 words with their own version.
        let mut push = user_push(&id, 4000, "older phone words", Some(2000));
        push.title = Some("Renamed on the phone".to_string());
        let answer = upsert_object_core(&v.conn, &push).unwrap();
        let o = fetch_one(&v.conn, &id).unwrap();
        assert_eq!(o.title.as_deref(), Some("Renamed on the phone"), "the newer rename wins");
        assert_eq!(o.modified_at, 4000);
        let desk = crate::jobs::wrap_paragraphs(&["DESKTOP WORDS"]);
        assert_eq!(o.content.as_deref(), Some(desk.as_str()), "the newer desktop edit of the words stays");
        assert_eq!(o.transcript_by.as_deref(), Some("user"));
        assert_eq!(phone_transcript_at(&v.conn, &id), Some(3000), "the words' version is still the desktop edit's");
        // The answer and the pull carry that version, so the phone adopts the words with it.
        assert_eq!(answer.content.as_deref(), Some(desk.as_str()));
        assert_eq!(answer.transcript_version, Some(3000));
        let pulled = list_since_core(&v.conn, 0, "", 50).unwrap();
        assert_eq!(pulled.iter().find(|p| p.id == id).unwrap().transcript_version, Some(3000));
        assert_eq!(jobs_of(&v.conn, &id, "title_summary"), 1, "no re-title for words that did not change");

        // A rename that carries the desktop edit's version back is the same words: nothing moves.
        let mut again = user_push(&id, 4500, "DESKTOP WORDS", Some(3000));
        again.content = Some(desk.clone());
        upsert_object_core(&v.conn, &again).unwrap();
        assert_eq!(fetch_one(&v.conn, &id).unwrap().content.as_deref(), Some(desk.as_str()));

        // A phone edit made after the desktop's wins, whatever carried it.
        upsert_object_core(&v.conn, &user_push(&id, 6000, "newest phone words", Some(5000))).unwrap();
        let o = fetch_one(&v.conn, &id).unwrap();
        assert_eq!(o.content.as_deref(), Some(crate::jobs::wrap_plain_text("newest phone words").as_str()));
        assert_eq!(phone_transcript_at(&v.conn, &id), Some(5000));

        // No version (v0.37.1 round 10, review of round 10, finding 3): once the old whole-row
        // rule, under which this push replaced the newer desktop edit by the rename's clock. Only
        // an edit made before the phone's migration 17 still arrives so (ADR-0059 refuses older
        // phones); the desktop's words stay, and the phone's are kept as a Note.
        let old = uuid::Uuid::now_v7().to_string();
        upsert_object_core(&v.conn, &memo_push(&old, 1000, "phone words", None)).unwrap();
        set_memo_transcript_core(&v.conn, &old, "DESKTOP WORDS", 3000).unwrap();
        upsert_object_core(&v.conn, &user_push(&old, 4000, "older phone words", None)).unwrap();
        assert_eq!(fetch_one(&v.conn, &old).unwrap().content.as_deref(), Some(desk.as_str()));
        let kept: i64 = v
            .conn
            .query_row("SELECT COUNT(*) FROM objects WHERE type = 'note' AND content LIKE '%older phone words%'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(kept, 1, "the phone's words are kept as a Note");
        // And a non-user memo serves no version.
        let plain = uuid::Uuid::now_v7().to_string();
        let a = upsert_object_core(&v.conn, &memo_push(&plain, 1000, "final words", None)).unwrap();
        assert_eq!(a.transcript_version, None);
    }

    /// Review of 2026-12-09, S2 (desktop half): a hand edit of a flagged memo stops the
    /// auto-accept clock; the words are the user's.
    #[test]
    fn v0_37_a_desktop_hand_edit_of_an_incomplete_memo_clears_its_flag() {
        let v = TestVault::new();
        let id = uuid::Uuid::now_v7().to_string();
        upsert_object_core(&v.conn, &memo_push(&id, 100, "half a sent", Some("mobile_partial"))).unwrap();
        assert!(flagged_at(&v.conn, &id).is_some());
        set_memo_transcript_core(&v.conn, &id, "half a sentence, fixed", now_ms()).unwrap();
        assert_eq!(fetch_one(&v.conn, &id).unwrap().transcript_by.as_deref(), Some("user"));
        assert_eq!(flagged_at(&v.conn, &id), None);
    }

    /// Review of 2026-12-09, S4 (desktop half): a desktop older than migration 0027 stored a
    /// newer phone's mark with no clock. After the upgrade the 20 s loop starts the clock, so the
    /// memo is accepted one threshold later instead of never.
    #[test]
    fn v0_37_a_mark_left_by_an_older_desktop_is_accepted_after_the_upgrade() {
        let v = TestVault::new();
        let id = uuid::Uuid::now_v7().to_string();
        upsert_object_core(&v.conn, &memo_push(&id, 100, "finished words", None)).unwrap();
        // What the old desktop left: the mark, no `transcript_flagged_at`.
        v.conn
            .execute("UPDATE objects SET transcript_by = 'mobile_partial', transcript_flagged_at = NULL WHERE id = ?1", [&id])
            .unwrap();
        let day = 24 * 60 * 60 * 1000;
        let t0 = 5_000_000;
        assert!(crate::jobs::accept_stale_partials(&v.conn, t0, Some(day)).unwrap().is_empty());
        assert_eq!(flagged_at(&v.conn, &id), Some(t0), "the clock starts at first sight");
        assert_eq!(crate::jobs::accept_stale_partials(&v.conn, t0 + day, Some(day)).unwrap(), vec![id.clone()]);
        assert_eq!(fetch_one(&v.conn, &id).unwrap().transcript_by, None);
        // Under "Never" the clock still starts, and nothing is accepted.
        let other = uuid::Uuid::now_v7().to_string();
        upsert_object_core(&v.conn, &memo_push(&other, 100, "x", None)).unwrap();
        v.conn.execute("UPDATE objects SET transcript_by = 'mobile_partial' WHERE id = ?1", [&other]).unwrap();
        assert!(crate::jobs::accept_stale_partials(&v.conn, t0, None).unwrap().is_empty());
        assert_eq!(flagged_at(&v.conn, &other), Some(t0));
    }

    /// Review of 2026-12-09, N2: a phone that has not pulled the auto-accept yet pushes a rename
    /// with its local mark; the memo is not flagged again. New cut-short words still are.
    #[test]
    fn v0_37_a_phone_that_has_not_pulled_the_acceptance_does_not_flag_the_memo_again() {
        let v = TestVault::new();
        let id = uuid::Uuid::now_v7().to_string();
        upsert_object_core(&v.conn, &memo_push(&id, 100, "half a sent", Some("mobile_partial"))).unwrap();
        let t0 = flagged_at(&v.conn, &id).unwrap();
        let day = 24 * 60 * 60 * 1000;
        assert_eq!(crate::jobs::accept_stale_partials(&v.conn, t0 + day, Some(day)).unwrap().len(), 1);
        // The rename, stamped with the phone's wall clock, wins last-write-wins.
        let mut rename = memo_push(&id, 9_000_000_000_000, "half a sent", Some("mobile_partial"));
        rename.title = Some("Renamed".to_string());
        upsert_object_core(&v.conn, &rename).unwrap();
        let o = fetch_one(&v.conn, &id).unwrap();
        assert_eq!(o.title.as_deref(), Some("Renamed"));
        assert_eq!(o.transcript_by, None, "kept as accepted");
        assert_eq!(flagged_at(&v.conn, &id), None);
        // A re-run that stopped early again, with other words, is flagged as usual.
        upsert_object_core(&v.conn, &memo_push(&id, 9_000_000_000_001, "half a sentence", Some("mobile_partial"))).unwrap();
        assert_eq!(fetch_one(&v.conn, &id).unwrap().transcript_by.as_deref(), Some("mobile_partial"));
    }

    #[test]
    fn v0_37_the_desktops_transcribe_again_replaces_the_partial_and_titles_it() {
        let v = TestVault::new();
        let id = uuid::Uuid::now_v7().to_string();
        upsert_object_core(&v.conn, &memo_push(&id, 100, "half a sent", Some("mobile_partial"))).unwrap();
        assert!(crate::jobs::queue_retranscribe(&v.conn, &id).is_err(), "no recording here yet");
        upload_audio(&v, &id);
        assert_eq!(jobs_of(&v.conn, &id, "transcribe"), 0, "a partial memo is not transcribed unasked");
        v.conn
            .execute(
                "INSERT INTO sync_jobs (id, object_id, job_type, status, attempts, created_at) VALUES ('old', ?1, 'transcribe', 'failed', 3, 1)",
                [&id],
            )
            .unwrap();
        crate::jobs::queue_retranscribe(&v.conn, &id).unwrap();
        assert_eq!(jobs_of(&v.conn, &id, "transcribe"), 1);
        let failed: i64 = v
            .conn
            .query_row("SELECT COUNT(*) FROM sync_jobs WHERE object_id = ?1 AND status = 'failed'", [&id], |r| r.get(0))
            .unwrap();
        assert_eq!(failed, 0, "an earlier failure must not read as 'failed for good'");
        // The job's result: the desktop's words, the mark gone, a title asked for.
        crate::jobs::write_desktop_transcript(&v.conn, &id, "Half a sentence and the rest.", now_ms()).unwrap();
        let o = fetch_one(&v.conn, &id).unwrap();
        assert_eq!(o.transcript_by.as_deref(), Some("desktop"));
        assert_eq!(flagged_at(&v.conn, &id), None);
        assert_eq!(jobs_of(&v.conn, &id, "title_summary"), 1);
    }

    #[test]
    fn v0_37_an_incomplete_transcript_nobody_acted_on_is_kept_after_the_threshold() {
        let v = TestVault::new();
        let id = uuid::Uuid::now_v7().to_string();
        upsert_object_core(&v.conn, &memo_push(&id, 100, "half a sent", Some("mobile_partial"))).unwrap();
        let t0 = flagged_at(&v.conn, &id).unwrap();
        let day = 24 * 60 * 60 * 1000;
        assert!(crate::jobs::accept_stale_partials(&v.conn, t0 + day, None).unwrap().is_empty(), "Never");
        assert!(crate::jobs::accept_stale_partials(&v.conn, t0 + day - 1, Some(day)).unwrap().is_empty());
        let before = fetch_one(&v.conn, &id).unwrap();
        assert_eq!(crate::jobs::accept_stale_partials(&v.conn, t0 + day, Some(day)).unwrap(), vec![id.clone()]);
        let after = fetch_one(&v.conn, &id).unwrap();
        assert_eq!(after.transcript_by, None);
        assert_eq!(after.content, before.content, "kept as it is");
        assert_eq!(after.modified_at, before.modified_at, "not a content edit");
        assert_eq!(flagged_at(&v.conn, &id), None);
        assert_eq!(jobs_of(&v.conn, &id, "title_summary"), 1);
        let watermark: i64 = v.conn.query_row(&format!("SELECT {SYNC_WATERMARK} FROM objects WHERE id = ?1"), [&id], |r| r.get(0)).unwrap();
        assert!(watermark > before.modified_at, "the phone pulls the cleared mark");
        // Once kept, nothing more happens.
        assert!(crate::jobs::accept_stale_partials(&v.conn, t0 + 2 * day, Some(day)).unwrap().is_empty());
    }
}

/// v0.36 review (P2-1): a desktop note save names the body it was based on, and the phone's
/// newer body is never replaced by one written over an older base.
#[cfg(test)]
mod v0_36_base_tests {
    use super::*;
    use crate::models::IncomingObject;
    use crate::test_support::{make_note, TestVault};

    fn body(text: &str) -> String {
        format!(r#"{{"type":"doc","content":[{{"type":"paragraph","content":[{{"type":"text","text":"{text}"}}]}}]}}"#)
    }

    fn save(conn: &Connection, id: &str, text: &str, base: Option<&str>) -> Result<TesseractObject, String> {
        let patch = ObjectPatch { content: Some(body(text)), ..Default::default() };
        patch_object_core_based(conn, id, &patch, base)
    }

    fn phone_push(conn: &Connection, id: &str, text: &str) {
        let modified_at = fetch_one(conn, id).unwrap().modified_at + 1;
        upsert_object_core(
            conn,
            &IncomingObject {
                id: id.to_string(),
                r#type: "note".to_string(),
                title: Some("n".to_string()),
                content: Some(body(text)),
                source: "capture_stream".to_string(),
                created_at: 1,
                modified_at,
                ..Default::default()
            },
        )
        .unwrap();
    }

    fn stored(conn: &Connection, id: &str) -> String {
        fetch_one(conn, id).unwrap().content.unwrap_or_default()
    }

    #[test]
    fn v0_36_the_content_hash_is_sha256_hex_of_the_utf8_bytes() {
        // Pinned against `contentHash` in `lib/phoneEdits.ts` (same vectors there).
        assert_eq!(content_hash(""), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
        assert_eq!(content_hash("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    }

    #[test]
    fn v0_36_a_desktop_save_over_an_older_base_is_refused_after_a_phone_edit() {
        let v = TestVault::new();
        let id = make_note(&v.conn, "n", &body("A"));
        let base_a = content_hash(&body("A"));

        // The desktop editor loaded A; the phone writes P; the editor's pending autosave
        // (typed on top of A) arrives with base A.
        phone_push(&v.conn, &id, "P");
        let err = save(&v.conn, &id, "A typed", Some(&base_a)).unwrap_err();
        assert_eq!(err, NOTE_CHANGED_ELSEWHERE);
        assert_eq!(stored(&v.conn, &id), body("P"), "nothing written");

        // "Keep mine": the editor now names the phone's body as its base, and wins.
        let base_p = content_hash(&body("P"));
        save(&v.conn, &id, "A typed", Some(&base_p)).unwrap();
        assert_eq!(stored(&v.conn, &id), body("A typed"));
    }

    #[test]
    fn v0_36_a_based_save_goes_through_when_nothing_foreign_changed() {
        let v = TestVault::new();
        let id = make_note(&v.conn, "n", &body("A"));
        // Its own base: fine, and the next save names the body it just saved.
        save(&v.conn, &id, "B", Some(&content_hash(&body("A")))).unwrap();
        save(&v.conn, &id, "C", Some(&content_hash(&body("B")))).unwrap();
        save(&v.conn, &id, "D", Some(&content_hash(&body("C")))).unwrap();
        assert_eq!(stored(&v.conn, &id), body("D"));
        // No base: the old behaviour (titles, pins, drawings).
        phone_push(&v.conn, &id, "P");
        save(&v.conn, &id, "E", None).unwrap();
        assert_eq!(stored(&v.conn, &id), body("E"));
        // A save that writes exactly the stored body is no loss.
        phone_push(&v.conn, &id, "Q");
        save(&v.conn, &id, "Q", Some(&content_hash(&body("A")))).unwrap();
        // A title-only patch never checks the base.
        let title = ObjectPatch { title: Some(Some("t".to_string())), ..Default::default() };
        patch_object_core_based(&v.conn, &id, &title, Some("whatever")).unwrap();
    }

    /// Fix round 16 (full pass A2): a full compare-and-swap. Two desktop editors of one note (a
    /// Notes editor and a Canvas card) both start from A; one writes B; the other's save based on
    /// A is refused — nothing written — instead of silently replacing B. It then names B (as its
    /// strip or Keep mine does) and wins.
    #[test]
    fn v0_36_a_desktop_save_over_another_desktop_editors_write_is_refused() {
        let v = TestVault::new();
        let id = make_note(&v.conn, "n", &body("A"));
        let base_a = content_hash(&body("A"));
        save(&v.conn, &id, "B from the card", Some(&base_a)).unwrap();
        let err = save(&v.conn, &id, "A typed in Notes", Some(&base_a)).unwrap_err();
        assert_eq!(err, NOTE_CHANGED_ELSEWHERE);
        assert_eq!(stored(&v.conn, &id), body("B from the card"), "nothing written");
        save(&v.conn, &id, "A typed in Notes", Some(&content_hash(&body("B from the card")))).unwrap();
        assert_eq!(stored(&v.conn, &id), body("A typed in Notes"));
    }

    /// Fix round 16 (full pass A2, the reported sequence): a Canvas save C waits behind its first
    /// save C1; the phone writes P; Notes leaves with typing D kept over P (`keep_desktop_typing`:
    /// P checkpointed, D stored as a desktop body); then C arrives, based on C1. It is refused: D
    /// stays the note and P stays in History.
    #[test]
    fn v0_36_a_stale_card_save_cant_replace_typing_kept_on_leaving_notes() {
        let v = TestVault::new();
        let id = make_note(&v.conn, "n", &body("A"));
        save(&v.conn, &id, "C1", Some(&content_hash(&body("A")))).unwrap();
        phone_push(&v.conn, &id, "P");
        let d = ObjectPatch { content: Some(body("D")), ..Default::default() };
        crate::commands::versions::keep_typing_core(&v.conn, &id, &d, None, now_ms()).unwrap();
        assert_eq!(stored(&v.conn, &id), body("D"));
        let err = save(&v.conn, &id, "C", Some(&content_hash(&body("C1")))).unwrap_err();
        assert_eq!(err, NOTE_CHANGED_ELSEWHERE);
        assert_eq!(stored(&v.conn, &id), body("D"), "D is not overwritten");
        let versions: Vec<String> = v
            .conn
            .prepare("SELECT content FROM object_versions WHERE object_id = ?1")
            .unwrap()
            .query_map([&id], |r| r.get::<_, String>(0))
            .unwrap()
            .map(Result::unwrap)
            .collect();
        assert!(versions.contains(&body("P")), "P is in History: {versions:?}");
    }
}
