//! The Sync pass (v0.4). Button-triggered (ADR-0003), embeddings + classical ML
//! only (ADR-0008). Assign unpinned Objects to existing Collection centroids, then
//! discover new clusters (DBSCAN) among the leftovers; pinned Objects never move
//! (ADR-0002). No generative naming — clusters get placeholder names (v0.5 renames).

pub mod config;

use crate::commands::canvas::ensure_inbox;
use crate::commands::objects::now_ms;
use crate::vault::AppState;
use rusqlite::{params, Connection};
use serde::Serialize;
use std::collections::HashMap;
use std::sync::atomic::Ordering;
use tauri::{AppHandle, Manager};
use uuid::Uuid;

/// v0.14 D10: `retag_collection`'s result — camelCase over IPC, exact field names the
/// frontend contract expects (`stripped`, `tagsRemoved`, `tagged`).
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RetagSummary {
    /// `object_tags` rows (source='ai') removed from this Collection's members.
    pub stripped: usize,
    /// Vocabulary `tags` rows deleted because the strip left them at zero memberships.
    pub tags_removed: usize,
    /// Objects the subsequent grounded re-tag pass applied at least one tag to.
    pub tagged: usize,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncSummary {
    pub embedded: usize,
    pub filed: usize,
    pub new_clusters: usize,
    pub loose: usize,
    pub pinned_untouched: usize,
    /// v0.19.5: Inbox Objects Sync **could not see** — they have an `embed_text` job
    /// still `pending` or `failed`, and every query in the pass INNER JOINs
    /// `object_embeddings_text`, so they are absent from `filed`/`loose`/the
    /// clustering input alike. Without this number a wedged drain reads as
    /// `embedded: 0 · 0 loose · 0 new` — indistinguishable from a clean, idle vault,
    /// which is exactly how 14 of 21 Objects stayed invisible for ten days.
    pub awaiting_embedding: usize,
    /// v0.5 generative tail (0 + skipped=true when the model isn't installed).
    pub named: usize,
    pub tagged: usize,
    pub generative_skipped: bool,
    /// v0.8 D6: empty `created_by='sync'` Collections deleted this pass (never a
    /// `created_by='user'` one — that's a deliberate placeholder, not scaffolding).
    pub collections_cleaned: usize,
}

struct Obj {
    id: String,
    /// The user pressed Pin. Sync ignores this Object entirely (ADR-0024).
    pinned: bool,
    /// v0.19.4 (ADR-0024): the user put this Object in `coll` by hand. Narrower than
    /// `pinned` — it forbids re-filing and nothing else. The Object still feeds
    /// centroids, still gets tag suggestions, still gets laid out by its box.
    filed: bool,
    coll: Option<String>,
    vec: Vec<f32>,
}

impl Obj {
    /// "Is this Object's Collection the user's decision?" — the guard for every write
    /// of `primary_collection_id` in a Sync pass. Both flags answer yes; they differ
    /// only in what *else* they suppress, which is why the assignment pass tests this
    /// and the tag pass tests `pinned` alone.
    fn membership_is_users(&self) -> bool {
        self.pinned || self.filed
    }
}

/// v0.19.6: subtract the corpus mean from every vector, then re-normalize.
///
/// EmbeddingGemma's output space is not centred — every vector carries a large
/// common-mode component, so **two unrelated documents already score ~0.47 cosine**.
/// Measured on a real 21-Object vault: pairwise cosine median 0.467, p75 0.542. A
/// genuinely related group (four notes about this app) scored 0.525–0.714 — *inside*
/// the noise band. No threshold can separate signal from baseline in that space: a cut
/// low enough to catch the real group also links a quarter of all unrelated pairs.
///
/// Removing the mean ("all-but-the-top") fixes it. Same vault, same vectors, after
/// centring: unrelated pairs drop to median −0.106 / p75 0.040, while the related
/// group holds 0.250–0.508 — roughly 6× the p75 instead of below it. Collection
/// centroid separation goes from "nearest outsider 0.635 vs a 0.60 threshold" to
/// "members +0.577..+0.723, every outsider negative".
///
/// The mean is recomputed per pass over exactly the Objects being clustered, so it
/// tracks the Vault as it grows. That also means it is **least stable when the Vault
/// is small** — a 21-document mean is itself noisy. See KNOWN_ISSUES § v0.19.6.
fn mean_center(vecs: &mut [Vec<f32>]) {
    let Some(dim) = vecs.first().map(|v| v.len()) else {
        return;
    };
    let mut mean = vec![0.0f32; dim];
    for v in vecs.iter() {
        for (m, x) in mean.iter_mut().zip(v) {
            *m += *x;
        }
    }
    for m in mean.iter_mut() {
        *m /= vecs.len() as f32;
    }
    for v in vecs.iter_mut() {
        for (x, m) in v.iter_mut().zip(&mean) {
            *x -= *m;
        }
        normalize(v);
    }
}

fn normalize(v: &mut [f32]) {
    let norm: f32 = v.iter().map(|x| x * x).sum::<f32>().sqrt();
    if norm > 1e-8 {
        for x in v.iter_mut() {
            *x /= norm;
        }
    }
}

fn dot(a: &[f32], b: &[f32]) -> f32 {
    a.iter().zip(b).map(|(x, y)| x * y).sum()
}

/// DBSCAN on **normalized** vectors; distance = 1 - cosine similarity.
/// Returns per-point labels: cluster index ≥ 0, or -1 for noise.
fn dbscan(points: &[Vec<f32>], eps: f32, min_pts: usize) -> Vec<i32> {
    let n = points.len();
    let mut labels = vec![-2i32; n]; // -2 undefined
    let neighbors = |i: usize| -> Vec<usize> {
        (0..n)
            .filter(|&j| j != i && (1.0 - dot(&points[i], &points[j])) <= eps)
            .collect()
    };
    let mut cluster = 0i32;
    for i in 0..n {
        if labels[i] != -2 {
            continue;
        }
        let nbrs = neighbors(i);
        if nbrs.len() + 1 < min_pts {
            labels[i] = -1;
            continue;
        }
        labels[i] = cluster;
        let mut seeds = nbrs;
        let mut k = 0;
        while k < seeds.len() {
            let q = seeds[k];
            k += 1;
            if labels[q] == -1 {
                labels[q] = cluster;
            }
            if labels[q] != -2 {
                continue;
            }
            labels[q] = cluster;
            let qn = neighbors(q);
            if qn.len() + 1 >= min_pts {
                for x in qn {
                    if !seeds.contains(&x) {
                        seeds.push(x);
                    }
                }
            }
        }
        cluster += 1;
    }
    labels
}

/// v0.13 D9: pending Obsidian-import placements the user hasn't reviewed in Insights
/// yet. Non-zero blocks Sync (below) unless overridden — Sync would otherwise file
/// freshly-imported notes into clusters before the user ever saw where they landed.
pub(crate) fn unreviewed_import_count(conn: &Connection) -> rusqlite::Result<i64> {
    conn.query_row(
        "SELECT COUNT(*) FROM insights WHERE kind = 'import_placement' AND status = 'pending'",
        [],
        |r| r.get(0),
    )
}

/// v0.13 D9: the gate itself, factored out of `run_sync` so it's unit-testable
/// without an `AppHandle` (this file has no AppHandle test harness — see
/// `test_support.rs`'s doc comment). `run_sync` calls this immediately after it wins
/// the `sync_running` guard, before any model loading / clustering / embedding work.
pub(crate) fn check_unreviewed_imports(conn: &Connection, allow: Option<bool>) -> Result<(), String> {
    let n = unreviewed_import_count(conn).map_err(|e| e.to_string())?;
    if n > 0 && allow != Some(true) {
        return Err(format!("UNREVIEWED_IMPORTS:{n}"));
    }
    Ok(())
}

#[tauri::command]
pub async fn run_sync(app: AppHandle, allow_unreviewed_imports: Option<bool>) -> Result<SyncSummary, String> {
    let state = app.state::<AppState>();
    if state.sync_running.swap(true, Ordering::SeqCst) {
        return Err("sync already running".into());
    }

    // D9 gate: cheap pre-check, before any model loading / clustering / embedding
    // work — must run before `do_sync` is even called, not inside it.
    let gate: Result<(), String> = {
        let guard = state.db.lock().unwrap();
        match guard.as_ref() {
            Some(conn) => check_unreviewed_imports(conn, allow_unreviewed_imports),
            None => Err("vault not initialized".to_string()),
        }
    };
    if let Err(e) = gate {
        state.sync_running.store(false, Ordering::SeqCst);
        return Err(e);
    }

    let r = do_sync(&app).await;
    app.state::<AppState>()
        .sync_running
        .store(false, Ordering::SeqCst);
    r
}

async fn do_sync(app: &AppHandle) -> Result<SyncSummary, String> {
    // 1. Drain pending jobs first (embeddings + enrichment; graceful if no models).
    let embedded = crate::jobs::drain_embeddings(app).await.unwrap_or(0);

    // 2..8: the algorithmic pass — pure CPU work under the DB lock (no await).
    // Scoped so the lock drops before the async generative tail.
    let PassOutcome {
        filed,
        new_clusters,
        loose,
        pinned_untouched,
        new_collection_ids,
        collections_cleaned,
        awaiting_embedding,
    } = {
        let state = app.state::<AppState>();
        let guard = state.db.lock().unwrap();
        let conn = guard.as_ref().ok_or("vault not initialized")?;
        algorithmic_pass(conn)?
    }; // DB lock drops here

    // 9. v0.5 generative tail: name new clusters + suggest tags — Sync-only writes
    // (D2). Skips gracefully when the generative model isn't installed (§5.5).
    let (named, tagged, generative_skipped) = generative_tail(app, &new_collection_ids).await;

    // 10. v0.7 D1: queue an Insights scan — Sync just changed the landscape. Drained
    // by the periodic background loop (or the next Sync's own embeddings drain).
    {
        let state = app.state::<AppState>();
        let guard = state.db.lock().unwrap();
        if let Some(conn) = guard.as_ref() {
            let _ = crate::insights::enqueue_scan(conn);
        }
    }

    Ok(SyncSummary {
        embedded,
        filed,
        new_clusters,
        loose,
        pinned_untouched,
        named,
        tagged,
        generative_skipped,
        collections_cleaned,
        awaiting_embedding,
    })
}

/// The counters Sync's algorithmic pass produces, consumed by `SyncSummary`.
pub(crate) struct PassOutcome {
    pub filed: usize,
    pub new_clusters: usize,
    pub loose: usize,
    pub pinned_untouched: usize,
    pub new_collection_ids: Vec<String>,
    pub collections_cleaned: usize,
    /// v0.19.5 — see `SyncSummary::awaiting_embedding`.
    pub awaiting_embedding: usize,
}

/// v0.19.5: Inbox Objects with an `embed_text` job that hasn't succeeded, i.e. the
/// ones this pass is structurally blind to.
///
/// Counting jobs rather than "Objects with no embedding row" is deliberate: several
/// Object Types never produce a text embedding at all (`embed_input_for` returns
/// `None` and the job is marked done), and counting those would make the number
/// alarming forever. A job still `pending`/`failed` is both accurate and actionable —
/// it names work the drain owes, not a permanent property of the Object.
pub(crate) fn awaiting_embedding_count(conn: &Connection, canvas_id: &str) -> rusqlite::Result<i64> {
    conn.query_row(
        "SELECT COUNT(DISTINCT o.id) FROM objects o \
         JOIN sync_jobs j ON j.object_id = o.id \
         WHERE o.deleted_at IS NULL AND o.canvas_id = ?1 \
           AND j.job_type = 'embed_text' AND j.status IN ('pending', 'failed')",
        [canvas_id],
        |r| r.get(0),
    )
}

/// Sync steps 2..8 — centroid assignment, DBSCAN discovery, application,
/// materialization, and the empty-Collection sweep. Pure CPU work over one
/// `&Connection`, no `await`, no `AppHandle`.
///
/// v0.17: extracted verbatim out of `do_sync`'s scoped block so it is reachable
/// from a unit test. Every Inbox-scoping guarantee this phase depends on lives in
/// here (the object load's `AND o.canvas_id = ?1`, and `materialize`'s box
/// geometry) — asserting "Sync never touches a Custom Canvas child" has to run the
/// real pass, not a re-implementation of it that could drift.
pub(crate) fn algorithmic_pass(conn: &Connection) -> Result<PassOutcome, String> {
    let inbox = ensure_inbox(conn).map_err(|e| e.to_string())?;

    // Load text-embedded Inbox objects.
    let mut objs: Vec<Obj> = {
        let mut stmt = conn
            .prepare(
                "SELECT o.id, o.pinned, o.filed_by_user, o.primary_collection_id, \
                 vec_to_json(e.embedding) \
                 FROM objects o JOIN object_embeddings_text e ON e.object_id = o.id \
                 WHERE o.deleted_at IS NULL AND o.canvas_id = ?1",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([&inbox], |r| {
                let id: String = r.get(0)?;
                let pinned: i64 = r.get(1)?;
                let filed: i64 = r.get(2)?;
                let coll: Option<String> = r.get(3)?;
                let json: String = r.get(4)?;
                Ok((id, pinned != 0, filed != 0, coll, json))
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for row in rows {
            let (id, pinned, filed, coll, json) = row.map_err(|e| e.to_string())?;
            let mut vec: Vec<f32> = serde_json::from_str(&json).map_err(|e| e.to_string())?;
            normalize(&mut vec);
            out.push(Obj {
                id,
                pinned,
                filed,
                coll,
                vec,
            });
        }
        out
    };

    // v0.19.6: centre the corpus before anything compares two vectors. Every
    // similarity below — centroids, assignment, DBSCAN — reads these vectors, so this
    // must happen exactly once, here, before any of them. See `mean_center`.
    {
        let mut vecs: Vec<Vec<f32>> = objs.iter().map(|o| o.vec.clone()).collect();
        mean_center(&mut vecs);
        for (o, v) in objs.iter_mut().zip(vecs) {
            o.vec = v;
        }
    }

    // v0.19.4: the Sync summary's "N pinned untouched" counts everything whose
    // Collection Sync was not allowed to touch, which is both flags — reporting only
    // explicit pins would make the numbers not add up against `filed`/`loose`.
    let pinned_untouched = objs.iter().filter(|o| o.membership_is_users()).count();

    // Centroids of existing Collections (include pinned members — ground truth).
    let mut centroids: HashMap<String, Vec<f32>> = HashMap::new();
    {
        let mut sums: HashMap<String, (Vec<f32>, usize)> = HashMap::new();
        for o in &objs {
            if let Some(c) = &o.coll {
                let e = sums
                    .entry(c.clone())
                    .or_insert_with(|| (vec![0.0; o.vec.len()], 0));
                for (a, b) in e.0.iter_mut().zip(&o.vec) {
                    *a += *b;
                }
                e.1 += 1;
            }
        }
        for (c, (mut mean, n)) in sums {
            if n > 0 {
                for x in mean.iter_mut() {
                    *x /= n as f32;
                }
                normalize(&mut mean);
                centroids.insert(c, mean);
            }
        }
    }

    // Assignment: recompute every object whose Collection is NOT the user's against
    // centroids (v0.19.4 — hand-filed objects are skipped here just as pinned ones
    // are; that is the "a card you drag into a box stays in that box" rule).
    let mut assigned: HashMap<String, Option<String>> = HashMap::new();
    let mut unassigned_idx: Vec<usize> = Vec::new();
    for (i, o) in objs.iter().enumerate() {
        if o.membership_is_users() {
            continue;
        }
        let mut best: Option<(&String, f32)> = None;
        for (c, cen) in &centroids {
            let sim = dot(&o.vec, cen);
            if best.is_none_or(|(_, bs)| sim > bs) {
                best = Some((c, sim));
            }
        }
        match best {
            Some((c, sim)) if sim >= config::ASSIGN_THRESHOLD => {
                assigned.insert(o.id.clone(), Some(c.clone()));
            }
            _ => {
                assigned.insert(o.id.clone(), None);
                unassigned_idx.push(i);
            }
        }
    }

    // Discovery: DBSCAN over unassigned vectors → new Collections.
    let mut new_clusters = 0usize;
    let mut new_collection_ids: Vec<String> = Vec::new();
    if !unassigned_idx.is_empty() {
        let pts: Vec<Vec<f32>> = unassigned_idx.iter().map(|&i| objs[i].vec.clone()).collect();
        let labels = dbscan(&pts, config::DBSCAN_EPS, config::MIN_CLUSTER_SIZE);

        // Group by label, keep clusters ≥ MIN_CLUSTER_SIZE.
        let mut groups: HashMap<i32, Vec<usize>> = HashMap::new();
        for (k, &lbl) in labels.iter().enumerate() {
            if lbl >= 0 {
                groups.entry(lbl).or_default().push(unassigned_idx[k]);
            }
        }
        let existing_sync: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM collections WHERE created_by='sync'",
                [],
                |r| r.get(0),
            )
            .unwrap_or(0);
        let mut next = existing_sync + 1;
        for (_, members) in groups {
            if members.len() < config::MIN_CLUSTER_SIZE {
                continue;
            }
            let cid = Uuid::now_v7().to_string();
            conn.execute(
                "INSERT INTO collections (id, name, created_by, created_at) VALUES (?1, ?2, 'sync', ?3)",
                params![cid, format!("Cluster {next}"), now_ms()],
            )
            .map_err(|e| e.to_string())?;
            next += 1;
            new_clusters += 1;
            new_collection_ids.push(cid.clone());
            for &i in &members {
                assigned.insert(objs[i].id.clone(), Some(cid.clone()));
            }
        }
    }

    // Apply assignments. Sync writes `primary_collection_id` and nothing else — never
    // `pinned` (only `set_pinned` writes that) and never `filed_by_user`, which by
    // definition records a *user* filing (ADR-0024).
    let mut filed = 0usize;
    let mut loose = 0usize;
    for o in &objs {
        if o.membership_is_users() {
            continue;
        }
        let target = assigned.get(&o.id).cloned().flatten();
        match &target {
            Some(_) => filed += 1,
            None => loose += 1,
        }
        // v0.20.2 (ADR-0028): `synced_at` per row, not `modified_at`. This loop is the
        // reason the split exists — a Sync pass re-files dozens of Objects at once, so
        // bumping the content clock here would re-date and reshuffle the Timeline, the
        // Notes list, Folders' Recent and Search on every Sync run, for a change that
        // is only about where the Object lives. `next_watermark` per row (not one for
        // the batch) keeps the pull's watermarks strictly increasing.
        conn.execute(
            "UPDATE objects SET primary_collection_id = ?1, synced_at = ?2 WHERE id = ?3",
            params![target, crate::commands::objects::next_watermark(conn)?, o.id],
        )
        .map_err(|e| e.to_string())?;
        // reflect in the in-memory copy for materialization
    }
    for o in objs.iter_mut() {
        if !o.membership_is_users() {
            o.coll = assigned.get(&o.id).cloned().flatten();
        }
    }

    materialize(conn, &inbox, &objs).map_err(|e| e.to_string())?;

    // 8. v0.8 D6: sweep empty sync-created Collections (never a user-created one —
    // that's a deliberate placeholder, not scaffolding). Reserved step 7 in the plan;
    // numbered 8 here since embeddings-drain is step 1.
    let collections_cleaned = {
        let loser_ids: Vec<String> = {
            let mut stmt = conn
                .prepare(
                    "SELECT c.id FROM collections c WHERE c.created_by = 'sync' \
                     AND NOT EXISTS ( \
                        SELECT 1 FROM objects o \
                        WHERE o.primary_collection_id = c.id AND o.deleted_at IS NULL)",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt.query_map([], |r| r.get::<_, String>(0)).map_err(|e| e.to_string())?;
            rows.collect::<rusqlite::Result<Vec<_>>>().map_err(|e| e.to_string())?
        };
        for id in &loser_ids {
            conn.execute("DELETE FROM collections WHERE id = ?1", [id])
                .map_err(|e| e.to_string())?;
        }
        loser_ids.len()
    };

    Ok(PassOutcome {
        filed,
        new_clusters,
        loose,
        pinned_untouched,
        new_collection_ids,
        collections_cleaned,
        awaiting_embedding: awaiting_embedding_count(conn, &inbox).map_err(|e| e.to_string())?
            as usize,
    })
}

/// v0.5 §5.5: cluster naming + tag suggestion, run only as Sync steps (D2).
/// Returns (named, tagged, skipped). Never blocks clustering — any failure or a
/// missing model degrades to the v0.4 behavior.
async fn generative_tail(app: &AppHandle, new_collection_ids: &[String]) -> (usize, usize, bool) {
    let state = app.state::<AppState>();
    {
        let mut g = state.generative.lock().await;
        if g.is_none() {
            *g = crate::ai::make_generative(app);
        }
        if g.is_none() {
            return (0, 0, true); // generative model not installed — skip, don't block
        }
    }
    crate::jobs::make_room_for(app, "generative").await;

    let named = name_new_clusters(app, new_collection_ids).await.unwrap_or(0);
    // v0.14 D10: Sync's own pass is un-scoped (whole-vault candidates, capped by
    // MAX_TAG_OBJECTS_PER_SYNC) — `suggest_tags_pass_scoped`'s `scope` param exists for
    // `retag_collection` below, which narrows to one Collection and drops the cap.
    let tagged = suggest_tags_pass_scoped(app, None).await.unwrap_or(0);
    (named, tagged, false)
}

async fn name_new_clusters(app: &AppHandle, ids: &[String]) -> Result<usize, String> {
    let state = app.state::<AppState>();
    let mut named = 0usize;

    for cid in ids {
        // Gather samples + existing names under the lock, then release for the call.
        let (samples, existing): (Vec<String>, Vec<String>) = {
            let guard = state.db.lock().unwrap();
            let conn = guard.as_ref().ok_or("vault not initialized")?;
            let mut stmt = conn
                .prepare(
                    "SELECT COALESCE(NULLIF(title,''), NULLIF(ai_title,''), substr(COALESCE(content,''),1,100)) \
                     FROM objects WHERE primary_collection_id = ?1 AND deleted_at IS NULL LIMIT ?2",
                )
                .map_err(|e| e.to_string())?;
            let samples = stmt
                .query_map(params![cid, config::NAME_SAMPLE_MEMBERS as i64], |r| {
                    r.get::<_, String>(0)
                })
                .map_err(|e| e.to_string())?
                .filter_map(|r| r.ok())
                .filter(|s| !s.trim().is_empty())
                .collect();
            let mut stmt2 = conn
                .prepare("SELECT name FROM collections WHERE id != ?1")
                .map_err(|e| e.to_string())?;
            let existing = stmt2
                .query_map([cid], |r| r.get::<_, String>(0))
                .map_err(|e| e.to_string())?
                .filter_map(|r| r.ok())
                .collect();
            (samples, existing)
        };
        if samples.is_empty() {
            continue;
        }

        let user = format!(
            "Existing collection names (do not duplicate): {}\nGroup members:\n{}",
            existing.join(", "),
            samples
                .iter()
                .map(|s| format!("- {s}"))
                .collect::<Vec<_>>()
                .join("\n")
        );
        let result = {
            let g = state.generative.lock().await;
            let chat = match g.as_ref() {
                Some(c) => c,
                None => return Ok(named),
            };
            chat.complete_json(
                crate::ai::prompts::NAME_CLUSTER_SYSTEM,
                &user,
                crate::ai::prompts::NAME_CLUSTER_SCHEMA,
            )
            .await
        };
        let Ok(v) = result else { continue };
        let Some(mut name) = v.get("name").and_then(|n| n.as_str()).map(str::to_string) else {
            continue;
        };
        name = name.trim().to_string();
        if name.is_empty() {
            continue;
        }
        // Collision → suffix rather than re-prompt (plan §5.3).
        if existing.iter().any(|e| e.eq_ignore_ascii_case(&name)) {
            name = format!("{name} (2)");
        }
        let guard = state.db.lock().unwrap();
        let conn = guard.as_ref().ok_or("vault not initialized")?;
        if conn
            .execute("UPDATE collections SET name = ?1 WHERE id = ?2", params![name, cid])
            .is_ok()
        {
            named += 1;
        }
    }
    Ok(named)
}

/// v0.19.4 (ADR-0024): the single write path for an AI-sourced tag.
///
/// Skips any (object, tag) pair the user has explicitly removed before. Before this
/// release that protection came from `remove_tag_core` setting `pinned = 1`, which
/// bought it at the cost of excluding the Object from Sync entirely — the trade this
/// release exists to undo. The opt-out row is the narrow version of the same promise:
/// *this* tag stays off *this* Object until the user puts it back by hand.
///
/// Returns whether a row was actually written, so callers don't count a suppressed
/// tag against their per-Object cap.
pub(crate) fn insert_ai_tag(
    conn: &Connection,
    object_id: &str,
    tag_id: &str,
) -> rusqlite::Result<bool> {
    let n = conn.execute(
        "INSERT OR IGNORE INTO object_tags (object_id, tag_id, source) \
         SELECT ?1, ?2, 'ai' WHERE NOT EXISTS ( \
            SELECT 1 FROM object_tag_optouts WHERE object_id = ?1 AND tag_id = ?2)",
        params![object_id, tag_id],
    )?;
    Ok(n > 0)
}

struct TagCandidate {
    id: String,
    text: String,
    vec: Vec<f32>,
    /// v0.12 D5: still-unpinned mobile-drafted object — its (ungrounded) draft tags
    /// get replaced, not merged, and it flips to `ai_enriched_by='desktop'` once this
    /// pass has applied grounded ones.
    mobile_draft: bool,
    /// v0.14 D8: the candidate's Collection, if any — grounds the tag prompt in that
    /// Collection's existing vocabulary, and is what `scope` (below) filters on.
    collection_id: Option<String>,
}

/// v0.19.6: how many tags may appear in one Object's grounding shortlist, given a
/// vocabulary of `vocab_size`. `TAG_TOP_K` is the ceiling; a third of the vocabulary
/// is the other, and the tighter one wins — so the list is always a minority of what
/// exists. Always at least 1: a one-tag Vault should still be able to reuse that tag.
pub(crate) fn tag_shortlist_len(vocab_size: usize) -> usize {
    config::TAG_TOP_K
        .min(vocab_size / config::TAG_SHORTLIST_DIVISOR)
        .max(1)
}

/// v0.14 D8: `(collection name, top-5 dominant tags)` for one Collection, computed
/// once per pass and cached — every candidate in the same Collection reuses it.
fn collection_tag_context(conn: &Connection, collection_id: &str) -> Option<(String, Vec<String>)> {
    let name: String = conn
        .query_row("SELECT name FROM collections WHERE id = ?1", [collection_id], |r| r.get(0))
        .ok()?;
    let mut stmt = conn
        .prepare(
            "SELECT t.name FROM object_tags ot JOIN objects o ON o.id = ot.object_id \
             JOIN tags t ON t.id = ot.tag_id \
             WHERE o.primary_collection_id = ?1 AND o.deleted_at IS NULL \
             GROUP BY t.id ORDER BY COUNT(*) DESC, t.name LIMIT 5",
        )
        .ok()?;
    let top5: Vec<String> = stmt
        .query_map([collection_id], |r| r.get::<_, String>(0))
        .ok()?
        .filter_map(|r| r.ok())
        .collect();
    Some((name, top5))
}

/// v0.14 D10: `suggest_tags_pass`'s successor — `scope` narrows candidates to one
/// Collection and drops the `MAX_TAG_OBJECTS_PER_SYNC` cap (a deliberate, bounded,
/// user-triggered whole-folder action); `None` is the original Sync-pass behavior
/// (`generative_tail` passes `None`; `retag_collection` passes `Some(collection_id)`).
async fn suggest_tags_pass_scoped(app: &AppHandle, scope: Option<&str>) -> Result<usize, String> {
    let state = app.state::<AppState>();

    // v0.19.4 (ADR-0024): the global half of the "stop suggesting tags for things I
    // filed myself" switch. Read here rather than at Sync entry so flipping it takes
    // effect on the very next pass. Defaults on — a missing/unreadable config must
    // not silently disable suggestions, so `unwrap_or(true)`.
    let suggest_for_filed =
        crate::vault::read_config(app).map(|c| c.suggest_tags_for_filed).unwrap_or(true);

    // Load candidates (unpinned, sparse tags, text-embedded) + tag vocabulary + (D8)
    // each candidate's Collection context.
    let (candidates, mut tags, collection_ctx): (
        Vec<TagCandidate>,
        Vec<(String, String, Option<Vec<f32>>)>,
        HashMap<String, (String, Vec<String>)>,
    ) = {
        let guard = state.db.lock().unwrap();
        let conn = guard.as_ref().ok_or("vault not initialized")?;

        let mut sql = String::from(
            "SELECT o.id, \
             COALESCE(NULLIF(o.title,''), NULLIF(o.ai_title,''), ''), \
             COALESCE(o.ai_summary, substr(COALESCE(o.content,''),1,800)), \
             vec_to_json(e.embedding), \
             o.ai_enriched_by, \
             o.primary_collection_id \
             FROM objects o JOIN object_embeddings_text e ON e.object_id = o.id \
             WHERE o.deleted_at IS NULL AND o.pinned = 0 \
             AND (o.ai_enriched_by = 'mobile_draft' \
                  OR (SELECT COUNT(*) FROM object_tags ot WHERE ot.object_id = o.id) < ?) \
             AND (o.primary_collection_id IS NULL \
                  OR (? = 1 AND COALESCE(( \
                        SELECT c.suggest_tags FROM collections c \
                        WHERE c.id = o.primary_collection_id), 1) = 1))",
        );
        // v0.19.4 (ADR-0024): `o.pinned = 0` above is unchanged and still means an
        // explicit Pin silences suggestions outright. The clause just added is the
        // separate, softer control for *filed* Objects: an Object in no Collection is
        // never affected, and one in a Collection needs BOTH the global switch and
        // that Collection's own `suggest_tags` to be on. `COALESCE` covers a dangling
        // `primary_collection_id` — treat an unknown Collection as permissive rather
        // than silently dropping the Object from tagging forever.
        let mut bind: Vec<Box<dyn rusqlite::ToSql>> = vec![
            Box::new(config::TAG_SPARSE_THRESHOLD),
            Box::new(suggest_for_filed as i64),
        ];
        match scope {
            Some(cid) => {
                sql.push_str(" AND o.primary_collection_id = ?");
                bind.push(Box::new(cid.to_string()));
            }
            None => {
                sql.push_str(" LIMIT ?");
                bind.push(Box::new(config::MAX_TAG_OBJECTS_PER_SYNC as i64));
            }
        }
        let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
        let bind_refs: Vec<&dyn rusqlite::ToSql> = bind.iter().map(|b| b.as_ref()).collect();
        let candidates: Vec<TagCandidate> = stmt
            .query_map(bind_refs.as_slice(), |r| {
                let id: String = r.get(0)?;
                let title: String = r.get(1)?;
                let body: String = r.get(2)?;
                let vec_json: String = r.get(3)?;
                let ai_enriched_by: Option<String> = r.get(4)?;
                let collection_id: Option<String> = r.get(5)?;
                Ok((id, format!("{title}\n{body}"), vec_json, ai_enriched_by, collection_id))
            })
            .map_err(|e| e.to_string())?
            .filter_map(|r| r.ok())
            .filter_map(|(id, text, vj, ai_enriched_by, collection_id)| {
                let mut v: Vec<f32> = serde_json::from_str(&vj).ok()?;
                normalize(&mut v);
                let mobile_draft = ai_enriched_by.as_deref() == Some("mobile_draft");
                Some(TagCandidate { id, text, vec: v, mobile_draft, collection_id })
            })
            .collect();

        let mut stmt2 = conn
            .prepare(
                "SELECT t.id, t.name, (SELECT vec_to_json(te.embedding) FROM tag_embeddings te \
                 WHERE te.tag_id = t.id) FROM tags t",
            )
            .map_err(|e| e.to_string())?;
        let tags = stmt2
            .query_map([], |r| {
                let id: String = r.get(0)?;
                let name: String = r.get(1)?;
                let vj: Option<String> = r.get(2)?;
                Ok((id, name, vj))
            })
            .map_err(|e| e.to_string())?
            .filter_map(|r| r.ok())
            .map(|(id, name, vj)| {
                let v = vj.and_then(|j| serde_json::from_str::<Vec<f32>>(&j).ok()).map(|mut v| {
                    normalize(&mut v);
                    v
                });
                (id, name, v)
            })
            .collect();

        // D8: one context lookup per distinct Collection among this pass's candidates.
        let mut collection_ctx: HashMap<String, (String, Vec<String>)> = HashMap::new();
        for c in &candidates {
            if let Some(cid) = &c.collection_id {
                if !collection_ctx.contains_key(cid) {
                    if let Some(ctx) = collection_tag_context(conn, cid) {
                        collection_ctx.insert(cid.clone(), ctx);
                    }
                }
            }
        }

        (candidates, tags, collection_ctx)
    };
    if candidates.is_empty() {
        return Ok(0);
    }

    // Embed any tags missing embeddings (D7 grounding needs the whole vocabulary).
    embed_missing_tags(app, &mut tags).await;

    let mut tagged = 0usize;
    for cand in &candidates {
        // Top-K nearest existing tags by cosine (brute force, D5-of-v0.4 spirit).
        let mut scored: Vec<(&str, f32)> = tags
            .iter()
            .filter_map(|(_, name, v)| v.as_ref().map(|v| (name.as_str(), dot(&cand.vec, v))))
            .collect();
        scored.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
        // v0.19.6: a shortlist, not the vocabulary. Capped relative to how many tags
        // exist AND floored by similarity, so a small Vault can't have 75% of its
        // tags presented as "nearest" and an unrelated Object gets an empty list.
        let keep = tag_shortlist_len(scored.len());
        let nearest: Vec<&str> = scored
            .iter()
            .take(keep)
            .filter(|(_, sim)| *sim >= config::TAG_MIN_SIM)
            .map(|(n, _)| *n)
            .collect();

        // v0.14 D8: Collection prefix, only when the candidate belongs to one.
        let mut prefix = String::new();
        if let Some(cid) = &cand.collection_id {
            if let Some((name, top5)) = collection_ctx.get(cid) {
                prefix = format!(
                    "Collection: {name}\nTags already common in this collection: [{}]\n\n",
                    top5.join(", ")
                );
            }
        }
        let user = format!(
            "{prefix}Existing tags nearest to this note: [{}]\n\nNote:\n{}",
            nearest.join(", "),
            cand.text.chars().take(2000).collect::<String>()
        );
        let result = {
            let g = state.generative.lock().await;
            let chat = match g.as_ref() {
                Some(c) => c,
                None => return Ok(tagged),
            };
            chat.complete_json(
                crate::ai::prompts::SUGGEST_TAGS_SYSTEM,
                &user,
                crate::ai::prompts::SUGGEST_TAGS_SCHEMA,
            )
            .await
        };
        let Ok(v) = result else { continue };

        // v0.12 D5: replace, not merge — the on-device draft tags are ungrounded by
        // design (D4, no tag-vocabulary embeddings on mobile), so keeping them
        // alongside the desktop's retrieval-grounded picks would preserve exactly the
        // near-duplicate vocabulary grounding exists to prevent.
        if cand.mobile_draft {
            let guard = state.db.lock().unwrap();
            let conn = guard.as_ref().ok_or("vault not initialized")?;
            // v0.15 Part C: capture which tags this draft referenced *before* the
            // delete, so they can be swept if that was their last membership — the
            // draft's ungrounded tags otherwise linger as dead, never-cleaned
            // vocabulary the tag-suggestion prompt could keep surfacing.
            //
            // v0.19.4 (ADR-0024): scoped to `source <> 'user'`. This delete was safe
            // only because `add_tag_core` used to set `pinned = 1`, which kept any
            // user-tagged Object out of the candidate query entirely. Now that tagging
            // doesn't pin, an unscoped wipe here would destroy tags the user typed by
            // hand onto a mobile-drafted memo. The draft's own tags are `'ai'`
            // provenance (see `update_object`), so replacing only those keeps D5's
            // intent — ungrounded drafts are replaced, humans are not overruled.
            let affected_tag_ids: Vec<String> = conn
                .prepare("SELECT tag_id FROM object_tags WHERE object_id = ?1 AND source <> 'user'")
                .ok()
                .and_then(|mut stmt| {
                    stmt.query_map(params![cand.id], |r| r.get::<_, String>(0))
                        .ok()
                        .map(|rows| rows.filter_map(|r| r.ok()).collect::<Vec<String>>())
                })
                .unwrap_or_default();
            let _ = conn.execute(
                "DELETE FROM object_tags WHERE object_id = ?1 AND source <> 'user'",
                params![cand.id],
            );
            let _ = sweep_orphaned_tags(conn, &affected_tag_ids);
        }

        let existing_out: Vec<String> = v
            .get("existing")
            .and_then(|a| a.as_array())
            .map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect())
            .unwrap_or_default();
        let new_out: Vec<String> = v
            .get("new")
            .and_then(|a| a.as_array())
            .map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect())
            .unwrap_or_default();

        let guard = state.db.lock().unwrap();
        let conn = guard.as_ref().ok_or("vault not initialized")?;
        let mut applied = 0usize;
        for name in existing_out.iter().take(5) {
            // Verified against the tags table (case-insensitive), D7 second defense.
            if let Some((tid, _, _)) = tags.iter().find(|(_, n, _)| n.eq_ignore_ascii_case(name)) {
                // v0.14 D7: AI-sourced provenance.
                if insert_ai_tag(conn, &cand.id, tid).unwrap_or(false) {
                    applied += 1;
                }
            }
        }
        // v0.15 Part C: the invention bar tightened from 2 to 1 (SUGGEST_TAGS_SCHEMA's
        // `new.maxItems`) — this application-side cap mirrors it as defense-in-depth
        // in case a model ignores the schema constraint.
        for raw in new_out.iter().take(1) {
            if applied >= 5 {
                break;
            }
            let name = normalize_tag(raw);
            if name.is_empty() {
                continue;
            }
            // Near-duplicate guard: exact/case-insensitive match ⇒ reuse existing.
            if let Some((tid, _, _)) = tags.iter().find(|(_, n, _)| n.eq_ignore_ascii_case(&name)) {
                if insert_ai_tag(conn, &cand.id, tid).unwrap_or(false) {
                    applied += 1;
                }
                continue;
            }
            let tid = Uuid::now_v7().to_string();
            if conn
                .execute("INSERT INTO tags (id, name) VALUES (?1, ?2)", params![tid, name])
                .is_ok()
            {
                if insert_ai_tag(conn, &cand.id, &tid).unwrap_or(false) {
                    applied += 1;
                }
                tags.push((tid, name, None)); // embedded on the next pass
            }
        }
        if applied > 0 {
            tagged += 1;
        }
        // v0.12 D5: this pass has now given the object grounded tags (or, if the LLM
        // returned none, deliberately left it tag-less rather than reusing the ungrounded
        // draft) — either way the two-pass refinement is complete.
        if cand.mobile_draft {
            let _ = conn.execute(
                "UPDATE objects SET ai_enriched_by = 'desktop' WHERE id = ?1",
                params![cand.id],
            );
        }
    }

    // Embed the tags created this pass so the next Sync grounds against them.
    embed_missing_tags(app, &mut tags).await;

    Ok(tagged)
}

/// v0.14 D10 / v0.15 Part C: delete `tags`/`tag_embeddings` rows for any of the
/// given ids that no longer have any `object_tags` membership anywhere in the
/// vault. Shared by `strip_ai_tags_core`'s Collection-wide strip (below) and the
/// mobile-draft tag replacement in `suggest_tags_pass_scoped` — both delete
/// `object_tags` rows and need the same "did that just orphan a tag?" cleanup so
/// stripped/replaced tags don't linger forever as dead grounding vocabulary.
pub(crate) fn sweep_orphaned_tags(conn: &Connection, tag_ids: &[String]) -> Result<usize, String> {
    let mut removed = 0usize;
    for tag_id in tag_ids {
        let remaining: i64 = conn
            .query_row("SELECT COUNT(*) FROM object_tags WHERE tag_id = ?1", [tag_id], |r| r.get(0))
            .map_err(|e| e.to_string())?;
        if remaining == 0 {
            conn.execute("DELETE FROM tag_embeddings WHERE tag_id = ?1", [tag_id]).map_err(|e| e.to_string())?;
            conn.execute("DELETE FROM tags WHERE id = ?1", [tag_id]).map_err(|e| e.to_string())?;
            removed += 1;
        }
    }
    Ok(removed)
}

/// v0.14 D10: step 1 of the re-tag action — delete every `source='ai'` `object_tags`
/// row for this Collection's members (pinned included — this is an explicit user
/// action, unlike Sync's own passes which always respect `pinned`), then sweep any
/// tag now at zero memberships vault-wide (+ its `tag_embeddings`) so the strip
/// actually de-pollutes the grounding vocabulary rather than leaving orphaned tags
/// behind. Pure/testable — no `AppHandle` needed.
/// v0.19.6: `scope = None` widens this to the whole Vault — every `source='ai'` row on
/// every live Object. Needed because a bad tag pass pollutes across Collections and
/// beyond them (loose Objects have no Collection to scope to), and because
/// `TAG_SPARSE_THRESHOLD = 2` means an Object left carrying two wrong tags is excluded
/// from re-tagging **forever** — fixing the pass forward does not repair it.
/// `source='user'` and `source='import'` rows are never touched at either scope.
pub(crate) fn strip_ai_tags_core(
    conn: &Connection,
    scope: Option<&str>,
) -> Result<(usize, usize), String> {
    let owned = scope.map(|c| c.to_string());
    let (where_sql, bind): (&str, Vec<&dyn rusqlite::ToSql>) = match &owned {
        Some(cid) => ("o.primary_collection_id = ?1", vec![cid]),
        None => ("1 = 1", vec![]),
    };

    let affected_tag_ids: Vec<String> = {
        let mut stmt = conn
            .prepare(&format!(
                "SELECT DISTINCT ot.tag_id FROM object_tags ot JOIN objects o ON o.id = ot.object_id \
                 WHERE ot.source = 'ai' AND {where_sql} AND o.deleted_at IS NULL",
            ))
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(bind.as_slice(), |r| r.get::<_, String>(0))
            .map_err(|e| e.to_string())?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(|e| e.to_string())?
    };

    let stripped = conn
        .execute(
            &format!(
                "DELETE FROM object_tags WHERE source = 'ai' AND object_id IN \
                 (SELECT o.id FROM objects o WHERE {where_sql} AND o.deleted_at IS NULL)",
            ),
            bind.as_slice(),
        )
        .map_err(|e| e.to_string())?;

    let tags_removed = sweep_orphaned_tags(conn, &affected_tag_ids)?;
    Ok((stripped, tags_removed))
}

/// v0.14 D10: per-Collection re-tag action — strip this Collection's AI-applied tags
/// (keeping user/import ones, D7), then re-run the grounded tag pass scoped to just
/// this Collection (no `MAX_TAG_OBJECTS_PER_SYNC` cap — the whole folder, explicit
/// user action). Guarded by the same `sync_running` swap as `run_sync` (mutually
/// exclusive with an ordinary Sync — surfaced to the user as "sync already running").
#[tauri::command]
pub async fn retag_collection(app: AppHandle, collection_id: String) -> Result<RetagSummary, String> {
    let state = app.state::<AppState>();
    if state.sync_running.swap(true, Ordering::SeqCst) {
        return Err("sync already running".into());
    }
    let result = do_retag_collection(&app, Some(collection_id.as_str())).await;
    app.state::<AppState>().sync_running.store(false, Ordering::SeqCst);
    result
}

/// v0.19.6: the same action over the whole Vault. Exists because v0.19.6 corrects a
/// tag pass that had been grounding itself in 75% of the vocabulary — the wrong tags
/// it wrote are spread across Collections and loose Objects alike, and
/// `TAG_SPARSE_THRESHOLD` means an Object carrying two of them will never be
/// reconsidered. Destructive to `source='ai'` rows only, and explicitly user-triggered.
#[tauri::command]
pub async fn retag_vault(app: AppHandle) -> Result<RetagSummary, String> {
    let state = app.state::<AppState>();
    if state.sync_running.swap(true, Ordering::SeqCst) {
        return Err("sync already running".into());
    }
    let result = do_retag_collection(&app, None).await;
    app.state::<AppState>().sync_running.store(false, Ordering::SeqCst);
    result
}

async fn do_retag_collection(app: &AppHandle, collection_id: Option<&str>) -> Result<RetagSummary, String> {
    let (stripped, tags_removed) = {
        let state = app.state::<AppState>();
        let guard = state.db.lock().unwrap();
        let conn = guard.as_ref().ok_or("vault not initialized")?;
        strip_ai_tags_core(conn, collection_id)?
    };

    // D10: unlike `generative_tail`'s silent skip, a missing generative model here is
    // a hard error — the user explicitly asked for a re-tag, not a strip-only no-op.
    let state = app.state::<AppState>();
    {
        let mut g = state.generative.lock().await;
        if g.is_none() {
            *g = crate::ai::make_generative(app);
        }
        if g.is_none() {
            return Err("generative model not installed".to_string());
        }
    }
    crate::jobs::make_room_for(app, "generative").await;

    // v0.19.6: `None` here means "the whole Vault", which is exactly what
    // `suggest_tags_pass_scoped`'s `scope` parameter already meant — but note it also
    // re-applies MAX_TAG_OBJECTS_PER_SYNC in that branch, so a vault-wide re-tag is
    // capped per run and may need a second press on a large Vault.
    let tagged = suggest_tags_pass_scoped(app, collection_id).await.unwrap_or(0);

    Ok(RetagSummary { stripped, tags_removed, tagged })
}

/// Ensure every tag has a text-space embedding (D7). Mutates `tags` in place.
async fn embed_missing_tags(app: &AppHandle, tags: &mut [(String, String, Option<Vec<f32>>)]) {
    let missing: Vec<(usize, String)> = tags
        .iter()
        .enumerate()
        .filter(|(_, (_, _, v))| v.is_none())
        .map(|(i, (_, n, _))| (i, n.clone()))
        .collect();
    if missing.is_empty() || !crate::jobs::ensure_embedder(app).await {
        return;
    }
    let state = app.state::<AppState>();
    let names: Vec<String> = missing.iter().map(|(_, n)| n.clone()).collect();
    let vectors = {
        let g = state.embedder.lock().await;
        match g.as_ref() {
            Some(emb) => emb.embed(&names).await.ok(),
            None => None,
        }
    };
    let Some(vectors) = vectors else { return };
    let guard = state.db.lock().unwrap();
    let Some(conn) = guard.as_ref() else { return };
    for ((idx, _), vec) in missing.iter().zip(vectors.iter()) {
        let tag_id = tags[*idx].0.clone();
        // v0.19.5: goes through `write_tag_embedding` — `INSERT OR REPLACE` is not
        // honoured by vec0 tables and silently fails on any row that already exists.
        let _ = crate::jobs::write_tag_embedding(conn, &tag_id, vec);
        let mut v = vec.clone();
        normalize(&mut v);
        tags[*idx].2 = Some(v);
    }
}

/// lowercase-kebab normalization for new tags (D7 second defense). `pub(crate)`
/// since v0.12's `upsert_object_core` reuses it for mobile draft tags (D4).
pub(crate) fn normalize_tag(raw: &str) -> String {
    raw.trim()
        .to_lowercase()
        .chars()
        .map(|c| if c.is_alphanumeric() { c } else { '-' })
        .collect::<String>()
        .split('-')
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join("-")
}

/// Place Sync-created boxes in free space and grid unpinned members into their box.
/// Existing (user or prior) box bounds are never moved (ADR-0002 / D10).
fn materialize(conn: &Connection, inbox: &str, objs: &[Obj]) -> Result<(), String> {
    // Members per collection (post-assignment).
    let mut members: HashMap<String, Vec<&Obj>> = HashMap::new();
    for o in objs {
        if let Some(c) = &o.coll {
            members.entry(c.clone()).or_default().push(o);
        }
    }

    // Existing box bounds.
    let mut boxes: HashMap<String, (f64, f64, f64, f64)> = HashMap::new();
    {
        let mut stmt = conn
            .prepare("SELECT id, canvas_box_x, canvas_box_y, canvas_box_w, canvas_box_h FROM collections")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, Option<f64>>(1)?,
                    r.get::<_, Option<f64>>(2)?,
                    r.get::<_, Option<f64>>(3)?,
                    r.get::<_, Option<f64>>(4)?,
                ))
            })
            .map_err(|e| e.to_string())?;
        for row in rows {
            let (id, x, y, w, h) = row.map_err(|e| e.to_string())?;
            if let (Some(x), Some(y), Some(w), Some(h)) = (x, y, w, h) {
                boxes.insert(id, (x, y, w, h));
            }
        }
    }

    // Layout cursor for NEW boxes: below existing content.
    let content_bottom: f64 = conn
        .query_row(
            "SELECT COALESCE(MAX(canvas_y), 0) FROM objects WHERE canvas_id = ?1 AND deleted_at IS NULL",
            [inbox],
            |r| r.get(0),
        )
        .unwrap_or(0.0);
    // v0.19.1: a first-guess size for a BRAND NEW box, used only to place it on the
    // canvas without overlapping the last one. `layout_box` re-sizes it properly the
    // moment its members are laid out below, so this is a cursor input, not a layout.
    let mut cursor_x = 100.0f64;
    let mut cursor_y = content_bottom + config::CELL_H + 120.0;

    for (cid, mut mem) in members {
        if mem.is_empty() {
            continue;
        }
        // Stable order — the same `ORDER BY id` `layout_box` uses, so Sync and a
        // membership change never shuffle the same cards differently.
        mem.sort_by(|a, b| a.id.cmp(&b.id));
        let rows_n = mem.len().div_ceil(config::MAX_COLS);
        let bw = config::MAX_COLS as f64 * (config::CARD_W + config::CARD_GAP) + 2.0 * config::BOX_PAD;
        let bh = rows_n as f64 * 200.0 + config::HEADER + 2.0 * config::BOX_PAD;

        // Allocate a box for a Collection that has none; an existing one keeps its
        // corner (D10 — only the user moves a box).
        if !boxes.contains_key(&cid) {
            if cursor_x + bw > 100.0 + 3.0 * (bw + config::BOX_PAD) {
                cursor_x = 100.0;
                cursor_y += bh + config::BOX_PAD + 60.0;
            }
            let (x, y) = (cursor_x, cursor_y);
            cursor_x += bw + config::BOX_PAD + 40.0;
            conn.execute(
                "UPDATE collections SET canvas_box_x=?1, canvas_box_y=?2, canvas_box_w=?3, canvas_box_h=?4 WHERE id=?5",
                params![x, y, bw, bh, cid],
            )
            .map_err(|e| e.to_string())?;
        }

        // v0.19.1: ONE layout engine. Sync used to grid boxes itself at a fixed 4
        // columns of 300x200 cells and only ever grow them, so a Sync pass and a
        // drag-and-drop produced visibly different boxes for the same contents (the
        // open item in KNOWN_ISSUES § v0.19). It now calls the same pass the Board
        // does: unpinned members flow into the grid, pinned ones are left exactly
        // where the user pinned them (D10), and the box is sized to fit.
        crate::commands::canvas::layout_box(conn, &cid)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::{embedding_vec, make_object, TestVault};
    use rusqlite::OptionalExtension;

    #[test]
    fn v0_12_normalize_tag_lowercases_and_kebabs() {
        assert_eq!(normalize_tag("F1"), "f1");
        assert_eq!(normalize_tag("Grocery List"), "grocery-list");
        assert_eq!(normalize_tag("  Project Idea!! "), "project-idea");
        assert_eq!(normalize_tag("---"), "", "punctuation-only input normalizes to empty");
    }



    #[test]
    fn v0_19_5_awaiting_embedding_counts_what_the_pass_cannot_see() {
        // The v0.19.5 bug, reduced: an Inbox card whose embed_text job never
        // succeeded is absent from every query in `algorithmic_pass` (they all INNER
        // JOIN object_embeddings_text), so it lands in neither `filed` nor `loose`.
        // Before this counter, that read as an empty, healthy Inbox.
        let v = TestVault::new();
        let inbox = crate::commands::canvas::ensure_inbox(&v.conn).unwrap();

        let seen = make_object(&v.conn, "note", "embedded");
        let blind = make_object(&v.conn, "note", "never embedded");
        for id in [&seen, &blind] {
            v.conn
                .execute("UPDATE objects SET canvas_id = ?1 WHERE id = ?2", params![inbox, id])
                .unwrap();
        }
        crate::test_support::seed_embedding(
            &v.conn,
            &seen,
            &crate::test_support::embedding_vec(&[(0, 1.0)]),
        );
        // `seen` finished its job; `blind` is still owed one.
        crate::jobs::enqueue_embed(&v.conn, &seen).unwrap();
        v.conn
            .execute(
                "UPDATE sync_jobs SET status = 'done' WHERE object_id = ?1",
                [&seen],
            )
            .unwrap();
        crate::jobs::enqueue_embed(&v.conn, &blind).unwrap();

        let out = algorithmic_pass(&v.conn).unwrap();
        assert_eq!(out.filed + out.loose, 1, "only the embedded Object is visible to the pass");
        assert_eq!(out.awaiting_embedding, 1, "the invisible Object must still be reported");

        // A failed job counts too — it is work still owed, not work declined.
        v.conn
            .execute(
                "UPDATE sync_jobs SET status = 'failed' WHERE object_id = ?1",
                [&blind],
            )
            .unwrap();
        assert_eq!(awaiting_embedding_count(&v.conn, &inbox).unwrap(), 1);

        // Once it drains, the number goes to zero rather than lingering.
        v.conn
            .execute(
                "UPDATE sync_jobs SET status = 'done' WHERE object_id = ?1",
                [&blind],
            )
            .unwrap();
        assert_eq!(awaiting_embedding_count(&v.conn, &inbox).unwrap(), 0);
    }

    #[test]
    fn v0_19_6_mean_centring_separates_a_real_group_from_the_baseline() {
        // The v0.19.6 measurement, reduced to arithmetic. Simulates EmbeddingGemma's
        // uncentred space: every vector carries a big shared component, so two
        // UNRELATED documents already score high cosine. A related pair scores only
        // a little higher — which is why no threshold worked on the raw vectors.
        let common = embedding_vec(&[(0, 1.0)]); // the common-mode direction
        let mk = |topic: usize, jitter: usize| {
            let mut v = common.clone();
            v[topic] = 0.9;
            v[jitter] = 0.3;
            let mut v = v;
            normalize(&mut v);
            v
        };
        // Two "tesseract" docs (same topic dim) and two unrelated ones.
        let a = mk(10, 100);
        let b = mk(10, 101);
        let c = mk(20, 102);
        let d = mk(30, 103);

        let raw_related = dot(&a, &b);
        let raw_unrelated = dot(&c, &d);
        assert!(
            raw_unrelated > 0.4,
            "precondition: uncentred space gives unrelated docs a high floor ({raw_unrelated:.3})"
        );
        let raw_margin = raw_related - raw_unrelated;

        let mut vecs = vec![a, b, c, d];
        mean_center(&mut vecs);
        let centred_margin = dot(&vecs[0], &vecs[1]) - dot(&vecs[2], &vecs[3]);

        assert!(
            centred_margin > raw_margin,
            "centring must widen the gap between a real group and the baseline \
             (raw {raw_margin:.3} -> centred {centred_margin:.3})"
        );
        assert!(
            dot(&vecs[2], &vecs[3]) < dot(&vecs[0], &vecs[1]),
            "unrelated pairs must fall below related ones after centring"
        );
    }

    #[test]
    fn v0_19_6_mean_centring_is_a_no_op_shape_wise_and_survives_one_object() {
        // A one-Object Vault centres to the zero vector, which `normalize` leaves
        // alone (its 1e-8 guard). Must not panic or produce NaN — Sync runs on Vaults
        // of every size, including brand new ones.
        let mut one = vec![embedding_vec(&[(0, 1.0)])];
        mean_center(&mut one);
        assert!(one[0].iter().all(|x| x.is_finite()), "no NaNs from a single-Object corpus");

        let mut none: Vec<Vec<f32>> = Vec::new();
        mean_center(&mut none); // must not panic
        assert!(none.is_empty());
    }

    #[test]
    fn v0_19_6_tag_shortlist_is_always_a_minority_of_the_vocabulary() {
        // The bug: 15 of 20 tags handed to the model as "nearest to this note".
        assert_eq!(tag_shortlist_len(20), 6, "a 20-tag vocabulary yields a shortlist, not 75% of it");
        assert_eq!(tag_shortlist_len(60), 15, "a mature vocabulary is still capped by TAG_TOP_K");
        assert_eq!(tag_shortlist_len(1), 1, "a one-tag Vault can still reuse its one tag");
        assert_eq!(tag_shortlist_len(0), 1, "never zero — the floor filter handles emptiness");
        for vocab in [3usize, 9, 20, 45, 100] {
            assert!(
                tag_shortlist_len(vocab) <= vocab.max(1),
                "shortlist can never exceed the vocabulary itself"
            );
        }
    }

    #[test]
    fn v0_19_6_strip_ai_tags_can_target_the_whole_vault() {
        // Loose Objects have no Collection to scope to, so the per-Collection strip
        // could never reach them — and TAG_SPARSE_THRESHOLD means an Object left with
        // two wrong tags is excluded from re-tagging forever. Hence the None scope.
        let v = TestVault::new();
        let coll = "c-1";
        v.conn
            .execute("INSERT INTO collections (id, name, created_by, created_at) VALUES (?1,'C','sync',0)", [coll])
            .unwrap();
        let filed = make_object(&v.conn, "note", "filed");
        let loose = make_object(&v.conn, "note", "loose");
        v.conn
            .execute("UPDATE objects SET primary_collection_id = ?1 WHERE id = ?2", params![coll, filed])
            .unwrap();
        v.conn.execute("INSERT INTO tags (id, name) VALUES ('t-ai','junk')", []).unwrap();
        v.conn.execute("INSERT INTO tags (id, name) VALUES ('t-user','mine')", []).unwrap();
        for obj in [&filed, &loose] {
            v.conn
                .execute("INSERT INTO object_tags (object_id, tag_id, source) VALUES (?1,'t-ai','ai')", [obj])
                .unwrap();
            v.conn
                .execute("INSERT INTO object_tags (object_id, tag_id, source) VALUES (?1,'t-user','user')", [obj])
                .unwrap();
        }

        // Collection scope reaches only the filed one — the old behaviour, unchanged.
        let (scoped, _) = strip_ai_tags_core(&v.conn, Some(coll)).unwrap();
        assert_eq!(scoped, 1, "collection scope must not touch loose Objects");

        // Vault scope reaches the rest.
        let (all, _) = strip_ai_tags_core(&v.conn, None).unwrap();
        assert_eq!(all, 1, "vault scope picks up the loose Object's ai tag");

        let user_rows: i64 = v
            .conn
            .query_row("SELECT COUNT(*) FROM object_tags WHERE source = 'user'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(user_rows, 2, "a user's own tags are never stripped at either scope");
    }

    #[test]
    fn v0_4_normalize_produces_unit_vectors() {
        let mut v = vec![3.0f32, 4.0];
        normalize(&mut v);
        let mag: f32 = v.iter().map(|x| x * x).sum::<f32>().sqrt();
        assert!((mag - 1.0).abs() < 1e-5);
        assert!((v[0] - 0.6).abs() < 1e-5);
        assert!((v[1] - 0.8).abs() < 1e-5);
    }

    #[test]
    fn v0_4_dot_is_cosine_on_normalized() {
        let mut a = vec![1.0f32, 0.0];
        let mut b = vec![1.0f32, 0.0];
        normalize(&mut a);
        normalize(&mut b);
        assert!((dot(&a, &b) - 1.0).abs() < 1e-6, "identical unit vectors have cosine similarity 1");

        let mut c = vec![0.0f32, 1.0];
        normalize(&mut c);
        assert!(dot(&a, &c).abs() < 1e-6, "orthogonal unit vectors have cosine similarity 0");
    }

    #[test]
    fn v0_4_dbscan_separates_clusters_and_noise() {
        // Two tight 3-point clusters near opposite directions, plus one isolated
        // point — MIN_CLUSTER_SIZE=3, DBSCAN_EPS=0.35 (cosine distance).
        let mut points = vec![
            vec![1.0f32, 0.0],
            vec![0.98f32, 0.02],
            vec![0.99f32, -0.01],
            vec![-1.0f32, 0.0],
            vec![-0.98f32, 0.02],
            vec![-0.99f32, -0.01],
            vec![0.0f32, 1.0], // noise: cosine distance ~1 from both clusters
        ];
        for p in points.iter_mut() {
            normalize(p);
        }
        let labels = dbscan(&points, config::DBSCAN_EPS, config::MIN_CLUSTER_SIZE);

        assert_eq!(labels[0], labels[1]);
        assert_eq!(labels[1], labels[2]);
        assert_eq!(labels[3], labels[4]);
        assert_eq!(labels[4], labels[5]);
        assert_ne!(labels[0], labels[3], "the two clusters should get distinct labels");
        assert_eq!(labels[6], -1, "an isolated point should be labeled noise");
    }

    #[test]
    fn v0_4_materialize_lays_out_new_members() {
        let v = TestVault::new();
        let inbox = crate::commands::canvas::ensure_inbox(&v.conn).unwrap();
        let id = make_object(&v.conn, "note", "A");
        let coll_id = Uuid::now_v7().to_string();
        v.conn
            .execute(
                "INSERT INTO collections (id, name, created_by, created_at) VALUES (?1, 'Cluster 1', 'sync', 0)",
                [&coll_id],
            )
            .unwrap();

        // v0.19.1: `materialize` now delegates layout to `layout_box`, which reads
        // membership from the DB rather than from this in-memory list. `run_sync`
        // writes `primary_collection_id` before calling it (see step 6), so this
        // fixture has to as well — it was relying on a detail of the old inline grid.
        v.conn
            .execute("UPDATE objects SET primary_collection_id = ?1 WHERE id = ?2", params![coll_id, id])
            .unwrap();
        let objs = vec![Obj { id: id.clone(), pinned: false, filed: false, coll: Some(coll_id.clone()), vec: vec![1.0, 0.0] }];
        materialize(&v.conn, &inbox, &objs).unwrap();

        let (x, y, w, h): (Option<f64>, Option<f64>, Option<f64>, Option<f64>) = v
            .conn
            .query_row(
                "SELECT canvas_box_x, canvas_box_y, canvas_box_w, canvas_box_h FROM collections WHERE id = ?1",
                [&coll_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .unwrap();
        assert!(x.is_some() && y.is_some() && w.is_some() && h.is_some(), "a new box's bounds should be persisted");

        let obj = crate::commands::objects::fetch_one(&v.conn, &id).unwrap();
        assert!(obj.canvas_x.is_some() && obj.canvas_y.is_some(), "the member should be gridded into its box");
    }

    /// v0.15.3: an existing box that already has stored bounds (the "reuse" branch,
    /// as opposed to the new-box branch covered above) must grow via
    /// `ensure_box_fits` when Sync files more members into it than the stored bounds
    /// have room for.
    #[test]
    fn v0_15_3_materialize_grows_existing_box() {
        let v = TestVault::new();
        let inbox = crate::commands::canvas::ensure_inbox(&v.conn).unwrap();
        let coll_id = Uuid::now_v7().to_string();
        v.conn
            .execute(
                "INSERT INTO collections (id, name, created_by, created_at, \
                 canvas_box_x, canvas_box_y, canvas_box_w, canvas_box_h) \
                 VALUES (?1, 'Cluster 1', 'sync', 0, 0, 0, 50, 50)",
                [&coll_id],
            )
            .unwrap();

        let mut objs = Vec::new();
        for i in 0..5 {
            let id = make_object(&v.conn, "note", &format!("N{i}"));
            v.conn
                .execute("UPDATE objects SET primary_collection_id = ?1 WHERE id = ?2", params![coll_id, id])
                .unwrap();
            objs.push(Obj {
                id,
                pinned: false,
                filed: false,
                coll: Some(coll_id.clone()),
                vec: vec![1.0, 0.0],
            });
        }

        materialize(&v.conn, &inbox, &objs).unwrap();

        let (x, y, w, h): (f64, f64, f64, f64) = v
            .conn
            .query_row(
                "SELECT canvas_box_x, canvas_box_y, canvas_box_w, canvas_box_h FROM collections WHERE id = ?1",
                [&coll_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .unwrap();
        assert_eq!(x, 0.0, "growth must never reposition the box");
        assert_eq!(y, 0.0, "growth must never reposition the box");
        assert!(w > 50.0, "the reused box must grow to fit 5 members");
        assert!(h > 50.0, "the reused box must grow to fit 5 members");
    }

    // --- v0.17: Sync is Inbox-only (§7.2, ADR-0003) ---

    /// The phase's headline guarantee, run through the REAL algorithmic pass: with a
    /// Custom Canvas whose children are embedded, unpinned, and one of them filed
    /// into an existing Collection at a far-out position, Sync must leave every one
    /// of those children byte-identical and must not resize the Collection's box.
    ///
    /// The plan called `sync/mod.rs`'s `materialize` "transitively inbox-scoped"; it
    /// is not — `ensure_box_fits`'s two queries were the leak, and this is the test
    /// that would have caught it.
    #[test]
    fn v0_17_sync_never_touches_custom_canvas_children() {
        use crate::test_support::{embedding_vec, seed_embedding};

        let v = TestVault::new();
        let inbox = crate::commands::canvas::ensure_inbox(&v.conn).unwrap();
        v.conn
            .execute(
                "INSERT INTO collections (id, name, created_by, created_at, \
                 canvas_box_x, canvas_box_y, canvas_box_w, canvas_box_h) \
                 VALUES ('c1', 'Running', 'user', 0, 0, 0, 400, 300)",
                [],
            )
            .unwrap();

        // An Inbox member of c1, pinned so `materialize` takes the existing-box
        // branch (and therefore calls `ensure_box_fits`) for that Collection.
        let inbox_note = make_object(&v.conn, "note", "inbox note");
        v.conn
            .execute(
                "UPDATE objects SET canvas_id = ?1, canvas_x = 10, canvas_y = 10, \
                 primary_collection_id = 'c1', pinned = 1 WHERE id = ?2",
                params![inbox, inbox_note],
            )
            .unwrap();
        seed_embedding(&v.conn, &inbox_note, &embedding_vec(&[(0, 1.0)]));

        // A Custom Canvas on the Inbox, with three embedded, unpinned children — one
        // of them filed into c1 and parked at (3000, 4000) on its own board.
        let card =
            crate::commands::canvas::create_custom_canvas_core(&v.conn, "Marathon", &inbox, 500.0, 500.0)
                .unwrap();
        let canvas: String = v
            .conn
            .query_row(
                "SELECT canvas_id FROM object_ext_canvas WHERE object_id = ?1",
                [&card.object.id],
                |r| r.get(0),
            )
            .unwrap();

        let mut children = Vec::new();
        for i in 0..3 {
            let child = make_object(&v.conn, "note", &format!("child {i}"));
            let (x, y, coll) = if i == 0 {
                (3000.0, 4000.0, Some("c1"))
            } else {
                (100.0 + i as f64 * 50.0, 200.0, None)
            };
            v.conn
                .execute(
                    "UPDATE objects SET canvas_id = ?1, canvas_x = ?2, canvas_y = ?3, \
                     primary_collection_id = ?4, pinned = 0 WHERE id = ?5",
                    params![canvas, x, y, coll, child],
                )
                .unwrap();
            seed_embedding(&v.conn, &child, &embedding_vec(&[(0, 1.0)]));
            children.push(child);
        }

        let before: Vec<(Option<String>, Option<f64>, Option<f64>, Option<String>)> = children
            .iter()
            .map(|id| {
                v.conn
                    .query_row(
                        "SELECT canvas_id, canvas_x, canvas_y, primary_collection_id \
                         FROM objects WHERE id = ?1",
                        [id],
                        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
                    )
                    .unwrap()
            })
            .collect();

        algorithmic_pass(&v.conn).unwrap();

        for (id, was) in children.iter().zip(&before) {
            let now: (Option<String>, Option<f64>, Option<f64>, Option<String>) = v
                .conn
                .query_row(
                    "SELECT canvas_id, canvas_x, canvas_y, primary_collection_id \
                     FROM objects WHERE id = ?1",
                    [id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
                )
                .unwrap();
            assert_eq!(&now, was, "Sync must not touch a Custom Canvas child ({id})");
        }

        let (w, h): (f64, f64) = v
            .conn
            .query_row("SELECT canvas_box_w, canvas_box_h FROM collections WHERE id = 'c1'", [], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .unwrap();
        assert!(
            w < 3000.0 && h < 4000.0,
            "no Inbox box may grow because of a Custom Canvas child (got {w}x{h})"
        );
    }

    /// v0.19.4 (ADR-0024): the behaviour the whole release is about, at the Sync
    /// level rather than the command level.
    ///
    /// Three objects with the SAME embedding, all strongly matching `c2`'s centroid,
    /// differing only in what claim the user has made:
    ///   * `filed`    — hand-filed into `c1`. Stays in `c1`.
    ///   * `pinned`   — explicitly pinned, loose. Stays loose.
    ///   * `free`     — untouched. Gets filed into `c2` by Sync.
    ///
    /// Before this release the first two were the same column, so there was no way to
    /// express "I chose this box" without also meaning "never look at this again" —
    /// and `free` was the only reachable state for a card that had never been dragged.
    #[test]
    fn v0_19_4_sync_respects_user_filing_without_freezing_everything_else() {
        use crate::test_support::{embedding_vec, seed_embedding};
        let v = TestVault::new();
        let inbox = crate::commands::canvas::ensure_inbox(&v.conn).unwrap();
        for (id, name) in [("c1", "Filed"), ("c2", "Magnet")] {
            v.conn
                .execute(
                    "INSERT INTO collections (id, name, created_by, created_at) \
                     VALUES (?1, ?2, 'user', 0)",
                    params![id, name],
                )
                .unwrap();
        }

        // `c2` gets a member on the same axis as the three test objects, so it is the
        // best match for all of them.
        let anchor = make_object(&v.conn, "note", "anchor");
        v.conn
            .execute(
                "UPDATE objects SET canvas_id = ?1, primary_collection_id = 'c2' WHERE id = ?2",
                params![inbox, anchor],
            )
            .unwrap();
        seed_embedding(&v.conn, &anchor, &embedding_vec(&[(0, 1.0)]));

        // `c1` gets ballast on a DIFFERENT axis. Without this, c1's only member would
        // be `filed` itself, making c1's centroid identical to c2's — the two would tie
        // and the winner would come down to HashMap iteration order. The ballast pulls
        // c1's centroid ~45° off the shared axis so c2 is unambiguously the better
        // match for all three, which is what the assertions below actually mean.
        let ballast = make_object(&v.conn, "note", "ballast");
        v.conn
            .execute(
                "UPDATE objects SET canvas_id = ?1, primary_collection_id = 'c1' WHERE id = ?2",
                params![inbox, ballast],
            )
            .unwrap();
        seed_embedding(&v.conn, &ballast, &embedding_vec(&[(1, 1.0)]));

        let mk = |label: &str, coll: Option<&str>, pinned: i64, filed: i64| {
            let id = make_object(&v.conn, "note", label);
            v.conn
                .execute(
                    "UPDATE objects SET canvas_id = ?1, primary_collection_id = ?2, \
                     pinned = ?3, filed_by_user = ?4 WHERE id = ?5",
                    params![inbox, coll, pinned, filed, id],
                )
                .unwrap();
            seed_embedding(&v.conn, &id, &embedding_vec(&[(0, 1.0)]));
            id
        };
        let filed = mk("filed", Some("c1"), 0, 1);
        let pinned = mk("pinned", None, 1, 0);
        let free = mk("free", None, 0, 0);

        algorithmic_pass(&v.conn).unwrap();

        let coll_of = |id: &str| -> Option<String> {
            v.conn
                .query_row("SELECT primary_collection_id FROM objects WHERE id = ?1", [id], |r| {
                    r.get(0)
                })
                .unwrap()
        };
        assert_eq!(
            coll_of(&filed).as_deref(),
            Some("c1"),
            "a hand-filed card stays in its box even though c2 matches it better"
        );
        assert_eq!(coll_of(&pinned), None, "an explicitly pinned card is left alone");
        assert_eq!(
            coll_of(&free).as_deref(),
            Some("c2"),
            "an untouched card is still filed by Sync — the feature must keep working"
        );

        // And Sync never writes either claim itself.
        let (p, f): (i64, i64) = v
            .conn
            .query_row("SELECT pinned, filed_by_user FROM objects WHERE id = ?1", [&free], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .unwrap();
        assert_eq!((p, f), (0, 0), "Sync filing a card must not pin it or claim it as user-filed");
    }

    /// The round trip: file a card, then drag it out. It must come back under Sync's
    /// control. This is the exact sequence that used to strand a card permanently.
    #[test]
    fn v0_19_4_dragging_a_card_out_of_a_box_returns_it_to_sync() {
        use crate::test_support::{embedding_vec, seed_embedding};
        let v = TestVault::new();
        let inbox = crate::commands::canvas::ensure_inbox(&v.conn).unwrap();
        for (id, name) in [("c1", "Filed"), ("c2", "Magnet")] {
            v.conn
                .execute(
                    "INSERT INTO collections (id, name, created_by, created_at) \
                     VALUES (?1, ?2, 'user', 0)",
                    params![id, name],
                )
                .unwrap();
        }
        let anchor = make_object(&v.conn, "note", "anchor");
        v.conn
            .execute(
                "UPDATE objects SET canvas_id = ?1, primary_collection_id = 'c2' WHERE id = ?2",
                params![inbox, anchor],
            )
            .unwrap();
        seed_embedding(&v.conn, &anchor, &embedding_vec(&[(0, 1.0)]));

        // Ballast on a different axis, for the same reason as the test above: it keeps
        // c1's centroid distinct from c2's. Without it both Collections sit on the same
        // axis, the anchor itself is eligible to be re-filed into c1 by the first pass,
        // and the second pass's outcome comes down to HashMap iteration order.
        let ballast = make_object(&v.conn, "note", "ballast");
        v.conn
            .execute(
                "UPDATE objects SET canvas_id = ?1, primary_collection_id = 'c1', \
                 filed_by_user = 1 WHERE id = ?2",
                params![inbox, ballast],
            )
            .unwrap();
        seed_embedding(&v.conn, &ballast, &embedding_vec(&[(1, 1.0)]));

        let obj = make_object(&v.conn, "note", "wanderer");
        v.conn
            .execute("UPDATE objects SET canvas_id = ?1 WHERE id = ?2", params![inbox, obj])
            .unwrap();
        seed_embedding(&v.conn, &obj, &embedding_vec(&[(0, 1.0)]));

        // Drag into c1, Sync leaves it there.
        crate::commands::canvas::assign_to_collection_core(&v.conn, &obj, Some("c1")).unwrap();
        algorithmic_pass(&v.conn).unwrap();
        let coll: Option<String> = v
            .conn
            .query_row("SELECT primary_collection_id FROM objects WHERE id = ?1", [&obj], |r| r.get(0))
            .unwrap();
        assert_eq!(coll.as_deref(), Some("c1"));

        // Drag back out — and Sync files it where it actually belongs.
        crate::commands::canvas::assign_to_collection_core(&v.conn, &obj, None).unwrap();
        algorithmic_pass(&v.conn).unwrap();
        let coll: Option<String> = v
            .conn
            .query_row("SELECT primary_collection_id FROM objects WHERE id = ?1", [&obj], |r| r.get(0))
            .unwrap();
        assert_eq!(
            coll.as_deref(),
            Some("c2"),
            "leaving a box hands the card back to Sync — it must not be stranded unfiled forever"
        );
    }

    /// `materialize`'s existing-box branch calls `ensure_box_fits` directly — the
    /// specific statement the plan wrongly marked safe. Exercised on its own so a
    /// regression here can't hide behind the clustering pass above.
    #[test]
    fn v0_17_materialize_does_not_grow_box_for_custom_canvas_child() {
        let v = TestVault::new();
        let inbox = crate::commands::canvas::ensure_inbox(&v.conn).unwrap();
        v.conn
            .execute(
                "INSERT INTO collections (id, name, created_by, created_at, \
                 canvas_box_x, canvas_box_y, canvas_box_w, canvas_box_h) \
                 VALUES ('c1', 'Running', 'user', 0, 0, 0, 400, 300)",
                [],
            )
            .unwrap();

        let card =
            crate::commands::canvas::create_custom_canvas_core(&v.conn, "Marathon", &inbox, 0.0, 0.0).unwrap();
        let canvas: String = v
            .conn
            .query_row(
                "SELECT canvas_id FROM object_ext_canvas WHERE object_id = ?1",
                [&card.object.id],
                |r| r.get(0),
            )
            .unwrap();
        let child = make_object(&v.conn, "note", "far child");
        v.conn
            .execute(
                "UPDATE objects SET canvas_id = ?1, canvas_x = 3000, canvas_y = 4000, \
                 primary_collection_id = 'c1' WHERE id = ?2",
                params![canvas, child],
            )
            .unwrap();

        let inbox_note = make_object(&v.conn, "note", "inbox note");
        v.conn
            .execute(
                "UPDATE objects SET canvas_id = ?1, primary_collection_id = 'c1' WHERE id = ?2",
                params![inbox, inbox_note],
            )
            .unwrap();
        let objs = vec![Obj { id: inbox_note, pinned: false, filed: false, coll: Some("c1".to_string()), vec: vec![1.0, 0.0] }];

        materialize(&v.conn, &inbox, &objs).unwrap();

        let (w, h): (f64, f64) = v
            .conn
            .query_row("SELECT canvas_box_w, canvas_box_h FROM collections WHERE id = 'c1'", [], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .unwrap();
        // v0.19.1: the box is now laid out rather than only grown, so it re-sizes to
        // its (empty, Inbox-scoped) contents. What matters is unchanged and is what
        // section 7.2 was about: the off-canvas child at (3000, 4000) contributed
        // nothing to it.
        assert!(
            w < 3000.0 && h < 4000.0,
            "materialize must not stretch a box to 3000x4000 for an off-canvas member (got {w}x{h})"
        );
    }

    #[test]
    fn v0_5_normalize_tag_lowercase_kebab() {
        assert_eq!(normalize_tag("Formula 1"), "formula-1");
        assert_eq!(normalize_tag("  Ferrari!!  "), "ferrari");
        assert_eq!(normalize_tag("already-kebab"), "already-kebab");
        assert_eq!(normalize_tag("---"), "", "punctuation-only input normalizes to empty");
    }

    fn insert_import_placement(conn: &Connection, id: &str, status: &str, object_ids: &[String]) {
        let payload = serde_json::json!({
            "batchId": "batch1",
            "collectionId": "col1",
            "collectionName": "Projects/Work",
            "objectIds": object_ids,
        });
        conn.execute(
            "INSERT INTO insights (id, kind, payload, dedupe_key, status, created_at) \
             VALUES (?1, 'import_placement', ?2, ?3, ?4, 0)",
            params![id, payload.to_string(), format!("dk-{id}"), status],
        )
        .unwrap();
    }

    #[test]
    fn v0_13_unreviewed_import_count_zero_when_none_pending() {
        let v = TestVault::new();
        assert_eq!(unreviewed_import_count(&v.conn).unwrap(), 0);
    }

    #[test]
    fn v0_13_unreviewed_import_count_reflects_pending_only() {
        let v = TestVault::new();
        let a = make_object(&v.conn, "note", "A");
        let b = make_object(&v.conn, "note", "B");
        let c = make_object(&v.conn, "note", "C");
        insert_import_placement(&v.conn, "ins-pending-1", "pending", &[a.clone()]);
        insert_import_placement(&v.conn, "ins-pending-2", "pending", &[b.clone()]);
        insert_import_placement(&v.conn, "ins-dismissed", "dismissed", &[c.clone()]);
        // A non-import_placement pending insight must not be counted.
        v.conn
            .execute(
                "INSERT INTO insights (id, kind, payload, dedupe_key, status, created_at) \
                 VALUES ('ins-dup', 'duplicate', '{\"objectIds\":[]}', 'dk-dup', 'pending', 0)",
                [],
            )
            .unwrap();

        assert_eq!(unreviewed_import_count(&v.conn).unwrap(), 2);
    }

    #[test]
    fn v0_13_unreviewed_import_count_excludes_approved() {
        let v = TestVault::new();
        let a = make_object(&v.conn, "note", "A");
        insert_import_placement(&v.conn, "ins-approved", "approved", &[a]);
        assert_eq!(unreviewed_import_count(&v.conn).unwrap(), 0);
    }

    #[test]
    fn v0_13_gate_blocks_sync_when_unreviewed_imports_pending() {
        let v = TestVault::new();
        let a = make_object(&v.conn, "note", "A");
        insert_import_placement(&v.conn, "ins-pending", "pending", &[a]);

        let err_none = check_unreviewed_imports(&v.conn, None).unwrap_err();
        assert_eq!(err_none, "UNREVIEWED_IMPORTS:1");

        let err_false = check_unreviewed_imports(&v.conn, Some(false)).unwrap_err();
        assert_eq!(err_false, "UNREVIEWED_IMPORTS:1");
    }

    #[test]
    fn v0_13_gate_allows_sync_when_override_passed() {
        let v = TestVault::new();
        let a = make_object(&v.conn, "note", "A");
        insert_import_placement(&v.conn, "ins-pending", "pending", &[a]);

        assert!(check_unreviewed_imports(&v.conn, Some(true)).is_ok());
    }

    #[test]
    fn v0_13_gate_clears_after_import_placement_reviewed() {
        let v = TestVault::new();
        let a = make_object(&v.conn, "note", "A");
        insert_import_placement(&v.conn, "ins-pending", "pending", &[a]);
        assert!(check_unreviewed_imports(&v.conn, None).is_err());

        crate::insights::actions::dismiss_core(&v.conn, "ins-pending").unwrap();

        assert!(check_unreviewed_imports(&v.conn, None).is_ok(), "gate must clear once the insight is reviewed");
    }

    // --- v0.14 D10: strip_ai_tags_core + D8: collection_tag_context ---

    fn make_collection(conn: &Connection, name: &str) -> String {
        let id = Uuid::now_v7().to_string();
        conn.execute(
            "INSERT INTO collections (id, name, created_by, created_at) VALUES (?1, ?2, 'user', 0)",
            params![id, name],
        )
        .unwrap();
        id
    }

    fn add_tag_with_source(conn: &Connection, object_id: &str, tag_name: &str, source: &str) -> String {
        let existing: Option<String> =
            conn.query_row("SELECT id FROM tags WHERE name = ?1", [tag_name], |r| r.get(0)).optional().unwrap();
        let tag_id = existing.unwrap_or_else(|| {
            let id = Uuid::now_v7().to_string();
            conn.execute("INSERT INTO tags (id, name) VALUES (?1, ?2)", params![id, tag_name]).unwrap();
            id
        });
        conn.execute(
            "INSERT OR IGNORE INTO object_tags (object_id, tag_id, source) VALUES (?1, ?2, ?3)",
            params![object_id, tag_id, source],
        )
        .unwrap();
        tag_id
    }

    #[test]
    fn v0_14_strip_ai_tags_removes_only_source_ai() {
        let v = TestVault::new();
        let coll = make_collection(&v.conn, "Projects/Work");
        let obj = make_object(&v.conn, "note", "A");
        v.conn.execute("UPDATE objects SET primary_collection_id = ?1 WHERE id = ?2", params![coll, obj]).unwrap();

        add_tag_with_source(&v.conn, &obj, "ai-tag", "ai");
        add_tag_with_source(&v.conn, &obj, "user-tag", "user");
        add_tag_with_source(&v.conn, &obj, "import-tag", "import");

        let (stripped, _tags_removed) = strip_ai_tags_core(&v.conn, Some(&coll)).unwrap();
        assert_eq!(stripped, 1, "only the source='ai' row should be removed");

        let remaining: Vec<String> = {
            let mut stmt = v
                .conn
                .prepare("SELECT t.name FROM object_tags ot JOIN tags t ON t.id = ot.tag_id WHERE ot.object_id = ?1 ORDER BY t.name")
                .unwrap();
            stmt.query_map([&obj], |r| r.get::<_, String>(0)).unwrap().map(|r| r.unwrap()).collect()
        };
        assert_eq!(remaining, vec!["import-tag".to_string(), "user-tag".to_string()]);
    }

    #[test]
    fn v0_14_strip_ai_tags_includes_pinned_members() {
        let v = TestVault::new();
        let coll = make_collection(&v.conn, "Projects/Work");
        let obj = make_object(&v.conn, "note", "A");
        v.conn
            .execute("UPDATE objects SET primary_collection_id = ?1, pinned = 1 WHERE id = ?2", params![coll, obj])
            .unwrap();
        add_tag_with_source(&v.conn, &obj, "ai-tag", "ai");

        let (stripped, _) = strip_ai_tags_core(&v.conn, Some(&coll)).unwrap();
        assert_eq!(stripped, 1, "D10: pinned members are still stripped — this is an explicit user action");
    }

    #[test]
    fn v0_14_strip_ai_tags_sweeps_orphaned_tags_and_embeddings() {
        let v = TestVault::new();
        let coll = make_collection(&v.conn, "Projects/Work");
        let obj = make_object(&v.conn, "note", "A");
        v.conn.execute("UPDATE objects SET primary_collection_id = ?1 WHERE id = ?2", params![coll, obj]).unwrap();
        let tag_id = add_tag_with_source(&v.conn, &obj, "orphan-tag", "ai");
        v.conn
            .execute(
                "INSERT INTO tag_embeddings (tag_id, embedding) VALUES (?1, ?2)",
                params![tag_id, serde_json::to_string(&vec![0.0f32; 768]).unwrap()],
            )
            .unwrap();

        let (_, tags_removed) = strip_ai_tags_core(&v.conn, Some(&coll)).unwrap();
        assert_eq!(tags_removed, 1);

        let tag_gone: i64 = v.conn.query_row("SELECT COUNT(*) FROM tags WHERE id = ?1", [&tag_id], |r| r.get(0)).unwrap();
        assert_eq!(tag_gone, 0);
        let emb_gone: i64 =
            v.conn.query_row("SELECT COUNT(*) FROM tag_embeddings WHERE tag_id = ?1", [&tag_id], |r| r.get(0)).unwrap();
        assert_eq!(emb_gone, 0);
    }

    #[test]
    fn v0_14_strip_ai_tags_keeps_tag_used_outside_the_collection() {
        let v = TestVault::new();
        let coll_a = make_collection(&v.conn, "Projects/A");
        let coll_b = make_collection(&v.conn, "Projects/B");
        let obj_a = make_object(&v.conn, "note", "A");
        let obj_b = make_object(&v.conn, "note", "B");
        v.conn.execute("UPDATE objects SET primary_collection_id = ?1 WHERE id = ?2", params![coll_a, obj_a]).unwrap();
        v.conn.execute("UPDATE objects SET primary_collection_id = ?1 WHERE id = ?2", params![coll_b, obj_b]).unwrap();

        let tag_id = add_tag_with_source(&v.conn, &obj_a, "shared-tag", "ai");
        add_tag_with_source(&v.conn, &obj_b, "shared-tag", "ai"); // same tag, different Collection

        let (stripped, tags_removed) = strip_ai_tags_core(&v.conn, Some(&coll_a)).unwrap();
        assert_eq!(stripped, 1, "only coll_a's membership row is stripped");
        assert_eq!(tags_removed, 0, "the tag survives — still used by coll_b's member");

        let tag_still_exists: i64 =
            v.conn.query_row("SELECT COUNT(*) FROM tags WHERE id = ?1", [&tag_id], |r| r.get(0)).unwrap();
        assert_eq!(tag_still_exists, 1);
    }

    #[test]
    fn v0_14_collection_tag_context_top5_by_count_then_name() {
        let v = TestVault::new();
        let coll = make_collection(&v.conn, "Projects/Work");
        // 3 objects tagged "popular", 1 tagged "rare" — popular must rank first.
        for i in 0..3 {
            let obj = make_object(&v.conn, "note", &format!("Obj{i}"));
            v.conn.execute("UPDATE objects SET primary_collection_id = ?1 WHERE id = ?2", params![coll, obj]).unwrap();
            add_tag_with_source(&v.conn, &obj, "popular", "user");
        }
        let rare_obj = make_object(&v.conn, "note", "RareObj");
        v.conn.execute("UPDATE objects SET primary_collection_id = ?1 WHERE id = ?2", params![coll, rare_obj]).unwrap();
        add_tag_with_source(&v.conn, &rare_obj, "rare", "user");

        let (name, top5) = collection_tag_context(&v.conn, &coll).unwrap();
        assert_eq!(name, "Projects/Work");
        assert_eq!(top5, vec!["popular".to_string(), "rare".to_string()], "higher-count tag ranks first");
    }

    // --- v0.15 Part C: sweep_orphaned_tags (shared helper + mobile-draft replacement path) ---

    #[test]
    fn v0_15_sweep_orphaned_tags_removes_tag_left_with_zero_memberships() {
        let v = TestVault::new();
        let obj = make_object(&v.conn, "voice_memo", "Memo");
        let tag_id = add_tag_with_source(&v.conn, &obj, "draft-tag", "ai");

        // Mirrors the mobile-draft-replacement call site in `suggest_tags_pass_scoped`:
        // capture the object's tag ids, delete its `object_tags` rows, then sweep.
        let affected_tag_ids = vec![tag_id.clone()];
        v.conn.execute("DELETE FROM object_tags WHERE object_id = ?1", [&obj]).unwrap();
        let removed = sweep_orphaned_tags(&v.conn, &affected_tag_ids).unwrap();

        assert_eq!(removed, 1, "a tag left with zero memberships must be swept");
        let tag_gone: i64 =
            v.conn.query_row("SELECT COUNT(*) FROM tags WHERE id = ?1", [&tag_id], |r| r.get(0)).unwrap();
        assert_eq!(tag_gone, 0);
    }

    #[test]
    fn v0_15_sweep_orphaned_tags_keeps_tag_still_used_elsewhere() {
        let v = TestVault::new();
        let a = make_object(&v.conn, "voice_memo", "Memo A");
        let b = make_object(&v.conn, "note", "Note B");
        let tag_id = add_tag_with_source(&v.conn, &a, "shared-tag", "ai");
        add_tag_with_source(&v.conn, &b, "shared-tag", "ai"); // second membership, same tag id

        v.conn.execute("DELETE FROM object_tags WHERE object_id = ?1", [&a]).unwrap();
        let removed = sweep_orphaned_tags(&v.conn, &[tag_id.clone()]).unwrap();

        assert_eq!(removed, 0, "the tag still has a membership via b, must survive");
        let tag_still_exists: i64 =
            v.conn.query_row("SELECT COUNT(*) FROM tags WHERE id = ?1", [&tag_id], |r| r.get(0)).unwrap();
        assert_eq!(tag_still_exists, 1);
    }

    #[test]
    fn v0_15_sweep_orphaned_tags_also_drops_embeddings() {
        let v = TestVault::new();
        let obj = make_object(&v.conn, "voice_memo", "Memo");
        let tag_id = add_tag_with_source(&v.conn, &obj, "draft-tag", "ai");
        v.conn
            .execute(
                "INSERT INTO tag_embeddings (tag_id, embedding) VALUES (?1, ?2)",
                params![tag_id, serde_json::to_string(&vec![0.0f32; 768]).unwrap()],
            )
            .unwrap();

        v.conn.execute("DELETE FROM object_tags WHERE object_id = ?1", [&obj]).unwrap();
        sweep_orphaned_tags(&v.conn, &[tag_id.clone()]).unwrap();

        let emb_gone: i64 =
            v.conn.query_row("SELECT COUNT(*) FROM tag_embeddings WHERE tag_id = ?1", [&tag_id], |r| r.get(0)).unwrap();
        assert_eq!(emb_gone, 0);
    }
}
