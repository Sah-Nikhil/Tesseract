//! Insights (v0.7, ADR-0003): background suggestion detectors fully separate from
//! Sync's mutation path. `scan` only ever writes `insights` rows; `actions` is the
//! only code that turns an approval into a real `relationships`/`object_tags`/
//! `tags`/`objects` change (D2).

pub mod actions;
pub mod config;
pub mod scan;

use crate::commands::objects::now_ms;
use crate::vault::AppState;
use rusqlite::{params, Connection, OptionalExtension};
use tauri::{AppHandle, Manager};
use uuid::Uuid;

/// D1: re-scan if the last completed one is older than this.
const STALE_MS: i64 = 12 * 60 * 60 * 1000;

/// D1: enqueue a scan if none is already pending. `insight_scan` jobs are
/// vault-wide (`object_id = NULL`), so the per-object `sync_jobs` partial unique
/// index doesn't dedupe them (SQL treats each NULL as distinct) — check by hand.
pub fn enqueue_scan(conn: &Connection) -> rusqlite::Result<()> {
    let pending: i64 = conn.query_row(
        "SELECT COUNT(*) FROM sync_jobs WHERE job_type = 'insight_scan' AND status = 'pending'",
        [],
        |r| r.get(0),
    )?;
    if pending > 0 {
        return Ok(());
    }
    conn.execute(
        "INSERT INTO sync_jobs (id, object_id, job_type, status, attempts, created_at) \
         VALUES (?1, NULL, 'insight_scan', 'pending', 0, ?2)",
        params![Uuid::now_v7().to_string(), now_ms()],
    )?;
    Ok(())
}

/// D1: app-start trigger — enqueue if the last completed scan is stale or never ran.
pub fn maybe_enqueue_on_start(conn: &Connection) -> rusqlite::Result<()> {
    let last_done: Option<i64> = conn.query_row(
        "SELECT MAX(created_at) FROM sync_jobs WHERE job_type = 'insight_scan' AND status = 'done'",
        [],
        |r| r.get(0),
    )?;
    let stale = match last_done {
        Some(t) => now_ms() - t > STALE_MS,
        None => true,
    };
    if stale {
        enqueue_scan(conn)?;
    }
    Ok(())
}

/// Manual "Refresh" from the Insights screen: run the detectors right now instead
/// of waiting for the next Sync / app-start trigger. Runs `scan::run` inline (pure
/// DB work, same as `drain_pending_scan`) and records a completed `insight_scan`
/// job so `maybe_enqueue_on_start`'s staleness clock resets off this run too.
/// Returns the number of new pending insights the scan inserted.
#[tauri::command]
pub fn rescan_insights(state: tauri::State<AppState>) -> Result<usize, String> {
    let guard = state.db.lock().unwrap();
    let conn = guard.as_ref().ok_or("vault not initialized")?;
    let n = scan::run(conn)?;
    let _ = conn.execute(
        "INSERT INTO sync_jobs (id, object_id, job_type, status, attempts, created_at) \
         VALUES (?1, NULL, 'insight_scan', 'done', 0, ?2)",
        params![Uuid::now_v7().to_string(), now_ms()],
    );
    Ok(n)
}

/// Drain one pending `insight_scan` job. No model dependency — pure DB work — so
/// this runs synchronously under the DB lock rather than through the slot-grouped
/// async machinery in `jobs::drain_inner`; still called from there (§7: same
/// single-flight lane as Sync/embeddings, for DB-write simplicity).
pub async fn drain_pending_scan(app: &AppHandle) -> Result<usize, String> {
    let state = app.state::<AppState>();
    let guard = state.db.lock().unwrap();
    let conn = guard.as_ref().ok_or("vault not initialized")?;

    let job_id: Option<String> = conn
        .query_row(
            "SELECT id FROM sync_jobs WHERE job_type = 'insight_scan' AND status = 'pending' LIMIT 1",
            [],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let Some(job_id) = job_id else { return Ok(0) };

    match scan::run(conn) {
        Ok(n) => {
            let _ = conn.execute("UPDATE sync_jobs SET status = 'done' WHERE id = ?1", [&job_id]);
            Ok(n)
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
