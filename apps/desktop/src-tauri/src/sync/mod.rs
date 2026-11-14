//! The Sync pass (v0.4). Button-triggered (ADR-0003), embeddings + classical ML
//! only (ADR-0008). Assign unpinned Objects to existing Collection centroids, then
//! discover new clusters (DBSCAN) among the leftovers; pinned Objects never move
//! (ADR-0002). No generative naming — clusters get placeholder names (v0.5 renames).

pub mod config;
pub mod retag;

use crate::commands::canvas::ensure_inbox;
use crate::commands::objects::now_ms;
use crate::vault::AppState;
use futures_util::StreamExt;
use rusqlite::{params, Connection};
use serde::Serialize;
use std::collections::HashMap;
use std::future::Future;
use std::sync::Mutex;
use tauri::{AppHandle, Manager};
use uuid::Uuid;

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
    for m in &mut mean {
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

/// v0.32 (D4): who a Sync run writes for.
///
/// A run the desktop starts (the toolbar, the tray, a re-tag job's tag pass) writes for
/// the desktop alone and is never stopped. A run a phone asks for over `POST /sync/run`
/// writes on that phone's behalf, so it may write only while the phone is still paired:
/// every write the run makes goes through `write`, which asks `server::still_paired`
/// under the database lock the write takes. A revoke writes its row under that same
/// lock, so it either lands first, and the write is refused, or after, and the write was
/// in before the revoke returned. That is the rule the phone's own object and attachment
/// writes follow (`handlers::refuse_unless_paired`).
#[derive(Clone)]
pub(crate) enum Requester {
    Desktop,
    Phone(crate::server::CallerDevice),
}

impl Requester {
    /// Run `write` under the database lock, if this run may still write. A refusal is
    /// `server::NO_LONGER_PAIRED`, which the caller passes up to end the run there.
    pub(crate) fn write<T>(
        &self,
        db: &Mutex<Option<Connection>>,
        write: impl FnOnce(&Connection) -> Result<T, String>,
    ) -> Result<T, String> {
        let guard = db.lock().unwrap();
        let conn = guard.as_ref().ok_or("vault not initialized")?;
        if let Self::Phone(caller) = self {
            if !crate::server::still_paired(conn, caller) {
                return Err(crate::server::NO_LONGER_PAIRED.to_string());
            }
        }
        write(conn)
    }

    /// `work`, abandoned at its next await once the phone is revoked (its token trips).
    /// Only for work that is safe to drop at an await, as the job drain is (its own
    /// timeout drops it the same way, and its jobs stay `pending`).
    async fn unless_revoked<F: Future>(&self, work: F) -> Result<F::Output, String> {
        match self {
            Self::Desktop => Ok(work.await),
            Self::Phone(caller) => tokio::select! {
                out = work => Ok(out),
                () = caller.cancel.cancelled() => Err(crate::server::NO_LONGER_PAIRED.to_string()),
            },
        }
    }
}

/// v0.32: what a Sync run needs from the app. The phases that need the models (the job
/// drain, the generative tail) are behind it, so a test can run the real sequence of
/// phases and their checks with stand-ins for those two.
pub(crate) trait SyncHost: Sync {
    fn app_state(&self) -> &AppState;
    /// Step 1: the job queue's drain. Returns the embeddings it wrote.
    fn drain(&self) -> impl Future<Output = usize> + Send;
    /// Step 9: name the new clusters and suggest tags. `Err` only for a refused write.
    fn generative_tail<'a>(
        &'a self,
        new_collection_ids: &'a [String],
        requester: &'a Requester,
    ) -> impl Future<Output = Result<(usize, usize, bool), String>> + Send + 'a;
}

impl SyncHost for AppHandle {
    fn app_state(&self) -> &AppState {
        self.state::<AppState>().inner()
    }

    async fn drain(&self) -> usize {
        // v0.31.23: a re-tag run keeps the background drain busy, and a busy drain makes
        // this one return at once with nothing embedded. It stops at its next job now that
        // `sync_running` is set, so wait for that; this drain then skips the re-tag phase.
        crate::jobs::wait_for_retag_to_yield(self).await;
        crate::jobs::drain_embeddings(self).await.unwrap_or(0)
    }

    async fn generative_tail(&self, new_collection_ids: &[String], requester: &Requester) -> Result<(usize, usize, bool), String> {
        generative_tail(self, new_collection_ids, requester).await
    }
}

/// v0.32 (D4, Stage B review round 3): what the generative tail's three writers
/// (`name_new_clusters`, `suggest_tags_pass_scoped`, `embed_missing_tags`) need from the
/// app: the state, the config, the generative model and the text embedder. The app passes
/// its `AppHandle`; a test passes stand-in models that answer when it says, so it can
/// revoke a phone between a model's answer and the write that answer leads to.
pub(crate) trait TailHost: Sync {
    type Chat: TailChat + Send + Sync;
    fn app_state(&self) -> &AppState;
    /// The generative slot, already loaded by `generative_tail` (or `None`).
    fn generative(&self) -> &tokio::sync::Mutex<Option<Self::Chat>>;
    fn read_config(&self) -> Option<crate::vault::VaultConfig>;
    /// The text embedder's vectors for `texts` (the document prefix), not normalised.
    /// `None` when no embedder is installed.
    fn embed(&self, texts: &[String]) -> impl Future<Output = Option<Result<Vec<Vec<f32>>, String>>> + Send;
}

/// The one call the tail makes to the generative model.
pub(crate) trait TailChat {
    fn complete_json(
        &self,
        system: &str,
        user: &str,
        schema: &str,
    ) -> impl Future<Output = Result<serde_json::Value, String>> + Send;
}

impl TailChat for crate::ai::chat::LlamaChat {
    fn complete_json(
        &self,
        system: &str,
        user: &str,
        schema: &str,
    ) -> impl Future<Output = Result<serde_json::Value, String>> + Send {
        crate::ai::chat::LlamaChat::complete_json(self, system, user, schema)
    }
}

impl TailHost for AppHandle {
    type Chat = crate::ai::chat::LlamaChat;

    fn app_state(&self) -> &AppState {
        self.state::<AppState>().inner()
    }

    fn generative(&self) -> &tokio::sync::Mutex<Option<Self::Chat>> {
        &TailHost::app_state(self).generative
    }

    fn read_config(&self) -> Option<crate::vault::VaultConfig> {
        crate::vault::read_config(self)
    }

    async fn embed(&self, texts: &[String]) -> Option<Result<Vec<Vec<f32>>, String>> {
        if !crate::jobs::ensure_embedder(self).await {
            return None;
        }
        let g = TailHost::app_state(self).embedder.lock().await;
        Some(g.as_ref()?.embed(texts).await)
    }
}

#[tauri::command]
pub async fn run_sync(app: AppHandle, allow_unreviewed_imports: Option<bool>) -> Result<SyncSummary, String> {
    run_sync_for(app, allow_unreviewed_imports, Requester::Desktop).await
}

/// `run_sync` on someone's behalf (v0.32: `POST /sync/run` passes the phone).
pub(crate) async fn run_sync_for(
    app: AppHandle,
    allow_unreviewed_imports: Option<bool>,
    requester: Requester,
) -> Result<SyncSummary, String> {
    run_on(&app, allow_unreviewed_imports, &requester).await
}

async fn run_on<H: SyncHost>(
    host: &H,
    allow_unreviewed_imports: Option<bool>,
    requester: &Requester,
) -> Result<SyncSummary, String> {
    let state = host.app_state();
    // v0.32: a guard, not a store on the last line. A phone's run is dropped mid-await
    // when its connection closes, which a revoke does on purpose, and a flag left set
    // would refuse every later Sync, the toolbar's included, until the app restarted.
    let Some(_running) = crate::jobs::FlagGuard::claim(&state.sync_running) else {
        return Err("sync already running".into());
    };

    // D9 gate: cheap pre-check, before any model loading / clustering / embedding
    // work — must run before `do_sync` is even called, not inside it. v0.32: a phone
    // revoked before its run started is refused here too.
    requester.write(&state.db, |conn| check_unreviewed_imports(conn, allow_unreviewed_imports))?;

    do_sync(host, requester).await
}

/// The phases of a Sync run, in order. v0.32 (D4): every phase that writes does so
/// through `requester`, so a run a phone asked for stops at its next write once that
/// phone is revoked: the drain is abandoned at its next await, the algorithmic pass runs
/// whole or not at all (its check and its writes share one lock and nothing awaits in
/// between), the tail stops at its next answer, and no Insights scan is queued.
async fn do_sync<H: SyncHost>(host: &H, requester: &Requester) -> Result<SyncSummary, String> {
    let db = &host.app_state().db;

    // 1. Drain pending jobs first (embeddings + enrichment; graceful if no models).
    // v0.32: the jobs are the desktop's own queue, which the background loop drains
    // whoever asks. A revoke only ends this run's wait on it.
    let embedded = requester.unless_revoked(host.drain()).await?;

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
    } = requester.write(db, algorithmic_pass)?; // DB lock drops here

    // 9. v0.5 generative tail: name new clusters + suggest tags — Sync-only writes
    // (D2). Skips gracefully when the generative model isn't installed (§5.5).
    let (named, tagged, generative_skipped) = host.generative_tail(&new_collection_ids, requester).await?;

    // 10. v0.7 D1: queue an Insights scan — Sync just changed the landscape. Drained
    // by the periodic background loop (or the next Sync's own embeddings drain).
    // Best-effort, as it always was, except that a refusal ends the run.
    match requester.write(db, |conn| {
        let _ = crate::insights::enqueue_scan(conn);
        Ok(())
    }) {
        Err(e) if e == crate::server::NO_LONGER_PAIRED => return Err(e),
        _ => {}
    }

    Ok(SyncSummary {
        embedded,
        filed,
        new_clusters,
        loose,
        pinned_untouched,
        awaiting_embedding,
        named,
        tagged,
        generative_skipped,
        collections_cleaned,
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
                for x in &mut mean {
                    *x /= n as f32;
                }
                normalize(&mut mean);
                centroids.insert(c, mean);
            }
        }
    }

    // v0.21.4: a tag you wrote that names a Collection files the Object into it.
    //
    // The inverse of ADR-0031 ("a Collection stamps its name as a Tag when it takes an
    // Object"), and it round-trips only because both sides go through `normalize_tag` —
    // the stamp kebab-cases `Project Ideas` into `project-ideas`, so an exact-string
    // match would fail against the app's own writes.
    //
    // `source <> 'ai'` is the provenance: a tag you typed or one that arrived with an
    // import is your vocabulary, and this must never let the tag suggester decide where
    // things live — that would be the AI filing by the back door, which ADR-0024 keeps
    // separate from pinning for the same reason.
    let collection_by_tag: HashMap<String, String> = {
        let mut stmt = conn
            .prepare("SELECT id, name FROM collections")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
            .map_err(|e| e.to_string())?;
        let mut map: HashMap<String, String> = HashMap::new();
        for row in rows.filter_map(|r| r.ok()) {
            let key = normalize_tag(&row.1);
            if key.is_empty() {
                continue;
            }
            // Two Collections normalising to one key ("F1" and "f-1") would otherwise
            // resolve by HashMap iteration order. Lowest id wins — uuidv7, so that is
            // the older Collection, and it is stable across runs.
            map.entry(key)
                .and_modify(|held| {
                    if row.0 < *held {
                        *held = row.0.clone();
                    }
                })
                .or_insert(row.0);
        }
        map
    };
    let user_tags_by_object: HashMap<String, Vec<String>> = {
        let mut stmt = conn
            .prepare(
                "SELECT ot.object_id, t.name FROM object_tags ot \
                 JOIN tags t ON t.id = ot.tag_id \
                 JOIN objects o ON o.id = ot.object_id \
                 WHERE ot.source <> 'ai' AND o.canvas_id = ?1 AND o.deleted_at IS NULL",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([&inbox], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
            .map_err(|e| e.to_string())?;
        let mut map: HashMap<String, Vec<String>> = HashMap::new();
        for (object_id, name) in rows.filter_map(|r| r.ok()) {
            map.entry(object_id).or_default().push(normalize_tag(&name));
        }
        map
    };

    // Assignment: recompute every object whose Collection is NOT the user's against
    // centroids (v0.19.4 — hand-filed objects are skipped here just as pinned ones
    // are; that is the "a card you drag into a box stays in that box" rule).
    let mut assigned: HashMap<String, Option<String>> = HashMap::new();
    let mut unassigned_idx: Vec<usize> = Vec::new();
    for (i, o) in objs.iter().enumerate() {
        if o.membership_is_users() {
            continue;
        }

        // A tag naming a Collection outranks similarity — you said where it goes, so
        // nothing is being guessed. It deliberately does NOT set `filed_by_user`: this
        // is re-derived from your tags on every pass, so deleting the tag returns the
        // Object to ordinary assignment. That is also why it can't fight a drag — a
        // dragged card never reaches this loop at all (`membership_is_users` above).
        if let Some(target) = tag_filing_target(o, &user_tags_by_object, &collection_by_tag, &centroids) {
            assigned.insert(o.id.clone(), Some(target));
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
    for o in &mut objs {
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
/// missing model degrades to the v0.4 behavior. v0.32 (D4): the one error it returns
/// is a write `requester` refused, which ends the run.
async fn generative_tail(
    app: &AppHandle,
    new_collection_ids: &[String],
    requester: &Requester,
) -> Result<(usize, usize, bool), String> {
    let state = app.state::<AppState>();
    {
        let mut g = state.generative.lock().await;
        if g.is_none() {
            *g = crate::ai::make_generative(app);
        }
        if g.is_none() {
            return Ok((0, 0, true)); // generative model not installed — skip, don't block
        }
    }
    crate::jobs::make_room_for(app, "generative").await;

    let named = match name_new_clusters(app, new_collection_ids, requester).await {
        Err(e) if e == crate::server::NO_LONGER_PAIRED => return Err(e),
        named => named.unwrap_or(0),
    };
    // v0.14 D10: Sync's own pass is un-scoped (whole-vault candidates, capped by
    // MAX_TAG_OBJECTS_PER_SYNC). v0.31.23: it skips an Object with a re-tag job waiting
    // (`TagScope::Sync`); the job (`retag::retag_one`) tags that one.
    let tagged = match suggest_tags_pass_scoped(app, TagScope::Sync, requester).await {
        Err(e) if e == crate::server::NO_LONGER_PAIRED => return Err(e),
        pass => pass.map(|p| p.tagged).unwrap_or(0),
    };
    Ok((named, tagged, false))
}

/// Give a new Collection the model's name, suffixed when another Collection already has
/// it. Collision → suffix rather than re-prompt (plan §5.3), against the names as they
/// are now, which include any sibling named earlier in the same batch. Returns whether
/// the name was written.
fn write_cluster_name(conn: &Connection, cid: &str, name: &str) -> Result<bool, String> {
    let existing = other_collection_names(conn, cid)?;
    let name = if existing.iter().any(|e| e.eq_ignore_ascii_case(name)) {
        format!("{name} (2)")
    } else {
        name.to_string()
    };
    Ok(conn
        .execute("UPDATE collections SET name = ?1 WHERE id = ?2", params![name, cid])
        .is_ok())
}

async fn name_new_clusters<H: TailHost>(host: &H, ids: &[String], requester: &Requester) -> Result<usize, String> {
    let state = host.app_state();
    let mut named = 0usize;

    // v0.21.5: every prompt is built first, under one database lock; the calls then run
    // `GENERATIVE_PARALLEL` at a time and each name is written as it lands. The prompts'
    // "existing names" can't include a sibling named in this same batch, so the
    // collision check below reads the names again at write time instead.
    let prompts: Vec<(String, String)> = {
        let guard = state.db.lock().unwrap();
        let conn = guard.as_ref().ok_or("vault not initialized")?;
        let mut prompts = Vec::new();
        for cid in ids {
            let samples = collection_name_samples(conn, cid)?;
            if samples.is_empty() {
                continue;
            }
            let existing = other_collection_names(conn, cid)?;
            let user = format!(
                "Existing collection names (do not duplicate): {}\nGroup members:\n{}",
                existing.join(", "),
                samples
                    .iter()
                    .map(|s| format!("- {s}"))
                    .collect::<Vec<_>>()
                    .join("\n")
            );
            prompts.push((cid.clone(), user));
        }
        prompts
    };
    if prompts.is_empty() {
        return Ok(0);
    }

    let g = host.generative().lock().await;
    let Some(chat) = g.as_ref() else { return Ok(0) };
    let mut answers = std::pin::pin!(crate::ai::chat::generative_stream(prompts, |(cid, user)| async move {
        let result = chat
            .complete_json(
                crate::ai::prompts::NAME_CLUSTER_SYSTEM,
                &user,
                crate::ai::prompts::NAME_CLUSTER_SCHEMA,
            )
            .await;
        (cid, result)
    }));
    while let Some((cid, result)) = answers.next().await {
        let Ok(v) = result else { continue };
        let Some(name) = v.get("name").and_then(|n| n.as_str()).map(str::trim) else {
            continue;
        };
        if name.is_empty() {
            continue;
        }
        // v0.32 (D4): a refusal returns here, dropping the calls still in flight.
        if requester.write(&state.db, |conn| write_cluster_name(conn, &cid, name))? {
            named += 1;
        }
    }
    Ok(named)
}

/// Up to `NAME_SAMPLE_MEMBERS` member labels of a Collection, for its naming prompt.
fn collection_name_samples(conn: &Connection, cid: &str) -> Result<Vec<String>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT COALESCE(NULLIF(title,''), NULLIF(ai_title,''), substr(COALESCE(content,''),1,100)) \
             FROM objects WHERE primary_collection_id = ?1 AND deleted_at IS NULL LIMIT ?2",
        )
        .map_err(|e| e.to_string())?;
    let samples = stmt
        .query_map(params![cid, config::NAME_SAMPLE_MEMBERS as i64], |r| r.get::<_, String>(0))
        .map_err(|e| e.to_string())?
        .filter_map(|r| r.ok())
        .filter(|s| !s.trim().is_empty())
        .collect();
    Ok(samples)
}

/// Every Collection name but this one's.
fn other_collection_names(conn: &Connection, cid: &str) -> Result<Vec<String>, String> {
    let mut stmt = conn
        .prepare("SELECT name FROM collections WHERE id != ?1")
        .map_err(|e| e.to_string())?;
    let names = stmt
        .query_map([cid], |r| r.get::<_, String>(0))
        .map_err(|e| e.to_string())?
        .filter_map(|r| r.ok())
        .collect();
    Ok(names)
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
    // v0.31.30 (ADR-0053): the phone shows this Object's tags.
    if n > 0 {
        crate::commands::objects::touch_tag_links(conn, &[object_id])?;
    }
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
    /// Every tag currently on the Object, any provenance (2026-08-10).
    all_tags: Vec<String>,
    /// The `source = 'user'` subset — the rows nothing in this pass may delete.
    user_tags: Vec<String>,
    /// v0.31.23: the `source <> 'ai'` subset (yours, imported, Collection Tags) — what a
    /// re-tag keeps.
    kept_tags: Vec<String>,
    /// v0.31.18: how many `source = 'ai'` tags it carries, for the AI cap
    /// (`MAX_AI_TAGS_PER_OBJECT`). A phone draft's are replaced, so they count as none.
    /// So do a re-tag's.
    ai_tags: usize,
    /// v0.31.23: a re-tag job's Object (`TagScope::Objects`). Its `source = 'ai'` tags are
    /// replaced by this pass's picks, in the same step that writes them
    /// (`apply_tag_picks`), so a model that fails leaves the old ones in place.
    retag: bool,
    /// v0.31.26: `objects.embedded_hash` as the candidate query read it, written to
    /// `ai_tags_seen_hash` once the model has answered. Read with the text rather than
    /// at write time, so an edit embedded while the model ran makes the Object a
    /// candidate again instead of being marked as asked.
    embedded_hash: Option<String>,
}

impl TagCandidate {
    /// The tags this Object will still be carrying when the model's picks are applied.
    ///
    /// Not the same as `all_tags` for a mobile draft: that branch deletes every
    /// `source <> 'user'` row *before* applying, so its AI-written drafts are about to
    /// stop existing and must not be shown to the model as established vocabulary or
    /// counted against the Object's tag budget. A re-tag drops its `'ai'` rows the same
    /// way (v0.31.23).
    fn surviving_tags(&self) -> &[String] {
        if self.mobile_draft {
            &self.user_tags
        } else if self.retag {
            &self.kept_tags
        } else {
            &self.all_tags
        }
    }
}

/// v0.31.23: what one tag pass did. `considered` is how many candidates it read, so a
/// re-tag job can tell "the model ran" from "this Object is not taggable any more".
#[derive(Debug, Default, Clone, Copy)]
pub(crate) struct TagPass {
    pub considered: usize,
    pub tagged: usize,
}

/// One row of the tag vocabulary: id, name, and its normalised embedding if it has one.
type TagRow = (String, String, Option<Vec<f32>>);

/// v0.31.18: how many more tags this pass may add to one Object. Two ceilings, the
/// tighter wins: every provenance together stays under `MAX_TAGS_PER_OBJECT`, and the
/// AI's own under `MAX_AI_TAGS_PER_OBJECT` (Objects with 4–5 AI tags were 45% unrelated
/// against 16% with 2, measured 2026-09-29).
fn tag_budget(total_tags: usize, ai_tags: usize) -> usize {
    config::MAX_TAGS_PER_OBJECT
        .saturating_sub(total_tags)
        .min(config::MAX_AI_TAGS_PER_OBJECT.saturating_sub(ai_tags))
}

/// v0.31.18: which of the model's `existing` picks may be applied, as the vocabulary
/// spells them. A pick must name a tag in `scored` (matched with `normalize_tag`, so
/// "App Ideas" finds `app-ideas`) and fit this Object clearly better than tags in
/// general: its similarity minus the Object's mean similarity over the whole vocabulary
/// must reach `TAG_OBJECT_MARGIN`. The model's picks were checked by name only, so a
/// tag from the Collection hint or outside the shortlist landed however unrelated
/// (2026-09-29: 32% of AI tags unrelated; at 0.08 this keeps 74/89 related and drops
/// 43/57 unrelated). The raw `TAG_MIN_SIM` floor ranked worse (AUC 0.76 vs 0.85).
///
/// v0.31.26 (ADR-0052): `gates` says how each pick is judged, keyed by its
/// `normalize_tag` form; a pick not in it is judged the v0.31.18 way (`PickGate::Plain`).
/// A pick whose name is a word in the note is judged without that word
/// (`word_match_gates`), and the "new" names the vocabulary already has arrive here too
/// (`split_new_names`).
pub(crate) fn gate_existing_picks(
    scored: &[(&str, f32)],
    picks: &[String],
    gates: &HashMap<String, PickGate>,
) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for pick in picks {
        let want = normalize_tag(pick);
        let Some((name, margin)) = object_margin(scored, &want) else {
            continue;
        };
        let gate = gates.get(&want).copied().unwrap_or(PickGate::Plain);
        if clears_gate(margin, gate) && !out.iter().any(|o| o == name) {
            out.push(name.to_string());
        }
    }
    out
}

/// v0.31.18: the tag `want` (a `normalize_tag` form) as `scored` spells it, and how much
/// better than the Object's average tag it fits: its similarity minus the mean over every
/// tag in `scored`. `None` if `scored` doesn't have it (no embedding, or not a tag).
fn object_margin<'a>(scored: &[(&'a str, f32)], want: &str) -> Option<(&'a str, f32)> {
    if scored.is_empty() {
        return None;
    }
    let mean = scored.iter().map(|(_, s)| *s).sum::<f32>() / scored.len() as f32;
    scored.iter().find(|(n, _)| normalize_tag(n) == want).map(|(n, sim)| (*n, sim - mean))
}

/// v0.31.26 (ADR-0052): how one existing pick is judged.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum PickGate {
    /// Its name is not a word in the note: v0.31.18's margin on the Object's embedding.
    Plain,
    /// Its name is a word in a note long enough to mask: the margin measured on the
    /// note's text embedded with the tag's words taken out (`mask_words`).
    Masked(f32),
    /// Its name is a word in a short note (or one whose masked text could not be
    /// embedded): the ordinary margin plus `TAG_LITERAL_EXTRA_MARGIN`.
    Literal,
}

/// v0.31.26 (ADR-0052): whether a pick whose margin on the Object's own embedding is
/// `margin` may be applied, judged as `gate` says. A masked pick is judged on the masked
/// margin alone: the unmasked one is the number the tag's name inflated.
pub(crate) fn clears_gate(margin: f32, gate: PickGate) -> bool {
    match gate {
        PickGate::Plain => margin >= config::TAG_OBJECT_MARGIN,
        PickGate::Masked(masked) => masked >= config::TAG_OBJECT_MARGIN,
        PickGate::Literal => margin >= config::TAG_OBJECT_MARGIN + config::TAG_LITERAL_EXTRA_MARGIN,
    }
}

/// v0.31.26: the words of `text`, as byte ranges: runs of letters and digits, the
/// characters `normalize_tag` keeps, so a tag's words and a note's words split alike.
fn word_spans(text: &str) -> Vec<(usize, usize)> {
    let mut spans = Vec::new();
    let mut start: Option<usize> = None;
    for (i, c) in text.char_indices() {
        match (c.is_alphanumeric(), start) {
            (true, None) => start = Some(i),
            (false, Some(s)) => {
                spans.push((s, i));
                start = None;
            }
            _ => {}
        }
    }
    if let Some(s) = start {
        spans.push((s, text.len()));
    }
    spans
}

/// v0.31.26 (ADR-0052): the words of a tag's name that make it a word match: its
/// `normalize_tag` form split on `-`, words of 3 or more characters only, so `rust-by-hand`
/// needs "rust" and "hand" and a short word like "by" or "of" never decides anything. A
/// name with no such word (`f1`, `ai`) has nothing to match and is never a word match.
pub(crate) fn tag_match_words(name: &str) -> Vec<String> {
    normalize_tag(name)
        .split('-')
        .filter(|w| w.chars().count() >= 3)
        .map(str::to_string)
        .collect()
}

/// v0.31.26 (ADR-0052): `text` with every whole-word, any-case occurrence of `words` (lower
/// case, as `tag_match_words` gives them) taken out, and how many words are left. A word
/// inside a longer one is not touched: "keep" leaves "keeper" alone.
pub(crate) fn mask_words(text: &str, words: &[String]) -> (String, usize) {
    let mut out = String::with_capacity(text.len());
    let mut left = 0usize;
    let mut at = 0usize;
    for (s, e) in word_spans(text) {
        if words.iter().any(|w| *w == text[s..e].to_lowercase()) {
            out.push_str(&text[at..s]);
            at = e;
        } else {
            left += 1;
        }
    }
    out.push_str(&text[at..]);
    (out, left)
}

/// v0.31.26 (ADR-0052): whether a tag is a word match in the text the model read, and if
/// so how it will be judged.
#[derive(Clone, Debug, PartialEq)]
pub(crate) enum WordMatch {
    /// No word of the name is in the text (or the name has no word to match).
    No,
    /// 2026-10-05 (the user's "1S"): some words of the name are in the text, not all. The
    /// shared word lifts the score (`v0315chk-guacamole` on the butter-chicken note, through
    /// the test code), so the pick needs `TAG_LITERAL_EXTRA_MARGIN` more. Not masked: on the
    /// real Vault the shared words are project names (`tesseract`, `hackerhut`), real topics,
    /// and masking them dropped correct tags (`KNOWN_ISSUES.md` § "2026-10-05 real-Vault
    /// simulation").
    Partial,
    /// A word match, with the text to embed instead: at least `TAG_MASK_MIN_WORDS` words
    /// are left once the tag's words are out.
    Masked(String),
    /// A word match on a note too short to mask.
    Short,
}

/// v0.31.26 (ADR-0052): `name` is a word match when every word of it (`tag_match_words`)
/// appears as a whole word, any case, in `text`. The note's embedding contains those
/// words, so the tag scored high whatever the note was about (`v0315chk keep` on every
/// `v0315chk …` note, 2026-10-03 tag test). Since 2026-10-05 a name sharing only some of
/// its words with the text is `Partial`.
pub(crate) fn word_match(name: &str, text: &str) -> WordMatch {
    let words = tag_match_words(name);
    if words.is_empty() {
        return WordMatch::No;
    }
    let present: std::collections::HashSet<String> =
        word_spans(text).into_iter().map(|(s, e)| text[s..e].to_lowercase()).collect();
    let shared = words.iter().filter(|w| present.contains(*w)).count();
    if shared == 0 {
        return WordMatch::No;
    }
    if shared < words.len() {
        return WordMatch::Partial;
    }
    let (masked, left) = mask_words(text, &words);
    if left >= config::TAG_MASK_MIN_WORDS {
        WordMatch::Masked(masked)
    } else {
        WordMatch::Short
    }
}

/// v0.31.26 (ADR-0052): the word matches among `picks` (those `scored` has), keyed by
/// `normalize_tag` form, and the masked texts they need embedded, once each, in the order
/// `word_match_gates` expects their vectors.
pub(crate) fn word_match_checks(
    scored: &[(&str, f32)],
    picks: &[String],
    text: &str,
) -> (Vec<(String, WordMatch)>, Vec<String>) {
    let mut checks: Vec<(String, WordMatch)> = Vec::new();
    let mut texts: Vec<String> = Vec::new();
    for pick in picks {
        let want = normalize_tag(pick);
        if checks.iter().any(|(w, _)| *w == want) {
            continue;
        }
        let Some((name, _)) = object_margin(scored, &want) else { continue };
        let m = word_match(name, text);
        if let WordMatch::Masked(t) = &m {
            if !texts.contains(t) {
                texts.push(t.clone());
            }
        }
        if m != WordMatch::No {
            checks.push((want, m));
        }
    }
    (checks, texts)
}

/// v0.31.26 (ADR-0052): how each word-match pick is judged, given the vectors of the
/// masked `texts` (`None` when embedding them failed). A masked pick's margin is its
/// similarity to the masked vector minus that vector's mean over the whole vocabulary,
/// the same measure `gate_existing_picks` takes on the Object's own vector. A masked text
/// with no vector falls back to the short-note rule (`PickGate::Literal`): a failed
/// embedding never fails the pass.
pub(crate) fn word_match_gates(
    checks: &[(String, WordMatch)],
    texts: &[String],
    vectors: Option<&[Vec<f32>]>,
    vocab: &[TagRow],
) -> HashMap<String, PickGate> {
    let mut gates = HashMap::new();
    for (want, m) in checks {
        let gate = match m {
            WordMatch::No => continue,
            WordMatch::Short | WordMatch::Partial => PickGate::Literal,
            WordMatch::Masked(t) => texts
                .iter()
                .position(|x| x == t)
                .and_then(|i| vectors.and_then(|vs| vs.get(i)))
                .and_then(|v| {
                    let masked: Vec<(&str, f32)> = vocab
                        .iter()
                        .filter_map(|(_, n, tv)| tv.as_ref().map(|tv| (n.as_str(), dot(v, tv))))
                        .collect();
                    object_margin(&masked, want).map(|(_, margin)| PickGate::Masked(margin))
                })
                .unwrap_or(PickGate::Literal),
        };
        gates.insert(want.clone(), gate);
    }
    gates
}

/// v0.31.26 (ADR-0052): the model's `new` names, sorted in two. A name the vocabulary
/// already has (an embedded tag, so `scored` holds it) is an **existing pick**, judged by
/// the same gate: it used to be reused ungated, so the model could bring in any existing
/// tag by calling it new. The rest, `normalize_tag`-ed, once each, at most `MAX_NEW_TAGS`,
/// are really new. A name matching a tag minted earlier in this pass (no embedding yet)
/// stays new and is reused by `apply_tag_picks`, as before: the gate couldn't judge it.
pub(crate) fn split_new_names(scored: &[(&str, f32)], new_out: &[String]) -> (Vec<String>, Vec<String>) {
    let mut existing: Vec<String> = Vec::new();
    let mut new: Vec<String> = Vec::new();
    for raw in new_out {
        let name = normalize_tag(raw);
        if name.is_empty() {
            continue;
        }
        if object_margin(scored, &name).is_some() {
            existing.push(raw.clone());
        } else if !new.contains(&name) && new.len() < config::MAX_NEW_TAGS {
            new.push(name);
        }
    }
    (existing, new)
}

/// v0.31.26, amended 2026-10-05 (ADR-0052): the existing tag a proposed new name should
/// reuse, if any: the embedded tag in `vocab` whose name vector is nearest `name_vec`, when
/// that similarity is at least `TAG_NEW_REUSE_SIM`. Both vectors normalised, so the dot
/// product is the cosine. `tempo-run-fuel-management` beside `running-fuel-management`
/// (0.853) reuses it; `cooking-tomato-soup` beside `gardening-tomato-care` (0.764) stays
/// new. A tag minted earlier in this pass has no vector yet and is never the answer.
pub(crate) fn nearest_reusable_tag<'a>(name_vec: &[f32], vocab: &'a [TagRow]) -> Option<&'a str> {
    let mut best: Option<(&str, f32)> = None;
    for (_, name, v) in vocab {
        let Some(v) = v else { continue };
        let sim = dot(name_vec, v);
        if best.is_none_or(|(_, b)| sim > b) {
            best = Some((name.as_str(), sim));
        }
    }
    best.filter(|(_, sim)| *sim >= config::TAG_NEW_REUSE_SIM).map(|(name, _)| name)
}

/// v0.31.26, amended 2026-10-05 (ADR-0052): `new_names` (from `split_new_names`), sorted
/// again once embedded. A name close to an existing tag (`nearest_reusable_tag`) becomes
/// that tag, spelled as the vocabulary spells it, for the caller to add to the existing
/// picks **before** the word-match checks and the gate, so it is judged like any other
/// existing pick. The rest stay new. `vectors` are the names' vectors in the same order;
/// `None` (the embedder failed or answered short) keeps every name new, never failing the
/// pass. A name the vocabulary already has unembedded (minted earlier in this pass) stays
/// new too: `apply_tag_picks` reuses that very tag. Returns `(reused, still new)`.
pub(crate) fn reuse_near_names(
    new_names: &[String],
    vectors: Option<&[Vec<f32>]>,
    vocab: &[TagRow],
) -> (Vec<String>, Vec<String>) {
    let vectors = vectors.filter(|vs| vs.len() == new_names.len());
    let mut reused: Vec<String> = Vec::new();
    let mut new: Vec<String> = Vec::new();
    for (i, name) in new_names.iter().enumerate() {
        let minted_here = vocab.iter().any(|(_, n, _)| normalize_tag(n) == normalize_tag(name));
        let near = if minted_here { None } else { vectors.and_then(|vs| nearest_reusable_tag(&vs[i], vocab)) };
        match near {
            Some(tag) => {
                if !reused.iter().any(|r| r == tag) {
                    reused.push(tag.to_string());
                }
            }
            None => new.push(name.clone()),
        }
    }
    (reused, new)
}

/// v0.31.26 (ADR-0052): how this pass's `budget` places are shared between `gated_existing`
/// existing picks that passed the gate and `usable_new` new names. One place is kept for
/// the new tag, so weak existing tags can no longer fill every place before the exact new
/// one lands (nine recipes got no food tag, 2026-10-03); at most `MAX_NEW_TAGS` (1) new,
/// whatever the existing picks (amended 2026-10-05: briefly 2 when fewer than two existing
/// picks fit). Returns `(existing taken, new taken)`.
pub(crate) fn split_tag_budget(gated_existing: usize, usable_new: usize, budget: usize) -> (usize, usize) {
    let new_take = usable_new.min(config::MAX_NEW_TAGS).min(budget);
    (gated_existing.min(budget - new_take), new_take)
}

/// v0.21.4: which Collection an Object's own tags name, or `None` if none of them do.
///
/// **Several tags can name several Collections and an Object holds one
/// `primary_collection_id`**, so the tie is broken by which of those Collections the
/// Object's content actually sits closest to — the same centred-cosine comparison the
/// rest of the pass uses (v0.19.6), applied only among Collections the user already
/// endorsed by tagging. A Collection with no members yet has no centroid and therefore
/// no score; it can still win, but only when nothing scoreable is competing, and ties
/// resolve on the lowest id (uuidv7 ⇒ the older Collection) so a pass is reproducible.
fn tag_filing_target(
    o: &Obj,
    user_tags_by_object: &HashMap<String, Vec<String>>,
    collection_by_tag: &HashMap<String, String>,
    centroids: &HashMap<String, Vec<f32>>,
) -> Option<String> {
    let tags = user_tags_by_object.get(&o.id)?;
    let mut best: Option<(&String, Option<f32>)> = None;
    for tag in tags {
        let Some(cid) = collection_by_tag.get(tag) else { continue };
        let score = centroids.get(cid).map(|cen| dot(&o.vec, cen));
        let better = match &best {
            None => true,
            // A scored Collection always beats an unscored one; two scored compare on
            // similarity; anything tied falls back to the lower id.
            Some((held_id, held)) => match (score, held) {
                (Some(s), Some(h)) => s > *h || (s == *h && cid < *held_id),
                (Some(_), None) => true,
                (None, Some(_)) => false,
                (None, None) => cid < *held_id,
            },
        };
        if better {
            best = Some((cid, score));
        }
    }
    best.map(|(cid, _)| cid.clone())
}

/// Who is eligible for tag suggestion, as one string both the real query and its test
/// build on — the predicate is the part with the interesting behaviour, and leaving it
/// inline in an `async fn` that needs an `AppHandle` put it permanently out of reach of
/// the suite. Binds, in order: `TAG_SPARSE_THRESHOLD`, then `suggest_for_filed`, then
/// (v0.31.3) whether link previews are switched on.
///
/// The clauses, and what each is for:
/// - `pinned = 0` — an explicit Pin silences suggestions outright (ADR-0024).
/// - the `'ai'`-scoped sparse count — "has the AI already had a go at this?", **not**
///   "does this have enough tags?". See the long note at the call site. v0.31.26: Sync's
///   pass also skips an Object the model was already asked about in this version of its
///   text; that clause is in Sync's tail (`TAG_SKIP_SEEN`), so the binders here stay at
///   three values.
/// - `mobile_draft` bypasses that count entirely: its draft tags are about to be
///   replaced, so counting them would exclude the very Objects the pass exists for.
/// - the `suggest_tags` pair — global switch AND the Collection's own opt-out, with an
///   unknown Collection treated as permissive rather than silently untaggable forever.
/// - v0.31.1: a bookmark that is **nothing but its URL** (no name of yours, no page title
///   from the preview, no comment) is not a candidate. The model was shown a bare URL and
///   still returned five tags (an empty 404 bookmark, 2026-09-28 run); a URL names a
///   site, not what the page is about. A rename, a comment or a preview that finds a
///   title makes it a candidate again on the next Sync. Leaving it out here, not after
///   the query, also keeps it from taking one of the capped slots every Sync. v0.31.3:
///   the page's own description counts too.
/// - v0.31.3: a bookmark whose link preview is still **pending or running** is not a
///   candidate yet, while previews are switched on. Before, a Sync pressed a few seconds
///   after pasting a link tagged it from whatever the preview had or hadn't fetched yet,
///   so the same link got different tags depending on timing. With previews off the job
///   waits forever by design (`jobs::drain`'s gate), so the flag keeps that from making
///   every bookmark untaggable.
const TAG_CANDIDATE_FROM_WHERE: &str = "FROM objects o \
     JOIN object_embeddings_text e ON e.object_id = o.id \
     WHERE o.deleted_at IS NULL AND o.pinned = 0 \
     AND (o.ai_enriched_by = 'mobile_draft' \
          OR (SELECT COUNT(*) FROM object_tags ot \
              WHERE ot.object_id = o.id AND ot.source = 'ai') < ?) \
     AND (o.primary_collection_id IS NULL \
          OR (? = 1 AND COALESCE(( \
                SELECT c.suggest_tags FROM collections c \
                WHERE c.id = o.primary_collection_id), 1) = 1)) \
     AND NOT (o.type IN ('bookmark', 'website') \
          AND TRIM(COALESCE(o.title, '')) = '' \
          AND TRIM(COALESCE(o.ai_title, '')) = '' \
          AND NOT EXISTS (SELECT 1 FROM object_ext_bookmark b WHERE b.object_id = o.id \
                          AND (TRIM(COALESCE(b.comment, '')) <> '' \
                               OR TRIM(COALESCE(b.page_description, '')) <> ''))) \
     AND NOT (? = 1 AND o.type IN ('bookmark', 'website') \
          AND EXISTS (SELECT 1 FROM sync_jobs j WHERE j.object_id = o.id \
                      AND j.job_type = 'fetch_link_preview' AND j.status IN ('pending', 'running')))";

/// The text the tag model reads under the Object's name: the AI summary, else the first
/// 800 characters of `content` — plus a bookmark's page description (v0.31.3) and its
/// comment (v0.31.1). A bookmark has no summary (it gets no `title_summary` job), so
/// without them the model saw only the URL.
const TAG_CANDIDATE_BODY: &str = "COALESCE(o.ai_summary, substr(COALESCE(o.content,''),1,800)) \
     || COALESCE(char(10) || (SELECT b.page_description FROM object_ext_bookmark b \
                              WHERE b.object_id = o.id AND TRIM(b.page_description) <> ''), '') \
     || COALESCE(char(10) || (SELECT b.comment FROM object_ext_bookmark b \
                              WHERE b.object_id = o.id AND TRIM(b.comment) <> ''), '')";

/// v0.31.1: which candidates a Vault-wide pass takes when there are more than
/// `MAX_TAG_OBJECTS_PER_SYNC`. Phone drafts first (their tags are provisional until this
/// pass replaces them), then the newest edit first. There was no `ORDER BY`: every Sync
/// took the same first 40 rows in storage order — mostly Objects the model had already
/// declined to tag, which stay candidates — so new phone memos at the end of the table
/// were never reached and stayed `mobile_draft` with their draft tags (2026-09-29 run:
/// 107 candidates, the 8 drafts at positions 98–106). Binds the cap.
const TAG_CANDIDATE_ORDER_LIMIT: &str =
    " ORDER BY (o.ai_enriched_by = 'mobile_draft') DESC, o.modified_at DESC LIMIT ?";

/// v0.31.23: Sync's tag pass leaves an Object alone while a re-tag job for it is
/// waiting or running, so the two never tag the same Object at once; the job tags it.
/// In the SQL, not after the query, so a skipped Object doesn't take a capped slot.
const TAG_SKIP_QUEUED_RETAG: &str = " AND NOT EXISTS (SELECT 1 FROM sync_jobs rj \
     WHERE rj.object_id = o.id AND rj.job_type = 'suggest_tags' \
     AND rj.status IN ('pending', 'running'))";

/// v0.31.26 (ADR-0052): Sync asks the model about an Object once per version of its text.
/// `ai_tags_seen_hash` is the `embedded_hash` the pass last asked about (`apply_tag_picks`
/// writes it whenever the model answered); an edit re-embeds the Object, which changes
/// `embedded_hash`, so it is asked again. Before, an Object with fewer than 2 AI tags was
/// asked on every Sync: the same newest 40, about 5½ minutes, the older ones never
/// reached, and each re-ask could change a tag a Rebuild had just chosen (2026-10-04: a
/// Sync re-tagged 14 Objects a re-tag run had just finished).
///
/// It belongs to the sparse branch of `TAG_CANDIDATE_FROM_WHERE` (a phone draft always
/// qualifies), but sits here, in the Sync tail, so re-tag jobs (`TagScope::Objects`) and
/// `retag::retag_scope_ids` ignore it without a fourth bound value: with the draft
/// repeated, `(draft OR sparse) AND (draft OR unseen)` is `draft OR (sparse AND unseen)`.
/// In the SQL, not after the query, so an Object already asked doesn't take a capped slot.
const TAG_SKIP_SEEN: &str = " AND (o.ai_enriched_by = 'mobile_draft' \
     OR o.ai_tags_seen_hash IS NULL OR o.ai_tags_seen_hash IS NOT o.embedded_hash)";

/// v0.31.18: which Objects one tag pass may look at.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum TagScope<'a> {
    /// An ordinary Sync: at most `MAX_TAG_OBJECTS_PER_SYNC`, drafts first, then newest,
    /// minus any Object with a re-tag job waiting (v0.31.23) and any the model was already
    /// asked about in this version of its text (v0.31.26, `TAG_SKIP_SEEN`).
    Sync,
    /// v0.31.23: re-tag jobs (`sync::retag`). Exactly these Objects, if they are still
    /// candidates; their AI tags don't count against them (the sparse count is bound to
    /// `i64::MAX`), because the pass replaces those. Until v0.31.23 "Rebuild AI tags"
    /// and "Re-tag this Collection" were two more scopes, run in one go under
    /// `sync_running` after stripping every AI tag first.
    Objects(&'a [String]),
}

impl TagScope<'_> {
    /// What `TAG_CANDIDATE_FROM_WHERE`'s first value is bound to for this scope.
    fn sparse_threshold(self) -> i64 {
        match self {
            TagScope::Sync => config::TAG_SPARSE_THRESHOLD,
            TagScope::Objects(_) => i64::MAX,
        }
    }
}

/// v0.31.18: the SQL after `TAG_CANDIDATE_FROM_WHERE` for `scope`, and the one value it
/// binds, if any.
pub(crate) fn tag_candidate_tail(scope: TagScope<'_>) -> (String, Option<Box<dyn rusqlite::ToSql>>) {
    match scope {
        TagScope::Sync => (
            format!("{TAG_SKIP_SEEN}{TAG_SKIP_QUEUED_RETAG}{TAG_CANDIDATE_ORDER_LIMIT}"),
            Some(Box::new(config::MAX_TAG_OBJECTS_PER_SYNC as i64)),
        ),
        TagScope::Objects(ids) => (
            " AND o.id IN (SELECT value FROM json_each(?))".to_string(),
            Some(Box::new(serde_json::to_string(ids).unwrap_or_else(|_| "[]".to_string()))),
        ),
    }
}

/// Split a `group_concat(..., char(31))` column into names. Unit Separator rather than
/// a comma because a `source='user'` tag is whatever the user typed — `add_tag_core`
/// does not force it through `normalize_tag`, so a comma inside a tag name is possible
/// and would silently split one tag into two.
fn split_tag_list(joined: Option<&str>) -> Vec<String> {
    joined
        .unwrap_or("")
        .split('\u{1f}')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .collect()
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
///
/// v0.31.18: the top 5 count only tags a person chose (`source <> 'ai'`; a Collection
/// Tag is `'user'`, ADR-0031), and none are offered until the Collection has
/// `COLLECTION_HINT_MIN_MEMBERS` members. Counting AI tags fed one wrong tag back to
/// every new member of the box (ADR-0031's reasoning: Sync must not read its own labels
/// as evidence). The name is still given.
pub(crate) fn collection_tag_context(conn: &Connection, collection_id: &str) -> Option<(String, Vec<String>)> {
    let name: String = conn
        .query_row("SELECT name FROM collections WHERE id = ?1", [collection_id], |r| r.get(0))
        .ok()?;
    let members: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM objects WHERE primary_collection_id = ?1 AND deleted_at IS NULL",
            [collection_id],
            |r| r.get(0),
        )
        .ok()?;
    if members < config::COLLECTION_HINT_MIN_MEMBERS {
        return Some((name, Vec::new()));
    }
    let mut stmt = conn
        .prepare(
            "SELECT t.name FROM object_tags ot JOIN objects o ON o.id = ot.object_id \
             JOIN tags t ON t.id = ot.tag_id \
             WHERE o.primary_collection_id = ?1 AND o.deleted_at IS NULL AND ot.source <> 'ai' \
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

/// v0.14 D10: `suggest_tags_pass`'s successor. `TagScope::Sync` is the ordinary capped
/// pass (`generative_tail`); `TagScope::Objects` is one re-tag job (v0.31.23,
/// `retag::retag_one`), which replaces the Objects' AI tags and fails on a model error
/// instead of skipping it, so the job keeps the reason (ADR-0030).
async fn suggest_tags_pass_scoped<H: TailHost>(
    host: &H,
    scope: TagScope<'_>,
    requester: &Requester,
) -> Result<TagPass, String> {
    let state = host.app_state();
    let retag = matches!(scope, TagScope::Objects(_));

    // v0.19.4 (ADR-0024): the global half of the "stop suggesting tags for things I
    // filed myself" switch. Read here rather than at Sync entry so flipping it takes
    // effect on the very next pass. Defaults on — a missing/unreadable config must
    // not silently disable suggestions, so `unwrap_or(true)`.
    let suggest_for_filed = host.read_config().is_none_or(|c| c.suggest_tags_for_filed);
    // v0.31.3: read the same way the drain reads it (`jobs::drain`'s preview phase), so
    // "a preview is still coming" means exactly what the drain will do with it.
    let previews_on = host.read_config().is_some_and(|c| c.fetch_link_previews);

    // Load candidates (unpinned, sparse tags, text-embedded) + tag vocabulary + (D8)
    // each candidate's Collection context.
    let (candidates, mut tags, collection_ctx): (
        Vec<TagCandidate>,
        Vec<(String, String, Option<Vec<f32>>)>,
        HashMap<String, (String, Vec<String>)>,
    ) = {
        let guard = state.db.lock().unwrap();
        let conn = guard.as_ref().ok_or("vault not initialized")?;

        let mut sql = format!(
            "SELECT o.id, \
             COALESCE(NULLIF(o.title,''), NULLIF(o.ai_title,''), ''), \
             {TAG_CANDIDATE_BODY}, \
             vec_to_json(e.embedding), \
             o.ai_enriched_by, \
             o.primary_collection_id, \
             (SELECT group_concat(t.name, char(31)) FROM object_tags ot \
              JOIN tags t ON t.id = ot.tag_id WHERE ot.object_id = o.id), \
             (SELECT group_concat(t.name, char(31)) FROM object_tags ot \
              JOIN tags t ON t.id = ot.tag_id WHERE ot.object_id = o.id AND ot.source = 'user'), \
             (SELECT COUNT(*) FROM object_tags ot WHERE ot.object_id = o.id AND ot.source = 'ai'), \
             (SELECT group_concat(t.name, char(31)) FROM object_tags ot \
              JOIN tags t ON t.id = ot.tag_id WHERE ot.object_id = o.id AND ot.source <> 'ai'), \
             o.embedded_hash \
             {TAG_CANDIDATE_FROM_WHERE}"
        );
        // 2026-08-10: the sparse count is `source = 'ai'` only, not every row.
        //
        // It used to count all provenances, so **one tag you typed plus one the AI
        // wrote excluded the Object from tagging forever** — and the same held for a
        // note imported with two of its own Obsidian tags. That reads the threshold as
        // "does this have enough tags?", when what it is actually for is "has the AI
        // already had a go at this?". A hand-applied tag is evidence an Object matters,
        // not evidence it is finished, and it was silently buying the opposite.
        //
        // Counting `'ai'` alone also makes this agree with the strip "Rebuild AI tags"
        // did (`strip_ai_tags_core`; a re-tag job's replace since v0.31.23), which
        // has always scoped its deletes the same way — the two halves of one idea that
        // disagreed about which rows the AI owns. `'user'` and `'import'` rows are now
        // uncountable and untouchable, which is the whole rule in one sentence.
        //
        // Two consequences handled below, not here: the model is shown the tags an
        // Object already carries (it was blind to them, so it re-suggested tags that
        // then no-op'd through `insert_ai_tag`'s OR IGNORE), and the 5-tag cap is
        // budgeted against the Object's **total** rather than this pass's applications
        // — otherwise a user with four tags could be handed five more.
        //
        // v0.19.4 (ADR-0024): `o.pinned = 0` above is unchanged and still means an
        // explicit Pin silences suggestions outright. The clause just added is the
        // separate, softer control for *filed* Objects: an Object in no Collection is
        // never affected, and one in a Collection needs BOTH the global switch and
        // that Collection's own `suggest_tags` to be on. `COALESCE` covers a dangling
        // `primary_collection_id` — treat an unknown Collection as permissive rather
        // than silently dropping the Object from tagging forever.
        let mut bind: Vec<Box<dyn rusqlite::ToSql>> = vec![
            Box::new(scope.sparse_threshold()),
            Box::new(i64::from(suggest_for_filed)),
            Box::new(i64::from(previews_on)),
        ];
        let (tail, value) = tag_candidate_tail(scope);
        sql.push_str(&tail);
        bind.extend(value);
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
                let all_tags: Option<String> = r.get(6)?;
                let user_tags: Option<String> = r.get(7)?;
                let ai_tags: i64 = r.get(8)?;
                let kept_tags: Option<String> = r.get(9)?;
                let embedded_hash: Option<String> = r.get(10)?;
                Ok((
                    (id, format!("{title}\n{body}"), vec_json, ai_enriched_by, collection_id),
                    (all_tags, user_tags, ai_tags, kept_tags, embedded_hash),
                ))
            })
            .map_err(|e| e.to_string())?
            .filter_map(|r| r.ok())
            .filter_map(
                |(
                    (id, text, vj, ai_enriched_by, collection_id),
                    (all_tags, user_tags, ai_tags, kept_tags, embedded_hash),
                )| {
                    let mut v: Vec<f32> = serde_json::from_str(&vj).ok()?;
                    normalize(&mut v);
                    let mobile_draft = ai_enriched_by.as_deref() == Some("mobile_draft");
                    Some(TagCandidate {
                        id,
                        text,
                        vec: v,
                        mobile_draft,
                        collection_id,
                        all_tags: split_tag_list(all_tags.as_deref()),
                        user_tags: split_tag_list(user_tags.as_deref()),
                        kept_tags: split_tag_list(kept_tags.as_deref()),
                        ai_tags: if mobile_draft || retag { 0 } else { usize::try_from(ai_tags).unwrap_or(0) },
                        retag,
                        embedded_hash,
                    })
                },
            )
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
        return Ok(TagPass::default());
    }
    let considered = candidates.len();

    // Embed any tags missing embeddings (D7 grounding needs the whole vocabulary).
    embed_missing_tags(host, &mut tags, requester).await?;

    // v0.21.5: every candidate's prompt is built before any model call, from the
    // vocabulary as loaded above (plan D9: a tag minted during this pass was never
    // offered to a later candidate anyway; it has no embedding until the next pass).
    let mut asks: Vec<(usize, Vec<(String, f32)>, String)> = Vec::with_capacity(candidates.len());
    for (i, cand) in candidates.iter().enumerate() {
        // Top-K nearest existing tags by cosine (brute force, D5-of-v0.4 spirit).
        let mut scored: Vec<(String, f32)> = tags
            .iter()
            .filter_map(|(_, name, v)| v.as_ref().map(|v| (name.clone(), dot(&cand.vec, v))))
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
            .map(|(n, _)| n.as_str())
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
        // 2026-08-10: tell the model what is already on this Object. It could not see
        // this before, so it spent picks re-suggesting tags that `insert_ai_tag`'s
        // `INSERT OR IGNORE` then silently discarded — and, worse, it could not tag
        // *around* a human's choice, which is the whole point of letting an Object with
        // a user tag back into this pass.
        let already = cand.surviving_tags();
        let already_line = if already.is_empty() {
            String::new()
        } else {
            format!("Tags already on this note (do NOT repeat these): [{}]\n", already.join(", "))
        };
        let user = format!(
            "{prefix}{already_line}Existing tags nearest to this note: [{}]\n\nNote:\n{}",
            nearest.join(", "),
            cand.text.chars().take(2000).collect::<String>()
        );
        asks.push((i, scored, user));
    }

    // v0.21.5: the calls run `GENERATIVE_PARALLEL` at a time under one guard, and each
    // answer is gated and written as it lands (in completion order, plan D9). The
    // database lock is taken per answer and never held across an await (D6). A pass cut
    // short loses only the calls in flight; their Objects were never written.
    let mut tagged = 0usize;
    {
        let g = host.generative().lock().await;
        let Some(chat) = g.as_ref() else {
            // v0.31.23: a re-tag job must not read "the model went away" as done.
            if retag {
                return Err("the generative model is not loaded".to_string());
            }
            return Ok(TagPass { considered, tagged });
        };
        let mut answers = std::pin::pin!(crate::ai::chat::generative_stream(
            asks,
            |(i, scored, user)| async move {
                let result = chat
                    .complete_json(
                        crate::ai::prompts::SUGGEST_TAGS_SYSTEM,
                        &user,
                        crate::ai::prompts::SUGGEST_TAGS_SCHEMA,
                    )
                    .await;
                (i, scored, result)
            }
        ));
        while let Some((i, scored, result)) = answers.next().await {
            let cand = &candidates[i];
            let scored: Vec<(&str, f32)> = scored.iter().map(|(n, s)| (n.as_str(), *s)).collect();
            let v = match result {
                Ok(v) => v,
                // v0.31.23: a re-tag job fails with the reason (ADR-0030) and its Object keeps
                // the tags it had; Sync's pass skips the Object, as it always has.
                Err(e) if retag => return Err(format!("the generative model failed: {e}")),
                Err(_) => continue,
            };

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
            // v0.31.26 (2C): a "new" name the vocabulary already has is an existing pick.
            let (renamed, new_names) = split_new_names(&scored, &new_out);
            // Amended 2026-10-05: a new name close to an existing tag is that tag. The name is
            // embedded as tag names are (`embed_missing_tags`); if that fails it stays new.
            let name_vecs = embed_documents(host, &new_names).await;
            let (reused, new_names) = reuse_near_names(&new_names, name_vecs.as_deref(), &tags);
            let mut picks = existing_out;
            picks.extend(renamed);
            picks.extend(reused);
            // v0.31.26 (3A, 3B): a pick whose name is a word in the note is judged on the note
            // without that word. Only those picks' masked texts are embedded, in one batch,
            // with the embedder that sits beside the generative model (`make_room_for` leaves
            // it loaded). If that fails they fall back to the short-note rule.
            let (checks, masked_texts) = word_match_checks(&scored, &picks, &cand.text);
            let masked_vecs = embed_documents(host, &masked_texts).await;
            let gates = word_match_gates(&checks, &masked_texts, masked_vecs.as_deref(), &tags);
            // v0.31.18: only picks that fit this Object pass (`gate_existing_picks`).
            let gated = gate_existing_picks(&scored, &picks, &gates);

            // v0.32 (D4): a refusal returns here, dropping the calls still in flight.
            let applied = requester.write(&state.db, |conn| {
                Ok(apply_tag_picks(conn, cand, &gated, &new_names, &mut tags))
            })?;
            if applied > 0 {
                tagged += 1;
            }
        }
    }

    // Embed the tags created this pass so the next Sync grounds against them.
    embed_missing_tags(host, &mut tags, requester).await?;

    Ok(TagPass { considered, tagged })
}

/// Write one candidate's tags from the model's answer: `gated` are its `existing` picks
/// that passed `gate_existing_picks`, `new_out` its invented ones (v0.31.26: those the
/// vocabulary didn't already have, `split_new_names`). Returns how many tags were
/// applied. Pure over the connection, so the replace rules have tests. Called only once
/// the model has answered, which is what makes it the place that records the answer
/// (`ai_tags_seen_hash`, v0.31.26).
///
/// v0.12 D5: a phone draft's tags are **replaced**, not merged: its every
/// `source <> 'user'` row goes first. v0.31.23: a re-tag job's (`cand.retag`) `'ai'` rows
/// go the same way. Both deletes happen here, in the step that writes the new tags, so a
/// model that failed (or a drain cut short) never leaves an Object stripped and
/// untagged. Tags the deletes leave with no Object are swept *after* the picks are
/// written, so a tag the model picked again survives.
fn apply_tag_picks(
    conn: &Connection,
    cand: &TagCandidate,
    gated: &[String],
    new_out: &[String],
    tags: &mut Vec<TagRow>,
) -> usize {
    // v0.19.4 (ADR-0024): a draft's delete is scoped to `source <> 'user'`. It was safe
    // unscoped only while `add_tag_core` set `pinned = 1`, which kept user-tagged Objects
    // out of the pass; now that tagging doesn't pin, an unscoped wipe would destroy tags
    // typed by hand onto a mobile-drafted memo. A re-tag keeps imported tags and
    // Collection Tags too (`'import'`, and `'user'` per ADR-0031): only `'ai'` goes.
    let replaced = if cand.mobile_draft {
        Some("source <> 'user'")
    } else if cand.retag {
        Some("source = 'ai'")
    } else {
        None
    };
    // v0.15 Part C: capture which tags are being unlinked *before* the delete, so they
    // can be swept if that was their last membership — otherwise they linger as dead
    // vocabulary the tag prompt keeps surfacing.
    let mut unlinked: Vec<String> = Vec::new();
    if let Some(which) = replaced {
        unlinked = conn
            .prepare(&format!("SELECT tag_id FROM object_tags WHERE object_id = ?1 AND {which}"))
            .and_then(|mut stmt| {
                stmt.query_map(params![cand.id], |r| r.get::<_, String>(0))?
                    .collect::<rusqlite::Result<Vec<String>>>()
            })
            .unwrap_or_default();
        let removed = conn
            .execute(&format!("DELETE FROM object_tags WHERE object_id = ?1 AND {which}"), params![cand.id])
            .unwrap_or(0);
        // v0.31.30 (ADR-0053): a pass that only takes tags away must reach the phone too;
        // `insert_ai_tag` touches the Object for every tag it adds.
        if removed > 0 {
            let _ = crate::commands::objects::touch_tag_links(conn, &[&cand.id]);
        }
    }

    // 2026-08-10: the cap is on the Object's **total** tags, not on this pass's
    // applications. Now that user tags no longer exclude an Object, counting only
    // what this pass adds would let someone who tagged a note four times by hand be
    // handed five more — and `SUGGEST_TAGS_SYSTEM` says "at most 5 tags total",
    // which would have quietly become untrue. A budget of zero is a legitimate
    // outcome: the Object is full, and full is not the same as frozen — it becomes
    // a candidate again the moment a tag is removed.
    let budget = tag_budget(cand.surviving_tags().len(), cand.ai_tags);
    // v0.15 Part C tightened the invention bar from 2 to 1 (`SUGGEST_TAGS_SCHEMA`'s
    // `new.maxItems`, mirrored here by `MAX_NEW_TAGS` in case a model ignores the schema);
    // v0.31.26 briefly allowed 2, and its 2026-10-05 amendment restored 1.
    let new_names: Vec<String> = {
        let mut names: Vec<String> = Vec::new();
        for raw in new_out {
            let name = normalize_tag(raw);
            if !name.is_empty() && !names.contains(&name) && names.len() < config::MAX_NEW_TAGS {
                names.push(name);
            }
        }
        names
    };
    // v0.31.26: existing picks no longer fill every place first; one is kept for a new
    // tag (`split_tag_budget`). Both counts are of tags actually written, so a pick
    // `insert_ai_tag` suppresses (an opt-out, or already on the Object) doesn't use one.
    let (existing_take, new_take) = split_tag_budget(gated.len(), new_names.len(), budget);
    let mut applied_existing = 0usize;
    for name in gated {
        if applied_existing >= existing_take {
            break;
        }
        // Verified against the tags table, D7 second defense; v0.31.18 compares
        // `normalize_tag` forms, so a differently spelled twin can't be minted.
        if let Some((tid, _, _)) = tags.iter().find(|(_, n, _)| normalize_tag(n) == normalize_tag(name)) {
            // v0.14 D7: AI-sourced provenance.
            if insert_ai_tag(conn, &cand.id, tid).unwrap_or(false) {
                applied_existing += 1;
            }
        }
    }
    let mut applied_new = 0usize;
    for name in new_names {
        if applied_new >= new_take {
            break;
        }
        // Near-duplicate guard: the same tag however it's spelled ⇒ reuse it.
        // v0.31.18: `normalize_tag` on both sides (was case only), so "app ideas"
        // can't land beside an existing `app-ideas`. A new tag has no embedding yet,
        // so the margin gate can't judge it; it is gated next pass. v0.31.26: a name an
        // *embedded* tag already has never gets here (`split_new_names` gates it as an
        // existing pick); what's left is a tag minted earlier in this same pass.
        if let Some((tid, _, _)) = tags.iter().find(|(_, n, _)| normalize_tag(n) == name) {
            if insert_ai_tag(conn, &cand.id, tid).unwrap_or(false) {
                applied_new += 1;
            }
            continue;
        }
        let tid = Uuid::now_v7().to_string();
        if conn
            .execute("INSERT INTO tags (id, name) VALUES (?1, ?2)", params![tid, name])
            .is_ok()
        {
            if insert_ai_tag(conn, &cand.id, &tid).unwrap_or(false) {
                applied_new += 1;
            }
            tags.push((tid, name, None)); // embedded on the next pass
        }
    }
    let applied = applied_existing + applied_new;

    if !unlinked.is_empty() {
        let _ = sweep_orphaned_tags(conn, &unlinked);
        // A swept tag must not be offered to the next candidate, or embedded again.
        tags.retain(|(id, _, _)| {
            !unlinked.contains(id)
                || conn
                    .query_row("SELECT 1 FROM tags WHERE id = ?1", [id], |_| Ok(()))
                    .is_ok()
        });
    }
    // v0.12 D5: this pass has now given the object grounded tags (or, if the LLM
    // returned none, deliberately left it tag-less rather than reusing the ungrounded
    // draft) — either way the two-pass refinement is complete.
    if cand.mobile_draft {
        let _ = conn.execute(
            "UPDATE objects SET ai_enriched_by = 'desktop' WHERE id = ?1",
            params![cand.id],
        );
        // v0.31.30 (ADR-0053): the phone's memo bubble swaps its draft tags for these on
        // that flag (v0.30.6), so the flag must reach it even when no tag changed.
        let _ = crate::commands::objects::touch_tag_links(conn, &[&cand.id]);
    }
    // v0.31.26 (ADR-0052): the model has answered for this version of the Object's text,
    // whatever it picked, so Sync leaves it alone until an edit changes `embedded_hash`
    // (`TAG_SKIP_SEEN`). Only ever written here: a model error never reaches this
    // function, so a failed ask is asked again. The hash is the one the candidate query
    // read, not the current one. Desktop-only bookkeeping: no clock is bumped.
    let _ = conn.execute(
        "UPDATE objects SET ai_tags_seen_hash = ?1 WHERE id = ?2",
        params![cand.embedded_hash, cand.id],
    );
    applied
}

/// v0.14 D10 / v0.15 Part C: delete `tags`/`tag_embeddings` rows for any of the
/// given ids that no longer have any `object_tags` membership anywhere in the
/// vault. Shared by the two replacing paths in `apply_tag_picks` (a phone draft's tags,
/// and since v0.31.23 a re-tag job's AI tags) and `remove_collection_tag` — each deletes
/// `object_tags` rows and needs the same "did that just orphan a tag?" cleanup so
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

/// v0.31.26 (ADR-0052): embed `texts` the way an Object's text is embedded
/// (`TextEmbedder::embed`, the document prefix), normalised like every vector the tag pass
/// compares. Tag names are embedded the same way (`embed_missing_tags`), so this also
/// embeds a proposed new tag's name for `reuse_near_names`. `None` if the embedder is
/// missing or fails, or answers short; the caller then keeps the short-note rule, or the
/// name new, rather than failing the pass.
async fn embed_documents<H: TailHost>(host: &H, texts: &[String]) -> Option<Vec<Vec<f32>>> {
    if texts.is_empty() {
        return Some(Vec::new());
    }
    let mut vectors = host.embed(texts).await?.ok()?;
    if vectors.len() != texts.len() {
        return None;
    }
    for v in &mut vectors {
        normalize(v);
    }
    Some(vectors)
}

/// Ensure every tag has a text-space embedding (D7). Mutates `tags` in place. Best-effort:
/// the one error is a write `requester` refused (v0.32, D4).
async fn embed_missing_tags<H: TailHost>(
    host: &H,
    tags: &mut [(String, String, Option<Vec<f32>>)],
    requester: &Requester,
) -> Result<(), String> {
    let missing: Vec<(usize, String)> = tags
        .iter()
        .enumerate()
        .filter(|(_, (_, _, v))| v.is_none())
        .map(|(i, (_, n, _))| (i, n.clone()))
        .collect();
    if missing.is_empty() {
        return Ok(());
    }
    let state = host.app_state();
    let names: Vec<String> = missing.iter().map(|(_, n)| n.clone()).collect();
    let Some(Ok(vectors)) = host.embed(&names).await else { return Ok(()) };
    let written = requester.write(&state.db, |conn| {
        for ((idx, _), vec) in missing.iter().zip(vectors.iter()) {
            let tag_id = tags[*idx].0.clone();
            // v0.19.5: goes through `write_tag_embedding` — `INSERT OR REPLACE` is not
            // honoured by vec0 tables and silently fails on any row that already exists.
            let _ = crate::jobs::write_tag_embedding(conn, &tag_id, vec);
            let mut v = vec.clone();
            normalize(&mut v);
            tags[*idx].2 = Some(v);
        }
        Ok(())
    });
    match written {
        Err(e) if e == crate::server::NO_LONGER_PAIRED => Err(e),
        // No Vault open: nothing written, as before.
        _ => Ok(()),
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

    // --- v0.14 D8: collection_tag_context (strip_ai_tags_core went in v0.31.23) ---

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

    // --- 2026-08-10: the sparse gate counts AI tags only -------------------------

    /// Runs the real eligibility predicate — `TAG_CANDIDATE_FROM_WHERE` is shared with
    /// `suggest_tags_pass_scoped`, so this cannot drift from what Sync actually asks.
    /// `suggest_for_filed` is bound to 1 (the global switch on, its default), and link
    /// previews to on.
    fn tag_candidate_ids(conn: &Connection) -> Vec<String> {
        tag_candidate_ids_with(conn, true)
    }

    fn tag_candidate_ids_with(conn: &Connection, previews_on: bool) -> Vec<String> {
        let sql = format!("SELECT o.id {TAG_CANDIDATE_FROM_WHERE}");
        let mut stmt = conn.prepare(&sql).unwrap();
        let out = stmt
            .query_map(params![config::TAG_SPARSE_THRESHOLD, 1i64, i64::from(previews_on)], |r| {
                r.get::<_, String>(0)
            })
            .unwrap()
            .filter_map(|r| r.ok())
            .collect();
        out
    }

    /// An embedded Object carrying the given `(name, source)` tags. Embedded because the
    /// candidate query INNER JOINs `object_embeddings_text` — an un-embedded Object is
    /// invisible to it regardless of tags, which is a different exclusion entirely.
    fn tagged_object(v: &TestVault, title: &str, tags: &[(&str, &str)]) -> String {
        use crate::test_support::{embedding_vec, seed_embedding};
        let id = make_object(&v.conn, "note", title);
        seed_embedding(&v.conn, &id, &embedding_vec(&[(0, 1.0)]));
        for (name, source) in tags {
            add_tag_with_source(&v.conn, &id, name, source);
        }
        id
    }

    /// The bug this fixes: one tag you typed plus one the AI wrote used to total 2 and
    /// exclude the Object from tag suggestion **permanently**, because the count was
    /// unfiltered by provenance. A hand-applied tag is evidence an Object matters, not
    /// evidence it is finished.
    #[test]
    fn v0_21_3_a_user_tag_plus_an_ai_tag_no_longer_freezes_an_object() {
        let v = TestVault::new();
        let mixed = tagged_object(&v, "Mixed", &[("mine", "user"), ("theirs", "ai")]);

        assert!(
            tag_candidate_ids(&v.conn).contains(&mixed),
            "an Object with one user tag and one AI tag must still be a tag candidate"
        );
    }

    #[test]
    fn v0_21_3_two_ai_tags_still_exclude_an_object() {
        let v = TestVault::new();
        let done = tagged_object(&v, "Done", &[("one", "ai"), ("two", "ai")]);

        assert!(
            !tag_candidate_ids(&v.conn).contains(&done),
            "TAG_SPARSE_THRESHOLD must still stop the AI re-tagging its own work"
        );
    }

    /// Neither `'user'` nor `'import'` is the AI's work, so neither counts. An Obsidian
    /// note that arrived with its own tags was excluded on import before this.
    #[test]
    fn v0_21_3_user_and_import_tags_never_exclude_however_many() {
        let v = TestVault::new();
        let hand = tagged_object(
            &v,
            "Hand-tagged",
            &[("a", "user"), ("b", "user"), ("c", "user"), ("d", "import"), ("e", "import")],
        );

        let ids = tag_candidate_ids(&v.conn);
        assert!(ids.contains(&hand), "five non-AI tags must not exclude an Object");
    }

    /// The `mobile_draft` bypass predates this change and must survive it: those tags
    /// are `'ai'` provenance and are deleted before the pass applies anything, so
    /// counting them would exclude exactly the Objects the pass exists to refine.
    #[test]
    fn v0_21_3_mobile_draft_still_bypasses_the_count() {
        let v = TestVault::new();
        let memo = tagged_object(
            &v,
            "Memo",
            &[("w", "ai"), ("x", "ai"), ("y", "ai"), ("z", "ai")],
        );
        v.conn
            .execute("UPDATE objects SET ai_enriched_by = 'mobile_draft' WHERE id = ?1", [&memo])
            .unwrap();

        assert!(tag_candidate_ids(&v.conn).contains(&memo));
    }

    /// v0.31.1: with more candidates than the per-Sync cap, a phone draft created last
    /// is still in the batch. Without an `ORDER BY` the first rows in storage order filled
    /// the cap every time and new memos stayed `mobile_draft` forever.
    #[test]
    fn v0_31_1_a_new_phone_draft_is_not_starved_by_the_cap() {
        let v = TestVault::new();
        for i in 0..(config::MAX_TAG_OBJECTS_PER_SYNC + 5) {
            tagged_object(&v, &format!("Untaggable {i}"), &[]);
        }
        let memo = tagged_object(&v, "New memo", &[("draft", "ai")]);
        v.conn
            .execute("UPDATE objects SET ai_enriched_by = 'mobile_draft' WHERE id = ?1", [&memo])
            .unwrap();

        let sql = format!("SELECT o.id {TAG_CANDIDATE_FROM_WHERE}{TAG_CANDIDATE_ORDER_LIMIT}");
        let batch: Vec<String> = v
            .conn
            .prepare(&sql)
            .unwrap()
            .query_map(
                params![config::TAG_SPARSE_THRESHOLD, 1i64, 1i64, config::MAX_TAG_OBJECTS_PER_SYNC as i64],
                |r| r.get::<_, String>(0),
            )
            .unwrap()
            .filter_map(|r| r.ok())
            .collect();
        assert_eq!(batch.len(), config::MAX_TAG_OBJECTS_PER_SYNC);
        assert!(batch.contains(&memo), "the phone draft fell outside the capped batch");
    }

    /// An embedded bookmark with no user title, storing `url` as its content, whose
    /// link preview has already run (and found nothing). Creating a bookmark queues that
    /// preview, and since v0.31.3 a bookmark waits for it before it can be tagged.
    fn bookmark(v: &TestVault, url: &str) -> String {
        use crate::test_support::{embedding_vec, seed_embedding};
        let id = make_object(&v.conn, "bookmark", "");
        v.conn
            .execute("UPDATE objects SET title = NULL, content = ?1 WHERE id = ?2", params![url, id])
            .unwrap();
        seed_embedding(&v.conn, &id, &embedding_vec(&[(0, 1.0)]));
        v.conn
            .execute(
                "UPDATE sync_jobs SET status = 'done' WHERE object_id = ?1 AND job_type = 'fetch_link_preview'",
                [&id],
            )
            .unwrap();
        id
    }

    /// v0.31.1: a bookmark that is only its URL (the preview found no title, nobody named
    /// it or wrote a comment) gets no AI tags; the 2026-09-28 run saw an empty 404 page
    /// get five unrelated ones. Any one of the three names brings it back.
    #[test]
    fn v0_31_1_a_bookmark_that_is_only_a_url_is_not_a_tag_candidate() {
        let v = TestVault::new();
        let bare = bookmark(&v, "https://example.com/gone");
        let blank = bookmark(&v, "https://example.com/blank");
        v.conn.execute("UPDATE objects SET title = '  ', ai_title = '' WHERE id = ?1", [&blank]).unwrap();
        v.conn
            .execute("INSERT INTO object_ext_bookmark (object_id, comment) VALUES (?1, ' ')", [&blank])
            .unwrap();
        let previewed = bookmark(&v, "https://en.wikipedia.org/wiki/Tesseract");
        v.conn
            .execute("UPDATE objects SET ai_title = 'Tesseract - Wikipedia' WHERE id = ?1", [&previewed])
            .unwrap();
        let renamed = bookmark(&v, "https://example.com/a");
        v.conn.execute("UPDATE objects SET title = 'Reading list' WHERE id = ?1", [&renamed]).unwrap();
        let remarked = bookmark(&v, "https://example.com/b");
        v.conn
            .execute(
                "INSERT INTO object_ext_bookmark (object_id, comment) VALUES (?1, 'ideas for the pitch deck')",
                [&remarked],
            )
            .unwrap();
        let note = tagged_object(&v, "A note", &[]);

        let ids = tag_candidate_ids(&v.conn);
        assert!(!ids.contains(&bare), "a bare URL must not be sent to the tag model");
        assert!(!ids.contains(&blank), "whitespace is not a name");
        for (id, what) in [(&previewed, "page title"), (&renamed, "user title"), (&remarked, "comment"), (&note, "note")] {
            assert!(ids.contains(id), "a bookmark with a {what} must stay a candidate");
        }
    }

    /// v0.31.1: the tag model reads a bookmark's comment; before, it saw only the URL.
    #[test]
    fn v0_31_1_the_tag_model_reads_a_bookmarks_comment() {
        let v = TestVault::new();
        let id = bookmark(&v, "https://example.com/b");
        v.conn
            .execute("INSERT INTO object_ext_bookmark (object_id, comment) VALUES (?1, 'ideas for the pitch deck')", [&id])
            .unwrap();
        let plain = bookmark(&v, "https://example.com/c");
        v.conn.execute("UPDATE objects SET ai_title = 'Page' WHERE id = ?1", [&plain]).unwrap();

        let body = |oid: &str| -> String {
            v.conn
                .query_row(&format!("SELECT {TAG_CANDIDATE_BODY} FROM objects o WHERE o.id = ?1"), [oid], |r| r.get(0))
                .unwrap()
        };
        assert_eq!(body(&id), "https://example.com/b\nideas for the pitch deck");
        assert_eq!(body(&plain), "https://example.com/c", "no comment row adds nothing");
    }

    /// v0.31.3: a Sync pressed while a bookmark's preview is still queued or running
    /// leaves it for the next Sync, instead of tagging it from whatever the preview had
    /// fetched so far. Only while previews are switched on: with them off the job never
    /// runs, and the bookmark is judged on what it has.
    #[test]
    fn v0_31_3_a_bookmark_waits_for_its_preview() {
        let v = TestVault::new();
        let named = bookmark(&v, "https://example.com/named");
        v.conn.execute("UPDATE objects SET title = 'Reading list' WHERE id = ?1", [&named]).unwrap();
        // Creating the bookmark queued its preview; `bookmark()` marked it done.
        let jobs: i64 = v
            .conn
            .query_row(
                "SELECT COUNT(*) FROM sync_jobs WHERE object_id = ?1 AND job_type = 'fetch_link_preview'",
                [&named],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(jobs, 1, "a new bookmark queues its preview");
        let status = |s: &str| {
            v.conn
                .execute(
                    "UPDATE sync_jobs SET status = ?1 WHERE object_id = ?2 AND job_type = 'fetch_link_preview'",
                    params![s, named],
                )
                .unwrap();
        };

        for (s, waits) in [("pending", true), ("running", true), ("failed", false), ("done", false)] {
            status(s);
            assert_eq!(
                !tag_candidate_ids_with(&v.conn, true).contains(&named),
                waits,
                "preview job {s}, previews on"
            );
            assert!(tag_candidate_ids_with(&v.conn, false).contains(&named), "preview job {s}, previews off");
        }
    }

    /// v0.31.3: the page's own description is something to tag from, like a name or a
    /// comment; and the model reads it, before the comment.
    #[test]
    fn v0_31_3_a_page_description_counts_and_is_read() {
        let v = TestVault::new();
        let described = bookmark(&v, "https://example.com/talk");
        v.conn
            .execute(
                "INSERT INTO object_ext_bookmark (object_id, page_description, comment) \
                 VALUES (?1, 'A talk on spaced repetition.', NULL)",
                [&described],
            )
            .unwrap();
        let blank = bookmark(&v, "https://example.com/blank-desc");
        v.conn
            .execute(
                "INSERT INTO object_ext_bookmark (object_id, page_description) VALUES (?1, '   ')",
                [&blank],
            )
            .unwrap();

        let ids = tag_candidate_ids(&v.conn);
        assert!(ids.contains(&described), "a description alone makes a bookmark taggable");
        assert!(!ids.contains(&blank), "a blank description is not one");

        v.conn
            .execute("UPDATE object_ext_bookmark SET comment = 'for the study group' WHERE object_id = ?1", [&described])
            .unwrap();
        let body: String = v
            .conn
            .query_row(&format!("SELECT {TAG_CANDIDATE_BODY} FROM objects o WHERE o.id = ?1"), [&described], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(body, "https://example.com/talk\nA talk on spaced repetition.\nfor the study group");
    }

    #[test]
    fn v0_21_3_an_explicit_pin_still_silences_suggestions() {
        let v = TestVault::new();
        let pinned = tagged_object(&v, "Pinned", &[("mine", "user")]);
        v.conn.execute("UPDATE objects SET pinned = 1 WHERE id = ?1", [&pinned]).unwrap();

        assert!(!tag_candidate_ids(&v.conn).contains(&pinned), "ADR-0024: a Pin silences suggestions");
    }

    /// A mobile draft is about to lose every non-user tag, so those must not be shown to
    /// the model as established vocabulary nor counted against its tag budget.
    #[test]
    fn v0_21_3_surviving_tags_excludes_a_drafts_doomed_tags() {
        let draft = TagCandidate {
            id: "a".into(),
            text: String::new(),
            vec: vec![],
            mobile_draft: true,
            collection_id: None,
            all_tags: vec!["mine".into(), "draft-tag".into()],
            user_tags: vec!["mine".into()],
            kept_tags: vec!["mine".into()],
            ai_tags: 0,
            retag: false,
            embedded_hash: None,
        };
        assert_eq!(draft.surviving_tags(), ["mine".to_string()]);

        let ordinary = TagCandidate { mobile_draft: false, ..draft };
        assert_eq!(ordinary.surviving_tags(), ["mine".to_string(), "draft-tag".to_string()]);
    }

    /// The tag budget is against the Object's total, not this pass's applications —
    /// otherwise someone who tagged a note four times by hand could be handed five more.
    #[test]
    fn v0_21_3_tag_budget_counts_what_is_already_there() {
        let budget = |carried: usize| config::MAX_TAGS_PER_OBJECT.saturating_sub(carried);
        assert_eq!(budget(0), 5);
        assert_eq!(budget(4), 1);
        // Full, not frozen: deleting a tag makes room again on the next pass.
        assert_eq!(budget(5), 0);
        assert_eq!(budget(9), 0, "must not underflow when an Object somehow exceeds the cap");
    }

    /// v0.31.18: "Rebuild AI tags" reaches every candidate; an ordinary Sync, 40.
    #[test]
    fn v0_31_18_rebuild_ai_tags_reaches_the_whole_vault() {
        let v = TestVault::new();
        let total = config::MAX_TAG_OBJECTS_PER_SYNC + 5;
        for i in 0..total {
            tagged_object(&v, &format!("Note {i}"), &[]);
        }
        let ids = |scope: TagScope<'_>| -> usize {
            let (tail, value) = tag_candidate_tail(scope);
            let sql = format!("SELECT o.id {TAG_CANDIDATE_FROM_WHERE}{tail}");
            let mut bind: Vec<Box<dyn rusqlite::ToSql>> =
                vec![Box::new(config::TAG_SPARSE_THRESHOLD), Box::new(1i64), Box::new(1i64)];
            bind.extend(value);
            let refs: Vec<&dyn rusqlite::ToSql> = bind.iter().map(|b| b.as_ref()).collect();
            let mut stmt = v.conn.prepare(&sql).unwrap();
            let n = stmt.query_map(refs.as_slice(), |r| r.get::<_, String>(0)).unwrap().count();
            n
        };
        assert_eq!(ids(TagScope::Sync), config::MAX_TAG_OBJECTS_PER_SYNC, "a Sync stays capped");
        // v0.31.23: "Everything" picks the Objects for re-tag jobs instead of a scope.
        let everything = retag::retag_scope_ids(&v.conn, &retag::RetagScope::Everything, true, true, 0).unwrap();
        assert_eq!(everything.len(), total, "a rebuild re-tags the whole Vault");
    }

    /// v0.31.18: the AI's own tags are capped at `MAX_AI_TAGS_PER_OBJECT` (3), under the
    /// old every-provenance ceiling of 5, whichever is tighter.
    #[test]
    fn v0_31_18_the_ai_adds_at_most_three_tags() {
        assert_eq!(tag_budget(0, 0), 3, "a bare Object gets three, not five");
        assert_eq!(tag_budget(1, 1), 2);
        assert_eq!(tag_budget(3, 3), 0, "three AI tags is full");
        assert_eq!(tag_budget(4, 0), 1, "four hand tags leave room for one under the total of 5");
        assert_eq!(tag_budget(2, 0), 3, "two hand tags still leave the AI its three");
        assert_eq!(tag_budget(9, 9), 0, "no underflow");
    }

    /// v0.31.18: a pick must fit this Object clearly better than its average tag. The
    /// mean over the vocabulary below is 0.50, so the margin (0.10 since v0.31.26, was
    /// 0.08) needs 0.60.
    #[test]
    fn v0_31_18_a_picked_tag_must_fit_better_than_the_objects_average() {
        let scored: Vec<(&str, f32)> =
            vec![("formula-1", 0.70), ("app-ideas", 0.61), ("hub-tag", 0.55), ("piano", 0.30), ("cooking", 0.34)];
        let picks: Vec<String> = ["formula-1", "hub-tag", "app-ideas", "piano", "not-a-tag"]
            .iter()
            .map(|s| s.to_string())
            .collect();
        assert_eq!(
            gate_existing_picks(&scored, &picks, &HashMap::new()),
            vec!["formula-1".to_string(), "app-ideas".to_string()],
            "0.55 is above the raw floor but only 0.05 over the mean; an unknown name never lands",
        );
    }

    /// v0.31.18: a pick spelled differently still finds its tag, as the vocabulary spells
    /// it, and only once.
    #[test]
    fn v0_31_18_a_pick_matches_its_tag_however_it_is_spelled() {
        let scored: Vec<(&str, f32)> = vec![("app-ideas", 0.80), ("cooking", 0.30), ("piano", 0.30)];
        let none = HashMap::new();
        let spelled = |p: &str| gate_existing_picks(&scored, &[p.to_string()], &none);
        assert_eq!(spelled("App Ideas"), vec!["app-ideas".to_string()], "a space for the hyphen");
        assert_eq!(spelled("app_ideas"), vec!["app-ideas".to_string()], "an underscore for the hyphen");
        let picks: Vec<String> = vec!["App Ideas".into(), "app-ideas".into()];
        assert_eq!(gate_existing_picks(&scored, &picks, &none), vec!["app-ideas".to_string()], "applied once");
        assert!(gate_existing_picks(&[], &picks, &none).is_empty(), "no embedded vocabulary, nothing to judge by");
    }

    /// v0.31.18: a Collection's hint is the tags people chose, never the AI's own, and
    /// none until the box has a few members, so one wrong AI tag can't spread to every
    /// new member.
    #[test]
    fn v0_31_18_a_collection_hint_counts_only_tags_a_person_chose() {
        let v = TestVault::new();
        let coll = make_collection(&v.conn, "Recipes");
        let mut members = Vec::new();
        for i in 0..2 {
            let obj = make_object(&v.conn, "note", &format!("Recipe{i}"));
            v.conn.execute("UPDATE objects SET primary_collection_id = ?1 WHERE id = ?2", params![coll, obj]).unwrap();
            add_tag_with_source(&v.conn, &obj, "openai", "ai");
            add_tag_with_source(&v.conn, &obj, "baking", "user");
            members.push(obj);
        }
        let (name, hint) = collection_tag_context(&v.conn, &coll).unwrap();
        assert_eq!(name, "Recipes");
        assert!(hint.is_empty(), "two members are too few to offer any tags: {hint:?}");

        let third = make_object(&v.conn, "note", "Recipe2");
        v.conn.execute("UPDATE objects SET primary_collection_id = ?1 WHERE id = ?2", params![coll, third]).unwrap();
        add_tag_with_source(&v.conn, &third, "openai", "ai");
        add_tag_with_source(&v.conn, &third, "imported-tag", "import");
        let (_, hint) = collection_tag_context(&v.conn, &coll).unwrap();
        assert_eq!(hint, vec!["baking".to_string(), "imported-tag".to_string()], "the AI's openai is never offered");
    }

    // --- v0.21.4: a tag you wrote files the Object ------------------------------

    fn obj_with(id: &str, vec: Vec<f32>) -> Obj {
        Obj { id: id.into(), pinned: false, filed: false, coll: None, vec }
    }

    fn tag_map(pairs: &[(&str, &[&str])]) -> HashMap<String, Vec<String>> {
        let mut m: HashMap<String, Vec<String>> = HashMap::new();
        for (id, tags) in pairs {
            m.insert((*id).to_string(), tags.iter().map(|t| normalize_tag(t)).collect());
        }
        m
    }

    fn coll_map(pairs: &[(&str, &str)]) -> HashMap<String, String> {
        let mut m = HashMap::new();
        for (name, id) in pairs {
            m.insert(normalize_tag(name), (*id).to_string());
        }
        m
    }

    #[test]
    fn v0_21_4_a_tag_naming_a_collection_picks_it() {
        let o = obj_with("o1", vec![1.0, 0.0]);
        let target = tag_filing_target(
            &o,
            &tag_map(&[("o1", &["f1", "ferrari"])]),
            &coll_map(&[("F1", "c-f1")]),
            &HashMap::new(),
        );
        assert_eq!(target.as_deref(), Some("c-f1"));
    }

    /// The round-trip that makes this usable at all: ADR-0031 stamps `Project Ideas`
    /// as the tag `project-ideas`, so matching must normalise both sides or the app's
    /// own writes would not match the Collection that wrote them.
    #[test]
    fn v0_21_4_matching_is_normalized_both_ways() {
        let o = obj_with("o1", vec![1.0, 0.0]);
        let colls = coll_map(&[("Project Ideas", "c-pi")]);
        for spelling in ["project-ideas", "Project Ideas", "project ideas", "PROJECT-IDEAS"] {
            let target =
                tag_filing_target(&o, &tag_map(&[("o1", &[spelling])]), &colls, &HashMap::new());
            assert_eq!(target.as_deref(), Some("c-pi"), "`{spelling}` must match");
        }
        // Not a fuzzy match — losing the separator loses the meaning.
        let no = tag_filing_target(&o, &tag_map(&[("o1", &["projectideas"])]), &colls, &HashMap::new());
        assert_eq!(no, None);
    }

    #[test]
    fn v0_21_4_two_matching_tags_break_the_tie_on_similarity() {
        let o = obj_with("o1", vec![1.0, 0.0]);
        let mut centroids = HashMap::new();
        centroids.insert("c-f1".to_string(), vec![1.0, 0.0]); // sim 1.0
        centroids.insert("c-racing".to_string(), vec![0.0, 1.0]); // sim 0.0

        let target = tag_filing_target(
            &o,
            &tag_map(&[("o1", &["racing", "f1"])]),
            &coll_map(&[("F1", "c-f1"), ("Racing", "c-racing")]),
            &centroids,
        );
        assert_eq!(target.as_deref(), Some("c-f1"), "closest by meaning wins");
    }

    /// An empty Collection has no centroid and so no score. It must still be reachable
    /// by name — otherwise a Collection you just made could never receive anything —
    /// but it must not outrank a Collection the Object actually resembles.
    #[test]
    fn v0_21_4_an_unscored_collection_wins_only_unopposed() {
        let o = obj_with("o1", vec![1.0, 0.0]);
        let colls = coll_map(&[("Empty", "c-empty"), ("F1", "c-f1")]);

        let alone =
            tag_filing_target(&o, &tag_map(&[("o1", &["empty"])]), &colls, &HashMap::new());
        assert_eq!(alone.as_deref(), Some("c-empty"), "a new Collection must be reachable");

        let mut centroids = HashMap::new();
        centroids.insert("c-f1".to_string(), vec![1.0, 0.0]);
        let opposed =
            tag_filing_target(&o, &tag_map(&[("o1", &["empty", "f1"])]), &colls, &centroids);
        assert_eq!(opposed.as_deref(), Some("c-f1"), "a scored Collection beats an unscored one");
    }

    #[test]
    fn v0_21_4_no_matching_tag_declines() {
        let o = obj_with("o1", vec![1.0, 0.0]);
        assert_eq!(
            tag_filing_target(
                &o,
                &tag_map(&[("o1", &["ferrari", "strategy"])]),
                &coll_map(&[("F1", "c-f1")]),
                &HashMap::new(),
            ),
            None
        );
        // And an Object with no tags at all.
        assert_eq!(
            tag_filing_target(&o, &HashMap::new(), &coll_map(&[("F1", "c-f1")]), &HashMap::new()),
            None
        );
    }

    /// End-to-end through the real pass, and the assertion that matters: the tag wins
    /// even when similarity alone would have chosen the other Collection.
    #[test]
    fn v0_21_4_sync_files_by_tag_over_a_better_similarity_match() {
        use crate::test_support::{embedding_vec, seed_embedding};
        let v = TestVault::new();
        let inbox = crate::commands::canvas::ensure_inbox(&v.conn).unwrap();
        for (id, name) in [("c-f1", "F1"), ("c-mag", "Magnet")] {
            v.conn
                .execute(
                    "INSERT INTO collections (id, name, created_by, created_at) VALUES (?1, ?2, 'user', 0)",
                    params![id, name],
                )
                .unwrap();
        }

        // `Magnet` gets a member on the axis the test Object also sits on, so pure
        // similarity would file the Object there. `F1` gets one far off that axis.
        for (anchor_coll, axis) in [("c-mag", 0usize), ("c-f1", 1usize)] {
            let anchor = make_object(&v.conn, "note", "anchor");
            v.conn
                .execute(
                    "UPDATE objects SET canvas_id = ?1, primary_collection_id = ?2 WHERE id = ?3",
                    params![inbox, anchor_coll, anchor],
                )
                .unwrap();
            seed_embedding(&v.conn, &anchor, &embedding_vec(&[(axis, 1.0)]));
        }

        let subject = make_object(&v.conn, "note", "subject");
        v.conn.execute("UPDATE objects SET canvas_id = ?1 WHERE id = ?2", params![inbox, subject]).unwrap();
        seed_embedding(&v.conn, &subject, &embedding_vec(&[(0, 1.0)]));
        add_tag_with_source(&v.conn, &subject, "f1", "user");

        algorithmic_pass(&v.conn).unwrap();

        let coll: Option<String> = v
            .conn
            .query_row("SELECT primary_collection_id FROM objects WHERE id = ?1", [&subject], |r| r.get(0))
            .unwrap();
        assert_eq!(coll.as_deref(), Some("c-f1"), "the `f1` tag must outrank the closer centroid");

        // The rule is re-derived, never recorded: nothing may have marked this as a
        // hand-filing, or removing the tag could never undo it.
        let filed: i64 = v
            .conn
            .query_row("SELECT filed_by_user FROM objects WHERE id = ?1", [&subject], |r| r.get(0))
            .unwrap();
        assert_eq!(filed, 0, "tag-filing must not masquerade as a drag");

        // Remove the tag ⇒ the next pass returns it to ordinary assignment.
        v.conn.execute("DELETE FROM object_tags WHERE object_id = ?1", [&subject]).unwrap();
        algorithmic_pass(&v.conn).unwrap();
        let after: Option<String> = v
            .conn
            .query_row("SELECT primary_collection_id FROM objects WHERE id = ?1", [&subject], |r| r.get(0))
            .unwrap();
        assert_eq!(after.as_deref(), Some("c-mag"), "without the tag, similarity decides again");
    }

    /// The AI must not file by the back door — `suggest_tags_pass_scoped` writes
    /// `source='ai'` rows, and if those counted, the tagger would be choosing where
    /// Objects live (ADR-0024 keeps filing and suggestion apart on purpose).
    #[test]
    fn v0_21_4_an_ai_tag_does_not_file_anything() {
        use crate::test_support::{embedding_vec, seed_embedding};
        let v = TestVault::new();
        let inbox = crate::commands::canvas::ensure_inbox(&v.conn).unwrap();
        v.conn
            .execute(
                "INSERT INTO collections (id, name, created_by, created_at) VALUES ('c-f1', 'F1', 'user', 0)",
                [],
            )
            .unwrap();

        let subject = make_object(&v.conn, "note", "subject");
        v.conn.execute("UPDATE objects SET canvas_id = ?1 WHERE id = ?2", params![inbox, subject]).unwrap();
        seed_embedding(&v.conn, &subject, &embedding_vec(&[(0, 1.0)]));
        add_tag_with_source(&v.conn, &subject, "f1", "ai");

        algorithmic_pass(&v.conn).unwrap();

        let coll: Option<String> = v
            .conn
            .query_row("SELECT primary_collection_id FROM objects WHERE id = ?1", [&subject], |r| r.get(0))
            .unwrap();
        assert_eq!(coll, None, "an AI-suggested tag must never decide filing");
    }

    #[test]
    fn v0_21_3_split_tag_list_tolerates_absent_and_comma_bearing_names() {
        assert!(split_tag_list(None).is_empty());
        assert!(split_tag_list(Some("")).is_empty());
        assert_eq!(split_tag_list(Some("solo")), ["solo".to_string()]);
        // A `source='user'` tag is whatever was typed; a comma inside one must not
        // split it in two, which is why the separator is Unit Separator.
        assert_eq!(
            split_tag_list(Some("f1\u{1f}reading, writing")),
            ["f1".to_string(), "reading, writing".to_string()]
        );
    }

    // --- v0.31.26 (ADR-0052): asked once, room for the exact tag, a word isn't proof ---

    /// The candidate query exactly as one tag pass runs it for `scope` (filed Objects
    /// allowed, previews on).
    fn scope_ids(conn: &Connection, scope: TagScope<'_>) -> Vec<String> {
        let (tail, value) = tag_candidate_tail(scope);
        let sql = format!("SELECT o.id {TAG_CANDIDATE_FROM_WHERE}{tail}");
        let mut bind: Vec<Box<dyn rusqlite::ToSql>> =
            vec![Box::new(scope.sparse_threshold()), Box::new(1i64), Box::new(1i64)];
        bind.extend(value);
        let refs: Vec<&dyn rusqlite::ToSql> = bind.iter().map(|b| b.as_ref()).collect();
        let mut stmt = conn.prepare(&sql).unwrap();
        let out = stmt.query_map(refs.as_slice(), |r| r.get::<_, String>(0)).unwrap().map(|r| r.unwrap()).collect();
        out
    }

    fn set_hashes(conn: &Connection, id: &str, embedded: Option<&str>, seen: Option<&str>) {
        conn.execute(
            "UPDATE objects SET embedded_hash = ?1, ai_tags_seen_hash = ?2 WHERE id = ?3",
            params![embedded, seen, id],
        )
        .unwrap();
    }

    fn seen_hash(conn: &Connection, id: &str) -> Option<String> {
        conn.query_row("SELECT ai_tags_seen_hash FROM objects WHERE id = ?1", [id], |r| r.get(0)).unwrap()
    }

    /// A candidate for `apply_tag_picks` on an ordinary Sync, carrying the hash the
    /// candidate query read.
    fn sync_candidate(id: &str, embedded_hash: Option<&str>) -> TagCandidate {
        TagCandidate {
            id: id.to_string(),
            text: String::new(),
            vec: vec![],
            mobile_draft: false,
            collection_id: None,
            all_tags: vec![],
            user_tags: vec![],
            kept_tags: vec![],
            ai_tags: 0,
            retag: false,
            embedded_hash: embedded_hash.map(str::to_string),
        }
    }

    fn vocab_of(conn: &Connection) -> Vec<TagRow> {
        let mut stmt = conn.prepare("SELECT id, name FROM tags").unwrap();
        let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?, None))).unwrap().map(|r| r.unwrap()).collect();
        rows
    }

    fn ai_tag_names(conn: &Connection, id: &str) -> Vec<String> {
        let mut stmt = conn
            .prepare(
                "SELECT t.name FROM object_tags ot JOIN tags t ON t.id = ot.tag_id \
                 WHERE ot.object_id = ?1 AND ot.source = 'ai' ORDER BY t.name",
            )
            .unwrap();
        let out = stmt.query_map([id], |r| r.get::<_, String>(0)).unwrap().map(|r| r.unwrap()).collect();
        out
    }

    /// 1A: Sync asks about an Object once per version of its text. Asked (the seen hash
    /// equals `embedded_hash`) ⇒ skipped; an edit re-embeds it ⇒ asked again. Never asked
    /// (NULL, every Object after the upgrade) ⇒ a candidate. A phone draft always
    /// qualifies, and a re-tag (its job's pass, and the scope that queues the jobs) ignores
    /// the column.
    #[test]
    fn v0_31_26_sync_skips_an_object_already_asked_until_it_changes() {
        let v = TestVault::new();
        let asked = tagged_object(&v, "Asked", &[]);
        let fresh = tagged_object(&v, "Never asked", &[]);
        let draft = tagged_object(&v, "Phone draft", &[]);
        set_hashes(&v.conn, &asked, Some("h1"), Some("h1"));
        set_hashes(&v.conn, &fresh, Some("h1"), None);
        set_hashes(&v.conn, &draft, Some("h1"), Some("h1"));
        v.conn.execute("UPDATE objects SET ai_enriched_by = 'mobile_draft' WHERE id = ?1", [&draft]).unwrap();

        let sync = scope_ids(&v.conn, TagScope::Sync);
        assert!(!sync.contains(&asked), "asked about this version: Sync leaves it alone");
        assert!(sync.contains(&fresh), "never asked: a candidate");
        assert!(sync.contains(&draft), "a phone draft always qualifies");

        let just_asked = [asked.clone()];
        assert_eq!(scope_ids(&v.conn, TagScope::Objects(&just_asked)), vec![asked.clone()], "a re-tag job ignores it");
        let everything = retag::retag_scope_ids(&v.conn, &retag::RetagScope::Everything, true, true, 0).unwrap();
        assert!(everything.contains(&asked), "…and so does the scope that queues the jobs");

        set_hashes(&v.conn, &asked, Some("h2"), Some("h1"));
        assert!(scope_ids(&v.conn, TagScope::Sync).contains(&asked), "edited and re-embedded: asked again");
    }

    /// 1A: `apply_tag_picks` (reached only once the model has answered) records the hash
    /// the candidate query read, whatever the model picked, none included. A model error
    /// never reaches it: in the pass, both error arms leave before the call, and nothing
    /// else writes the column.
    #[test]
    fn v0_31_26_the_seen_hash_is_written_only_once_the_model_answered() {
        let v = TestVault::new();
        let a = tagged_object(&v, "A", &[]);
        set_hashes(&v.conn, &a, Some("h1"), None);
        let mut vocab = vocab_of(&v.conn);
        assert_eq!(apply_tag_picks(&v.conn, &sync_candidate(&a, Some("h1")), &[], &[], &mut vocab), 0);
        assert_eq!(seen_hash(&v.conn, &a).as_deref(), Some("h1"), "no picks is an answer too");
        assert!(!scope_ids(&v.conn, TagScope::Sync).contains(&a), "the next Sync leaves it alone");

        // Edited and re-embedded while the model was reading the old text: the hash the
        // query read is written, so the new text is still asked about.
        let b = tagged_object(&v, "B", &[]);
        set_hashes(&v.conn, &b, Some("h2"), None);
        apply_tag_picks(&v.conn, &sync_candidate(&b, Some("h1")), &[], &[], &mut vocab);
        assert_eq!(seen_hash(&v.conn, &b).as_deref(), Some("h1"));
        assert!(scope_ids(&v.conn, TagScope::Sync).contains(&b));

        let src = include_str!("mod.rs");
        let code = src.split("mod tests {").next().unwrap();
        let writes: Vec<usize> = code.match_indices("SET ai_tags_seen_hash").map(|(i, _)| i).collect();
        let apply = code.find("fn apply_tag_picks(").unwrap();
        let after_apply = apply + code[apply..].find("\n}").unwrap();
        assert_eq!(writes.len(), 1, "one place writes the column");
        assert!(writes[0] > apply && writes[0] < after_apply, "…and it is apply_tag_picks");
        let pass = code.find("async fn suggest_tags_pass_scoped<").unwrap();
        let pass = &code[pass..pass + code[pass..].find("\n}").unwrap()];
        let call = pass.find("apply_tag_picks(").unwrap();
        for arm in ["Err(e) if retag => return Err(", "Err(_) => continue"] {
            assert!(pass.find(arm).is_some_and(|i| i < call), "a model error ({arm}) leaves before the write");
        }
    }

    /// 2C, amended 2026-10-05: the three places are shared. One is kept for a new tag, and
    /// only one, whatever the existing picks (it was two when fewer than two existing picks
    /// passed, until the tag test minted 110 names); existing picks get the rest.
    #[test]
    fn v0_31_26_split_tag_budget_keeps_a_place_for_a_new_tag() {
        assert_eq!(split_tag_budget(3, 1, 3), (2, 1), "3 good existing + 1 new: 2 + 1");
        assert_eq!(split_tag_budget(1, 2, 3), (1, 1), "two new names offered: one lands");
        assert_eq!(split_tag_budget(0, 2, 3), (0, 1), "nothing existing fits: still one new");
        assert_eq!(split_tag_budget(2, 2, 3), (2, 1), "two existing fit: one new place");
        assert_eq!(split_tag_budget(3, 0, 3), (3, 0), "no new name: existing take every place");
        assert_eq!(split_tag_budget(2, 1, 2), (1, 1), "a budget of 2 still keeps one for the new tag");
        assert_eq!(split_tag_budget(1, 2, 1), (0, 1), "one place left: the new tag");
        assert_eq!(split_tag_budget(3, 1, 0), (0, 0), "full is full");
    }

    /// 2C: `apply_tag_picks` applies that split: an Object with room for three gets the
    /// model's new tag even when three existing picks passed, and (amended 2026-10-05) never
    /// more than one new tag, even from a model that ignores the schema and names three.
    #[test]
    fn v0_31_26_apply_tag_picks_keeps_a_place_for_the_new_tag() {
        let v = TestVault::new();
        let a = tagged_object(&v, "Recipe A", &[]);
        let b = tagged_object(&v, "Recipe B", &[]);
        tagged_object(&v, "Other", &[("cooking", "user"), ("notes", "user"), ("ideas", "user")]);
        let mut vocab = vocab_of(&v.conn);
        let three: Vec<String> = ["cooking", "notes", "ideas"].iter().map(|s| s.to_string()).collect();
        let applied = apply_tag_picks(&v.conn, &sync_candidate(&a, None), &three, &["sourdough".into()], &mut vocab);
        assert_eq!(applied, 3);
        assert_eq!(ai_tag_names(&v.conn, &a), vec!["cooking", "notes", "sourdough"]);

        let one = vec!["cooking".to_string()];
        let new = vec!["bread".to_string(), "Baking".to_string(), "third".to_string()];
        apply_tag_picks(&v.conn, &sync_candidate(&b, None), &one, &new, &mut vocab);
        assert_eq!(ai_tag_names(&v.conn, &b), vec!["bread", "cooking"], "1 existing + the first new name only");
    }

    /// 2C: a "new" name the vocabulary already has is an existing pick and goes through
    /// the gate; it used to be reused ungated. The really new ones are normalised, once
    /// each, one at most (amended 2026-10-05, was two).
    #[test]
    fn v0_31_26_a_new_name_the_vocabulary_has_is_gated() {
        // Mean 0.50: `app-ideas` is 0.02 over it, far under the margin.
        let scored: Vec<(&str, f32)> = vec![("formula-1", 0.80), ("app-ideas", 0.52), ("piano", 0.18)];
        let new_out: Vec<String> =
            ["App Ideas", "Sourdough", "sourdough", "  ", "Bread Baking", "third"].iter().map(|s| s.to_string()).collect();
        let (renamed, new) = split_new_names(&scored, &new_out);
        assert_eq!(renamed, vec!["App Ideas".to_string()], "a vocabulary tag offered as new");
        assert_eq!(new, vec!["sourdough".to_string()], "the first, normalised; `bread-baking` is a second");
        assert!(gate_existing_picks(&scored, &renamed, &HashMap::new()).is_empty(), "…is gated, and fails");
        let (fits, _) = split_new_names(&scored, &["Formula 1".to_string()]);
        assert_eq!(gate_existing_picks(&scored, &fits, &HashMap::new()), vec!["formula-1".to_string()]);
    }

    /// 3A: a word match needs every word of 3+ characters of the tag's name as a whole
    /// word in the text, in any case. Short words don't count; a name with none never
    /// matches; a word inside a longer one is not a match.
    #[test]
    fn v0_31_26_a_word_match_is_whole_words_in_any_case() {
        assert_eq!(tag_match_words("v0315chk keep"), vec!["v0315chk", "keep"]);
        assert_eq!(tag_match_words("Rust by Hand"), vec!["rust", "hand"], "`by` is too short to count");
        assert!(tag_match_words("f1").is_empty());

        assert_eq!(word_match("v0315chk keep", "V0315CHK: Keep this"), WordMatch::Short, "any case");
        assert_eq!(word_match("v0315chk-keep", "the v0315chk keeper"), WordMatch::Partial, "`keeper` is not `keep`");
        assert_eq!(word_match("v0315chk-keep", "keep going"), WordMatch::Partial, "one word is a partial match");
        assert_eq!(word_match("v0315chk-keep", "keeper of the bees"), WordMatch::No, "no whole word shared");
        assert_eq!(word_match("rust-by-hand", "Rust, written by hand"), WordMatch::Short, "`by` needn't appear");
        assert_eq!(word_match("f1", "f1 race notes"), WordMatch::No, "nothing long enough to match");
    }

    /// 3A: masking takes out every whole-word occurrence of the tag's words, in any case,
    /// keeps everything else, and counts what is left; at `TAG_MASK_MIN_WORDS` or more
    /// the pick is judged on that text.
    #[test]
    fn v0_31_26_masking_takes_out_the_tags_words_and_counts_the_rest() {
        let words = vec!["v0315chk".to_string(), "keep".to_string()];
        let (masked, left) = mask_words("v0315chk KEEP: keeper notes, keep", &words);
        assert_eq!(masked, " : keeper notes, ");
        assert_eq!(left, 2);

        let long = "v0315chk keep\nSourdough starter feeding times, hydration levels and the weekend bake";
        let WordMatch::Masked(text) = word_match("v0315chk keep", long) else {
            panic!("a note with 10 other words is masked");
        };
        assert_eq!(text, " \nSourdough starter feeding times, hydration levels and the weekend bake");
        assert_eq!(config::TAG_MASK_MIN_WORDS, 8);
        let seven = "v0315chk keep one two three four five six seven";
        assert_eq!(word_match("v0315chk keep", seven), WordMatch::Short, "seven words left is too few");
        let eight = "v0315chk keep one two three four five six seven eight";
        assert!(matches!(word_match("v0315chk keep", eight), WordMatch::Masked(_)), "eight is enough");
    }

    /// 3A: a word-match pick on a normal note is judged on the masked text's vector — its
    /// similarity there minus that vector's mean over the whole vocabulary — however high
    /// the name lifted it on the Object's own vector. Picks that aren't word matches keep
    /// the ordinary gate.
    #[test]
    fn v0_31_26_a_word_match_is_judged_on_the_note_without_its_words() {
        let unit = |i: usize| -> Vec<f32> {
            let mut v = vec![0.0f32; 3];
            v[i] = 1.0;
            v
        };
        let vocab: Vec<TagRow> = vec![
            ("t0".into(), "v0315chk keep".into(), Some(unit(0))),
            ("t1".into(), "baking".into(), Some(unit(1))),
            ("t2".into(), "piano".into(), Some(unit(2))),
        ];
        // On the Object's own vector the name lifts `v0315chk keep` far over the margin.
        // Mean 0.50: the name's 0.20 and `baking`'s 0.15 both clear the margin there.
        let scored: Vec<(&str, f32)> = vec![("v0315chk keep", 0.70), ("baking", 0.65), ("piano", 0.15)];
        let text = "v0315chk keep\nSourdough starter feeding times, hydration levels and the weekend bake";
        let picks: Vec<String> = vec!["v0315chk-keep".into(), "baking".into()];
        let (checks, texts) = word_match_checks(&scored, &picks, text);
        assert_eq!(checks.len(), 1, "only `v0315chk keep` is a word match: {checks:?}");
        assert_eq!(texts.len(), 1);

        // Without its words the note is about baking.
        let gates = word_match_gates(&checks, &texts, Some(&[unit(1)]), &vocab);
        let PickGate::Masked(m) = gates["v0315chk-keep"] else { panic!("{gates:?}") };
        assert!((m - (0.0 - 1.0 / 3.0)).abs() < 1e-6, "similarity 0 minus the mean 1/3: {m}");
        assert_eq!(gate_existing_picks(&scored, &picks, &gates), vec!["baking".to_string()]);

        // A note that is about the Collection keeps it.
        let gates = word_match_gates(&checks, &texts, Some(&[unit(0)]), &vocab);
        assert_eq!(
            gate_existing_picks(&scored, &picks, &gates),
            vec!["v0315chk keep".to_string(), "baking".to_string()]
        );
        assert!(clears_gate(0.0, PickGate::Masked(0.10)) && !clears_gate(0.9, PickGate::Masked(0.08)));
        assert!(clears_gate(0.10, PickGate::Plain) && !clears_gate(0.08, PickGate::Plain));
    }

    /// 3B: on a note too short to mask, a word-match pick needs the margin plus
    /// `TAG_LITERAL_EXTRA_MARGIN`; so does a masked one whose text could not be embedded,
    /// rather than the pass failing.
    #[test]
    fn v0_31_26_a_short_note_needs_the_extra_margin() {
        assert_eq!(config::TAG_LITERAL_EXTRA_MARGIN, 0.04);
        assert!(!clears_gate(0.12, PickGate::Literal), "0.12 clears 0.09 but not 0.13");
        assert!(clears_gate(0.15, PickGate::Literal));

        // Mean 0.40: `v0315chk keep` is 0.12 over it, which a plain pick would clear.
        let scored: Vec<(&str, f32)> = vec![("v0315chk keep", 0.52), ("baking", 0.40), ("piano", 0.28)];
        let picks = vec!["v0315chk keep".to_string()];
        let (checks, texts) = word_match_checks(&scored, &picks, "v0315chk keep: test note");
        assert_eq!(checks, vec![("v0315chk-keep".to_string(), WordMatch::Short)]);
        assert!(texts.is_empty(), "nothing to embed for a short note");
        let gates = word_match_gates(&checks, &texts, Some(&[]), &[]);
        assert_eq!(gates["v0315chk-keep"], PickGate::Literal);
        assert!(gate_existing_picks(&scored, &picks, &gates).is_empty(), "0.12 is under 0.13");
        assert_eq!(gate_existing_picks(&scored, &picks, &HashMap::new()).len(), 1, "as a plain pick it passed");

        // The embedder failed for a long note: the same rule, and no error.
        let long = "v0315chk keep\nSourdough starter feeding times, hydration levels and the weekend bake";
        let (checks, texts) = word_match_checks(&scored, &picks, long);
        assert_eq!(texts.len(), 1);
        let gates = word_match_gates(&checks, &texts, None, &[]);
        assert_eq!(gates["v0315chk-keep"], PickGate::Literal);
    }

    /// 2026-10-05 (the user's "1S"): a tag sharing some but not all of its words with the
    /// note needs the extra margin. `v0315chk-guacamole` landed on the butter-chicken note
    /// through the test code alone; a tag that shares nothing keeps the ordinary gate, and
    /// a partial match is not masked (nothing to embed).
    #[test]
    fn v0_31_26_a_partial_word_match_needs_the_extra_margin() {
        let text = "v0315chk Butter chicken\nChicken simmered in a spiced tomato and butter sauce, served with naan";
        assert_eq!(word_match("v0315chk-guacamole", text), WordMatch::Partial);
        // Mean 0.40: both picks are 0.11 over it, which the plain gate (0.09) passes.
        let scored: Vec<(&str, f32)> =
            vec![("v0315chk-guacamole", 0.51), ("indian-cooking", 0.51), ("piano", 0.18)];
        let picks: Vec<String> = vec!["v0315chk-guacamole".into(), "indian-cooking".into()];
        let (checks, texts) = word_match_checks(&scored, &picks, text);
        assert_eq!(checks, vec![("v0315chk-guacamole".to_string(), WordMatch::Partial)]);
        assert!(texts.is_empty(), "a partial match is not masked");
        let gates = word_match_gates(&checks, &texts, Some(&[]), &[]);
        assert_eq!(gates["v0315chk-guacamole"], PickGate::Literal);
        assert_eq!(
            gate_existing_picks(&scored, &picks, &gates),
            vec!["indian-cooking".to_string()],
            "0.11 is under 0.13 for the partial match; the other pick shares no word"
        );
    }

    // --- v0.31.26, amended 2026-10-05: a new name close to an existing tag reuses it ---

    /// A unit vector at cosine `c` from the first axis, in the plane of the first two.
    fn at_cos(c: f32) -> Vec<f32> {
        vec![c, (1.0 - c * c).sqrt(), 0.0]
    }

    /// The vocabulary of the amendment's tests: `running-fuel-management` on the first axis,
    /// `gardening-tomato-care` on the third, and a tag minted earlier in the pass, which has
    /// no vector yet.
    fn reuse_vocab() -> Vec<TagRow> {
        vec![
            ("t0".into(), "running-fuel-management".into(), Some(vec![1.0, 0.0, 0.0])),
            ("t1".into(), "gardening-tomato-care".into(), Some(vec![0.0, 0.0, 1.0])),
            ("t2".into(), "minted-this-pass".into(), None),
        ]
    }

    /// The nearest embedded tag is reused at `TAG_NEW_REUSE_SIM` or more, measured on the
    /// 2026-10-04 run: `tempo-run-fuel-management` sat 0.853 from `running-fuel-management`
    /// and should have reused it; `long-run-fuel-management` sat 0.844 from it. With two
    /// tags close enough, the nearer wins; a tag with no vector is never the answer.
    #[test]
    fn v0_31_26_a_new_name_close_to_an_existing_tag_reuses_it() {
        assert_eq!(config::TAG_NEW_REUSE_SIM, 0.85);
        let vocab = reuse_vocab();
        assert_eq!(nearest_reusable_tag(&at_cos(0.853), &vocab), Some("running-fuel-management"));
        assert_eq!(nearest_reusable_tag(&at_cos(0.85), &vocab), Some("running-fuel-management"), "at the line");
        assert_eq!(nearest_reusable_tag(&at_cos(0.844), &vocab), None, "under it: a new tag");
        assert_eq!(nearest_reusable_tag(&[0.0, 1.0, 0.0], &vocab), None, "nothing near");
        assert_eq!(nearest_reusable_tag(&at_cos(1.0), &[]), None, "no vocabulary");

        let mut two = reuse_vocab();
        let s = 0.5f32.sqrt();
        two.push(("t3".into(), "hill-run-fuel-management".into(), Some(vec![0.95, 0.0, (1.0 - 0.95f32 * 0.95).sqrt()])));
        let v = vec![0.9, 0.0, (1.0 - 0.81f32).sqrt()];
        assert_eq!(nearest_reusable_tag(&v, &two), Some("hill-run-fuel-management"), "0.99 beats 0.90");
        // Identical to the tag minted this pass, which has no vector: not reused by vector.
        let only_unembedded: Vec<TagRow> = vec![("t2".into(), "minted-this-pass".into(), None)];
        assert_eq!(nearest_reusable_tag(&[s, s, 0.0], &only_unembedded), None);
    }

    /// `reuse_near_names` sorts the new names once embedded: a near name becomes the
    /// vocabulary's tag (its spelling, once), the rest stay new. A failed or short embedding
    /// keeps every name new rather than failing the pass, and a name the vocabulary has
    /// unembedded (minted earlier in this pass) stays new for `apply_tag_picks` to reuse.
    #[test]
    fn v0_31_26_reuse_near_names_keeps_a_name_new_unless_it_is_close() {
        let vocab = reuse_vocab();
        let tempo = vec!["tempo-run-fuel-management".to_string()];
        assert_eq!(
            reuse_near_names(&tempo, Some(&[at_cos(0.853)]), &vocab),
            (vec!["running-fuel-management".to_string()], vec![])
        );
        assert_eq!(reuse_near_names(&tempo, Some(&[at_cos(0.80)]), &vocab), (vec![], tempo.clone()));
        assert_eq!(reuse_near_names(&tempo, None, &vocab), (vec![], tempo.clone()), "the embedder failed");
        assert_eq!(reuse_near_names(&tempo, Some(&[]), &vocab), (vec![], tempo.clone()), "it answered short");

        let here = vec!["minted-this-pass".to_string()];
        assert_eq!(reuse_near_names(&here, Some(&[at_cos(0.99)]), &vocab), (vec![], here.clone()));

        let both = vec!["tempo-run-fuel-management".to_string(), "hill-run-fuel-management".to_string()];
        assert_eq!(
            reuse_near_names(&both, Some(&[at_cos(0.853), at_cos(0.856)]), &vocab),
            (vec!["running-fuel-management".to_string()], vec![]),
            "two names that reuse one tag pick it once"
        );
        assert_eq!(reuse_near_names(&[], Some(&[]), &vocab), (vec![], vec![]));
    }

    /// A reused name is an existing pick from then on: it joins the picks before the
    /// word-match checks and passes or fails the same gate. On a note it fits it lands as
    /// the vocabulary's tag; on one it doesn't, nothing lands, not even the new name. The
    /// pass must add it to the picks before `word_match_checks` runs.
    #[test]
    fn v0_31_26_a_reused_name_is_gated_like_an_existing_pick() {
        let vocab = reuse_vocab();
        let new_out = vec!["Tempo Run Fuel Management".to_string()];
        let text = "Running fuel management for long runs: gels every forty minutes, water at each \
                    station, salt tabs on hot days";
        let judge = |scored: &[(&str, f32)]| {
            let (renamed, new_names) = split_new_names(scored, &new_out);
            assert_eq!(new_names, vec!["tempo-run-fuel-management".to_string()]);
            let (reused, still_new) = reuse_near_names(&new_names, Some(&[at_cos(0.853)]), &vocab);
            assert!(still_new.is_empty(), "nothing is minted: {still_new:?}");
            let mut picks: Vec<String> = Vec::new();
            picks.extend(renamed);
            picks.extend(reused);
            let (checks, texts) = word_match_checks(scored, &picks, text);
            assert_eq!(checks.len(), 1, "the reused tag is word-checked like any pick: {checks:?}");
            assert_eq!(checks[0].0, "running-fuel-management");
            let gates = word_match_gates(&checks, &texts, None, &vocab);
            gate_existing_picks(scored, &picks, &gates)
        };
        // Mean 0.40: 0.30 over it, past even the short-note line.
        let fits: Vec<(&str, f32)> = vec![("running-fuel-management", 0.70), ("gardening-tomato-care", 0.30), ("x", 0.20)];
        assert_eq!(judge(&fits), vec!["running-fuel-management".to_string()]);
        // Mean 0.45: no better than the Object's average tag.
        let unfit: Vec<(&str, f32)> = vec![("running-fuel-management", 0.45), ("gardening-tomato-care", 0.50), ("x", 0.40)];
        assert!(judge(&unfit).is_empty(), "gated, and fails");

        let src = include_str!("mod.rs");
        let code = src.split("mod tests {").next().unwrap();
        let pass = code.find("async fn suggest_tags_pass_scoped<").unwrap();
        let pass = &code[pass..pass + code[pass..].find("\n}").unwrap()];
        let reuse = pass.find("reuse_near_names(").expect("the pass reuses near names");
        let joined = pass.find("picks.extend(reused)").expect("…adds them to the picks");
        let checked = pass.find("word_match_checks(").unwrap();
        assert!(reuse < checked && joined < checked, "…before the word-match checks");
    }

    /// v0.31.30 (ADR-0053): Sync's tag pass and the re-tag jobs (both `apply_tag_picks`)
    /// move the Object's pull watermark whenever its tags change: a tag added, a re-tag
    /// that only takes tags away, and a phone draft whose flag flips to `'desktop'` (the
    /// memo bubble swaps tags on it). A pass that changes nothing moves nothing.
    #[test]
    fn v0_31_30_the_tag_pass_moves_synced_at_when_tags_change() {
        let v = TestVault::new();
        let added = tagged_object(&v, "Added", &[]);
        let stripped = tagged_object(&v, "Stripped", &[("stale", "ai"), ("mine", "user")]);
        let draft = tagged_object(&v, "Draft", &[]);
        let unchanged = tagged_object(&v, "Unchanged", &[("mine", "user")]);
        v.conn.execute("UPDATE objects SET ai_enriched_by = 'mobile_draft' WHERE id = ?1", [&draft]).unwrap();
        v.conn.execute("UPDATE objects SET modified_at = 1000, synced_at = 0", []).unwrap();
        let moved = |id: &str| crate::commands::objects::watermark_of(&v.conn, id).unwrap() > 1000;
        let mut vocab = vocab_of(&v.conn);

        let mine = vec!["mine".to_string()];
        assert_eq!(apply_tag_picks(&v.conn, &sync_candidate(&added, None), &mine, &[], &mut vocab), 1);
        let retag = TagCandidate { retag: true, ..sync_candidate(&stripped, None) };
        assert_eq!(apply_tag_picks(&v.conn, &retag, &[], &[], &mut vocab), 0);
        assert_eq!(ai_tag_names(&v.conn, &stripped), Vec::<String>::new());
        let phone = TagCandidate { mobile_draft: true, ..sync_candidate(&draft, None) };
        apply_tag_picks(&v.conn, &phone, &[], &[], &mut vocab);
        apply_tag_picks(&v.conn, &sync_candidate(&unchanged, None), &[], &[], &mut vocab);

        assert!(moved(&added), "a tag added");
        assert!(moved(&stripped), "a re-tag that only removed one");
        assert!(moved(&draft), "a phone draft finished by the desktop");
        assert!(!moved(&unchanged), "no change, no re-pull");
    }

    /// v0.32 (D4): a Sync run a phone asked for writes nothing on its behalf once the phone
    /// is revoked. The drain and the tail need the models, so `ParkedHost` stands in for
    /// them and parks the run there; every other phase, and every check, is the real one.
    mod phone_runs {
        use super::super::*;
        use crate::server::{CallerDevice, NO_LONGER_PAIRED};
        use crate::test_support::{embedding_vec, make_object, seed_embedding, TestVault};
        use std::sync::atomic::Ordering::SeqCst;
        use std::sync::Arc;
        use std::time::Duration;
        use tokio::sync::Notify;

        const SECS_5: Duration = Duration::from_secs(5);

        #[derive(Clone, Copy, PartialEq)]
        enum Park {
            /// Where the run waits on background work: Sol's finding.
            InDrain,
            /// After the pass, before the tail's writes.
            InTail,
        }

        struct ParkedHost {
            state: AppState,
            park: Park,
            /// Whether the tail stand-in names the new clusters (the tail's own write) or
            /// writes nothing, so the run reaches the Insights scan.
            names: bool,
            parked: Notify,
            release: Notify,
        }

        impl ParkedHost {
            async fn stop_here(&self, at: Park) {
                if self.park == at {
                    self.parked.notify_one();
                    self.release.notified().await;
                }
            }
        }

        impl SyncHost for ParkedHost {
            fn app_state(&self) -> &AppState {
                &self.state
            }

            async fn drain(&self) -> usize {
                self.stop_here(Park::InDrain).await;
                0
            }

            /// As `name_new_clusters` does once the model has answered: the real write,
            /// through the run's requester.
            async fn generative_tail(&self, ids: &[String], requester: &Requester) -> Result<(usize, usize, bool), String> {
                self.stop_here(Park::InTail).await;
                let mut named = 0;
                for id in ids.iter().filter(|_| self.names) {
                    if requester.write(&self.state.db, |conn| write_cluster_name(conn, id, "Errands"))? {
                        named += 1;
                    }
                }
                Ok((named, 0, false))
            }
        }

        /// Six Inbox notes in two tight groups of three, so a pass makes two clusters and
        /// files all six (the desktop run in the second test proves it), and a paired phone.
        struct PhoneRun {
            host: Arc<ParkedHost>,
            caller: CallerDevice,
            // Last, so it drops after the host's connection closes (Windows keeps an open
            // file from being deleted).
            vault: TestVault,
        }

        impl PhoneRun {
            fn new(park: Park, names: bool) -> Self {
                let vault = TestVault::new();
                let inbox = ensure_inbox(&vault.conn).unwrap();
                for axis in [0usize, 2] {
                    for k in 0..3 {
                        let id = make_object(&vault.conn, "note", &format!("note {axis}.{k}"));
                        vault
                            .conn
                            .execute("UPDATE objects SET canvas_id = ?1 WHERE id = ?2", params![inbox, id])
                            .unwrap();
                        seed_embedding(&vault.conn, &id, &embedding_vec(&[(axis, 1.0), (axis + 1, 0.05 * k as f32)]));
                    }
                }
                let key = iroh::SecretKey::generate().public();
                let (device, _) =
                    crate::pairing::register_device_core(&vault.conn, "Phone", "android", &key.to_string(), 1)
                        .unwrap();
                let state = AppState::new();
                *state.db.lock().unwrap() = Some(crate::db::open(&vault.vault_path().join("test.db")).unwrap());
                let host = Arc::new(ParkedHost { state, park, names, parked: Notify::new(), release: Notify::new() });
                Self { host, caller: CallerDevice { id: device.id, key, cancel: Default::default() }, vault }
            }

            /// Start a run for `requester` and wait until it is parked.
            async fn start(&self, requester: Requester) -> tokio::task::JoinHandle<Result<SyncSummary, String>> {
                let host = self.host.clone();
                let run = tokio::spawn(async move { run_on(&*host, Some(true), &requester).await });
                tokio::time::timeout(SECS_5, self.host.parked.notified()).await.expect("the run parks");
                run
            }

            fn phone(&self) -> Requester {
                Requester::Phone(self.caller.clone())
            }

            /// The revoke's first step, as `pairing::revoke_device` takes it: the row, under
            /// the database lock.
            fn revoke_row(&self) {
                let guard = self.host.state.db.lock().unwrap();
                crate::pairing::revoke_device_core(guard.as_ref().unwrap(), &self.caller.id, 2).unwrap();
            }

            /// Its second: `after_revoke`'s reload trips the phone's token.
            fn trip_token(&self) {
                self.caller.cancel.cancel();
            }

            /// Everything a run writes, as one value: each Collection (name and box), each
            /// Object's filing, place and pull watermark, and the queued Insights scans.
            fn writes(&self) -> String {
                let c = &self.vault.conn;
                let one = |sql: &str| -> String { c.query_row(sql, [], |r| r.get(0)).unwrap() };
                let collections = one(
                    "SELECT COALESCE(group_concat(id || '=' || name || '@' || COALESCE(canvas_box_x, '-'), ','), '') \
                     FROM (SELECT * FROM collections ORDER BY id)",
                );
                let objects = one(
                    "SELECT COALESCE(group_concat(id || '>' || COALESCE(primary_collection_id, '-') || '@' || \
                     COALESCE(canvas_x, '-') || '/' || COALESCE(synced_at, '-'), ','), '') \
                     FROM (SELECT * FROM objects ORDER BY id)",
                );
                let scans = one("SELECT CAST(COUNT(*) AS TEXT) FROM sync_jobs WHERE job_type = 'insight_scan'");
                format!("{collections} | {objects} | scans {scans}")
            }

            async fn finish(&self, run: tokio::task::JoinHandle<Result<SyncSummary, String>>) -> Result<SyncSummary, String> {
                tokio::time::timeout(SECS_5, run).await.expect("the run ends").unwrap()
            }
        }

        /// Sol's finding: the run waits in its drain, the phone is revoked. The revoke trips
        /// the phone's token, which ends the wait at once; the run never reaches the pass,
        /// and it lets go of the Sync slot.
        #[tokio::test]
        async fn v0_32_a_phone_run_waiting_on_the_drain_stops_when_the_phone_is_revoked() {
            let run = PhoneRun::new(Park::InDrain, true);
            let before = run.writes();
            let handle = run.start(run.phone()).await;
            run.revoke_row();
            run.trip_token();
            // Not released: only the revoke can end this run.
            assert_eq!(run.finish(handle).await.err().as_deref(), Some(NO_LONGER_PAIRED));
            assert_eq!(run.writes(), before, "nothing filed, created or queued");
            assert!(!run.host.state.sync_running.load(SeqCst), "the Sync slot is free again");
        }

        /// The same park, released after the revoke's row but before its token trips: the
        /// pass checks the row under the lock it files with, and files nothing. Then the
        /// desktop's own run over the same Vault files all six and names both clusters, so
        /// "nothing written" was the check, not an empty pass.
        #[tokio::test]
        async fn v0_32_a_phone_run_released_after_the_revoke_files_nothing() {
            let run = PhoneRun::new(Park::InDrain, true);
            let before = run.writes();
            let handle = run.start(run.phone()).await;
            run.revoke_row();
            run.host.release.notify_one();
            assert_eq!(run.finish(handle).await.err().as_deref(), Some(NO_LONGER_PAIRED));
            assert_eq!(run.writes(), before, "nothing filed, created or queued");

            let handle = run.start(Requester::Desktop).await;
            run.host.release.notify_one();
            let summary = run.finish(handle).await.unwrap();
            assert_eq!((summary.new_clusters, summary.loose, summary.named), (2, 0, 2));
            assert_ne!(run.writes(), before);
        }

        /// Parked in the tail, after a pass that filed before the revoke (that stands). The
        /// full revoke lands; the tail's next write, a cluster's name, is refused, and the
        /// run ends without queueing an Insights scan.
        #[tokio::test]
        async fn v0_32_a_phone_run_parked_in_the_tail_writes_no_name_after_the_revoke() {
            let run = PhoneRun::new(Park::InTail, true);
            let handle = run.start(run.phone()).await;
            run.revoke_row();
            run.trip_token();
            let at_revoke = run.writes();
            assert!(at_revoke.contains("=Cluster 1@"), "the pass filed before the revoke: {at_revoke}");
            run.host.release.notify_one();
            assert_eq!(run.finish(handle).await.err().as_deref(), Some(NO_LONGER_PAIRED));
            assert_eq!(run.writes(), at_revoke, "no name, no scan after the revoke returned");
            assert!(!run.writes().contains("Errands"));
        }

        /// The last write of a run: with nothing for the tail to write, the run reaches the
        /// Insights scan, and a revoked phone's run queues none.
        #[tokio::test]
        async fn v0_32_a_phone_run_revoked_before_its_scan_queues_none() {
            let run = PhoneRun::new(Park::InTail, false);
            let handle = run.start(run.phone()).await;
            run.revoke_row();
            run.trip_token();
            let at_revoke = run.writes();
            run.host.release.notify_one();
            assert_eq!(run.finish(handle).await.err().as_deref(), Some(NO_LONGER_PAIRED));
            assert_eq!(run.writes(), at_revoke);
            assert!(at_revoke.ends_with("scans 0"), "{at_revoke}");
        }

        /// The tail's own writes can't run here (they need the model), so this pins how they
        /// are made: once the model is called, `name_new_clusters`, `suggest_tags_pass_scoped`
        /// and `embed_missing_tags` reach the database only through `requester.write`, and
        /// `do_sync` never takes the lock or writes as the desktop on a requester's behalf.
        #[test]
        fn v0_32_the_tails_writes_all_go_through_the_requester() {
            let src = include_str!("mod.rs");
            let code = src.split("mod tests {").next().unwrap();
            let body = |name: &str| -> &str {
                let start = code.find(name).unwrap_or_else(|| panic!("{name} not found"));
                &code[start..start + code[start..].find("
}").expect("end of fn")]
            };
            for (name, model) in [
                ("async fn name_new_clusters<", "generative_stream("),
                ("async fn suggest_tags_pass_scoped<", "generative_stream("),
                ("async fn embed_missing_tags<", ".embed(&names)"),
            ] {
                let b = body(name);
                let at = b.find(model).unwrap_or_else(|| panic!("{name} calls the model"));
                assert!(b[at..].contains("requester.write(&state.db"), "{name} writes through the requester");
                assert!(!b[at..].contains("db.lock()"), "{name} takes the database lock itself after the model");
            }
            let run = body("async fn do_sync<");
            assert!(!run.contains(".lock()"), "do_sync takes no lock of its own");
            assert!(!run.contains("Requester::Desktop"), "do_sync writes only as its requester");
        }

        /// A revoke closes the phone's connection, and with it the request running the Sync.
        /// A run dropped mid-await must let go of the Sync slot, or every later Sync, the
        /// toolbar's included, answers "sync already running" until the app restarts.
        #[tokio::test]
        async fn v0_32_a_dropped_phone_run_frees_the_sync_slot() {
            let run = PhoneRun::new(Park::InDrain, true);
            let handle = run.start(run.phone()).await;
            handle.abort();
            assert!(handle.await.unwrap_err().is_cancelled());
            assert!(!run.host.state.sync_running.load(SeqCst));
        }
    }

    /// v0.32 (D4, Stage B review round 3): the generative tail's real writers, run against
    /// a revoke. `HeldHost` stands in for the models only (`TailHost`): each model answers
    /// once the test lets it, so the phone is revoked after the model has its answer and
    /// before the write that answer leads to. Every such write is refused and the
    /// database is unchanged; with the phone still paired the same answer is written, so
    /// "unchanged" is the refusal, not an answer that writes nothing.
    mod tail_revokes {
        use super::super::*;
        use crate::server::{CallerDevice, NO_LONGER_PAIRED};
        use crate::test_support::{embedding_vec, make_object, seed_embedding, TestVault};
        use std::sync::Arc;
        use std::time::Duration;
        use tokio::sync::{Notify, Semaphore};

        const SECS_5: Duration = Duration::from_secs(5);

        /// A model's answer, given only once `release` has permits (when `hold`).
        /// `answered` fires as soon as a call has the answer in hand.
        struct Held<T> {
            answer: T,
            hold: bool,
            answered: Notify,
            release: Semaphore,
        }

        impl<T: Clone> Held<T> {
            fn new(answer: T, hold: bool) -> Arc<Self> {
                Arc::new(Self { answer, hold, answered: Notify::new(), release: Semaphore::new(0) })
            }

            async fn give(&self) -> T {
                if self.hold {
                    self.answered.notify_one();
                    self.release.acquire().await.expect("never closed").forget();
                }
                self.answer.clone()
            }
        }

        struct HeldChat(Arc<Held<serde_json::Value>>);

        impl TailChat for HeldChat {
            fn complete_json(
                &self,
                _system: &str,
                _user: &str,
                _schema: &str,
            ) -> impl Future<Output = Result<serde_json::Value, String>> + Send {
                let held = self.0.clone();
                async move { Ok(held.give().await) }
            }
        }

        struct HeldHost {
            state: AppState,
            generative: tokio::sync::Mutex<Option<HeldChat>>,
            /// The text embedder: the same vector for every text, or no embedder at all.
            embedder: Option<Arc<Held<Vec<f32>>>>,
        }

        impl TailHost for HeldHost {
            type Chat = HeldChat;
            fn app_state(&self) -> &AppState {
                &self.state
            }
            fn generative(&self) -> &tokio::sync::Mutex<Option<HeldChat>> {
                &self.generative
            }
            fn read_config(&self) -> Option<crate::vault::VaultConfig> {
                None
            }
            async fn embed(&self, texts: &[String]) -> Option<Result<Vec<Vec<f32>>, String>> {
                let held = self.embedder.as_ref()?;
                let v = held.give().await;
                Some(Ok(texts.iter().map(|_| v.clone()).collect()))
            }
        }

        /// A Vault with six Inbox notes in two tight groups (two clusters once the pass has
        /// run, as in `phone_runs`), a paired phone, and a host whose models answer `chat`
        /// and `embedder`.
        struct Tail {
            host: HeldHost,
            caller: CallerDevice,
            // Last, so it drops after the host's connection closes.
            vault: TestVault,
        }

        impl Tail {
            fn new(chat: Option<Arc<Held<serde_json::Value>>>, embedder: Option<Arc<Held<Vec<f32>>>>) -> Self {
                let vault = TestVault::new();
                let inbox = ensure_inbox(&vault.conn).unwrap();
                for axis in [0usize, 2] {
                    for k in 0..3 {
                        let id = make_object(&vault.conn, "note", &format!("note {axis}.{k}"));
                        vault
                            .conn
                            .execute("UPDATE objects SET canvas_id = ?1 WHERE id = ?2", params![inbox, id])
                            .unwrap();
                        seed_embedding(&vault.conn, &id, &embedding_vec(&[(axis, 1.0), (axis + 1, 0.05 * k as f32)]));
                    }
                }
                let key = iroh::SecretKey::generate().public();
                let (device, _) =
                    crate::pairing::register_device_core(&vault.conn, "Phone", "android", &key.to_string(), 1)
                        .unwrap();
                let state = AppState::new();
                *state.db.lock().unwrap() = Some(crate::db::open(&vault.vault_path().join("test.db")).unwrap());
                let host = HeldHost { state, generative: tokio::sync::Mutex::new(chat.map(HeldChat)), embedder };
                Self { host, caller: CallerDevice { id: device.id, key, cancel: Default::default() }, vault }
            }

            fn phone(&self) -> Requester {
                Requester::Phone(self.caller.clone())
            }

            /// The real revoke (`pairing::revoke_gated`): the row, the token, the gate.
            fn revoke(&self) {
                crate::pairing::revoke_gated(
                    &self.host.state,
                    |conn| crate::pairing::revoke_device_core(conn, &self.caller.id, 2),
                    |_| self.caller.cancel.cancel(),
                )
                .unwrap();
            }

            /// Everything the tail can write, as one value: Collection names, tags, tag links,
            /// tag embeddings, and each Object's seen-hash and pull watermark.
            fn writes(&self) -> String {
                let c = &self.vault.conn;
                let one = |sql: &str| -> String { c.query_row(sql, [], |r| r.get(0)).unwrap() };
                [
                    one("SELECT COALESCE(group_concat(id || '=' || name, ','), '') FROM (SELECT * FROM collections ORDER BY id)"),
                    one("SELECT COALESCE(group_concat(name, ','), '') FROM (SELECT * FROM tags ORDER BY name)"),
                    one(
                        "SELECT COALESCE(group_concat(object_id || '>' || tag_id || ':' || source, ','), '') \
                         FROM (SELECT * FROM object_tags ORDER BY object_id, tag_id)",
                    ),
                    one("SELECT CAST(COUNT(*) AS TEXT) FROM tag_embeddings"),
                    one(
                        "SELECT COALESCE(group_concat(id || '#' || COALESCE(ai_tags_seen_hash, '-') || '/' || \
                         COALESCE(synced_at, '-'), ','), '') FROM (SELECT * FROM objects ORDER BY id)",
                    ),
                ]
                .join(" | ")
            }
        }

        /// Runs `tail` while waiting for `held` to have its answer, then revokes the phone
        /// and lets the answer through. Returns the tail's result.
        async fn revoke_after_the_answer<T: Clone, R>(t: &Tail, held: &Held<T>, tail: impl Future<Output = R>) -> R {
            let (out, ()) = tokio::time::timeout(SECS_5, async {
                tokio::join!(tail, async {
                    held.answered.notified().await;
                    t.revoke();
                    held.release.add_permits(64);
                })
            })
            .await
            .expect("the tail ends");
            out
        }

        fn naming_answer(hold: bool) -> Arc<Held<serde_json::Value>> {
            Held::new(serde_json::json!({ "name": "Errands" }), hold)
        }

        fn new_clusters(t: &Tail) -> Vec<String> {
            let ids = algorithmic_pass(&t.vault.conn).unwrap().new_collection_ids;
            assert_eq!(ids.len(), 2, "two clusters to name");
            ids
        }

        /// `name_new_clusters`: both names are answered after the revoke, and neither lands.
        #[tokio::test]
        async fn v0_32_a_cluster_name_answered_after_the_revoke_is_not_written() {
            let chat = naming_answer(true);
            let t = Tail::new(Some(chat.clone()), None);
            let ids = new_clusters(&t);
            let before = t.writes();
            let phone = t.phone();
            let named = revoke_after_the_answer(&t, &chat, name_new_clusters(&t.host, &ids, &phone)).await;
            assert_eq!(named.err().as_deref(), Some(NO_LONGER_PAIRED));
            assert_eq!(t.writes(), before, "no name after the revoke");

            let t = Tail::new(Some(naming_answer(false)), None);
            let ids = new_clusters(&t);
            let before = t.writes();
            assert_eq!(name_new_clusters(&t.host, &ids, &t.phone()).await, Ok(2));
            assert!(t.writes().contains("=Errands"), "a paired phone's run writes the same answer");
            assert_ne!(t.writes(), before);
        }

        fn tagging_answer(hold: bool) -> Arc<Held<serde_json::Value>> {
            Held::new(serde_json::json!({ "existing": [], "new": ["errands"] }), hold)
        }

        /// `suggest_tags_pass_scoped`, Sync's pass: the model's tags for the notes are
        /// answered after the revoke, and no tag, link, seen-hash or watermark lands.
        #[tokio::test]
        async fn v0_32_tags_answered_after_the_revoke_are_not_written() {
            let chat = tagging_answer(true);
            let t = Tail::new(Some(chat.clone()), None);
            let before = t.writes();
            let phone = t.phone();
            let pass = revoke_after_the_answer(&t, &chat, suggest_tags_pass_scoped(&t.host, TagScope::Sync, &phone)).await;
            assert_eq!(pass.err().as_deref(), Some(NO_LONGER_PAIRED));
            assert_eq!(t.writes(), before, "no tag after the revoke");

            let t = Tail::new(Some(tagging_answer(false)), None);
            let before = t.writes();
            let pass = suggest_tags_pass_scoped(&t.host, TagScope::Sync, &t.phone()).await.unwrap();
            assert!(pass.tagged > 0, "a paired phone's run tags the notes");
            assert!(t.writes().contains("errands"));
            assert_ne!(t.writes(), before);
        }

        /// `embed_missing_tags`: the embedder answers a tag's vector after the revoke, and the
        /// vector isn't written.
        #[tokio::test]
        async fn v0_32_a_tag_vector_answered_after_the_revoke_is_not_written() {
            let vector = || embedding_vec(&[(5, 1.0)]);
            let vocabulary = |t: &Tail| {
                t.vault.conn.execute("INSERT INTO tags (id, name) VALUES ('t1', 'groceries')", []).unwrap();
                vec![("t1".to_string(), "groceries".to_string(), None)]
            };
            let embedder = Held::new(vector(), true);
            let t = Tail::new(None, Some(embedder.clone()));
            let mut tags = vocabulary(&t);
            let before = t.writes();
            let phone = t.phone();
            let embedded = revoke_after_the_answer(&t, &embedder, embed_missing_tags(&t.host, &mut tags, &phone)).await;
            assert_eq!(embedded.err().as_deref(), Some(NO_LONGER_PAIRED));
            assert_eq!(t.writes(), before, "no tag vector after the revoke");

            let t = Tail::new(None, Some(Held::new(vector(), false)));
            let mut tags = vocabulary(&t);
            let before = t.writes();
            embed_missing_tags(&t.host, &mut tags, &t.phone()).await.unwrap();
            assert_ne!(t.writes(), before, "a paired phone's run writes the vector");
        }
    }
}
