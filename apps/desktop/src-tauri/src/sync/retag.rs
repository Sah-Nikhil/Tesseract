//! v0.31.23: re-tag what you choose, in the background
//! (`docs/plans/v0.31.23-retag-what-you-choose.md`).
//!
//! Each chosen Object gets one `suggest_tags` job in `sync_jobs` (a type the CHECK has
//! allowed since migration 0007 and nothing used before, so no migration). The drain
//! runs them one at a time (`jobs::drain_retags`) without `sync_running`, so Sync stays
//! usable, and each job replaces only its own Object's `source = 'ai'` tags, in the step
//! that writes the new ones (`apply_tag_picks`). Stopping part-way — Cancel, quitting,
//! a crash — leaves every Object not yet reached exactly as it was.
//!
//! **A run is its jobs.** Every job of one run carries the run's start in `created_at`:
//! the first enqueue stamps "now", and anything queued while that run still has jobs
//! waiting joins it with the same stamp. So a run's total and done counts are a
//! `COUNT` over one `created_at`, and they survive a restart with nothing stored
//! anywhere else.

use super::{config, suggest_tags_pass_scoped, TagScope, TAG_CANDIDATE_FROM_WHERE};
use crate::jobs::LIVE_JOB_SQL;
use crate::vault::AppState;
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::sync::atomic::Ordering;
use tauri::{AppHandle, Manager};
use uuid::Uuid;

/// The job type a re-tag runs as.
pub(crate) const RETAG_JOB: &str = "suggest_tags";

const DAY_MS: i64 = 86_400_000;

/// Which Objects a re-tag run covers. Over IPC: `{ "kind": "createdWithinDays", "days": 7 }`.
#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum RetagScope {
    /// Settings → Rebuild AI tags → Everything.
    Everything,
    /// … → Created in the last N days.
    CreatedWithinDays { days: u32 },
    /// … → The last N changed: by `modified_at`, the content clock, because that is what
    /// a person means by "changed" (the plan's open detail).
    LastChanged { count: u32 },
    /// … → One Collection; also the per-Collection "Re-tag with AI" in Folders.
    #[serde(rename_all = "camelCase")]
    Collection { collection_id: String },
    /// Search's and Timeline's ticked rows, and a card's "Re-tag".
    Objects { ids: Vec<String> },
}

/// The ids `scope` covers, newest change first. Only Objects the tag pass may tag:
/// `TAG_CANDIDATE_FROM_WHERE`, with its AI-tag count ignored (the job replaces those).
/// So a pinned Object, one in a Collection that takes no tag suggestions, a bookmark
/// that is only its URL, or anything not embedded yet gets no job — and keeps every
/// tag it has, which is what "never touched" means for it.
pub(crate) fn retag_scope_ids(
    conn: &Connection,
    scope: &RetagScope,
    suggest_for_filed: bool,
    previews_on: bool,
    now: i64,
) -> Result<Vec<String>, String> {
    let mut sql = format!("SELECT o.id {TAG_CANDIDATE_FROM_WHERE}");
    let mut bind: Vec<Box<dyn rusqlite::ToSql>> = vec![
        Box::new(i64::MAX),
        Box::new(i64::from(suggest_for_filed)),
        Box::new(i64::from(previews_on)),
    ];
    match scope {
        RetagScope::Everything => sql.push_str(" ORDER BY o.modified_at DESC"),
        RetagScope::CreatedWithinDays { days } => {
            sql.push_str(" AND o.created_at >= ? ORDER BY o.modified_at DESC");
            bind.push(Box::new(now.saturating_sub(i64::from(*days).saturating_mul(DAY_MS))));
        }
        RetagScope::LastChanged { count } => {
            sql.push_str(" ORDER BY o.modified_at DESC LIMIT ?");
            bind.push(Box::new(i64::from(*count)));
        }
        RetagScope::Collection { collection_id } => {
            sql.push_str(" AND o.primary_collection_id = ? ORDER BY o.modified_at DESC");
            bind.push(Box::new(collection_id.clone()));
        }
        RetagScope::Objects { ids } => {
            sql.push_str(" AND o.id IN (SELECT value FROM json_each(?)) ORDER BY o.modified_at DESC");
            bind.push(Box::new(serde_json::to_string(ids).map_err(|e| e.to_string())?));
        }
    }
    let refs: Vec<&dyn rusqlite::ToSql> = bind.iter().map(|b| b.as_ref()).collect();
    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(refs.as_slice(), |r| r.get::<_, String>(0))
        .map_err(|e| e.to_string())?;
    rows.collect::<rusqlite::Result<Vec<_>>>().map_err(|e| e.to_string())
}

/// The start of the run with jobs still waiting, if there is one: the oldest
/// `created_at` among live pending re-tag jobs.
pub(crate) fn current_run_start(conn: &Connection) -> Result<Option<i64>, String> {
    conn.query_row(
        &format!(
            "SELECT MIN(created_at) FROM sync_jobs WHERE job_type = '{RETAG_JOB}' \
             AND status IN ('pending', 'running') AND {LIVE_JOB_SQL}"
        ),
        [],
        |r| r.get(0),
    )
    .map_err(|e| e.to_string())
}

/// Queue one re-tag job per id. Returns how many rows were written; an Object that
/// already has a job waiting keeps that one (`idx_sync_jobs_dedup`). All of them carry
/// the current run's start, or `now` if no run is going (see the module note).
pub(crate) fn enqueue_retag(conn: &Connection, ids: &[String], now: i64) -> Result<usize, String> {
    let start = current_run_start(conn)?.unwrap_or(now);
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    let mut queued = 0usize;
    for id in ids {
        queued += tx
            .execute(
                &format!(
                    "INSERT OR IGNORE INTO sync_jobs (id, object_id, job_type, status, attempts, created_at) \
                     VALUES (?1, ?2, '{RETAG_JOB}', 'pending', 0, ?3)"
                ),
                params![Uuid::now_v7().to_string(), id, start],
            )
            .map_err(|e| e.to_string())?;
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(queued)
}

/// One run's progress, counted from its jobs.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RetagProgress {
    /// The run's start (its jobs' `created_at`): tells one run from the next.
    pub started_at: i64,
    pub total: i64,
    /// Re-tagged, or found not to be taggable any more (nothing changed).
    pub done: i64,
    /// Gave up after `MAX_ATTEMPTS`; the reason is in Background work (ADR-0030).
    pub failed: i64,
    /// Jobs are still waiting. `false` describes the last run, which has ended.
    pub active: bool,
}

/// The run with jobs waiting, else the last one that ran; `None` if there never was one.
/// Jobs of a trashed Object are left out, as everywhere (`LIVE_JOB_SQL`): `claim`
/// skips them, so counting them would hold a run below 100% for ever.
pub(crate) fn retag_progress_core(conn: &Connection) -> Result<Option<RetagProgress>, String> {
    let (start, active) = match current_run_start(conn)? {
        Some(s) => (s, true),
        None => {
            let last: Option<i64> = conn
                .query_row(
                    &format!("SELECT MAX(created_at) FROM sync_jobs WHERE job_type = '{RETAG_JOB}' AND {LIVE_JOB_SQL}"),
                    [],
                    |r| r.get(0),
                )
                .map_err(|e| e.to_string())?;
            match last {
                Some(s) => (s, false),
                None => return Ok(None),
            }
        }
    };
    let (total, done, failed): (i64, i64, i64) = conn
        .query_row(
            &format!(
                "SELECT COUNT(*), \
                        COALESCE(SUM(status = 'done'), 0), \
                        COALESCE(SUM(status = 'failed'), 0) \
                 FROM sync_jobs WHERE job_type = '{RETAG_JOB}' AND created_at = ?1 AND {LIVE_JOB_SQL}"
            ),
            [start],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .map_err(|e| e.to_string())?;
    Ok(Some(RetagProgress { started_at: start, total, done, failed, active }))
}

/// What Cancel did.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RetagCancelled {
    /// Waiting jobs deleted: those Objects keep the tags they had.
    pub removed: usize,
    /// Objects the run had already re-tagged, which keep their new tags.
    pub done: i64,
}

/// Cancel: delete every waiting re-tag job and keep what is done. Done and failed rows
/// stay (a failure keeps its reason in Background work). It doesn't ask first, by the
/// plan: nothing is lost. A job already running finishes; it is one Object.
pub(crate) fn cancel_retag_core(conn: &Connection) -> Result<RetagCancelled, String> {
    // Counted before the delete (v0.31.25): once its waiting jobs are gone, a run with
    // nothing done yet has no rows left, and the progress read fell back to the previous
    // run, so the toast said "5 Objects re-tagged" when none had been.
    let done = retag_progress_core(conn)?.filter(|p| p.active).map_or(0, |p| p.done);
    let removed = conn
        .execute(
            &format!("DELETE FROM sync_jobs WHERE job_type = '{RETAG_JOB}' AND status IN ('pending', 'running')"),
            [],
        )
        .map_err(|e| e.to_string())?;
    Ok(RetagCancelled { removed, done })
}

/// The next re-tag jobs to run: fresh ones first, then ones that already failed an
/// attempt, in the order they were queued (the scope's order, newest change first).
pub(crate) fn claim_retags(conn: &Connection, limit: usize) -> Result<Vec<(String, String)>, String> {
    let mut stmt = conn
        .prepare(&format!(
            "SELECT j.id, j.object_id FROM sync_jobs j JOIN objects o ON o.id = j.object_id \
             WHERE j.job_type = '{RETAG_JOB}' AND j.status = 'pending' AND o.deleted_at IS NULL \
             AND j.attempts < ?1 ORDER BY j.attempts, j.rowid LIMIT ?2"
        ))
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![config::MAX_ATTEMPTS, limit as i64], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<rusqlite::Result<Vec<_>>>().map_err(|e| e.to_string())
}

/// The next re-tag job the drain should run, read from the table again for every job
/// (v0.31.25). The drain used to hold a batch of 16 in memory and ran them all, so a
/// Cancel part-way still re-tagged up to 16 Objects it had just said would keep their
/// tags. `seen` holds the jobs this drain already tried: a failed one stays `pending`
/// until `MAX_ATTEMPTS`, and sorts after every fresh job, so `seen.len() + 1` rows always
/// include an untried one when there is one.
pub(crate) fn next_retag(
    conn: &Connection,
    seen: &std::collections::HashSet<String>,
) -> Result<Option<(String, String)>, String> {
    Ok(claim_retags(conn, seen.len() + 1)?.into_iter().find(|(j, _)| !seen.contains(j)))
}

/// Run one re-tag job's work. `Ok(true)`: the model ran and the Object's AI tags were
/// replaced (possibly by none, if nothing fitted). `Ok(false)`: the Object is not
/// taggable any more (pinned since, trashed, its Collection opted out) and nothing was
/// touched. `Err`: the model failed, and the Object keeps the tags it had.
pub(crate) async fn retag_one(app: &AppHandle, object_id: &str) -> Result<bool, String> {
    let ids = [object_id.to_string()];
    // A re-tag job is the desktop's own work: nobody to stop it for (v0.32, D4).
    let pass = suggest_tags_pass_scoped(app, TagScope::Objects(&ids), &super::Requester::Desktop).await?;
    Ok(pass.considered > 0)
}

/// The seconds-per-Object the next estimate uses: the last run's own timing once there
/// is one, else the measured default.
pub(crate) fn seconds_per_object(stored: Option<f64>) -> f64 {
    stored
        .filter(|s| s.is_finite() && *s > 0.0)
        .unwrap_or(config::RETAG_SECONDS_PER_OBJECT)
}

fn candidate_flags(app: &AppHandle) -> (bool, bool) {
    let cfg = crate::vault::read_config(app);
    // Read the way `suggest_tags_pass_scoped` reads them, so a scope counts exactly the
    // Objects the jobs will tag.
    let suggest_for_filed = cfg.as_ref().is_none_or(|c| c.suggest_tags_for_filed);
    let previews_on = cfg.as_ref().is_some_and(|c| c.fetch_link_previews);
    (suggest_for_filed, previews_on)
}

fn scope_ids(app: &AppHandle, scope: &RetagScope) -> Result<Vec<String>, String> {
    let (filed, previews) = candidate_flags(app);
    let state = app.state::<AppState>();
    let guard = state.db.lock().unwrap();
    let conn = guard.as_ref().ok_or("vault not initialized")?;
    retag_scope_ids(conn, scope, filed, previews, crate::commands::objects::now_ms())
}

/// What the Rebuild dialog shows before you start.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RetagPreview {
    pub objects: usize,
    pub seconds_per_object: f64,
}

#[tauri::command]
pub fn retag_preview(app: AppHandle, scope: RetagScope) -> Result<RetagPreview, String> {
    let objects = scope_ids(&app, &scope)?.len();
    let stored = crate::vault::read_config(&app).and_then(|c| c.retag_seconds_per_object);
    Ok(RetagPreview { objects, seconds_per_object: seconds_per_object(stored) })
}

/// What starting a run did.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RetagQueued {
    /// Objects that will be re-tagged (newly queued, or already waiting).
    pub objects: usize,
    /// Of the ids asked for by name (Search, Timeline, a card), how many can't be
    /// tagged and got no job. Always 0 for the other scopes, which count only those
    /// that can.
    pub skipped: usize,
}

#[tauri::command]
pub async fn start_retag(app: AppHandle, scope: RetagScope) -> Result<RetagQueued, String> {
    // Asked for explicitly, so a missing model is an error here, as it was for Rebuild
    // AI tags before (v0.14 D10), not a run that waits for ever.
    {
        let state = app.state::<AppState>();
        let mut g = state.generative.lock().await;
        if g.is_none() {
            *g = crate::ai::make_generative(&app);
        }
        if g.is_none() {
            return Err("generative model not installed".to_string());
        }
    }
    let ids = scope_ids(&app, &scope)?;
    let asked = match &scope {
        RetagScope::Objects { ids: asked } => asked.len(),
        _ => ids.len(),
    };
    {
        let state = app.state::<AppState>();
        let guard = state.db.lock().unwrap();
        let conn = guard.as_ref().ok_or("vault not initialized")?;
        enqueue_retag(conn, &ids, crate::commands::objects::now_ms())?;
    }
    // Start now rather than at the background loop's next tick. A drain already running
    // reaches the jobs on its own; while a Sync runs, its end lets the loop pick them up.
    if !ids.is_empty() && !app.state::<AppState>().sync_running.load(Ordering::SeqCst) {
        let bg = app.clone();
        tauri::async_runtime::spawn(async move {
            let _ = crate::jobs::drain_embeddings(&bg).await;
        });
    }
    Ok(RetagQueued { objects: ids.len(), skipped: asked.saturating_sub(ids.len()) })
}

#[tauri::command]
pub fn retag_progress(state: tauri::State<AppState>) -> Result<Option<RetagProgress>, String> {
    let guard = state.db.lock().unwrap();
    let conn = guard.as_ref().ok_or("vault not initialized")?;
    retag_progress_core(conn)
}

#[tauri::command]
pub fn cancel_retag(state: tauri::State<AppState>) -> Result<RetagCancelled, String> {
    let guard = state.db.lock().unwrap();
    let conn = guard.as_ref().ok_or("vault not initialized")?;
    cancel_retag_core(conn)
}

/// Whether a re-tag run has jobs waiting (the background loop comes back sooner).
pub(crate) fn run_waiting(conn: &Connection) -> bool {
    current_run_start(conn).ok().flatten().is_some()
}

/// Store a drain's timing for the next estimate (`VaultConfig::retag_seconds_per_object`).
pub(crate) fn record_timing(app: &AppHandle, seconds_per_object: f64) {
    if !seconds_per_object.is_finite() || seconds_per_object <= 0.0 {
        return;
    }
    let _ = crate::vault::mutate_config(app, |cfg| {
        cfg.retag_seconds_per_object = Some(seconds_per_object);
        Ok(crate::vault::Mutation::Write(()))
    });
}

#[cfg(test)]
mod tests {
    use super::super::{apply_tag_picks, tag_candidate_tail, TagCandidate, TagRow};
    use super::*;
    use crate::test_support::{embedding_vec, make_object, seed_embedding, TestVault};
    use rusqlite::OptionalExtension;

    const NOW: i64 = 1_800_000_000_000;

    /// An embedded note (the tag pass only sees embedded Objects) with these dates.
    fn note(v: &TestVault, title: &str, created_at: i64, modified_at: i64) -> String {
        let id = make_object(&v.conn, "note", title);
        seed_embedding(&v.conn, &id, &embedding_vec(&[(0, 1.0)]));
        v.conn
            .execute(
                "UPDATE objects SET created_at = ?1, modified_at = ?2 WHERE id = ?3",
                params![created_at, modified_at, id],
            )
            .unwrap();
        id
    }

    fn tag(v: &TestVault, object_id: &str, name: &str, source: &str) -> String {
        let id: String = match v
            .conn
            .query_row("SELECT id FROM tags WHERE name = ?1", [name], |r| r.get(0))
            .optional()
            .unwrap()
        {
            Some(id) => id,
            None => {
                let id = Uuid::now_v7().to_string();
                v.conn.execute("INSERT INTO tags (id, name) VALUES (?1, ?2)", params![id, name]).unwrap();
                id
            }
        };
        v.conn
            .execute(
                "INSERT OR IGNORE INTO object_tags (object_id, tag_id, source) VALUES (?1, ?2, ?3)",
                params![object_id, id, source],
            )
            .unwrap();
        id
    }

    fn tags_of(v: &TestVault, object_id: &str) -> Vec<(String, String)> {
        let mut stmt = v
            .conn
            .prepare(
                "SELECT t.name, ot.source FROM object_tags ot JOIN tags t ON t.id = ot.tag_id \
                 WHERE ot.object_id = ?1 ORDER BY t.name",
            )
            .unwrap();
        let out = stmt.query_map([object_id], |r| Ok((r.get(0)?, r.get(1)?))).unwrap().map(|r| r.unwrap()).collect();
        out
    }

    fn pair(name: &str, source: &str) -> (String, String) {
        (name.to_string(), source.to_string())
    }

    fn ids(v: &TestVault, scope: &RetagScope) -> Vec<String> {
        retag_scope_ids(&v.conn, scope, true, true, NOW).unwrap()
    }

    fn retag_rows(v: &TestVault, status: &str) -> i64 {
        v.conn
            .query_row(
                "SELECT COUNT(*) FROM sync_jobs WHERE job_type = 'suggest_tags' AND status = ?1",
                [status],
                |r| r.get(0),
            )
            .unwrap()
    }

    fn job_of(v: &TestVault, object_id: &str) -> String {
        v.conn
            .query_row(
                "SELECT id FROM sync_jobs WHERE object_id = ?1 AND job_type = 'suggest_tags' \
                 ORDER BY rowid DESC LIMIT 1",
                [object_id],
                |r| r.get(0),
            )
            .unwrap()
    }

    /// The candidate query as one tag pass runs it for `scope`.
    fn pass_ids(v: &TestVault, scope: TagScope<'_>) -> Vec<String> {
        let (tail, value) = tag_candidate_tail(scope);
        let sql = format!("SELECT o.id {TAG_CANDIDATE_FROM_WHERE}{tail}");
        let mut bind: Vec<Box<dyn rusqlite::ToSql>> =
            vec![Box::new(scope.sparse_threshold()), Box::new(1i64), Box::new(1i64)];
        bind.extend(value);
        let refs: Vec<&dyn rusqlite::ToSql> = bind.iter().map(|b| b.as_ref()).collect();
        let mut stmt = v.conn.prepare(&sql).unwrap();
        let out = stmt.query_map(refs.as_slice(), |r| r.get::<_, String>(0)).unwrap().map(|r| r.unwrap()).collect();
        out
    }

    /// CLAUDE.md: a new job type's test checks the **row exists**. `insert_job`'s
    /// `OR IGNORE` swallows a CHECK failure, and `suggest_tags` had never been written.
    #[test]
    fn v0_31_23_a_retag_job_row_exists() {
        let v = TestVault::new();
        let a = note(&v, "A", NOW, NOW);
        assert_eq!(enqueue_retag(&v.conn, std::slice::from_ref(&a), NOW).unwrap(), 1);
        let (status, created): (String, i64) = v
            .conn
            .query_row(
                "SELECT status, created_at FROM sync_jobs WHERE object_id = ?1 AND job_type = 'suggest_tags'",
                [&a],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!((status.as_str(), created), ("pending", NOW));
        assert_eq!(enqueue_retag(&v.conn, &[a], NOW + 5).unwrap(), 0, "one waiting job per Object");
    }

    /// The four Settings scopes and the named ids. Pinned, opted-out and unembedded
    /// Objects get no job, and an Object's AI tags never keep it out: the job replaces
    /// them (Sync's own pass skips an Object with two).
    #[test]
    fn v0_31_23_the_scopes_pick_the_right_objects() {
        let v = TestVault::new();
        let day = DAY_MS;
        let fresh = note(&v, "fresh", NOW - day, NOW - 5 * day);
        let week = note(&v, "six days", NOW - 6 * day, NOW - 6 * day);
        let old = note(&v, "old", NOW - 30 * day, NOW - day / 2); // old, but changed last
        let pinned = note(&v, "pinned", NOW - day, NOW);
        v.conn.execute("UPDATE objects SET pinned = 1 WHERE id = ?1", [&pinned]).unwrap();
        let bare = make_object(&v.conn, "note", "not embedded");
        v.conn.execute("UPDATE objects SET created_at = ?1 WHERE id = ?2", params![NOW, bare]).unwrap();
        tag(&v, &old, "one", "ai");
        tag(&v, &old, "two", "ai");

        let coll = Uuid::now_v7().to_string();
        let shut = Uuid::now_v7().to_string();
        for (id, suggest) in [(&coll, 1), (&shut, 0)] {
            v.conn
                .execute(
                    "INSERT INTO collections (id, name, created_by, created_at, suggest_tags) \
                     VALUES (?1, ?1, 'user', 0, ?2)",
                    params![id, suggest],
                )
                .unwrap();
        }
        let filed = note(&v, "filed", NOW - 40 * day, NOW - 40 * day);
        let opted_out = note(&v, "opted out", NOW - day, NOW - day);
        v.conn.execute("UPDATE objects SET primary_collection_id = ?1 WHERE id = ?2", params![coll, filed]).unwrap();
        v.conn
            .execute("UPDATE objects SET primary_collection_id = ?1 WHERE id = ?2", params![shut, opted_out])
            .unwrap();

        assert_eq!(
            ids(&v, &RetagScope::Everything),
            vec![old.clone(), fresh.clone(), week.clone(), filed.clone()],
            "every taggable Object, newest change first"
        );
        assert_eq!(ids(&v, &RetagScope::CreatedWithinDays { days: 7 }), vec![fresh.clone(), week.clone()]);
        assert_eq!(ids(&v, &RetagScope::CreatedWithinDays { days: 2 }), vec![fresh.clone()]);
        assert_eq!(ids(&v, &RetagScope::LastChanged { count: 2 }), vec![old.clone(), fresh.clone()]);
        assert_eq!(ids(&v, &RetagScope::Collection { collection_id: coll.clone() }), vec![filed.clone()]);
        assert!(
            ids(&v, &RetagScope::Collection { collection_id: shut }).is_empty(),
            "a box that takes no suggestions"
        );
        assert_eq!(
            ids(&v, &RetagScope::Objects { ids: vec![week.clone(), pinned, bare, opted_out] }),
            vec![week],
            "named ids: only the taggable ones"
        );
    }

    /// The scope's JSON shape, as the frontend sends it.
    #[test]
    fn v0_31_23_a_scope_reads_from_the_frontends_json() {
        let s: RetagScope = serde_json::from_str(r#"{"kind":"createdWithinDays","days":7}"#).unwrap();
        assert!(matches!(s, RetagScope::CreatedWithinDays { days: 7 }));
        let s: RetagScope = serde_json::from_str(r#"{"kind":"collection","collectionId":"c1"}"#).unwrap();
        assert!(matches!(s, RetagScope::Collection { collection_id } if collection_id == "c1"));
        let s: RetagScope = serde_json::from_str(r#"{"kind":"lastChanged","count":50}"#).unwrap();
        assert!(matches!(s, RetagScope::LastChanged { count: 50 }));
        let s: RetagScope = serde_json::from_str(r#"{"kind":"objects","ids":["a","b"]}"#).unwrap();
        assert!(matches!(s, RetagScope::Objects { ids } if ids.len() == 2));
        let s: RetagScope = serde_json::from_str(r#"{"kind":"everything"}"#).unwrap();
        assert!(matches!(s, RetagScope::Everything));
    }

    /// A job replaces its own Object's AI tags and nothing else: yours and imported
    /// tags stay, another Object's identical AI tag stays, a tag the model picked again
    /// survives the sweep, and a tag left with no Object leaves the vocabulary.
    #[test]
    fn v0_31_23_a_job_replaces_only_its_own_objects_ai_tags() {
        let v = TestVault::new();
        let a = note(&v, "A", NOW, NOW);
        let b = note(&v, "B", NOW, NOW);
        tag(&v, &a, "shared-ai", "ai");
        tag(&v, &b, "shared-ai", "ai");
        tag(&v, &a, "orphan-ai", "ai");
        tag(&v, &a, "picked-again", "ai");
        tag(&v, &a, "mine", "user");
        tag(&v, &a, "imported", "import");
        let fresh_id = Uuid::now_v7().to_string();
        v.conn.execute("INSERT INTO tags (id, name) VALUES (?1, 'fresh')", [&fresh_id]).unwrap();

        let mut vocab: Vec<TagRow> = {
            let mut stmt = v.conn.prepare("SELECT id, name FROM tags").unwrap();
            let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?, None))).unwrap().map(|r| r.unwrap()).collect();
            rows
        };
        let cand = TagCandidate {
            id: a.clone(),
            text: String::new(),
            vec: vec![],
            mobile_draft: false,
            collection_id: None,
            all_tags: vec![],
            user_tags: vec!["mine".into()],
            kept_tags: vec!["imported".into(), "mine".into()],
            ai_tags: 0,
            retag: true,
            embedded_hash: None,
        };
        let gated = vec!["picked-again".to_string(), "fresh".to_string()];
        let applied = apply_tag_picks(&v.conn, &cand, &gated, &["Brand New".to_string()], &mut vocab);

        assert_eq!(applied, 3, "two hand tags leave the AI its three");
        assert_eq!(
            tags_of(&v, &a),
            vec![
                pair("brand-new", "ai"),
                pair("fresh", "ai"),
                pair("imported", "import"),
                pair("mine", "user"),
                pair("picked-again", "ai"),
            ]
        );
        assert_eq!(tags_of(&v, &b), vec![pair("shared-ai", "ai")], "another Object is untouched");
        let names: Vec<&str> = vocab.iter().map(|(_, n, _)| n.as_str()).collect();
        assert!(!names.contains(&"orphan-ai"), "a swept tag is not offered to the next candidate");
        let orphan: i64 =
            v.conn.query_row("SELECT COUNT(*) FROM tags WHERE name = 'orphan-ai'", [], |r| r.get(0)).unwrap();
        assert_eq!(orphan, 0, "a tag only A carried leaves the vocabulary");
        assert!(names.contains(&"shared-ai") && names.contains(&"picked-again"));

        // An ordinary Sync candidate merges, as it always has.
        let merge = TagCandidate { id: b.clone(), retag: false, kept_tags: vec![], ..cand };
        apply_tag_picks(&v.conn, &merge, &["fresh".to_string()], &[], &mut vocab);
        assert_eq!(tags_of(&v, &b), vec![pair("fresh", "ai"), pair("shared-ai", "ai")]);
    }

    /// The SQL a job's own pass runs: exactly its Object, two AI tags or not, while the
    /// Object is still a candidate.
    #[test]
    fn v0_31_23_a_jobs_pass_reads_only_its_object() {
        let v = TestVault::new();
        let a = note(&v, "A", NOW, NOW);
        let other = note(&v, "other", NOW, NOW);
        tag(&v, &a, "one", "ai");
        tag(&v, &a, "two", "ai");
        let just_a = [a.clone()];
        assert_eq!(pass_ids(&v, TagScope::Objects(&just_a)), vec![a.clone()], "its two AI tags don't keep it out");
        assert!(!pass_ids(&v, TagScope::Sync).contains(&a), "…where Sync's own pass leaves it");
        v.conn.execute("UPDATE objects SET pinned = 1 WHERE id = ?1", [&a]).unwrap();
        assert!(pass_ids(&v, TagScope::Objects(&just_a)).is_empty(), "pinned since it was queued: nothing is touched");
        assert_eq!(pass_ids(&v, TagScope::Objects(std::slice::from_ref(&other))), vec![other]);
    }

    /// Sync's tag pass skips an Object while its re-tag job waits, and takes it back once
    /// the job is done or has failed.
    #[test]
    fn v0_31_23_sync_skips_an_object_with_a_waiting_retag_job() {
        let v = TestVault::new();
        let queued = note(&v, "queued", NOW, NOW);
        let free = note(&v, "free", NOW, NOW);
        enqueue_retag(&v.conn, std::slice::from_ref(&queued), NOW).unwrap();
        assert_eq!(pass_ids(&v, TagScope::Sync), vec![free.clone()], "a waiting re-tag job keeps Sync off the Object");
        let job = job_of(&v, &queued);
        v.conn.execute("UPDATE sync_jobs SET status = 'running' WHERE id = ?1", [&job]).unwrap();
        assert_eq!(pass_ids(&v, TagScope::Sync), vec![free.clone()], "…and so does a running one");
        for status in ["done", "failed"] {
            v.conn.execute("UPDATE sync_jobs SET status = ?1 WHERE id = ?2", params![status, job]).unwrap();
            assert_eq!(pass_ids(&v, TagScope::Sync).len(), 2, "a {status} job lets Sync have it back");
        }
    }

    /// The bar's numbers come from the jobs: what is queued later joins the run, the
    /// run ends when nothing waits, and the next run counts only its own jobs.
    #[test]
    fn v0_31_23_a_runs_progress_comes_from_its_jobs() {
        let v = TestVault::new();
        assert_eq!(retag_progress_core(&v.conn).unwrap(), None, "no run, no bar");
        let objs: Vec<String> = (0..4).map(|i| note(&v, &format!("n{i}"), NOW, NOW)).collect();
        enqueue_retag(&v.conn, &objs[..3], NOW).unwrap();
        crate::jobs::mark(&v.conn, &job_of(&v, &objs[0]), Ok(()));
        v.conn
            .execute("UPDATE sync_jobs SET status = 'failed' WHERE id = ?1", [job_of(&v, &objs[1])])
            .unwrap();
        let p = retag_progress_core(&v.conn).unwrap().unwrap();
        assert_eq!((p.started_at, p.total, p.done, p.failed, p.active), (NOW, 3, 1, 1, true));

        // A card's Re-tag during the run joins it, stamped with the run's start.
        enqueue_retag(&v.conn, &objs[3..], NOW + 60_000).unwrap();
        let p = retag_progress_core(&v.conn).unwrap().unwrap();
        assert_eq!((p.started_at, p.total, p.active), (NOW, 4, true));

        // A job whose Object was trashed is never claimed, so it can't hold the run open.
        v.conn.execute("UPDATE objects SET deleted_at = 1 WHERE id = ?1", [&objs[3]]).unwrap();
        crate::jobs::mark(&v.conn, &job_of(&v, &objs[2]), Ok(()));
        let p = retag_progress_core(&v.conn).unwrap().unwrap();
        assert_eq!((p.total, p.done, p.failed, p.active), (3, 2, 1, false), "ended: the last run's totals");

        // The next run starts its own count.
        enqueue_retag(&v.conn, &objs[..1], NOW + 120_000).unwrap();
        let p = retag_progress_core(&v.conn).unwrap().unwrap();
        assert_eq!((p.started_at, p.total, p.done, p.active), (NOW + 120_000, 1, 0, true));
    }

    /// Cancel deletes the waiting jobs and nothing else.
    #[test]
    fn v0_31_23_cancel_deletes_only_waiting_jobs() {
        let v = TestVault::new();
        let objs: Vec<String> = (0..4).map(|i| note(&v, &format!("n{i}"), NOW, NOW)).collect();
        enqueue_retag(&v.conn, &objs, NOW).unwrap();
        crate::jobs::mark(&v.conn, &job_of(&v, &objs[0]), Ok(()));
        v.conn
            .execute(
                "UPDATE sync_jobs SET status = 'failed', last_error = 'model died' WHERE id = ?1",
                [job_of(&v, &objs[1])],
            )
            .unwrap();
        let other_pending = |v: &TestVault| -> i64 {
            v.conn
                .query_row(
                    "SELECT COUNT(*) FROM sync_jobs WHERE job_type <> 'suggest_tags' AND status = 'pending'",
                    [],
                    |r| r.get(0),
                )
                .unwrap()
        };
        let before = other_pending(&v);
        assert!(before > 0, "precondition: creating notes queued other work");

        let c = cancel_retag_core(&v.conn).unwrap();
        assert_eq!((c.removed, c.done), (2, 1));
        assert_eq!((retag_rows(&v, "pending"), retag_rows(&v, "done"), retag_rows(&v, "failed")), (0, 1, 1));
        assert_eq!(other_pending(&v), before, "other job types are left alone");
        assert!(!run_waiting(&v.conn), "the bar goes away");
    }

    /// The drain takes fresh jobs before ones that already failed an attempt.
    #[test]
    fn v0_31_23_fresh_jobs_run_before_retried_ones() {
        let v = TestVault::new();
        let objs: Vec<String> = (0..3).map(|i| note(&v, &format!("n{i}"), NOW, NOW)).collect();
        enqueue_retag(&v.conn, &objs, NOW).unwrap();
        crate::jobs::mark(&v.conn, &job_of(&v, &objs[0]), Err("busy".to_string()));
        let order: Vec<String> = claim_retags(&v.conn, 10).unwrap().into_iter().map(|(_, o)| o).collect();
        assert_eq!(order, vec![objs[1].clone(), objs[2].clone(), objs[0].clone()]);
    }

    /// Found on the test desktop 2026-10-04: Cancel at 5 of 40 said "the other 35 keep
    /// their tags", and 7 more were re-tagged anyway, because the drain held a batch of
    /// 16 jobs in memory. The next job is read from the table each time, so once Cancel
    /// has deleted the waiting jobs there is none.
    #[test]
    fn v0_31_25_after_cancel_the_drain_finds_no_next_job() {
        let v = TestVault::new();
        let objs: Vec<String> = (0..3).map(|i| note(&v, &format!("n{i}"), NOW, NOW)).collect();
        enqueue_retag(&v.conn, &objs, NOW).unwrap();
        let mut seen = std::collections::HashSet::new();
        let (job, obj) = next_retag(&v.conn, &seen).unwrap().unwrap();
        assert_eq!(obj, objs[0]);
        seen.insert(job.clone());
        crate::jobs::mark(&v.conn, &job, Ok(()));
        assert_eq!(next_retag(&v.conn, &seen).unwrap().map(|(_, o)| o), Some(objs[1].clone()));

        cancel_retag_core(&v.conn).unwrap();
        assert_eq!(next_retag(&v.conn, &seen).unwrap(), None, "a cancelled job is never run");
    }

    /// Found on the test desktop 2026-10-04: Cancel before the run's first job finished
    /// said "5 Objects re-tagged; the other 40 keep their tags": the 5 were the previous
    /// run's. Cancel counts only its own run.
    #[test]
    fn v0_31_25_cancel_counts_only_its_own_run() {
        let v = TestVault::new();
        let objs: Vec<String> = (0..5).map(|i| note(&v, &format!("n{i}"), NOW, NOW)).collect();
        enqueue_retag(&v.conn, &objs[..2], NOW).unwrap();
        for o in &objs[..2] {
            crate::jobs::mark(&v.conn, &job_of(&v, o), Ok(()));
        }
        enqueue_retag(&v.conn, &objs[2..], NOW + 60_000).unwrap();
        let c = cancel_retag_core(&v.conn).unwrap();
        assert_eq!((c.removed, c.done), (3, 0), "nothing of this run was done");

        // …and a run that had done some reports those.
        enqueue_retag(&v.conn, &objs[2..], NOW + 120_000).unwrap();
        crate::jobs::mark(&v.conn, &job_of(&v, &objs[2]), Ok(()));
        let c = cancel_retag_core(&v.conn).unwrap();
        assert_eq!((c.removed, c.done), (2, 1));
    }

    /// A job that failed this drain stays `pending`; the drain skips it and still finds
    /// the untried ones behind it, and stops when only tried ones are left.
    #[test]
    fn v0_31_25_the_next_job_skips_ones_this_drain_tried() {
        let v = TestVault::new();
        let objs: Vec<String> = (0..3).map(|i| note(&v, &format!("n{i}"), NOW, NOW)).collect();
        enqueue_retag(&v.conn, &objs, NOW).unwrap();
        let mut seen = std::collections::HashSet::new();
        for want in &objs {
            let (job, obj) = next_retag(&v.conn, &seen).unwrap().unwrap();
            assert_eq!(&obj, want);
            seen.insert(job.clone());
            crate::jobs::mark(&v.conn, &job, Err("busy".to_string()));
        }
        assert_eq!(retag_rows(&v, "pending"), 3, "precondition: failed once, still waiting");
        assert_eq!(next_retag(&v.conn, &seen).unwrap(), None);
    }

    /// The drain must take its jobs through `next_retag`, one at a time: a batch held in
    /// memory is exactly what kept running after Cancel.
    #[test]
    fn v0_31_25_the_drain_reads_each_job_fresh() {
        let src = include_str!("../jobs/mod.rs");
        let start = src.find("async fn drain_retags").expect("drain_retags");
        // The first unindented `}` closes it (the checkout may use CRLF).
        let body = &src[start..start + src[start..].find("\n}").expect("end of drain_retags")];
        assert!(body.contains("retag::next_retag(conn, &seen)"), "each job read fresh");
        assert!(!body.contains("claim_retags(conn, seen.len()"), "no batch held across jobs");
    }

    #[test]
    fn v0_31_23_the_estimate_uses_the_last_runs_timing_once_there_is_one() {
        assert_eq!(seconds_per_object(None), 3.6);
        assert_eq!(seconds_per_object(Some(2.5)), 2.5);
        assert_eq!(seconds_per_object(Some(f64::NAN)), 3.6);
        assert_eq!(seconds_per_object(Some(0.0)), 3.6);
    }
}
