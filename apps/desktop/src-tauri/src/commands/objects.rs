use crate::models::{IncomingObject, NewObject, ObjectPatch, TesseractObject};
use crate::vault::AppState;
use rusqlite::{params, Connection, OptionalExtension, Row};
use tauri::State;
use uuid::Uuid;

/// Column list, in the exact order `row_to_object` reads. Every query reuses this.
pub(crate) const COLS: &str = "id, type, title, ai_title, ai_summary, content, source, \
    created_at, modified_at, primary_collection_id, pinned, list_pinned, \
    canvas_id, canvas_x, canvas_y, deleted_at, ai_enriched_by, content_format";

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
    })
}

pub(crate) fn fetch_one(conn: &Connection, id: &str) -> Result<TesseractObject, String> {
    conn.query_row(
        &format!("SELECT {COLS} FROM objects WHERE id = ?1"),
        [id],
        row_to_object,
    )
    .map_err(|e| match e {
        rusqlite::Error::QueryReturnedNoRows => "not found".to_string(),
        _ => e.to_string(),
    })
}

/// Insert one Object (id + timestamps owned here). Shared by `create_object` and
/// the canvas-drop path. Returns the new id.
pub(crate) fn insert_object(conn: &Connection, input: &NewObject) -> rusqlite::Result<String> {
    let id = Uuid::now_v7().to_string();
    let now = now_ms();
    let content_format = input.content_format.as_deref().unwrap_or("tiptap");
    conn.execute(
        "INSERT INTO objects (id, type, title, content, source, created_at, modified_at, \
         canvas_id, canvas_x, canvas_y, content_format) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6, ?7, ?8, ?9, ?10)",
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
pub fn get_object(state: State<AppState>, id: String) -> Result<TesseractObject, String> {
    with_conn!(state, conn => { fetch_one(conn, &id) })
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
    if let Some(title) = &patch.title {
        conn.execute("UPDATE objects SET title = ?1 WHERE id = ?2", params![title, id])
            .map_err(|e| e.to_string())?;
    }
    if let Some(content) = &patch.content {
        conn.execute("UPDATE objects SET content = ?1 WHERE id = ?2", params![content, id])
            .map_err(|e| e.to_string())?;
    }
    if let Some(list_pinned) = patch.list_pinned {
        conn.execute("UPDATE objects SET list_pinned = ?1 WHERE id = ?2", params![list_pinned as i64, id])
            .map_err(|e| e.to_string())?;
    }
    if let Some(pinned) = patch.pinned {
        conn.execute("UPDATE objects SET pinned = ?1 WHERE id = ?2", params![pinned as i64, id])
            .map_err(|e| e.to_string())?;
    }
    if let Some(deleted) = patch.deleted {
        let deleted_at: Option<i64> = if deleted { Some(now_ms()) } else { None };
        conn.execute("UPDATE objects SET deleted_at = ?1 WHERE id = ?2", params![deleted_at, id])
            .map_err(|e| e.to_string())?;
    }
    conn.execute("UPDATE objects SET modified_at = ?1 WHERE id = ?2", params![now_ms(), id])
        .map_err(|e| e.to_string())?;
    crate::jobs::enqueue_embed(conn, id).map_err(|e| e.to_string())?; // re-embed if changed (D9)
    crate::jobs::enqueue_enrichment(conn, id).map_err(|e| e.to_string())?; // v0.5
    fetch_one(conn, id)
}

#[tauri::command]
pub fn update_object(
    state: State<AppState>,
    id: String,
    patch: ObjectPatch,
) -> Result<TesseractObject, String> {
    with_conn!(state, conn => { patch_object_core(conn, &id, &patch) })
}

/// v0.10 D7: rows changed since `since` (exclusive), **including soft-deleted**
/// (that's how a phone learns about Trash state — ADR-0014), oldest first, capped
/// at `limit`. Deliberately does NOT filter `deleted_at IS NULL` — every other list
/// query in this codebase does; this is the one exception, by design.
pub(crate) fn list_since_core(
    conn: &Connection,
    since: i64,
    limit: i64,
) -> Result<Vec<TesseractObject>, String> {
    let sql = format!(
        "SELECT {COLS} FROM objects WHERE modified_at > ?1 ORDER BY modified_at ASC LIMIT ?2"
    );
    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![since, limit], row_to_object)
        .map_err(|e| e.to_string())?;
    rows.collect::<rusqlite::Result<Vec<_>>>().map_err(|e| e.to_string())
}

/// v0.10 D8: `POST /objects` — idempotent upsert by client-generated UUIDv7 id. A
/// retried identical push (same `modifiedAt`) is a no-op, not a duplicate; a
/// genuinely newer push from the same id overwrites (`>=` so the identical-retry
/// case still "wins" against itself).
pub(crate) fn upsert_object_core(
    conn: &Connection,
    input: &IncomingObject,
) -> Result<TesseractObject, String> {
    let content_format = input.content_format.as_deref().unwrap_or("tiptap");
    conn.execute(
        "INSERT INTO objects (id, type, title, content, source, created_at, modified_at, \
         canvas_id, canvas_x, canvas_y, ai_title, ai_summary, ai_enriched_by, content_format) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14) \
         ON CONFLICT(id) DO UPDATE SET \
         type = excluded.type, title = excluded.title, content = excluded.content, \
         source = excluded.source, modified_at = excluded.modified_at, \
         canvas_id = COALESCE(excluded.canvas_id, objects.canvas_id), \
         canvas_x = COALESCE(excluded.canvas_x, objects.canvas_x), \
         canvas_y = COALESCE(excluded.canvas_y, objects.canvas_y), \
         ai_title = CASE WHEN objects.ai_enriched_by = 'desktop' THEN objects.ai_title \
                         ELSE COALESCE(excluded.ai_title, objects.ai_title) END, \
         ai_summary = CASE WHEN objects.ai_enriched_by = 'desktop' THEN objects.ai_summary \
                           ELSE COALESCE(excluded.ai_summary, objects.ai_summary) END, \
         ai_enriched_by = CASE WHEN objects.ai_enriched_by = 'desktop' THEN objects.ai_enriched_by \
                               ELSE COALESCE(excluded.ai_enriched_by, objects.ai_enriched_by) END \
         WHERE excluded.modified_at >= objects.modified_at",
        params![
            input.id,
            input.r#type,
            input.title,
            input.content,
            input.source,
            input.created_at,
            input.modified_at,
            input.canvas_id,
            input.canvas_x,
            input.canvas_y,
            input.ai_title,
            input.ai_summary,
            input.ai_enriched_by,
            content_format,
        ],
    )
    .map_err(|e| e.to_string())?;
    crate::jobs::enqueue_embed(conn, &input.id).map_err(|e| e.to_string())?;
    crate::jobs::enqueue_embed_image(conn, &input.id).map_err(|e| e.to_string())?;
    crate::jobs::enqueue_enrichment(conn, &input.id).map_err(|e| e.to_string())?;
    // v0.11 D8: the phone doesn't know Canvas geometry, the desktop does — a
    // `canvasId`-less push (the common case, Capture Stream) lands on the Inbox.
    // `ensure_inbox` already backfills every `canvas_id IS NULL` row into a grid
    // slot (v0.3 D2), so a plain re-run after insert covers this row for free.
    if input.canvas_id.is_none() {
        crate::commands::canvas::ensure_inbox(conn).map_err(|e| e.to_string())?;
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
                conn.execute(
                    "INSERT OR IGNORE INTO object_tags (object_id, tag_id, source) VALUES (?1, ?2, 'ai')",
                    params![input.id, tag_id],
                )
                .map_err(|e| e.to_string())?;
            }
        }
    }

    fetch_one(conn, &input.id)
}

/// v0.8.5 D1/D2: soft delete — sets `deleted_at` AND bumps `modified_at` (the trick
/// that lets `deleted_at` ride the `?since=modified_at` sync pull for free, ADR-0014).
/// Signature unchanged from v0.1's hard delete, so every existing call site becomes
/// "Move to Trash" automatically. Permanent removal is `trash::purge_object_now`/
/// the opportunistic `purge_trash` job, past the 15-day window.
#[tauri::command]
pub fn delete_object(state: State<AppState>, id: String) -> Result<(), String> {
    with_conn!(state, conn => {
        conn.execute(
            "UPDATE objects SET deleted_at = ?1, modified_at = ?1 WHERE id = ?2",
            params![now_ms(), id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    })
}

/// v0.4: pin / un-pin an Object for Sync (ADR-0002). Pinned ⇒ Sync never re-files it.
#[tauri::command]
pub fn set_pinned(state: State<AppState>, id: String, pinned: bool) -> Result<(), String> {
    with_conn!(state, conn => {
        conn.execute("UPDATE objects SET pinned = ?1 WHERE id = ?2", params![pinned as i64, id])
            .map_err(|e| e.to_string())?;
        Ok(())
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::{make_object, TestVault};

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
        assert!(result.is_err(), "ADR-0004's fixed type CHECK should reject unknown types");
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
                title: Some("Updated".to_string()),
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

        let rows = list_since_core(&v.conn, since, 10).unwrap();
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

        let rows = list_since_core(&v.conn, 100, 10).unwrap();
        let ids: Vec<&str> = rows.iter().map(|o| o.id.as_str()).collect();
        assert_eq!(ids, vec![b.as_str(), c.as_str()], "since is exclusive; results ascending by modified_at");

        let capped = list_since_core(&v.conn, 100, 1).unwrap();
        assert_eq!(capped.len(), 1);
        assert_eq!(capped[0].id, b);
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

    #[test]
    fn v0_10_patch_core_always_bumps_modified_at() {
        let v = TestVault::new();
        let id = make_object(&v.conn, "note", "A");
        v.conn.execute("UPDATE objects SET modified_at = 1 WHERE id = ?1", [&id]).unwrap();

        let before = now_ms();
        let patched = patch_object_core(&v.conn, &id, &ObjectPatch::default()).unwrap();
        assert!(patched.modified_at >= before, "D11: the shared PATCH body always stamps modified_at, even with no fields set");
    }
}
