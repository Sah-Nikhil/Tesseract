//! Trash (v0.8.5, ADR-0014). `delete_object` (in `commands::objects`) only flips
//! `deleted_at` — everything else here: the Trash view query, restore, immediate
//! purge (D7), and the opportunistic `purge_trash` job (D4/D5/D6) that hard-deletes
//! anything past the retention window and sweeps orphaned attachment files.

use crate::commands::objects::{fetch_one, now_ms, row_to_object, COLS};
use crate::models::{Tombstone, TesseractObject};
use crate::vault::AppState;
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use std::path::Path;
use crate::AppHandle;
use tauri::{Manager, State};
use uuid::Uuid;

/// D1: fixed, not user-configurable this phase.
pub const TRASH_RETENTION_DAYS: i64 = 15;
const TRASH_RETENTION_MS: i64 = TRASH_RETENTION_DAYS * 24 * 60 * 60 * 1000;
/// D6: re-enqueue if the last completed purge is older than this (or never ran).
const STALE_MS: i64 = 24 * 60 * 60 * 1000;

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PurgeSummary {
    pub purged: usize,
    pub swept: usize,
}

/// v0.8.5 §5.2: everything currently in Trash, most-recently-deleted first.
///
/// v0.17: rows whose host Canvas is *also* trashed are hidden — trashing one Custom
/// Canvas with 50 children must show ONE row, not 51. The children are still in the
/// Trash and still restore with their host; `list_canvas_trash_children` expands
/// them on demand.
#[tauri::command]
pub fn list_trash(state: State<AppState>) -> Result<Vec<TesseractObject>, String> {
    let guard = state.db.lock().unwrap();
    let conn = guard.as_ref().ok_or("vault not initialized")?;
    list_trash_core(conn)
}

pub(crate) fn list_trash_core(conn: &Connection) -> Result<Vec<TesseractObject>, String> {
    // The `h.deleted_at = o.deleted_at` clause is load-bearing, not a refinement:
    // hide EXACTLY the rows the host's restore will bring back, and nothing else.
    // `delete_object_core` stamps one timestamp across the whole subtree, so that
    // is precisely the set. Without it, a child trashed SEPARATELY (its own earlier
    // timestamp) also disappeared the moment its canvas was trashed — and
    // `list_canvas_trash_children` filters on the host's timestamp too, so it wasn't
    // listed there either. The row was reachable from nowhere in the UI until the
    // canvas happened to be restored, and would have been purged at 15 days.
    let sql = format!(
        "SELECT {COLS} FROM objects o WHERE o.deleted_at IS NOT NULL \
         AND NOT EXISTS ( \
            SELECT 1 FROM object_ext_canvas ec JOIN objects h ON h.id = ec.object_id \
            WHERE ec.canvas_id = o.canvas_id AND h.deleted_at IS NOT NULL \
              AND h.deleted_at = o.deleted_at) \
         ORDER BY o.deleted_at DESC"
    );
    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let rows = stmt.query_map([], row_to_object).map_err(|e| e.to_string())?;
    rows.collect::<rusqlite::Result<Vec<_>>>().map_err(|e| e.to_string())
}

/// v0.17: the children hidden by `list_trash`'s filter — so the Trash view can
/// expand a trashed Custom Canvas row and show what went with it. Recursive
/// (nested canvases included), scoped to the host's own `deleted_at` so a child
/// trashed separately earlier isn't misattributed to this delete.
#[tauri::command]
pub fn list_canvas_trash_children(
    state: State<AppState>,
    object_id: String,
) -> Result<Vec<TesseractObject>, String> {
    let guard = state.db.lock().unwrap();
    let conn = guard.as_ref().ok_or("vault not initialized")?;
    list_canvas_trash_children_core(conn, &object_id)
}

pub(crate) fn list_canvas_trash_children_core(
    conn: &Connection,
    object_id: &str,
) -> Result<Vec<TesseractObject>, String> {
    let host_deleted_at: Option<i64> = conn
        .query_row("SELECT deleted_at FROM objects WHERE id = ?1", [object_id], |r| r.get(0))
        .optional()
        .map_err(|e| e.to_string())?
        .flatten();
    let Some(deleted_at) = host_deleted_at else { return Ok(Vec::new()) };

    let ids = crate::commands::canvas::descendant_object_ids(conn, object_id)?;
    let sql = format!("SELECT {COLS} FROM objects WHERE id = ?1 AND deleted_at = ?2");
    let mut out = Vec::new();
    for id in &ids {
        let row = conn
            .query_row(&sql, params![id, deleted_at], row_to_object)
            .optional()
            .map_err(|e| e.to_string())?;
        if let Some(row) = row {
            out.push(row);
        }
    }
    Ok(out)
}

/// D3: plain undo — clears `deleted_at`, bumps `modified_at` (syncs like any other
/// edit). No dangling-Collection check needed: v0.8's `delete_collection`/
/// `merge_collections` already clear `primary_collection_id` unconditionally (not
/// filtered by `deleted_at`) before dropping a Collection row, and `PRAGMA
/// foreign_keys = ON` (db/mod.rs) would refuse that DELETE otherwise — a trashed
/// Object can never end up pointing at a dead Collection in the first place.
///
/// v0.17: the exact mirror of `delete_object_core`'s recursion — restoring a Custom
/// Canvas host restores precisely the descendants that share its `deleted_at`, and
/// no others. A child that was trashed separately (its own, earlier timestamp) stays
/// in the Trash, which is the only reading that round-trips.
pub(crate) fn restore_object_core(conn: &Connection, id: &str) -> Result<TesseractObject, String> {
    let now = now_ms();
    let deleted_at: Option<i64> = conn
        .query_row("SELECT deleted_at FROM objects WHERE id = ?1", [id], |r| r.get(0))
        .optional()
        .map_err(|e| e.to_string())?
        .flatten();

    conn.execute(
        "UPDATE objects SET deleted_at = NULL, modified_at = ?1 WHERE id = ?2",
        params![now, id],
    )
    .map_err(|e| e.to_string())?;

    let mut restored_ids = vec![id.to_string()];
    if let Some(deleted_at) = deleted_at {
        for child in crate::commands::canvas::descendant_object_ids(conn, id)? {
            let n = conn
                .execute(
                    "UPDATE objects SET deleted_at = NULL, modified_at = ?1 \
                     WHERE id = ?2 AND deleted_at = ?3",
                    params![now, child, deleted_at],
                )
                .map_err(|e| e.to_string())?;
            if n > 0 {
                restored_ids.push(child);
            }
        }
    }
    // v0.37.1 fix round 1 (S7): a Hindi memo re-derived while it was in the Trash (a script
    // change) has its shown words in the new script, but search and the embedding skip trashed
    // Objects; they catch up now, for every Object this restored.
    crate::ai::romanize::refresh_restored(conn, &restored_ids)?;

    // v0.18.4: trashing a member re-laid its box (`delete_object_core`), so restoring
    // one has to put the card back into that layout — otherwise Restore (and Ctrl+Z on
    // a delete) drops it into a box with no slot for it. v0.19.1: a full layout pass,
    // not a grow, because the restored card needs a slot of its own; a pinned card
    // keeps the position it had before it was trashed.
    let restored = fetch_one(conn, id)?;
    if let Some(cid) = &restored.primary_collection_id {
        crate::commands::canvas::layout_box(conn, cid)?;
    }
    Ok(restored)
}

#[tauri::command]
pub fn restore_object(state: State<AppState>, id: String) -> Result<TesseractObject, String> {
    let guard = state.db.lock().unwrap();
    let conn = guard.as_ref().ok_or("vault not initialized")?;
    restore_object_core(conn, &id)
}

/// D4: hard-delete one trashed Object within its own transaction. vec0 tables have
/// no FK cascade, so their rows are deleted explicitly; the `objects` row's FK
/// cascade takes the ext-table/tags/relationships/attachments *rows*. Attachment
/// *files* are removed best-effort after the commit: a crash in between leaves files
/// without a row, which D5's orphan sweep removes.
/// (No FTS5 row exists yet — v0.9 will add a DELETE trigger that covers this for
/// free, see that plan's D2.)
fn purge_one(conn: &mut Connection, vault: &Path, object_id: &str) -> Result<(), String> {
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    // A phone can restore the Object while "Delete now" is still asking.
    let trashed: Option<bool> = tx
        .query_row("SELECT deleted_at IS NOT NULL FROM objects WHERE id = ?1", [object_id], |r| r.get(0))
        .optional()
        .map_err(|e| e.to_string())?;
    if trashed == Some(false) {
        return Err("this was restored from the Trash, so it was not deleted".into());
    }
    let paths: Vec<String> = {
        let mut stmt = tx
            .prepare("SELECT file_path FROM attachments WHERE object_id = ?1")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([object_id], |r| r.get::<_, String>(0))
            .map_err(|e| e.to_string())?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(|e| e.to_string())?
    };

    // v0.17 D4: nothing cascades in the objects → canvases direction, so purging a
    // Custom Canvas host would otherwise leave an orphan `canvases` row — exactly
    // the state D4's UNIQUE on `object_ext_canvas.canvas_id` exists to make
    // impossible. Done BEFORE `DELETE FROM objects` (the ext row rides the canvas
    // row's own ON DELETE CASCADE). Any child still present is detached first:
    // `objects.canvas_id` is a plain FK with no ON DELETE action, so it would block
    // the canvas delete outright. A detached child falls back to the Inbox on the
    // next `ensure_inbox` backfill rather than wedging the purge pass.
    let host_canvas: Option<String> = tx
        .query_row(
            "SELECT canvas_id FROM object_ext_canvas WHERE object_id = ?1",
            [object_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    if let Some(canvas_id) = &host_canvas {
        tx.execute("UPDATE objects SET canvas_id = NULL WHERE canvas_id = ?1", [canvas_id])
            .map_err(|e| e.to_string())?;
        tx.execute("DELETE FROM canvases WHERE id = ?1", [canvas_id])
            .map_err(|e| e.to_string())?;
    }

    tx.execute("DELETE FROM object_embeddings_text WHERE object_id = ?1", [object_id])
        .map_err(|e| e.to_string())?;
    tx.execute("DELETE FROM object_embeddings_image WHERE object_id = ?1", [object_id])
        .map_err(|e| e.to_string())?;
    tx.execute("DELETE FROM objects WHERE id = ?1", [object_id])
        .map_err(|e| e.to_string())?;

    tx.execute(
        "INSERT OR REPLACE INTO object_tombstones (object_id, purged_at) VALUES (?1, ?2)",
        params![object_id, now_ms()],
    )
    .map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())?;

    // Only now: if the change above had failed, the Object would still be there and need them.
    for p in &paths {
        let _ = std::fs::remove_file(vault.join(p)); // best-effort — D5 sweep is the backstop
    }
    Ok(())
}

/// D7: "Delete now" from the Trash view — the same D4 purge, immediately, behind a
/// strong confirm in the UI.
#[tauri::command]
pub fn purge_object_now(state: State<AppState>, id: String) -> Result<(), String> {
    let mut guard = state.db.lock().unwrap();
    let conn = guard.as_mut().ok_or("vault not initialized")?;
    let vault = state.vault.lock().unwrap().clone().ok_or("vault not initialized")?;
    purge_one(conn, &vault, &id)
}

/// v0.33: how old a `.part` must be before the orphan sweep removes it. A `.part` never
/// has a row: it is an import (or a phone upload) still in flight, which since v0.33
/// copies with no database lock, so the sweep can run in the middle of one. A day is far
/// longer than any copy; `server::sweep_stale_parts` takes them sooner when the server
/// binds.
const ORPHAN_PART_MIN_AGE: std::time::Duration = std::time::Duration::from_secs(24 * 60 * 60);

/// D5: list `attachments/`, delete any file whose name matches no `attachments.file_path`
/// row. Handles both Vault-relative and legacy-absolute stored paths (only the
/// basename is compared). A `.part` younger than `ORPHAN_PART_MIN_AGE` is left alone.
pub(crate) fn sweep_orphans(conn: &Connection, vault: &Path) -> usize {
    let dir = vault.join("attachments");
    let Ok(entries) = std::fs::read_dir(&dir) else { return 0 };
    let known: std::collections::HashSet<String> = {
        let Ok(mut stmt) = conn.prepare("SELECT file_path FROM attachments") else { return 0 };
        let Ok(rows) = stmt.query_map([], |r| r.get::<_, String>(0)) else { return 0 };
        // One row that can't be read means its file would look like an orphan: delete nothing.
        let Ok(paths) = rows.collect::<rusqlite::Result<Vec<_>>>() else { return 0 };
        paths.iter().map(|p| p.rsplit(['/', '\\']).next().unwrap_or("").to_string()).collect()
    };
    let now = std::time::SystemTime::now();
    let mut swept = 0usize;
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if name.ends_with(".part") {
            let young = entry
                .metadata()
                .and_then(|m| m.modified())
                .map(|t| now.duration_since(t).unwrap_or_default() < ORPHAN_PART_MIN_AGE)
                .unwrap_or(true);
            if young {
                continue;
            }
        }
        if !known.contains(&name) && std::fs::remove_file(entry.path()).is_ok() {
            swept += 1;
        }
    }
    swept
}

fn run_purge_pass(conn: &mut Connection, vault: &Path) -> Result<PurgeSummary, String> {
    let cutoff = now_ms() - TRASH_RETENTION_MS;
    let candidates: Vec<String> = {
        let mut stmt = conn
            .prepare("SELECT id FROM objects WHERE deleted_at IS NOT NULL AND deleted_at < ?1")
            .map_err(|e| e.to_string())?;
        let rows = stmt.query_map([cutoff], |r| r.get::<_, String>(0)).map_err(|e| e.to_string())?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(|e| e.to_string())?
    };

    let mut purged = 0usize;
    for id in &candidates {
        purge_one(conn, vault, id)?;
        purged += 1;
    }

    let swept = sweep_orphans(conn, vault);
    Ok(PurgeSummary { purged, swept })
}

/// v0.10 D7: `GET /tombstones?since=` — hard-deletes a phone must also apply so a
/// purged Object doesn't silently reappear on its next `/objects` pull (ADR-0014).
pub(crate) fn list_tombstones_core(conn: &Connection, since: i64) -> Result<Vec<Tombstone>, String> {
    let mut stmt = conn
        .prepare("SELECT object_id, purged_at FROM object_tombstones WHERE purged_at > ?1 ORDER BY purged_at ASC")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([since], |r| {
            Ok(Tombstone { object_id: r.get(0)?, purged_at: r.get(1)? })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<rusqlite::Result<Vec<_>>>().map_err(|e| e.to_string())
}

/// D6: enqueue a `purge_trash` job if none completed in the last 24h (and none is
/// already pending) — app-start trigger, same shape as `insights::maybe_enqueue_on_start`.
/// `object_id` is NULL (vault-wide job), so the per-object partial unique index
/// doesn't dedupe it — checked by hand, same reasoning as `insight_scan`.
pub fn maybe_enqueue_on_start(conn: &Connection) -> rusqlite::Result<()> {
    let last_done: Option<i64> = conn.query_row(
        "SELECT MAX(created_at) FROM sync_jobs WHERE job_type = 'purge_trash' AND status = 'done'",
        [],
        |r| r.get(0),
    )?;
    let stale = match last_done {
        Some(t) => now_ms() - t > STALE_MS,
        None => true,
    };
    if !stale {
        return Ok(());
    }
    let pending: i64 = conn.query_row(
        "SELECT COUNT(*) FROM sync_jobs WHERE job_type = 'purge_trash' AND status = 'pending'",
        [],
        |r| r.get(0),
    )?;
    if pending > 0 {
        return Ok(());
    }
    conn.execute(
        "INSERT INTO sync_jobs (id, object_id, job_type, status, attempts, created_at) \
         VALUES (?1, NULL, 'purge_trash', 'pending', 0, ?2)",
        params![Uuid::now_v7().to_string(), now_ms()],
    )?;
    Ok(())
}

/// Drain one pending `purge_trash` job (called from the job pipeline's drain loop,
/// best-effort — same "shouldn't block the rest of the pipeline" treatment as
/// `insights::drain_pending_scan`).
pub async fn drain_pending_purge(app: &AppHandle) -> Result<PurgeSummary, String> {
    let state = app.state::<AppState>();
    let mut guard = state.db.lock().unwrap();
    let Some(conn) = guard.as_mut() else { return Ok(PurgeSummary::default()) };

    let job_id: Option<String> = conn
        .query_row(
            "SELECT id FROM sync_jobs WHERE job_type = 'purge_trash' AND status = 'pending' LIMIT 1",
            [],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let Some(job_id) = job_id else { return Ok(PurgeSummary::default()) };
    let Some(vault) = state.vault.lock().unwrap().clone() else { return Ok(PurgeSummary::default()) };

    // v0.20.5: was a third copy of the attempts/`failed` SQL. Routed through the
    // single writer so a purge that cannot delete a file says which one.
    match run_purge_pass(conn, &vault) {
        Ok(summary) => {
            crate::jobs::mark(conn, &job_id, Ok(()));
            Ok(summary)
        }
        Err(e) => {
            crate::jobs::mark(conn, &job_id, Err(format!("the Trash purge failed: {e}")));
            Err(e)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::objects::{list_objects_core, patch_object_core};
    use crate::models::ObjectPatch;
    use crate::test_support::{make_object, TestVault};

    const DAY_MS: i64 = 24 * 60 * 60 * 1000;

    /// v0.18.4: trashing a member shrinks its box, and Restore (which is also what
    /// Ctrl+Z on a delete runs) has to be able to put it back. Without the
    /// `ensure_box_fits` on restore, the card comes back into a box too small for it.
    #[test]
    fn v0_18_4_trash_shrinks_the_box_and_restore_grows_it_back() {
        let v = TestVault::new();
        crate::commands::canvas::ensure_inbox(&v.conn).unwrap();
        v.conn
            .execute(
                "INSERT INTO collections (id, name, created_by, created_at, \
                 canvas_box_x, canvas_box_y, canvas_box_w, canvas_box_h) \
                 VALUES ('c1', 'Box', 'user', 0, 0, 0, 2000, 2000)",
                [],
            )
            .unwrap();
        let id = make_object(&v.conn, "note", "member");
        v.conn
            .execute(
                "UPDATE objects SET primary_collection_id = 'c1', pinned = 1, \
                 canvas_x = 1500, canvas_y = 1500 WHERE id = ?1",
                [&id],
            )
            .unwrap();

        crate::commands::objects::delete_object_core(&v.conn, &id).unwrap();
        let (w, h): (f64, f64) = v
            .conn
            .query_row("SELECT canvas_box_w, canvas_box_h FROM collections WHERE id = 'c1'", [], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .unwrap();
        assert_eq!(
            (w, h),
            (crate::sync::config::MIN_BOX_W, crate::sync::config::MIN_BOX_H),
            "trashing the only member re-packs the box down to the floor"
        );

        restore_object_core(&v.conn, &id).unwrap();
        // v0.19.1: the card comes back into the box's LAYOUT, not to the far corner it
        // happened to occupy before being trashed — it was never pinned, so the box
        // owns its position. What restore must guarantee is that it lands inside the
        // box with room for it, which is what the grid slot is.
        let (x, y): (f64, f64) = v
            .conn
            .query_row("SELECT canvas_x, canvas_y FROM objects WHERE id = ?1", [&id], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .unwrap();
        let (w, h): (f64, f64) = v
            .conn
            .query_row("SELECT canvas_box_w, canvas_box_h FROM collections WHERE id = 'c1'", [], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .unwrap();
        assert_eq!((x, y), (24.0, 64.0), "restored into the box's first slot");
        assert!(w >= 240.0 + 24.0 && h >= 64.0 + 120.0, "and the box has room for it");
    }

    #[test]
    fn v0_8_5_soft_delete_sets_deleted_at_and_bumps_modified_at() {
        let v = TestVault::new();
        let id = make_object(&v.conn, "note", "A");
        let before = now_ms();
        let patched =
            patch_object_core(&v.conn, &id, &ObjectPatch { deleted: Some(true), ..Default::default() }).unwrap();
        assert!(patched.deleted_at.is_some());
        assert!(patched.modified_at >= before, "soft delete should bump modified_at (ADR-0014's ?since trick)");
    }

    #[test]
    fn v0_8_5_restore_clears_deleted_at() {
        let v = TestVault::new();
        let id = make_object(&v.conn, "note", "A");
        patch_object_core(&v.conn, &id, &ObjectPatch { deleted: Some(true), ..Default::default() }).unwrap();

        let restored = restore_object_core(&v.conn, &id).unwrap();
        assert_eq!(restored.deleted_at, None);
    }

    #[test]
    fn v0_8_5_purge_pass_respects_15_day_window() {
        let mut v = TestVault::new();
        let old = make_object(&v.conn, "note", "old");
        let recent = make_object(&v.conn, "note", "recent");
        let now = now_ms();
        v.conn.execute("UPDATE objects SET deleted_at = ?1 WHERE id = ?2", params![now - 16 * DAY_MS, old]).unwrap();
        v.conn.execute("UPDATE objects SET deleted_at = ?1 WHERE id = ?2", params![now - 5 * DAY_MS, recent]).unwrap();

        let vault_path = v.vault_path().to_path_buf();
        let summary = run_purge_pass(&mut v.conn, &vault_path).unwrap();
        assert_eq!(summary.purged, 1);

        let old_gone: i64 = v.conn.query_row("SELECT COUNT(*) FROM objects WHERE id = ?1", [&old], |r| r.get(0)).unwrap();
        assert_eq!(old_gone, 0, "past the 15-day window should be hard-deleted");
        let recent_still: i64 =
            v.conn.query_row("SELECT COUNT(*) FROM objects WHERE id = ?1", [&recent], |r| r.get(0)).unwrap();
        assert_eq!(recent_still, 1, "within the 15-day window should be kept");
    }

    /// v0.35 (ADR-0055): a Note purged from the Trash takes its version history with it
    /// (`ON DELETE CASCADE`, which needs `PRAGMA foreign_keys` on — `db::open` sets it);
    /// a Note still in the Trash keeps it.
    #[test]
    fn v0_35_purging_a_note_takes_its_versions_and_the_trash_keeps_them() {
        let mut v = TestVault::new();
        let fk: i64 = v.conn.query_row("PRAGMA foreign_keys", [], |r| r.get(0)).unwrap();
        assert_eq!(fk, 1, "the cascade only fires with foreign keys on");
        let gone = make_object(&v.conn, "note", "gone");
        let kept = make_object(&v.conn, "note", "kept");
        for id in [&gone, &kept] {
            patch_object_core(&v.conn, id, &ObjectPatch { content: Some(format!("words of {id}")), ..Default::default() })
                .unwrap();
            patch_object_core(&v.conn, id, &ObjectPatch { deleted: Some(true), ..Default::default() }).unwrap();
        }
        let versions = |id: &str| -> i64 {
            v.conn.query_row("SELECT COUNT(*) FROM object_versions WHERE object_id = ?1", [id], |r| r.get(0)).unwrap()
        };
        assert_eq!((versions(&gone), versions(&kept)), (1, 1), "moving to the Trash keeps history");
        let now = now_ms();
        v.conn.execute("UPDATE objects SET deleted_at = ?1 WHERE id = ?2", params![now - 16 * DAY_MS, gone]).unwrap();
        let vault_path = v.vault_path().to_path_buf();
        assert_eq!(run_purge_pass(&mut v.conn, &vault_path).unwrap().purged, 1);
        let versions = |id: &str| -> i64 {
            v.conn.query_row("SELECT COUNT(*) FROM object_versions WHERE object_id = ?1", [id], |r| r.get(0)).unwrap()
        };
        assert_eq!(versions(&gone), 0, "the purge took the history");
        assert_eq!(versions(&kept), 1);
    }

    /// ADR-0066: a phone sends an Object again when the desktop purged it before the phone's text or
    /// recording had arrived. A tombstone left behind would make every phone erase it.
    #[test]
    fn v0_45_1_an_object_sent_again_after_a_purge_has_no_tombstone() {
        let mut v = TestVault::new();
        let id = make_object(&v.conn, "note", "n");
        v.conn.execute("UPDATE objects SET deleted_at = ?1 WHERE id = ?2", params![now_ms() - 20 * DAY_MS, id]).unwrap();
        let vault_path = v.vault_path().to_path_buf();
        run_purge_pass(&mut v.conn, &vault_path).unwrap();
        assert_eq!(list_tombstones_core(&v.conn, 0).unwrap().len(), 1);
        let push: crate::models::IncomingObject = serde_json::from_value(serde_json::json!({
            "id": id, "type": "note", "title": "n", "content": "mine", "source": "capture_stream",
            "createdAt": 1, "modifiedAt": 2
        }))
        .unwrap();
        crate::commands::objects::upsert_object_core(&v.conn, &push).unwrap();
        assert_eq!(crate::commands::objects::fetch_one(&v.conn, &id).unwrap().content.as_deref(), Some("mine"));
        assert!(list_tombstones_core(&v.conn, 0).unwrap().is_empty());
    }

    /// A purge the database refuses leaves the Object as it was, files included.
    #[test]
    fn a_failed_purge_keeps_the_objects_files() {
        let mut v = TestVault::new();
        let id = make_object(&v.conn, "image", "old");
        let file = v.vault_path().join("attachments").join("a1.png");
        std::fs::write(&file, b"photo").unwrap();
        crate::commands::attachments::insert_attachment(&v.conn, "a1", &id, "attachments/a1.png", "image/png", 1).unwrap();
        v.conn
            .execute_batch(
                "CREATE TEMP TRIGGER refuse BEFORE INSERT ON object_tombstones \
                 BEGIN SELECT RAISE(ABORT, 'disk full'); END;",
            )
            .unwrap();

        v.conn.execute("UPDATE objects SET deleted_at = 1 WHERE id = ?1", [&id]).unwrap();

        let vault = v.vault_path().to_path_buf();
        assert!(purge_one(&mut v.conn, &vault, &id).is_err());
        assert!(fetch_one(&v.conn, &id).is_ok(), "the Object is still there");
        assert!(file.exists(), "and so is its file");

        v.conn.execute_batch("DROP TRIGGER refuse").unwrap();
        purge_one(&mut v.conn, &vault, &id).unwrap();
        assert!(!file.exists());
    }

    #[test]
    fn an_object_restored_meanwhile_is_not_purged() {
        let mut v = TestVault::new();
        let id = make_object(&v.conn, "note", "restored on the phone");
        let vault = v.vault_path().to_path_buf();
        assert!(purge_one(&mut v.conn, &vault, &id).is_err());
        assert!(fetch_one(&v.conn, &id).is_ok());
        assert!(list_tombstones_core(&v.conn, 0).unwrap().is_empty(), "or every phone would erase it");
    }

    #[test]
    fn an_unreadable_attachment_row_stops_the_sweep() {
        let v = TestVault::new();
        let id = make_object(&v.conn, "image", "photo");
        let file = v.vault_path().join("attachments").join("a1.png");
        std::fs::write(&file, b"photo").unwrap();
        v.conn
            .execute("INSERT INTO attachments (id, object_id, file_path, created_at) VALUES ('a1', ?1, x'ff', 1)", [&id])
            .unwrap();
        assert_eq!(sweep_orphans(&v.conn, v.vault_path()), 0);
        assert!(file.exists());
    }

    /// The clean-up can run at any moment before the upload's row exists.
    #[test]
    fn a_purge_pass_during_a_phone_upload_keeps_the_upload() {
        let mut v = TestVault::new();
        let id = make_object(&v.conn, "image", "from the phone");
        let vault = v.vault_path().to_path_buf();
        let (rel, abs) = crate::commands::attachments::attachment_dest(&vault, "a1", "image/png").unwrap();
        let temp = abs.with_extension("0199.part");
        std::fs::write(&temp, b"photo").unwrap();

        run_purge_pass(&mut v.conn, &vault).unwrap();
        crate::commands::attachments::place_upload(&v.conn, &temp, "a1", &id, &rel, &abs, "image/png").unwrap();
        run_purge_pass(&mut v.conn, &vault).unwrap();

        assert_eq!(std::fs::read(&abs).unwrap(), b"photo");
        assert!(!temp.exists());
    }

    #[test]
    fn v0_33_orphan_sweep_leaves_an_in_flight_part() {
        let v = TestVault::new();
        let dir = v.vault_path().join("attachments");
        let orphan = dir.join("gone.png");
        let fresh = dir.join("a.0199.part");
        let stale = dir.join("b.0199.part");
        for f in [&orphan, &fresh, &stale] {
            std::fs::write(f, b"x").unwrap();
        }
        let two_days_ago = std::time::SystemTime::now() - std::time::Duration::from_secs(2 * 24 * 60 * 60);
        std::fs::File::options().write(true).open(&stale).unwrap().set_modified(two_days_ago).unwrap();

        assert_eq!(sweep_orphans(&v.conn, v.vault_path()), 2);
        assert!(fresh.exists(), "a copy still in flight has no row yet and must survive");
        assert!(!stale.exists(), "a day-old .part is left from a crash and goes");
        assert!(!orphan.exists());
    }

    #[test]
    fn v0_8_5_purge_removes_attachment_files() {
        let mut v = TestVault::new();
        let id = make_object(&v.conn, "image", "photo");
        let now = now_ms();
        v.conn.execute("UPDATE objects SET deleted_at = ?1 WHERE id = ?2", params![now - 20 * DAY_MS, id]).unwrap();

        let file_path = "attachments/x.png";
        let abs = v.vault_path().join(file_path);
        std::fs::write(&abs, b"fake").unwrap();
        v.conn
            .execute(
                "INSERT INTO attachments (id, object_id, file_path, mime_type, created_at) \
                 VALUES ('att1', ?1, ?2, 'image/png', 0)",
                params![id, file_path],
            )
            .unwrap();

        let vault_path = v.vault_path().to_path_buf();
        run_purge_pass(&mut v.conn, &vault_path).unwrap();

        assert!(!abs.exists(), "purge should remove the attachment file from disk (D4/D5)");
    }

    // --- v0.17: recursive Trash for a Custom Canvas ---

    /// Build `Inbox -> outer(2 children) -> inner(1 child)` and return
    /// `(outer_host, outer_canvas, inner_host, inner_canvas, child_ids)`.
    fn seed_nested_canvas(v: &TestVault) -> (String, String, String, Vec<String>) {
        let inbox = crate::commands::canvas::ensure_inbox(&v.conn).unwrap();
        let outer =
            crate::commands::canvas::create_custom_canvas_core(&v.conn, "Marathon", &inbox, 0.0, 0.0).unwrap();
        let outer_canvas: String = v
            .conn
            .query_row(
                "SELECT canvas_id FROM object_ext_canvas WHERE object_id = ?1",
                [&outer.object.id],
                |r| r.get(0),
            )
            .unwrap();
        let inner =
            crate::commands::canvas::create_custom_canvas_core(&v.conn, "Week 4", &outer_canvas, 0.0, 0.0)
                .unwrap();
        let inner_canvas: String = v
            .conn
            .query_row(
                "SELECT canvas_id FROM object_ext_canvas WHERE object_id = ?1",
                [&inner.object.id],
                |r| r.get(0),
            )
            .unwrap();

        let mut children = Vec::new();
        for (canvas, label) in
            [(&outer_canvas, "outer a"), (&outer_canvas, "outer b"), (&inner_canvas, "inner a")]
        {
            let id = make_object(&v.conn, "note", label);
            v.conn
                .execute("UPDATE objects SET canvas_id = ?1 WHERE id = ?2", params![canvas, id])
                .unwrap();
            children.push(id);
        }
        (outer.object.id, outer_canvas, inner.object.id, children)
    }

    #[test]
    fn v0_17_delete_custom_canvas_soft_deletes_children_and_restore_restores_both() {
        let v = TestVault::new();
        let (outer, _outer_canvas, inner, children) = seed_nested_canvas(&v);

        // A child trashed on its own, EARLIER — it must not be swept back in by the
        // host's restore (its `deleted_at` is its own, not the host's).
        let loner = children[1].clone();
        v.conn.execute("UPDATE objects SET deleted_at = 42 WHERE id = ?1", [&loner]).unwrap();

        crate::commands::objects::delete_object_core(&v.conn, &outer).unwrap();

        let host_deleted_at: i64 = v
            .conn
            .query_row("SELECT deleted_at FROM objects WHERE id = ?1", [&outer], |r| r.get(0))
            .unwrap();
        for id in [&children[0], &children[2], &inner] {
            let dt: Option<i64> = v
                .conn
                .query_row("SELECT deleted_at FROM objects WHERE id = ?1", [id], |r| r.get(0))
                .unwrap();
            assert_eq!(
                dt,
                Some(host_deleted_at),
                "every descendant (nested canvases included) shares the host's deleted_at"
            );
        }
        let loner_dt: Option<i64> = v
            .conn
            .query_row("SELECT deleted_at FROM objects WHERE id = ?1", [&loner], |r| r.get(0))
            .unwrap();
        assert_eq!(loner_dt, Some(42), "an already-trashed child keeps its own timestamp");

        restore_object_core(&v.conn, &outer).unwrap();

        for id in [&outer, &children[0], &children[2], &inner] {
            let dt: Option<i64> = v
                .conn
                .query_row("SELECT deleted_at FROM objects WHERE id = ?1", [id], |r| r.get(0))
                .unwrap();
            assert_eq!(dt, None, "restoring the host restores its whole subtree");
        }
        let loner_dt: Option<i64> = v
            .conn
            .query_row("SELECT deleted_at FROM objects WHERE id = ?1", [&loner], |r| r.get(0))
            .unwrap();
        assert_eq!(loner_dt, Some(42), "a separately-trashed child must stay in the Trash");
    }

    #[test]
    fn v0_17_list_trash_hides_children_of_trashed_canvas() {
        let v = TestVault::new();
        let (outer, _outer_canvas, _inner, _children) = seed_nested_canvas(&v);
        let unrelated = make_object(&v.conn, "note", "unrelated");

        crate::commands::objects::delete_object_core(&v.conn, &outer).unwrap();
        crate::commands::objects::delete_object_core(&v.conn, &unrelated).unwrap();

        let rows = list_trash_core(&v.conn).unwrap();
        let ids: Vec<&str> = rows.iter().map(|o| o.id.as_str()).collect();
        assert_eq!(ids.len(), 2, "one canvas delete is ONE Trash row, not 5 — got {ids:?}");
        assert!(ids.contains(&outer.as_str()));
        assert!(ids.contains(&unrelated.as_str()));

        // ...and the hidden ones are reachable on demand for the expand-row UI.
        let kids = list_canvas_trash_children_core(&v.conn, &outer).unwrap();
        assert_eq!(kids.len(), 4, "2 direct children + the nested canvas host + its own child");
    }

    /// v0.17 regression: hiding a trashed canvas's children must hide EXACTLY the
    /// set its restore brings back. A child trashed on its own, earlier, is not in
    /// that set — it used to vanish from `list_trash` (host trashed) AND from
    /// `list_canvas_trash_children` (timestamps differ), leaving a row with no route
    /// to it in the UI at all until the canvas happened to be restored.
    #[test]
    fn v0_17_separately_trashed_child_stays_visible_in_trash() {
        let v = TestVault::new();
        let inbox = crate::commands::canvas::ensure_inbox(&v.conn).unwrap();
        let host = crate::commands::canvas::create_custom_canvas_core(&v.conn, "Marathon", &inbox, 0.0, 0.0)
            .unwrap()
            .object
            .id;
        let (canvas_id, _) = crate::commands::canvas::canvas_of_host(&v.conn, &host).unwrap().unwrap();

        let solo = crate::test_support::make_object(&v.conn, "note", "Trashed on its own");
        let together = crate::test_support::make_object(&v.conn, "note", "Goes with the canvas");
        for id in [&solo, &together] {
            v.conn
                .execute("UPDATE objects SET canvas_id = ?1 WHERE id = ?2", params![canvas_id, id])
                .unwrap();
        }

        // Trash the child by itself first, with its own timestamp...
        crate::commands::objects::delete_object_core(&v.conn, &solo).unwrap();
        v.conn
            .execute("UPDATE objects SET deleted_at = 1000 WHERE id = ?1", [&solo])
            .unwrap();
        // ...then trash the whole canvas.
        crate::commands::objects::delete_object_core(&v.conn, &host).unwrap();

        let listed = list_trash_core(&v.conn).unwrap();
        let ids: Vec<&str> = listed.iter().map(|o| o.id.as_str()).collect();
        assert!(ids.contains(&host.as_str()), "the canvas itself must be listed");
        assert!(
            ids.contains(&solo.as_str()),
            "a separately-trashed child must stay reachable — it is NOT restored with the host"
        );
        assert!(
            !ids.contains(&together.as_str()),
            "a child trashed WITH the host stays hidden behind it"
        );

        // And restoring the host brings back only the same-timestamp child.
        restore_object_core(&v.conn, &host).unwrap();
        let still_trashed: i64 = v
            .conn
            .query_row("SELECT deleted_at IS NOT NULL FROM objects WHERE id = ?1", [&solo], |r| r.get(0))
            .unwrap();
        assert_eq!(still_trashed, 1, "the separately-trashed child stays in the Trash");
    }

    #[test]
    fn v0_17_purge_custom_canvas_removes_its_canvas_row() {
        let mut v = TestVault::new();
        let (outer, outer_canvas, _inner, _children) = seed_nested_canvas(&v);
        crate::commands::objects::delete_object_core(&v.conn, &outer).unwrap();
        let now = now_ms();
        v.conn
            .execute(
                "UPDATE objects SET deleted_at = ?1 WHERE deleted_at IS NOT NULL",
                params![now - 20 * DAY_MS],
            )
            .unwrap();

        let vault_path = v.vault_path().to_path_buf();
        run_purge_pass(&mut v.conn, &vault_path).unwrap();

        let canvases: i64 = v
            .conn
            .query_row("SELECT COUNT(*) FROM canvases WHERE id = ?1", [&outer_canvas], |r| r.get(0))
            .unwrap();
        assert_eq!(canvases, 0, "D4: a purged host must not leave an orphan canvases row behind");
        let custom_left: i64 = v
            .conn
            .query_row("SELECT COUNT(*) FROM canvases WHERE kind = 'custom'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(custom_left, 0, "the nested canvas goes too");
        let ext_left: i64 =
            v.conn.query_row("SELECT COUNT(*) FROM object_ext_canvas", [], |r| r.get(0)).unwrap();
        assert_eq!(ext_left, 0, "the ext rows ride the canvases row's ON DELETE CASCADE");
    }

    #[test]
    fn v0_8_5_default_lists_exclude_trashed() {
        let v = TestVault::new();
        let id = make_object(&v.conn, "note", "A");
        patch_object_core(&v.conn, &id, &ObjectPatch { deleted: Some(true), ..Default::default() }).unwrap();

        let list = list_objects_core(&v.conn, None).unwrap();
        assert!(list.iter().all(|o| o.id != id), "list_objects_core must exclude soft-deleted rows (ADR-0014)");
    }
    /// v0.39 fix round 4, decision (b): the editor stores a photo first and places it in the
    /// scene after. A stored photo the saved scene doesn't use yet is kept (sweep and purge
    /// of live Objects leave it), changes nothing about the drawing's picture, and counts as
    /// stored once a scene places it. A scene that never arrives leaves the photo with its
    /// drawing until the drawing itself is purged.
    #[test]
    fn v0_39_a_photo_stored_before_its_scene_places_it_is_kept() {
        use crate::commands::drawings::{drawing_files_core, fingerprint_in, needs_picture_core, reading_snapshot, save_file_core, save_picture_core};
        use crate::test_support::{make_drawing, FAKE_PNG};
        let shapes = r#"[{"id":"r","type":"rectangle","x":0,"y":0,"width":40,"height":40}]"#;
        let placed = r#"[{"id":"r","type":"rectangle","x":0,"y":0,"width":40,"height":40},{"id":"i","type":"image","x":60,"y":0,"width":40,"height":40,"fileId":"f1"}]"#;
        let mut v = TestVault::new();
        let id = make_drawing(&v.conn, "early photo", shapes);
        let vault = v.vault_path().to_path_buf();
        let db = std::sync::Mutex::new(Some(std::mem::replace(&mut v.conn, Connection::open_in_memory().unwrap())));
        let fp = needs_picture_core(db.lock().unwrap().as_ref().unwrap(), &id).unwrap().unwrap();
        assert!(save_picture_core(&db, &vault, &id, &fp, FAKE_PNG).unwrap());
        let reading_before = reading_snapshot(db.lock().unwrap().as_ref().unwrap(), &id).unwrap();

        assert!(save_file_core(&db, &vault, &id, "f1", "image/png", FAKE_PNG).unwrap(), "stored ahead of its scene");
        let mut conn = db.into_inner().unwrap().unwrap();
        assert_eq!(fingerprint_in(&conn, &id, Some(shapes)).unwrap(), Some(fp), "the picture still matches");
        assert_eq!(needs_picture_core(&conn, &id).unwrap(), None);
        assert_eq!(reading_snapshot(&conn, &id).unwrap(), reading_before);
        assert_eq!(drawing_files_core(&conn, &vault, &id).unwrap().len(), 1);
        let files = |vault: &Path| std::fs::read_dir(vault.join("attachments")).unwrap().count();
        assert_eq!(sweep_orphans(&conn, &vault), 0);
        run_purge_pass(&mut conn, &vault).unwrap();
        assert_eq!(files(&vault), 2, "the photo and the picture are kept");

        // The scene that places it arrives: the photo counts as stored.
        conn.execute("UPDATE objects SET content = ?1 WHERE id = ?2", params![placed, id]).unwrap();
        let unstored = crate::drawing::drawing_fingerprint(placed, &std::collections::HashSet::new());
        assert_ne!(fingerprint_in(&conn, &id, Some(placed)).unwrap(), unstored);

        conn.execute("UPDATE objects SET deleted_at = ?1 WHERE id = ?2", params![now_ms() - 20 * DAY_MS, id]).unwrap();
        run_purge_pass(&mut conn, &vault).unwrap();
        assert_eq!(files(&vault), 0, "it goes with its drawing");
        v.conn = conn;
    }

    /// v0.39: a photo dropped into a drawing is an attachment like any other: the orphan
    /// sweep keeps its file (it has a row), and purging the drawing deletes it.
    #[test]
    fn v0_39_a_drawing_photo_survives_the_sweep_and_goes_with_the_purge() {
        use crate::commands::drawings::save_file_core;
        use crate::test_support::{make_drawing, FAKE_PNG};
        let mut v = TestVault::new();
        let id = make_drawing(&v.conn, "with photo", r#"[{"type":"image","x":0,"y":0,"fileId":"f1"}]"#);
        let vault = v.vault_path().to_path_buf();
        let db = std::sync::Mutex::new(Some(std::mem::replace(&mut v.conn, Connection::open_in_memory().unwrap())));
        save_file_core(&db, &vault, &id, "f1", "image/png", FAKE_PNG).unwrap();
        let fp = crate::commands::drawings::fingerprint_in(db.lock().unwrap().as_ref().unwrap(), &id, Some(r#"[{"type":"image","x":0,"y":0,"fileId":"f1"}]"#)).unwrap().unwrap();
        assert!(crate::commands::drawings::save_picture_core(&db, &vault, &id, &fp, FAKE_PNG).unwrap());
        let mut conn = db.into_inner().unwrap().unwrap();
        let files = |vault: &Path| std::fs::read_dir(vault.join("attachments")).unwrap().count();
        assert_eq!(files(&vault), 2, "the photo and the picture");

        assert_eq!(sweep_orphans(&conn, &vault), 0, "both have rows");
        assert_eq!(files(&vault), 2);

        conn.execute("UPDATE objects SET deleted_at = ?1 WHERE id = ?2", params![now_ms() - 20 * DAY_MS, id]).unwrap();
        run_purge_pass(&mut conn, &vault).unwrap();
        assert_eq!(files(&vault), 0, "purging the drawing removes its photo and picture files");
        v.conn = conn;
    }
}
