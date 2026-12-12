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
    box_placed, filed_by_user, transcript_by, transcript_segments";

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
        object.ext_bookmark = Some(BookmarkExt {
            comment: bookmark_comment(conn, id).map_err(|e| e.to_string())?,
        });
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
        // v0.35 review: `content_source` remembers who wrote this body, so a later
        // checkpoint labels it by its writer, not by whoever left the Note.
        conn.execute(
            "UPDATE objects SET content = ?1, content_source = ?3 WHERE id = ?2",
            params![content, id, source.content_source()],
        )
        .map_err(|e| e.to_string())?;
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
        stmt.query_map(bind.as_slice(), |r| Ok((r.get::<_, String>(0)?, BookmarkExt { comment: r.get(1)? })))?;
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
    // A comment is user content, so it must ride the `?since=modified_at` sync pull
    // to the phone — same reasoning as `set_task_status_core`'s bump.
    conn.execute("UPDATE objects SET modified_at = ?1 WHERE id = ?2", params![now_ms(), object_id])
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
        return fetch_one(conn, id);
    }
    // v0.31.31 (ADR-0054): an edit clears the timings — no line can be trusted to match
    // the audio after it.
    conn.execute(
        "UPDATE objects SET content = ?1, content_format = 'tiptap', transcript_by = 'user', \
           transcript_segments = NULL, modified_at = MAX(?2, modified_at + 1) \
         WHERE id = ?3",
        params![crate::jobs::wrap_paragraphs(&paragraphs), now, id],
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
    fetch_one(conn, id)
}

#[tauri::command]
pub fn set_memo_transcript(state: State<AppState>, id: String, text: String) -> Result<TesseractObject, String> {
    with_conn!(state, c => { set_memo_transcript_core(c, &id, &text, now_ms()) })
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

    for o in &mut rows {
        o.tags = Some(tags_by_id.remove(&o.id).unwrap_or_default());
        o.ext_task = tasks_by_id.remove(&o.id);
        o.ext_bookmark = bookmarks_by_id.remove(&o.id);
        o.ext_contact = contacts_by_id.remove(&o.id);
    }

    Ok(rows)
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
    crate::db::in_savepoint(conn, || upsert_object_inner(conn, input))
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
    const KEEP_TRANSCRIPT: &str = "((objects.transcript_by = 'desktop' \
           AND COALESCE(excluded.transcript_by, 'mobile_draft') IN ('mobile_draft', 'desktop_pending')) \
         OR (objects.transcript_by = 'user' AND COALESCE(excluded.transcript_by, '') <> 'user'))";
    // v0.31.31 (ADR-0054): the segments go with the content they time. Kept wherever the
    // content is kept; cleared by a `'user'` push (an edit has no timings); set from the
    // push when it carried the field (`null` clears); otherwise left as they were (an
    // older phone never sends them).
    let segments_sent = input.transcript_segments.is_some();
    let segments_json = match &input.transcript_segments {
        Some(Some(segs)) => crate::jobs::segments_json(segs)?,
        _ => None,
    };
    // v0.31.31: what the push replaces, to tell an applied phone edit (1b below).
    // v0.36 (ADR-0055 Amendment 8): and its title, so a phone rename alone leaves a version.
    let (prior_content, prior_title): (Option<String>, Option<String>) = conn
        .query_row("SELECT content, title FROM objects WHERE id = ?1", [&input.id], |r| Ok((r.get(0)?, r.get(1)?)))
        .optional()
        .map_err(|e| e.to_string())?
        .unwrap_or((None, None));
    let sql = format!(
        "INSERT INTO objects (id, type, title, content, source, created_at, modified_at, \
         canvas_id, canvas_x, canvas_y, ai_title, ai_summary, ai_enriched_by, content_format, duration_ms, \
         transcript_by, transcript_segments) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, \
                 CASE WHEN ?16 IS 'user' THEN NULL ELSE ?17 END) \
         ON CONFLICT(id) DO UPDATE SET \
         type = excluded.type, title = excluded.title, \
         content = CASE WHEN {KEEP_TRANSCRIPT} THEN objects.content ELSE excluded.content END, \
         transcript_segments = CASE WHEN {KEEP_TRANSCRIPT} THEN objects.transcript_segments \
                                    WHEN excluded.transcript_by IS 'user' THEN NULL \
                                    WHEN ?18 THEN excluded.transcript_segments \
                                    ELSE objects.transcript_segments END, \
         transcript_by = CASE WHEN {KEEP_TRANSCRIPT} THEN objects.transcript_by \
                              ELSE COALESCE(excluded.transcript_by, objects.transcript_by) END, \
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
         duration_ms = COALESCE(excluded.duration_ms, objects.duration_ms) \
         WHERE excluded.modified_at >= objects.modified_at"
    );
    conn.execute(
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
        ],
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
        crate::jobs::enqueue_enrichment(conn, &input.id).map_err(|e| e.to_string())?;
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
    if let Some(comment) = input.comment.as_deref() {
        set_bookmark_comment_core(conn, &input.id, Some(comment))?;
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

    let object = fetch_one(conn, &input.id)?;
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
