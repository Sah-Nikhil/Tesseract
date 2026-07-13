//! Trash (v0.8.5, ADR-0014). `delete_object` (in `commands::objects`) only flips
//! `deleted_at` — everything else here: the Trash view query, restore, immediate
//! purge (D7), and the opportunistic `purge_trash` job (D4/D5/D6) that hard-deletes
//! anything past the retention window and sweeps orphaned attachment files.

use crate::commands::objects::{fetch_one, now_ms, row_to_object, COLS};
use crate::models::{Tombstone, TesseractObject};
use crate::vault::AppState;
use rusqlite::{params, Connection, OptionalExtension, Transaction};
use serde::Serialize;
use std::path::Path;
use tauri::{AppHandle, Manager, State};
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
#[tauri::command]
pub fn list_trash(state: State<AppState>) -> Result<Vec<TesseractObject>, String> {
    let guard = state.db.lock().unwrap();
    let conn = guard.as_ref().ok_or("vault not initialized")?;
    let sql = format!("SELECT {COLS} FROM objects WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC");
    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let rows = stmt.query_map([], row_to_object).map_err(|e| e.to_string())?;
    rows.collect::<rusqlite::Result<Vec<_>>>().map_err(|e| e.to_string())
}

/// D3: plain undo — clears `deleted_at`, bumps `modified_at` (syncs like any other
/// edit). No dangling-Collection check needed: v0.8's `delete_collection`/
/// `merge_collections` already clear `primary_collection_id` unconditionally (not
/// filtered by `deleted_at`) before dropping a Collection row, and `PRAGMA
/// foreign_keys = ON` (db/mod.rs) would refuse that DELETE otherwise — a trashed
/// Object can never end up pointing at a dead Collection in the first place.
pub(crate) fn restore_object_core(conn: &Connection, id: &str) -> Result<TesseractObject, String> {
    conn.execute(
        "UPDATE objects SET deleted_at = NULL, modified_at = ?1 WHERE id = ?2",
        params![now_ms(), id],
    )
    .map_err(|e| e.to_string())?;
    fetch_one(conn, id)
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
/// *files* are removed best-effort after commit-worthy state is set — a failure
/// here does not roll back the transaction (D5's orphan sweep is the backstop).
/// (No FTS5 row exists yet — v0.9 will add a DELETE trigger that covers this for
/// free, see that plan's D2.)
fn purge_one(tx: &Transaction, vault: &Path, object_id: &str) -> Result<(), String> {
    let paths: Vec<String> = {
        let mut stmt = tx
            .prepare("SELECT file_path FROM attachments WHERE object_id = ?1")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([object_id], |r| r.get::<_, String>(0))
            .map_err(|e| e.to_string())?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(|e| e.to_string())?
    };

    tx.execute("DELETE FROM object_embeddings_text WHERE object_id = ?1", [object_id])
        .map_err(|e| e.to_string())?;
    tx.execute("DELETE FROM object_embeddings_image WHERE object_id = ?1", [object_id])
        .map_err(|e| e.to_string())?;
    tx.execute("DELETE FROM objects WHERE id = ?1", [object_id])
        .map_err(|e| e.to_string())?;

    for p in &paths {
        let _ = std::fs::remove_file(vault.join(p)); // best-effort — D5 sweep is the backstop
    }

    tx.execute(
        "INSERT OR REPLACE INTO object_tombstones (object_id, purged_at) VALUES (?1, ?2)",
        params![object_id, now_ms()],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// D7: "Delete now" from the Trash view — the same D4 purge, immediately, behind a
/// strong confirm in the UI.
#[tauri::command]
pub fn purge_object_now(state: State<AppState>, id: String) -> Result<(), String> {
    let mut guard = state.db.lock().unwrap();
    let conn = guard.as_mut().ok_or("vault not initialized")?;
    let vault = state.vault.lock().unwrap().clone().ok_or("vault not initialized")?;
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    purge_one(&tx, &vault, &id)?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(())
}

/// D5: list `attachments/`, delete any file whose name matches no `attachments.file_path`
/// row. Handles both Vault-relative and legacy-absolute stored paths (only the
/// basename is compared).
fn sweep_orphans(conn: &Connection, vault: &Path) -> usize {
    let dir = vault.join("attachments");
    let Ok(entries) = std::fs::read_dir(&dir) else { return 0 };
    let known: std::collections::HashSet<String> = {
        let Ok(mut stmt) = conn.prepare("SELECT file_path FROM attachments") else { return 0 };
        let Ok(rows) = stmt.query_map([], |r| r.get::<_, String>(0)) else { return 0 };
        rows.filter_map(|r| r.ok())
            .map(|p| p.rsplit(['/', '\\']).next().unwrap_or("").to_string())
            .collect()
    };
    let mut swept = 0usize;
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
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
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        purge_one(&tx, vault, id)?;
        tx.commit().map_err(|e| e.to_string())?;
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

    match run_purge_pass(conn, &vault) {
        Ok(summary) => {
            let _ = conn.execute("UPDATE sync_jobs SET status='done' WHERE id=?1", [&job_id]);
            Ok(summary)
        }
        Err(e) => {
            let _ = conn.execute(
                "UPDATE sync_jobs SET attempts = attempts + 1, \
                 status = CASE WHEN attempts + 1 >= ?2 THEN 'failed' ELSE 'pending' END WHERE id = ?1",
                params![job_id, crate::sync::config::MAX_ATTEMPTS],
            );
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

    #[test]
    fn v0_8_5_purge_writes_tombstone() {
        let mut v = TestVault::new();
        let id = make_object(&v.conn, "note", "old");
        let now = now_ms();
        v.conn.execute("UPDATE objects SET deleted_at = ?1 WHERE id = ?2", params![now - 20 * DAY_MS, id]).unwrap();

        let vault_path = v.vault_path().to_path_buf();
        run_purge_pass(&mut v.conn, &vault_path).unwrap();

        let tombstones = list_tombstones_core(&v.conn, 0).unwrap();
        assert!(tombstones.iter().any(|t| t.object_id == id));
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

    #[test]
    fn v0_8_5_default_lists_exclude_trashed() {
        let v = TestVault::new();
        let id = make_object(&v.conn, "note", "A");
        patch_object_core(&v.conn, &id, &ObjectPatch { deleted: Some(true), ..Default::default() }).unwrap();

        let list = list_objects_core(&v.conn, None).unwrap();
        assert!(list.iter().all(|o| o.id != id), "list_objects_core must exclude soft-deleted rows (ADR-0014)");
    }
}
