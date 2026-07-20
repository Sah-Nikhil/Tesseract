use crate::commands::attachments::{
    persist_attachment, persist_attachment_from_path, resolve_attachment,
};
use crate::commands::objects::{fetch_one, insert_object, now_ms, row_to_object, COLS};
use crate::commands::tags::with_tags;
use crate::models::{
    Canvas, CanvasBox, CanvasObject, Collection, CollectionSummary, FolderOverview, NewObject,
    ObjectWithTags, TagCount,
};
use crate::sync::config;
use crate::vault::AppState;
use rusqlite::{named_params, params, Connection, OptionalExtension, Row};
use std::path::PathBuf;
use tauri::State;
use uuid::Uuid;

// Backfill grid geometry (D2). Column count stays Inbox-specific (v0.15.3: keeping
// each caller's column count as-is — only the cell/pad/header metrics are shared);
// cell pitch now comes from `sync::config`, the single source of truth.
const GRID_COLS: i64 = 6;
const GRID_X0: f64 = 100.0;
const GRID_Y0: f64 = 100.0;

/// Idempotent: ensure an `inbox` canvas exists and every canvas-less Object is laid
/// out on it in a grid (D2). Returns the inbox id.
pub(crate) fn ensure_inbox(conn: &Connection) -> rusqlite::Result<String> {
    let existing: Option<String> = conn
        .query_row(
            "SELECT id FROM canvases WHERE kind = 'inbox' LIMIT 1",
            [],
            |r| r.get(0),
        )
        .optional()?;

    let inbox_id = match existing {
        Some(id) => id,
        None => {
            let id = Uuid::now_v7().to_string();
            conn.execute(
                "INSERT INTO canvases (id, kind, name, created_at) VALUES (?1, 'inbox', 'Inbox', ?2)",
                params![id, now_ms()],
            )?;
            id
        }
    };

    // Backfill only rows still NULL — naturally one-shot.
    let ids: Vec<String> = {
        let mut stmt = conn.prepare(
            "SELECT id FROM objects WHERE canvas_id IS NULL AND deleted_at IS NULL ORDER BY created_at",
        )?;
        let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
        rows.collect::<rusqlite::Result<Vec<_>>>()?
    };
    for (i, id) in ids.iter().enumerate() {
        let col = (i as i64) % GRID_COLS;
        let row = (i as i64) / GRID_COLS;
        let x = GRID_X0 + col as f64 * config::CELL_W;
        let y = GRID_Y0 + row as f64 * config::CELL_H;
        conn.execute(
            "UPDATE objects SET canvas_id = ?1, canvas_x = ?2, canvas_y = ?3 WHERE id = ?4",
            params![inbox_id, x, y, id],
        )?;
    }

    Ok(inbox_id)
}

fn row_to_canvas(row: &Row) -> rusqlite::Result<Canvas> {
    Ok(Canvas {
        id: row.get(0)?,
        kind: row.get(1)?,
        name: row.get(2)?,
        scene_json: row.get(3)?,
        created_at: row.get(4)?,
    })
}

fn row_to_collection(row: &Row) -> rusqlite::Result<Collection> {
    let x: Option<f64> = row.get(4)?;
    let y: Option<f64> = row.get(5)?;
    let w: Option<f64> = row.get(6)?;
    let h: Option<f64> = row.get(7)?;
    let canvas_box = match (x, y, w, h) {
        (Some(x), Some(y), Some(w), Some(h)) => Some(CanvasBox { x, y, w, h }),
        _ => None,
    };
    Ok(Collection {
        id: row.get(0)?,
        name: row.get(1)?,
        created_by: row.get(2)?,
        created_at: row.get(3)?,
        canvas_box,
    })
}

macro_rules! conn {
    ($state:expr, $c:ident => $body:block) => {{
        let guard = $state.db.lock().unwrap();
        let $c = guard.as_ref().ok_or("vault not initialized")?;
        $body
    }};
}

#[tauri::command]
pub fn get_inbox(state: State<AppState>) -> Result<Canvas, String> {
    conn!(state, c => {
        let id = ensure_inbox(c).map_err(|e| e.to_string())?;
        c.query_row(
            "SELECT id, kind, name, scene_json, created_at FROM canvases WHERE id = ?1",
            [&id],
            row_to_canvas,
        )
        .map_err(|e| e.to_string())
    })
}

pub(crate) fn list_canvas_objects_core(
    conn: &Connection,
    vault: &std::path::Path,
    canvas_id: &str,
) -> Result<Vec<CanvasObject>, String> {
    let sql = format!(
        "SELECT {COLS}, (SELECT file_path FROM attachments a WHERE a.object_id = objects.id \
         ORDER BY a.created_at LIMIT 1) AS attachment_path \
         FROM objects WHERE canvas_id = ?1 AND deleted_at IS NULL"
    );
    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([canvas_id], |row| {
            // By NAME, not index: this was `row.get(17)` — correct when COLS had 17
            // columns, silently wrong the day v0.13 appended `content_format` (COLS
            // grew to 18, index 17 became content_format, and every image card's
            // attachmentPath turned into the literal string "tiptap" → asset 403).
            let rel: Option<String> = row.get("attachment_path")?;
            Ok((row_to_object(row)?, rel))
        })
        .map_err(|e| e.to_string())?;

    let mut out = Vec::new();
    for r in rows {
        let (object, rel) = r.map_err(|e| e.to_string())?;
        out.push(CanvasObject {
            object,
            attachment_path: rel.map(|s| resolve_attachment(vault, &s)),
        });
    }
    Ok(out)
}

#[tauri::command]
pub fn list_canvas_objects(
    state: State<AppState>,
    canvas_id: String,
) -> Result<Vec<CanvasObject>, String> {
    let vault = state
        .vault
        .lock()
        .unwrap()
        .clone()
        .ok_or("vault not initialized")?;
    let guard = state.db.lock().unwrap();
    let c = guard.as_ref().ok_or("vault not initialized")?;
    list_canvas_objects_core(c, &vault, &canvas_id)
}

/// v0.10 D11: shared by the desktop IPC command and `GET /collections`.
pub(crate) fn list_collections_core(conn: &Connection) -> Result<Vec<Collection>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id, name, created_by, created_at, canvas_box_x, canvas_box_y, \
             canvas_box_w, canvas_box_h FROM collections",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], row_to_collection)
        .map_err(|e| e.to_string())?;
    rows.collect::<rusqlite::Result<Vec<_>>>().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn list_collections(state: State<AppState>) -> Result<Vec<Collection>, String> {
    conn!(state, c => { list_collections_core(c) })
}

/// Position-only fast path: does NOT bump `modified_at` (§5.3 — spatial rearrangement
/// is not a content edit; must not spam the sync cursor or re-trigger embed jobs).
#[tauri::command]
pub fn update_object_position(
    state: State<AppState>,
    id: String,
    x: f64,
    y: f64,
) -> Result<(), String> {
    conn!(state, c => {
        c.execute(
            "UPDATE objects SET canvas_x = ?1, canvas_y = ?2 WHERE id = ?3",
            params![x, y, id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    })
}

#[tauri::command]
pub fn save_canvas_scene(
    state: State<AppState>,
    canvas_id: String,
    scene_json: String,
) -> Result<(), String> {
    conn!(state, c => {
        c.execute(
            "UPDATE canvases SET scene_json = ?1 WHERE id = ?2",
            params![scene_json, canvas_id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    })
}

#[tauri::command]
pub fn create_collection(
    state: State<AppState>,
    name: String,
    x: f64,
    y: f64,
    w: f64,
    h: f64,
) -> Result<Collection, String> {
    conn!(state, c => {
        let id = Uuid::now_v7().to_string();
        c.execute(
            "INSERT INTO collections (id, name, created_by, created_at, \
             canvas_box_x, canvas_box_y, canvas_box_w, canvas_box_h) \
             VALUES (?1, ?2, 'user', ?3, ?4, ?5, ?6, ?7)",
            params![id, name, now_ms(), x, y, w, h],
        )
        .map_err(|e| e.to_string())?;
        c.query_row(
            "SELECT id, name, created_by, created_at, canvas_box_x, canvas_box_y, \
             canvas_box_w, canvas_box_h FROM collections WHERE id = ?1",
            [&id],
            row_to_collection,
        )
        .map_err(|e| e.to_string())
    })
}

#[tauri::command]
pub fn update_collection_bounds(
    state: State<AppState>,
    id: String,
    x: f64,
    y: f64,
    w: f64,
    h: f64,
) -> Result<(), String> {
    conn!(state, c => {
        c.execute(
            "UPDATE collections SET canvas_box_x = ?1, canvas_box_y = ?2, \
             canvas_box_w = ?3, canvas_box_h = ?4 WHERE id = ?5",
            params![x, y, w, h, id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    })
}

#[tauri::command]
pub fn rename_collection(state: State<AppState>, id: String, name: String) -> Result<(), String> {
    conn!(state, c => {
        c.execute("UPDATE collections SET name = ?1 WHERE id = ?2", params![name, id])
            .map_err(|e| e.to_string())?;
        Ok(())
    })
}

/// v0.15.3: grow (never shrink, never reposition) a Collection's box so every
/// current member fits, called from every member-add path (Board drag, Move-to/
/// File-as, materialize's existing-box branch, mobile push, import approval). A
/// no-op when the Collection has no bounds yet — `materialize`'s new-box branch
/// owns initial sizing (ADR-0002 / D10: existing box bounds are only ever moved by
/// the user; growth here only ever extends `w`/`h`, `x`/`y` are untouched).
pub(crate) fn ensure_box_fits(conn: &Connection, collection_id: &str) -> Result<(), String> {
    let bounds: Option<(f64, f64, f64, f64)> = conn
        .query_row(
            "SELECT canvas_box_x, canvas_box_y, canvas_box_w, canvas_box_h FROM collections WHERE id = ?1",
            [collection_id],
            |r| {
                Ok((
                    r.get::<_, Option<f64>>(0)?,
                    r.get::<_, Option<f64>>(1)?,
                    r.get::<_, Option<f64>>(2)?,
                    r.get::<_, Option<f64>>(3)?,
                ))
            },
        )
        .optional()
        .map_err(|e| e.to_string())?
        .and_then(|(x, y, w, h)| match (x, y, w, h) {
            (Some(x), Some(y), Some(w), Some(h)) => Some((x, y, w, h)),
            _ => None,
        });
    let Some((bx, by, bw, bh)) = bounds else { return Ok(()) };

    // Grid-capacity floor: `cols` derived from the box's OWN current width, the same
    // way `place_object_in_box_core` derives it — not `materialize`'s fixed 4, since a
    // narrower (or user-resized) box genuinely fits fewer columns and needs more rows
    // to hold the same member count. This keeps the two grid layouts from disagreeing
    // about capacity (was a hardcoded-4-vs-derived-1 mismatch pre-v0.15.3-fix). Since
    // `cols` comes from `bw` itself, `w_grid` (below) is always <= `bw` — the grid
    // floor alone never widens a box, only the position floor (below) can.
    let cols = ((bw - 2.0 * config::BOX_PAD) / config::CELL_W).floor().max(1.0) as i64;
    let unpinned_count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM objects WHERE primary_collection_id = ?1 AND deleted_at IS NULL AND pinned = 0",
            [collection_id],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    // i64 has no stable `div_ceil`; manual ceiling division (usize's `div_ceil` is
    // used elsewhere in this codebase where the count is already a `usize`).
    let rows_needed = if unpinned_count > 0 { (unpinned_count + cols - 1) / cols } else { 0 };
    let w_grid = cols as f64 * config::CELL_W + 2.0 * config::BOX_PAD;
    let h_grid = rows_needed as f64 * config::CELL_H + config::HEADER + 2.0 * config::BOX_PAD;

    // Position floor: bounding rect of every member's actual `canvas_x/y` (covers
    // pinned/dragged members sitting near an edge). Box-relative and extended only
    // right/down — members are always dropped inside current bounds, so x/y stay.
    let (mut positions_w, mut positions_h) = (0.0f64, 0.0f64);
    {
        let mut stmt = conn
            .prepare(
                "SELECT canvas_x, canvas_y FROM objects WHERE primary_collection_id = ?1 \
                 AND deleted_at IS NULL AND canvas_x IS NOT NULL AND canvas_y IS NOT NULL",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([collection_id], |r| Ok((r.get::<_, f64>(0)?, r.get::<_, f64>(1)?)))
            .map_err(|e| e.to_string())?;
        for row in rows {
            let (x, y) = row.map_err(|e| e.to_string())?;
            let right = (x - bx) + config::CELL_W + config::BOX_PAD;
            let bottom = (y - by) + config::CELL_H + config::BOX_PAD;
            positions_w = positions_w.max(right);
            positions_h = positions_h.max(bottom);
        }
    }

    let new_w = bw.max(w_grid).max(positions_w);
    let new_h = bh.max(h_grid).max(positions_h);
    if new_w > bw || new_h > bh {
        conn.execute(
            "UPDATE collections SET canvas_box_w = ?1, canvas_box_h = ?2 WHERE id = ?3",
            params![new_w, new_h, collection_id],
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// The single write path for canvas membership: set (or clear) the Primary Collection
/// and ALWAYS pin (ADR-0002 / D7 — manual intent opts out of future Sync, even when
/// dragged out of a box).
pub(crate) fn assign_to_collection_core(
    conn: &Connection,
    object_id: &str,
    collection_id: Option<&str>,
) -> Result<(), String> {
    conn.execute(
        "UPDATE objects SET primary_collection_id = ?1, pinned = 1 WHERE id = ?2",
        params![collection_id, object_id],
    )
    .map_err(|e| e.to_string())?;
    if let Some(cid) = collection_id {
        ensure_box_fits(conn, cid)?;
    }
    Ok(())
}

#[tauri::command]
pub fn assign_to_collection(
    state: State<AppState>,
    object_id: String,
    collection_id: Option<String>,
) -> Result<(), String> {
    conn!(state, c => { assign_to_collection_core(c, &object_id, collection_id.as_deref()) })
}

/// Atomic canvas capture: create an Object at a canvas position, optionally with an
/// attachment file (image/pdf drop). Returns the card-ready CanvasObject.
#[tauri::command]
pub fn create_canvas_object(
    state: State<AppState>,
    input: NewObject,
    bytes: Option<Vec<u8>>,
    mime: Option<String>,
) -> Result<CanvasObject, String> {
    let vault = state
        .vault
        .lock()
        .unwrap()
        .clone()
        .ok_or("vault not initialized")?;
    let guard = state.db.lock().unwrap();
    let c = guard.as_ref().ok_or("vault not initialized")?;

    let id = insert_object(c, &input).map_err(|e| e.to_string())?;

    let attachment_path = match (bytes, mime) {
        (Some(b), Some(m)) => Some(persist_attachment(c, &vault, &id, &b, &m)?.file_path),
        _ => None,
    };

    let object = fetch_one(c, &id)?;
    Ok(CanvasObject {
        object,
        attachment_path,
    })
}

/// Map a file extension to (Object type, mime) for canvas import. Only image/pdf
/// are accepted; anything else is skipped.
fn classify(ext: &str) -> Option<(&'static str, &'static str)> {
    match ext {
        "png" => Some(("image", "image/png")),
        "jpg" | "jpeg" => Some(("image", "image/jpeg")),
        "gif" => Some(("image", "image/gif")),
        "webp" => Some(("image", "image/webp")),
        "bmp" => Some(("image", "image/bmp")),
        "svg" => Some(("image", "image/svg+xml")),
        "avif" => Some(("image", "image/avif")),
        "pdf" => Some(("pdf", "application/pdf")),
        _ => None,
    }
}

/// v0.8 D1: the Folder tree in one round trip — every Collection with its member
/// count and tag histogram (subfolders), plus the *Unfiled* pseudo-folder's count.
/// User-created Collections sort before sync-created ones (§3: "user-created first"),
/// alphabetically within each group.
pub(crate) fn list_collections_with_counts_core(conn: &Connection) -> Result<FolderOverview, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id, name, created_by, created_at, canvas_box_x, canvas_box_y, \
             canvas_box_w, canvas_box_h FROM collections \
             ORDER BY (created_by != 'user'), name",
        )
        .map_err(|e| e.to_string())?;
    let colls: Vec<Collection> = stmt
        .query_map([], row_to_collection)
        .map_err(|e| e.to_string())?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| e.to_string())?;
    drop(stmt);

    let mut out = Vec::with_capacity(colls.len());
    for collection in colls {
        let member_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM objects WHERE primary_collection_id = ?1 AND deleted_at IS NULL",
                [&collection.id],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        let mut tag_stmt = conn
            .prepare(
                "SELECT t.id, t.name, COUNT(*) FROM object_tags ot \
                 JOIN tags t ON t.id = ot.tag_id \
                 JOIN objects o ON o.id = ot.object_id \
                 WHERE o.primary_collection_id = ?1 AND o.deleted_at IS NULL \
                 GROUP BY t.id, t.name ORDER BY t.name",
            )
            .map_err(|e| e.to_string())?;
        let tags = tag_stmt
            .query_map([&collection.id], |r| {
                Ok(TagCount { id: r.get(0)?, name: r.get(1)?, count: r.get(2)? })
            })
            .map_err(|e| e.to_string())?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|e| e.to_string())?;
        out.push(CollectionSummary { collection, member_count, tags });
    }

    let unfiled_count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM objects WHERE primary_collection_id IS NULL AND deleted_at IS NULL",
            [],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;

    Ok(FolderOverview { collections: out, unfiled_count })
}

#[tauri::command]
pub fn list_collections_with_counts(state: State<AppState>) -> Result<FolderOverview, String> {
    conn!(state, c => { list_collections_with_counts_core(c) })
}

/// v0.8 D1: the folder content query — a Collection's members (`collection_id = None`
/// means *Unfiled*), optionally filtered to one tag subfolder. Always live, never cached
/// server-side (D7 — this must never be able to disagree with the Canvas).
#[tauri::command]
pub fn list_collection_members(
    state: State<AppState>,
    collection_id: Option<String>,
    tag_id: Option<String>,
) -> Result<Vec<ObjectWithTags>, String> {
    conn!(state, c => {
        let sql = format!(
            "SELECT {COLS} FROM objects o WHERE o.deleted_at IS NULL \
             AND ((:collection_id IS NULL AND o.primary_collection_id IS NULL) \
                  OR o.primary_collection_id = :collection_id) \
             AND (:tag_id IS NULL OR EXISTS ( \
                    SELECT 1 FROM object_tags ot WHERE ot.object_id = o.id AND ot.tag_id = :tag_id)) \
             ORDER BY o.modified_at DESC"
        );
        let mut stmt = c.prepare(&sql).map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(
                named_params! { ":collection_id": collection_id, ":tag_id": tag_id },
                row_to_object,
            )
            .map_err(|e| e.to_string())?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|e| e.to_string())?;
        with_tags(c, rows).map_err(|e| e.to_string())
    })
}

/// v0.8 D4: union two Collections — repoint members' `primary_collection_id` from the
/// loser to the survivor, then drop the loser row (which also drops its canvas box).
/// Members' `pinned` state is untouched — merging is a rename-plus-union, not a
/// re-classification.
pub(crate) fn merge_collections_core(conn: &Connection, loser_id: &str, survivor_id: &str) -> Result<(), String> {
    conn.execute(
        "UPDATE objects SET primary_collection_id = ?1 WHERE primary_collection_id = ?2",
        params![survivor_id, loser_id],
    )
    .map_err(|e| e.to_string())?;
    conn.execute("DELETE FROM collections WHERE id = ?1", [loser_id])
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn merge_collections(state: State<AppState>, loser_id: String, survivor_id: String) -> Result<(), String> {
    conn!(state, c => { merge_collections_core(c, &loser_id, &survivor_id) })
}

/// v0.8 D3: delete a Collection. `unpin_members` ON (default) clears both
/// `primary_collection_id` and `pinned` so the next Sync re-files them; OFF clears
/// only the membership, leaving members pinned-loose (Sync will never touch them).
pub(crate) fn delete_collection_core(conn: &Connection, id: &str, unpin_members: bool) -> Result<(), String> {
    if unpin_members {
        conn.execute(
            "UPDATE objects SET primary_collection_id = NULL, pinned = 0 WHERE primary_collection_id = ?1",
            [id],
        )
    } else {
        conn.execute(
            "UPDATE objects SET primary_collection_id = NULL WHERE primary_collection_id = ?1",
            [id],
        )
    }
    .map_err(|e| e.to_string())?;
    conn.execute("DELETE FROM collections WHERE id = ?1", [id])
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn delete_collection(state: State<AppState>, id: String, unpin_members: bool) -> Result<(), String> {
    conn!(state, c => { delete_collection_core(c, &id, unpin_members) })
}

/// v0.8 §5.4 / §8 item 3: Folder-view "Move to…" has no drag gesture to derive a
/// canvas position from (unlike a Board drag, which calls `update_object_position`
/// itself). Grid-packs the Object into its new Collection's box so a Canvas visit
/// afterward shows it inside the box, without touching `assign_to_collection` (D2's
/// single write path for membership stays exactly as the v0.3 Board drag left it).
/// A no-op if the Collection has no box yet, or `collection_id` is None (Unfiled).
pub(crate) fn place_object_in_box_core(
    conn: &Connection,
    object_id: &str,
    collection_id: Option<&str>,
) -> Result<(), String> {
    let Some(collection_id) = collection_id else { return Ok(()) };

    // v0.15.3: grow BEFORE computing the slot, so the slot below always lands
    // inside the (possibly just-grown) box — `assign_to_collection` already ran by
    // the time Move-to/File-as calls this (D2's single membership write path), so
    // `collection_id`'s member count already reflects this object.
    ensure_box_fits(conn, collection_id)?;

    let bounds: Option<(f64, f64, f64, f64)> = conn
        .query_row(
            "SELECT canvas_box_x, canvas_box_y, canvas_box_w, canvas_box_h FROM collections WHERE id = ?1",
            [collection_id],
            |r| {
                Ok((
                    r.get::<_, Option<f64>>(0)?,
                    r.get::<_, Option<f64>>(1)?,
                    r.get::<_, Option<f64>>(2)?,
                    r.get::<_, Option<f64>>(3)?,
                ))
            },
        )
        .optional()
        .map_err(|e| e.to_string())?
        .and_then(|(x, y, w, h)| match (x, y, w, h) {
            (Some(x), Some(y), Some(w), Some(h)) => Some((x, y, w, h)),
            _ => None,
        });
    let Some((bx, by, bw, _bh)) = bounds else { return Ok(()) };

    let member_count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM objects WHERE primary_collection_id = ?1 AND deleted_at IS NULL AND id != ?2",
            params![collection_id, object_id],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    let cols = ((bw - 2.0 * config::BOX_PAD) / config::CELL_W).floor().max(1.0) as i64;
    let col = member_count % cols;
    let row = member_count / cols;
    let x = bx + config::BOX_PAD + (col as f64) * config::CELL_W;
    let y = by + config::HEADER + config::BOX_PAD + (row as f64) * config::CELL_H;
    conn.execute(
        "UPDATE objects SET canvas_x = ?1, canvas_y = ?2 WHERE id = ?3",
        params![x, y, object_id],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn place_object_in_box(
    state: State<AppState>,
    object_id: String,
    collection_id: Option<String>,
) -> Result<(), String> {
    conn!(state, c => { place_object_in_box_core(c, &object_id, collection_id.as_deref()) })
}

/// Native drag-drop / file-picker import: copy each file into the Vault (disk-to-disk,
/// no bytes through IPC) and create one Object per accepted file. Positions cascade
/// from (base_x, base_y). Non-image/pdf files are skipped.
#[tauri::command]
pub fn import_files_to_vault(
    state: State<AppState>,
    paths: Vec<String>,
    canvas_id: String,
    base_x: f64,
    base_y: f64,
) -> Result<Vec<CanvasObject>, String> {
    let vault = state
        .vault
        .lock()
        .unwrap()
        .clone()
        .ok_or("vault not initialized")?;
    let guard = state.db.lock().unwrap();
    let c = guard.as_ref().ok_or("vault not initialized")?;
    import_files_core(c, &vault, paths, &canvas_id, base_x, base_y)
}

/// Testable core: for each accepted file, insert an Object and copy its bytes into the
/// Vault **atomically**. The insert + attachment copy run in one transaction so a copy
/// failure (e.g. an unreadable source, a missing `attachments/` dir) rolls back the
/// whole batch instead of leaving a "ghost" Object — a row that shows a title in the
/// Inbox/Folders but has no attachment to open. That corruption was the drag-drop bug.
pub(crate) fn import_files_core(
    conn: &Connection,
    vault: &std::path::Path,
    paths: Vec<String>,
    canvas_id: &str,
    base_x: f64,
    base_y: f64,
) -> Result<Vec<CanvasObject>, String> {
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;

    let mut out = Vec::new();
    let mut i = 0.0;
    for p in &paths {
        let src = PathBuf::from(p);
        let ext = src
            .extension()
            .and_then(|e| e.to_str())
            .map(|s| s.to_ascii_lowercase())
            .unwrap_or_default();
        let Some((type_, mime)) = classify(&ext) else {
            continue;
        };
        let title = src.file_name().and_then(|f| f.to_str()).map(str::to_string);
        let input = NewObject {
            r#type: type_.to_string(),
            title,
            content: None,
            source: "inbox".to_string(),
            canvas_id: Some(canvas_id.to_string()),
            canvas_x: Some(base_x + i * 28.0),
            canvas_y: Some(base_y + i * 28.0),
            content_format: None,
        };
        let id = insert_object(&tx, &input).map_err(|e| e.to_string())?;
        // Name the failing file in the error — makes a bad import diagnosable from the toast.
        let att = persist_attachment_from_path(&tx, vault, &id, &src, mime)
            .map_err(|e| format!("{}: {e}", src.display()))?;
        let object = fetch_one(&tx, &id)?;
        out.push(CanvasObject {
            object,
            attachment_path: Some(att.file_path),
        });
        i += 1.0;
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::{make_object, TestVault};

    /// v0.15 regression: `list_canvas_objects` read the attachment-path subquery by
    /// positional index 17 — correct until v0.13 appended `content_format` to COLS
    /// (index 17 became content_format), after which every image object's
    /// `attachment_path` was the literal string "tiptap"/"markdown" and the asset
    /// protocol 403'd all previews. Locks in the by-name read.
    #[test]
    fn v0_15_canvas_objects_attachment_path_not_content_format() {
        let v = TestVault::new();
        let canvas = ensure_inbox(&v.conn).unwrap();
        let obj = make_object(&v.conn, "image", "a pic");
        v.conn
            .execute("UPDATE objects SET canvas_id = ?1, content_format = 'tiptap' WHERE id = ?2", [&canvas, &obj])
            .unwrap();
        v.conn
            .execute(
                "INSERT INTO attachments (id, object_id, file_path, mime_type, created_at) \
                 VALUES ('att-x', ?1, 'attachments/x.png', 'image/png', 0)",
                [&obj],
            )
            .unwrap();

        let out = list_canvas_objects_core(&v.conn, v.vault_path(), &canvas).unwrap();
        let card = out.iter().find(|c| c.object.id == obj).unwrap();
        let path = card.attachment_path.as_deref().unwrap();
        assert!(
            path.ends_with("x.png") && !path.ends_with("tiptap"),
            "attachment_path must come from the attachments row, got {path:?}"
        );
    }

    #[test]
    fn v0_3_ensure_inbox_idempotent() {
        let v = TestVault::new();
        let id1 = ensure_inbox(&v.conn).unwrap();
        let id2 = ensure_inbox(&v.conn).unwrap();
        assert_eq!(id1, id2);
        let count: i64 = v
            .conn
            .query_row("SELECT COUNT(*) FROM canvases WHERE kind = 'inbox'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(count, 1);
    }

    #[test]
    fn v0_3_ensure_inbox_backfills_canvasless_objects() {
        let v = TestVault::new();
        let id = make_object(&v.conn, "note", "loose");
        let inbox = ensure_inbox(&v.conn).unwrap();
        let obj = fetch_one(&v.conn, &id).unwrap();
        assert_eq!(obj.canvas_id.as_deref(), Some(inbox.as_str()));
        assert!(obj.canvas_x.is_some() && obj.canvas_y.is_some());
    }

    #[test]
    fn v0_3_assign_to_collection_sets_primary_and_pins() {
        let v = TestVault::new();
        let object_id = make_object(&v.conn, "note", "A");
        let coll_id = Uuid::now_v7().to_string();
        v.conn
            .execute(
                "INSERT INTO collections (id, name, created_by, created_at) VALUES (?1, 'Box', 'user', 0)",
                [&coll_id],
            )
            .unwrap();

        assign_to_collection_core(&v.conn, &object_id, Some(&coll_id)).unwrap();

        let obj = fetch_one(&v.conn, &object_id).unwrap();
        assert_eq!(obj.primary_collection_id.as_deref(), Some(coll_id.as_str()));
        assert!(obj.pinned, "ADR-0002/D7: manual assignment always pins");
    }

    #[test]
    fn v0_3_assign_to_collection_none_clears_membership_but_still_pins() {
        let v = TestVault::new();
        let object_id = make_object(&v.conn, "note", "A");
        assign_to_collection_core(&v.conn, &object_id, None).unwrap();

        let obj = fetch_one(&v.conn, &object_id).unwrap();
        assert_eq!(obj.primary_collection_id, None);
        assert!(obj.pinned, "dragging out of a box is still manual intent — pins (D7)");
    }

    #[test]
    fn v0_3_classify_extension_gate() {
        assert_eq!(classify("png"), Some(("image", "image/png")));
        assert_eq!(classify("pdf"), Some(("pdf", "application/pdf")));
        assert_eq!(classify("docx"), None, "non-image/pdf extensions are skipped");
    }

    #[test]
    fn v0_3_import_files_happy_path_creates_object_and_copies_file() {
        let v = TestVault::new();
        let inbox = ensure_inbox(&v.conn).unwrap();
        let src = v.vault_path().join("src.png");
        std::fs::write(&src, b"pngbytes").unwrap();

        let out = import_files_core(
            &v.conn,
            v.vault_path(),
            vec![src.to_string_lossy().to_string()],
            &inbox,
            0.0,
            0.0,
        )
        .unwrap();

        assert_eq!(out.len(), 1);
        let att = out[0].attachment_path.as_ref().unwrap();
        assert!(std::path::Path::new(att).exists(), "attachment file copied into Vault");
        let objects: i64 = v
            .conn
            .query_row("SELECT COUNT(*) FROM objects WHERE deleted_at IS NULL", [], |r| r.get(0))
            .unwrap();
        assert_eq!(objects, 1);
    }

    #[test]
    fn v0_3_import_files_copy_failure_leaves_no_ghost_object() {
        // Regression: an unreadable/missing source used to commit the Object row before
        // the copy failed, leaving a title-only "ghost" that couldn't be opened. The
        // batch is now transactional — a copy failure must roll back the Object too.
        let v = TestVault::new();
        let inbox = ensure_inbox(&v.conn).unwrap();
        let missing = v.vault_path().join("does_not_exist.png");

        let res = import_files_core(
            &v.conn,
            v.vault_path(),
            vec![missing.to_string_lossy().to_string()],
            &inbox,
            0.0,
            0.0,
        );

        assert!(res.is_err(), "import of an unreadable file must fail");
        let objects: i64 = v
            .conn
            .query_row("SELECT COUNT(*) FROM objects WHERE deleted_at IS NULL", [], |r| r.get(0))
            .unwrap();
        assert_eq!(objects, 0, "no ghost Object left behind on copy failure");
        let atts: i64 = v
            .conn
            .query_row("SELECT COUNT(*) FROM attachments", [], |r| r.get(0))
            .unwrap();
        assert_eq!(atts, 0);
    }

    #[test]
    fn v0_3_create_canvas_object_persists_position() {
        let v = TestVault::new();
        let inbox = ensure_inbox(&v.conn).unwrap();
        let id = insert_object(
            &v.conn,
            &NewObject {
                r#type: "note".to_string(),
                title: Some("dropped".to_string()),
                content: None,
                source: "inbox".to_string(),
                canvas_id: Some(inbox.clone()),
                canvas_x: Some(123.5),
                canvas_y: Some(456.5),
                content_format: None,
            },
        )
        .unwrap();
        let obj = fetch_one(&v.conn, &id).unwrap();
        assert_eq!(obj.canvas_id.as_deref(), Some(inbox.as_str()));
        assert_eq!(obj.canvas_x, Some(123.5));
        assert_eq!(obj.canvas_y, Some(456.5));
    }

    #[test]
    fn v0_8_folder_counts_match_membership() {
        let v = TestVault::new();
        v.conn
            .execute("INSERT INTO collections (id, name, created_by, created_at) VALUES ('c1', 'Box', 'user', 0)", [])
            .unwrap();
        let a = make_object(&v.conn, "note", "A");
        let b = make_object(&v.conn, "note", "B");
        v.conn.execute("UPDATE objects SET primary_collection_id = 'c1' WHERE id IN (?1, ?2)", [&a, &b]).unwrap();

        let overview = list_collections_with_counts_core(&v.conn).unwrap();
        let summary = overview.collections.iter().find(|c| c.collection.id == "c1").unwrap();
        assert_eq!(summary.member_count, 2);
    }

    #[test]
    fn v0_8_merge_collections_moves_members_and_deletes_loser() {
        let v = TestVault::new();
        v.conn
            .execute("INSERT INTO collections (id, name, created_by, created_at) VALUES ('loser', 'A', 'user', 0)", [])
            .unwrap();
        v.conn
            .execute("INSERT INTO collections (id, name, created_by, created_at) VALUES ('survivor', 'B', 'user', 0)", [])
            .unwrap();
        let obj = make_object(&v.conn, "note", "A");
        v.conn.execute("UPDATE objects SET primary_collection_id = 'loser' WHERE id = ?1", [&obj]).unwrap();

        merge_collections_core(&v.conn, "loser", "survivor").unwrap();

        let coll = fetch_one(&v.conn, &obj).unwrap().primary_collection_id;
        assert_eq!(coll.as_deref(), Some("survivor"));
        let loser_gone: i64 =
            v.conn.query_row("SELECT COUNT(*) FROM collections WHERE id = 'loser'", [], |r| r.get(0)).unwrap();
        assert_eq!(loser_gone, 0);
    }

    #[test]
    fn v0_8_delete_collection_unpin_true_clears_membership_and_pin() {
        let v = TestVault::new();
        v.conn
            .execute("INSERT INTO collections (id, name, created_by, created_at) VALUES ('c1', 'A', 'user', 0)", [])
            .unwrap();
        let obj = make_object(&v.conn, "note", "A");
        v.conn
            .execute("UPDATE objects SET primary_collection_id = 'c1', pinned = 1 WHERE id = ?1", [&obj])
            .unwrap();

        delete_collection_core(&v.conn, "c1", true).unwrap();

        let after = fetch_one(&v.conn, &obj).unwrap();
        assert_eq!(after.primary_collection_id, None);
        assert!(!after.pinned, "unpin_members=true should clear the Sync pin too");
    }

    #[test]
    fn v0_8_delete_collection_unpin_false_leaves_members_pinned_loose() {
        let v = TestVault::new();
        v.conn
            .execute("INSERT INTO collections (id, name, created_by, created_at) VALUES ('c1', 'A', 'user', 0)", [])
            .unwrap();
        let obj = make_object(&v.conn, "note", "A");
        v.conn
            .execute("UPDATE objects SET primary_collection_id = 'c1', pinned = 1 WHERE id = ?1", [&obj])
            .unwrap();

        delete_collection_core(&v.conn, "c1", false).unwrap();

        let after = fetch_one(&v.conn, &obj).unwrap();
        assert_eq!(after.primary_collection_id, None);
        assert!(after.pinned, "unpin_members=false should leave the member pinned-loose (Sync never touches it)");
    }

    // --- v0.15.3: ensure_box_fits (auto-grow) ---

    fn make_box(conn: &Connection, id: &str, x: f64, y: f64, w: f64, h: f64) {
        conn.execute(
            "INSERT INTO collections (id, name, created_by, created_at, \
             canvas_box_x, canvas_box_y, canvas_box_w, canvas_box_h) \
             VALUES (?1, 'Box', 'user', 0, ?2, ?3, ?4, ?5)",
            params![id, x, y, w, h],
        )
        .unwrap();
    }

    #[test]
    fn v0_15_3_ensure_box_fits_grows_on_assign_beyond_capacity() {
        let v = TestVault::new();
        // A 4-col-wide box (`cols` is now derived from `bw` itself, matching
        // `place_object_in_box_core` — not a hardcoded 4) with deliberately
        // insufficient height: 5 members need 2 rows, the stored height fits none.
        let bw = 4.0 * crate::sync::config::CELL_W + 2.0 * crate::sync::config::BOX_PAD;
        make_box(&v.conn, "c1", 0.0, 0.0, bw, 50.0);

        // 5 unpinned members > one 4-col row's worth ⇒ needs 2 rows.
        for i in 0..5 {
            let obj = make_object(&v.conn, "note", &format!("N{i}"));
            assign_to_collection_core(&v.conn, &obj, Some("c1")).unwrap();
            // assign_to_collection_core always pins (D7) — un-pin so this test's
            // members count toward the grid-capacity floor, not the position floor.
            v.conn.execute("UPDATE objects SET pinned = 0 WHERE id = ?1", [&obj]).unwrap();
        }
        ensure_box_fits(&v.conn, "c1").unwrap();

        let (w, h): (f64, f64) = v
            .conn
            .query_row(
                "SELECT canvas_box_w, canvas_box_h FROM collections WHERE id = 'c1'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        let expected_h = 2.0 * crate::sync::config::CELL_H + crate::sync::config::HEADER + 2.0 * crate::sync::config::BOX_PAD;
        assert_eq!(w, bw, "the grid floor alone never widens a box (cols is derived from bw itself)");
        assert_eq!(h, expected_h, "height grows to fit 2 rows (5 members / 4 cols)");
    }

    #[test]
    fn v0_15_3_ensure_box_fits_encloses_far_positioned_pinned_member() {
        let v = TestVault::new();
        make_box(&v.conn, "c1", 0.0, 0.0, 100.0, 100.0);
        let obj = make_object(&v.conn, "note", "far");
        v.conn
            .execute(
                "UPDATE objects SET primary_collection_id = 'c1', pinned = 1, canvas_x = 500, canvas_y = 700 \
                 WHERE id = ?1",
                [&obj],
            )
            .unwrap();

        ensure_box_fits(&v.conn, "c1").unwrap();

        let (w, h): (f64, f64) = v
            .conn
            .query_row("SELECT canvas_box_w, canvas_box_h FROM collections WHERE id = 'c1'", [], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .unwrap();
        assert!(w >= 500.0 + crate::sync::config::CELL_W, "box must widen to enclose the far pinned member");
        assert!(h >= 700.0 + crate::sync::config::CELL_H, "box must heighten to enclose the far pinned member");
    }

    #[test]
    fn v0_15_3_ensure_box_fits_never_shrinks() {
        let v = TestVault::new();
        make_box(&v.conn, "c1", 10.0, 20.0, 2000.0, 2000.0);
        // No members at all — grid/position floors are both far below the stored size.

        ensure_box_fits(&v.conn, "c1").unwrap();

        let (w, h): (f64, f64) = v
            .conn
            .query_row("SELECT canvas_box_w, canvas_box_h FROM collections WHERE id = 'c1'", [], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .unwrap();
        assert_eq!(w, 2000.0, "an oversized box must never shrink");
        assert_eq!(h, 2000.0, "an oversized box must never shrink");
    }

    #[test]
    fn v0_15_3_ensure_box_fits_never_moves_xy() {
        let v = TestVault::new();
        make_box(&v.conn, "c1", 50.0, 75.0, 100.0, 100.0);
        let obj = make_object(&v.conn, "note", "far");
        v.conn
            .execute(
                "UPDATE objects SET primary_collection_id = 'c1', pinned = 1, canvas_x = 1000, canvas_y = 1000 \
                 WHERE id = ?1",
                [&obj],
            )
            .unwrap();

        ensure_box_fits(&v.conn, "c1").unwrap();

        let (x, y): (f64, f64) = v
            .conn
            .query_row("SELECT canvas_box_x, canvas_box_y FROM collections WHERE id = 'c1'", [], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .unwrap();
        assert_eq!(x, 50.0, "growth must never reposition the box (ADR-0002/D10)");
        assert_eq!(y, 75.0, "growth must never reposition the box (ADR-0002/D10)");
    }

    #[test]
    fn v0_15_3_ensure_box_fits_noop_when_no_bounds() {
        let v = TestVault::new();
        v.conn
            .execute("INSERT INTO collections (id, name, created_by, created_at) VALUES ('c1', 'A', 'user', 0)", [])
            .unwrap();
        // No canvas_box_* set (all NULL) — materialize's new-box branch owns initial sizing.
        ensure_box_fits(&v.conn, "c1").unwrap();

        let w: Option<f64> = v
            .conn
            .query_row("SELECT canvas_box_w FROM collections WHERE id = 'c1'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(w, None, "a boxless Collection stays boxless");
    }

    #[test]
    fn v0_15_3_place_object_in_box_slot_fits_after_grow() {
        let v = TestVault::new();
        // 4-col-wide box (matches both this fn's width-derived `cols` AND
        // `ensure_box_fits`'s fixed 4-col grid-capacity formula — same as
        // `materialize`'s layout), sized for exactly 1 row (4 members).
        let cell_w = crate::sync::config::CELL_W;
        let cell_h = crate::sync::config::CELL_H;
        let pad = crate::sync::config::BOX_PAD;
        let header = crate::sync::config::HEADER;
        let bw = 4.0 * cell_w + 2.0 * pad;
        let bh_original = 1.0 * cell_h + header + 2.0 * pad;
        make_box(&v.conn, "c1", 0.0, 0.0, bw, bh_original);

        // Fill the single row to capacity: 4 existing members already in c1.
        for i in 0..4 {
            let obj = make_object(&v.conn, "note", &format!("N{i}"));
            v.conn.execute("UPDATE objects SET primary_collection_id = 'c1' WHERE id = ?1", [&obj]).unwrap();
        }

        // A 5th member joins the same Collection (membership already written, as the
        // real Move-to flow does via assign_to_collection before this call) — it
        // needs a second row, which the OLD box height doesn't have room for.
        let fifth = make_object(&v.conn, "note", "fifth");
        v.conn.execute("UPDATE objects SET primary_collection_id = 'c1' WHERE id = ?1", [&fifth]).unwrap();

        place_object_in_box_core(&v.conn, &fifth, Some("c1")).unwrap();

        let (bx, by, new_bw, new_bh): (f64, f64, f64, f64) = v
            .conn
            .query_row(
                "SELECT canvas_box_x, canvas_box_y, canvas_box_w, canvas_box_h FROM collections WHERE id = 'c1'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .unwrap();
        assert!(new_bh > bh_original, "box must grow taller to fit the second row before the slot is computed");

        let (x, y): (f64, f64) = v
            .conn
            .query_row("SELECT canvas_x, canvas_y FROM objects WHERE id = ?1", [&fifth], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .unwrap();
        assert!(x >= bx && x < bx + new_bw, "fifth member's slot must land inside the grown box (x)");
        assert!(y >= by && y < by + new_bh, "fifth member's slot must land inside the grown box (y)");
    }
}
