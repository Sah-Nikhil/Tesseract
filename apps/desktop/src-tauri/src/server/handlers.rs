//! Endpoint handlers — each is a thin adapter (extract → lock → call the shared
//! `core` fn from step 1 → respond) per D11. No business logic lives here.

use crate::models::{
    ApproveOptions, Attachment, IncomingObject, ObjectPatch, TesseractObject,
};
use crate::server::{Backend, CallerDevice};
use crate::vault::AppState;
use axum::body::Body;
use axum::extract::{Path, Query, State};
use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::{Deserialize, Serialize};
use futures_util::StreamExt;
use std::collections::HashMap;
use std::path::PathBuf;
use tauri::{AppHandle, Emitter, Manager};

/// Uniform error → HTTP mapping. Handlers construct `ApiError` directly for the
/// couple of cases that aren't a plain 500 (404/409); everything else `From<String>`
/// defaults to 500, since the `core` fns' `String` errors are almost all "vault not
/// initialized" or a SQL failure — neither is the client's fault.
/// `Debug` so a test can `unwrap()` a handler helper's `Result` (v0.31.21).
#[derive(Debug)]
pub(crate) struct ApiError(pub(crate) StatusCode, pub(crate) String);

impl From<String> for ApiError {
    fn from(e: String) -> Self {
        let code = if e == "not found" {
            StatusCode::NOT_FOUND
        } else if e == crate::server::NO_LONGER_PAIRED {
            // v0.32 (D4): a run the phone started, stopped because the phone was revoked.
            StatusCode::UNAUTHORIZED
        } else {
            StatusCode::INTERNAL_SERVER_ERROR
        };
        ApiError(code, e)
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (self.0, Json(serde_json::json!({ "error": self.1 }))).into_response()
    }
}

// --- GET /health (D6a) ---

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct HealthResponse {
    ok: bool,
    vault_id: String,
    version: String,
    server_time: i64,
    pending_jobs: i64,
    /// v0.30.3: this machine's name, so a phone paired before v0.30.3 learns it on its
    /// next probe instead of only at pairing time. Authenticated like the rest of
    /// `/health`, so only a paired phone ever sees it.
    desktop_name: Option<String>,
    /// v0.31.11 (ADR-0050): who transcribes a phone memo, `"both"`, `"phone"` or
    /// `"desktop"`. The phone reads it on every probe and adopts it unless it holds
    /// a change of its own still to send (`PUT /settings/transcription-mode`).
    transcription_mode: crate::vault::TranscriptionMode,
    /// v0.31.22: when that mode was chosen, epoch ms. The phone compares it with the time
    /// of its own pending change and the newer one wins, instead of the phone's winning
    /// just because it arrives last.
    transcription_mode_changed_at: u64,
    /// v0.32 (D7 address refresh): this desktop's direct `ip:port` addresses, read from the
    /// endpoint now. The phone rewrites its stored hints when they differ.
    iroh_addrs: Vec<String>,
    /// v0.32: the endpoint's current home relay, or `null` before it has one.
    relay_url: Option<String>,
}

pub(crate) async fn health(State(app): State<AppHandle>) -> Result<Json<HealthResponse>, ApiError> {
    let vault_id = crate::vault::ensure_vault_id(&app)?;
    let cfg = crate::vault::read_config(&app).ok_or("vault not initialized".to_string())?;
    let state = app.state::<AppState>();
    let guard = state.db.lock().unwrap();
    let conn = guard.as_ref().ok_or("vault not initialized".to_string())?;
    let pending_jobs = crate::jobs::pending_count_core(conn)?;
    let (iroh_addrs, relay_url) = super::endpoint_hints();
    Ok(Json(HealthResponse {
        ok: true,
        vault_id,
        version: env!("CARGO_PKG_VERSION").to_string(),
        server_time: crate::commands::objects::now_ms(),
        pending_jobs,
        desktop_name: super::desktop_name(),
        transcription_mode: cfg.transcription_mode,
        transcription_mode_changed_at: cfg.transcription_mode_changed_at,
        iroh_addrs,
        relay_url,
    }))
}

// --- PUT /settings/transcription-mode (v0.31.11, ADR-0050) ---

/// The phone changing who transcribes its memos. The desktop stays the source of
/// truth: this writes `config.json`, and `/health` serves the new value back.
///
/// The body is taken as bytes and checked by `vault::transcription_mode_from_body`,
/// a pure function with a test, so every malformed body is one `400` and nothing is
/// written. Nothing is awaited.
///
/// The event is what makes an open Settings screen show the new value; without it
/// the pane would keep the old one until something else refetched settings.
pub(crate) async fn set_transcription_mode(
    State(app): State<AppHandle>,
    axum::Extension(caller): axum::Extension<CallerDevice>,
    body: axum::body::Bytes,
) -> Result<Json<StoredModeResponse>, ApiError> {
    let (mode, changed_at) = crate::vault::transcription_mode_from_body(&body)
        .map_err(|e| ApiError(StatusCode::BAD_REQUEST, e))?;
    // v0.31.22: a phone older than this phase sends no `changedAt`. Stamping its arrival
    // keeps that phone's behaviour as it was — its change wins unless the desktop is
    // changed after the request lands.
    let changed_at = changed_at.unwrap_or_else(|| crate::commands::objects::now_ms() as u64);
    // v0.32 (D4): a setting written for a phone revoked mid-request would be its last word.
    // `config.json` and its mirror in the Vault are files, so the write is ordered against
    // a revoke by the revoke gate (`write_while_paired`). Off the runtime: a slow Vault
    // drive must not hold up one of its threads.
    let writer = app.clone();
    let stored = tokio::task::spawn_blocking(move || {
        write_while_paired(writer.state::<AppState>().inner(), &caller, || {
            crate::vault::set_transcription_mode(&writer, mode, changed_at).map_err(ApiError::from)
        })
    })
    .await
    .map_err(|e| ApiError::from(e.to_string()))??;
    if stored.changed {
        let _ = app.emit(crate::vault::SETTINGS_CHANGED_EVENT, ());
    }
    // v0.31.22: 200 with the value that won, not 204. A phone whose change lost adopts the
    // answer; before this it had no way to learn that and kept the change pending.
    Ok(Json(StoredModeResponse { mode: stored.mode, changed_at: stored.changed_at }))
}

/// v0.31.22: the answer to `PUT /settings/transcription-mode` — the mode as stored after
/// the write was judged, and when it was chosen.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StoredModeResponse {
    mode: crate::vault::TranscriptionMode,
    changed_at: u64,
}

// --- POST /pair (v0.21 D5/D6/D7/D11, ADR-0032) ---

/// The one unauthenticated route in the app. Everything about it is a guard, so read
/// the ordering below as load-bearing rather than incidental.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PairRequest {
    /// The Pairing Code from the QR — **not** a token. It buys a prompt, not access.
    code: String,
    device_name: String,
    platform: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PairResponse {
    /// The plaintext credential, returned exactly once and never stored server-side.
    token: String,
    device_id: String,
    /// So the phone can store the same identity check the QR used to carry.
    vault_id: String,
    /// v0.30.3: what the phone's Settings calls this desktop, instead of an IP.
    desktop_name: Option<String>,
}

/// Claim a Pairing Code, then **block until a human approves it on the desktop**.
///
/// The long-poll (D6) is why there is no `/pair/status` companion: the phone's
/// "waiting for approval…" state is just an in-flight request, and the timeout is
/// enforced in one place. It holds a connection for up to `APPROVAL_TIMEOUT_SECS`,
/// which is only safe because D7 permits exactly one pending pairing at a time.
///
/// **Order matters.** The cap and the busy check run *before* the code is claimed, so
/// a refusal the user can act on (revoke a device, wait for the other prompt) doesn't
/// also burn the code and force a trip back to Settings for a new QR. The code check
/// still runs before anything is created.
///
/// v0.32 (D5): the caller is named by the key its connection proved (`PeerKey`), never by
/// anything in the body. The pending slot is reserved together with that key in one step
/// (`pairing::reserve_pending`), and an approval registers exactly that key. Generic over
/// `Backend` so the in-process adapter tests run this very handler.
pub(crate) async fn pair<B: Backend>(
    State(backend): State<B>,
    peer: Option<axum::Extension<crate::server::iroh_transport::PeerKey>>,
    Json(req): Json<PairRequest>,
) -> Result<Json<PairResponse>, ApiError> {
    // D2: fail closed. Only the iroh adapter sets this; without it there is no key to pair.
    let Some(axum::Extension(crate::server::iroh_transport::PeerKey(key))) = peer else {
        return Err(ApiError(StatusCode::UNAUTHORIZED, "not paired".into()));
    };
    let endpoint_id = key.to_string();
    let max_devices = backend.max_devices().ok_or("vault not initialized".to_string())?;
    let state = backend.app_state();

    // D11: never raise a prompt for something that must then be refused.
    {
        let guard = state.db.lock().unwrap();
        let conn = guard.as_ref().ok_or("vault not initialized".to_string())?;
        if crate::pairing::cap_reached(conn, max_devices).map_err(|e| e.to_string())? {
            return Err(ApiError(
                StatusCode::CONFLICT,
                format!(
                    "This Vault already has its maximum of {max_devices} paired device(s). Revoke \
                     one in Settings → Phone sync, or raise the limit, then scan again."
                ),
            ));
        }
        // v0.32 (D2): one live row per key. A phone that still holds a pairing must
        // disconnect it first rather than end up as two devices with one key.
        if crate::pairing::key_is_paired(conn, &endpoint_id).map_err(|e| e.to_string())? {
            return Err(already_paired());
        }
    }

    let request_id = uuid::Uuid::now_v7().to_string();
    let (tx, rx) = tokio::sync::oneshot::channel::<bool>();
    let device_name = req.device_name.trim().to_string();
    // D1/D4/D7 and v0.32 D5: the code gate and the one pending slot, as a single step.
    let reserved = crate::pairing::reserve_pending(
        &state.pending_pair,
        &state.pairing_code,
        &req.code,
        crate::commands::objects::now_ms(),
        crate::pairing::PendingPairing {
            request_id: request_id.clone(),
            device_name: device_name.clone(),
            platform: req.platform.clone(),
            endpoint_id: endpoint_id.clone(),
            responder: tx,
        },
    );
    let announced = match reserved {
        Ok(request) => request,
        // D7: one at a time. A queue would be machinery for a situation a single-user
        // Vault does not produce.
        Err(crate::pairing::ReserveError::Busy) => {
            return Err(ApiError(
                StatusCode::CONFLICT,
                "Another device is already waiting for approval on the desktop.".into(),
            ))
        }
        Err(crate::pairing::ReserveError::NoCode) => {
            return Err(ApiError(
                StatusCode::UNAUTHORIZED,
                "No pairing code is active. Open Settings → Phone sync on the desktop and \
                 choose Show pairing code."
                    .into(),
            ))
        }
        Err(crate::pairing::ReserveError::Claim(e)) => return Err(claim_error(e)),
    };

    backend.announce_pairing(&announced);

    let waited = tokio::time::timeout(
        std::time::Duration::from_secs(crate::pairing::APPROVAL_TIMEOUT_SECS),
        rx,
    )
    .await;

    // Clear the slot whichever way this went. A timed-out request that left its
    // pending entry behind would block every later attempt until a restart, and the
    // dialog would still be on screen answering nothing.
    {
        let mut slot = state.pending_pair.lock().unwrap();
        if slot.as_ref().is_some_and(|p| p.request_id == request_id) {
            *slot = None;
        }
    }

    match waited {
        // Approved.
        Ok(Ok(true)) => {}
        Ok(Ok(false)) => {
            return Err(ApiError(
                StatusCode::FORBIDDEN,
                "The desktop declined this pairing request.".into(),
            ))
        }
        // The sender was dropped without answering — treat as a decline rather than a
        // 500: nothing granted access, which is the same outcome the user sees.
        Ok(Err(_)) => {
            return Err(ApiError(
                StatusCode::FORBIDDEN,
                "The pairing request was cancelled on the desktop.".into(),
            ))
        }
        Err(_) => {
            backend.pairing_expired(&request_id);
            return Err(ApiError(
                StatusCode::REQUEST_TIMEOUT,
                "Nobody approved this request on the desktop in time. Try again.".into(),
            ));
        }
    }

    let vault_id = backend.vault_id().ok_or("vault not initialized".to_string())?;
    let now = crate::commands::objects::now_ms();
    let (device, token) = {
        let guard = state.db.lock().unwrap();
        let conn = guard.as_ref().ok_or("vault not initialized".to_string())?;
        match crate::pairing::register_device_core(conn, &device_name, &req.platform, &endpoint_id, now) {
            Ok(registered) => registered,
            // The live-key index (D2): the same phone paired again while this one waited.
            Err(rusqlite::Error::SqliteFailure(e, _)) if e.code == rusqlite::ErrorCode::ConstraintViolation => {
                return Err(already_paired())
            }
            Err(e) => return Err(e.to_string().into()),
        }
    };
    // D3: the hook and the outer gate know the key from now on. After the DB lock is
    // released: the reload takes it itself.
    if let Some(transport) = backend.transport() {
        transport.reload(|| crate::server::iroh_transport::load_paired_keys(state));
    }
    backend.devices_changed();

    Ok(Json(PairResponse { token, device_id: device.id, vault_id, desktop_name: super::desktop_name() }))
}

fn already_paired() -> ApiError {
    ApiError(
        StatusCode::CONFLICT,
        "This phone is already paired with this desktop. Disconnect it in Settings → Phone \
         sync, then scan again."
            .into(),
    )
}

/// v0.32 (D4): `server::still_paired`, as the answer a handler returns. The caller holds
/// the database lock it is about to commit with.
pub(crate) fn refuse_unless_paired(conn: &rusqlite::Connection, caller: &CallerDevice) -> Result<(), ApiError> {
    if crate::server::still_paired(conn, caller) {
        Ok(())
    } else {
        Err(ApiError(StatusCode::UNAUTHORIZED, crate::server::NO_LONGER_PAIRED.into()))
    }
}

/// v0.32 (D4): `write` for `caller`, for a write that lands outside the database:
/// `config.json`, its mirror in the Vault and the Vault pointer, or an upload's file in the
/// Vault (the folder, the `.part` file, every batch of its bytes, and the rename). The check and the write run under `server::RevokeGate`, held shared,
/// and every revoke waits on that gate before it returns (`pairing::revoke_gated`). So a
/// revoke whose row lands before the check is refused here and nothing is written, and
/// one whose row lands after it returns only once the write is in.
///
/// The database lock is held for the check alone, and `write` takes it again itself if it
/// needs it. Holding it across the write (fix round r1) closed the same gap, but a slow or
/// hung Vault drive then stalled every database user, the revoke included. The check is
/// the only one: a re-check inside `write` could refuse half a write (a renamed file with
/// no row), and the gate already holds the revoke's return until `write` is done.
///
/// Lock order (`server::RevokeGate`): the gate, then the database, then
/// `vault::CONFIG_MUTATION`. The caller holds no lock. Blocks, so a handler runs it in
/// `spawn_blocking`. `write` must not revoke a device or call this again: either would
/// wait on the gate it already holds.
pub(crate) fn write_while_paired<T>(
    state: &AppState,
    caller: &CallerDevice,
    write: impl FnOnce() -> Result<T, ApiError>,
) -> Result<T, ApiError> {
    let _gate = state.revoke_gate.phone_write();
    {
        let guard = state.db.lock().unwrap();
        let conn = guard.as_ref().ok_or("vault not initialized".to_string())?;
        refuse_unless_paired(conn, caller)?;
    }
    write()
}

/// Each refusal gets its own status and its own sentence. "That code was already
/// used" and "that code is wrong" are different events to the person holding the
/// phone, and collapsing them into one 401 is what makes a pairing screen useless.
fn claim_error(e: crate::pairing::ClaimError) -> ApiError {
    use crate::pairing::ClaimError as C;
    match e {
        C::Expired => ApiError(
            StatusCode::GONE,
            "That pairing code has expired. Show a fresh one on the desktop.".into(),
        ),
        C::AlreadyUsed => ApiError(
            StatusCode::CONFLICT,
            "That pairing code has already been used. Show a fresh one on the desktop.".into(),
        ),
        C::Locked => ApiError(
            StatusCode::GONE,
            "That pairing code was retried too many times and is no longer valid. Show a fresh \
             one on the desktop."
                .into(),
        ),
        C::Mismatch => {
            ApiError(StatusCode::UNAUTHORIZED, "That pairing code isn't valid.".into())
        }
    }
}

// --- GET /objects?since=&limit=, POST /objects, PATCH /objects/:id (D7/D8) ---

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ObjectsPage {
    objects: Vec<TesseractObject>,
    /// D7: the client's next `since` once it has paged through everything below —
    /// avoids client-clock skew corrupting the cursor.
    server_time: i64,
    /// D7: set while more rows exist beyond `limit`; the client re-pulls with
    /// `since = nextCursor` (not `serverTime`) until this comes back `null`.
    ///
    /// v0.20.2: this is a **watermark**, not `modified_at` — see `SYNC_WATERMARK`.
    next_cursor: Option<i64>,
    /// v0.20.2: the other half of the composite cursor. Sent back as `sinceId` with
    /// `nextCursor` so a page that ends inside a group of rows sharing one watermark
    /// resumes within that group. Purely intra-run pagination state — a client never
    /// persists it, because the stored cursor is `serverTime`, which is strictly
    /// above every watermark the run just read.
    next_cursor_id: Option<String>,
}

pub(crate) async fn list_objects(
    State(app): State<AppHandle>,
    Query(q): Query<HashMap<String, String>>,
) -> Result<Json<ObjectsPage>, ApiError> {
    let since = q.get("since").and_then(|s| s.parse::<i64>().ok()).unwrap_or(0);
    // Absent `sinceId` keeps `since` strictly exclusive — the contract every stored
    // cursor depends on. A client that never sends it (an older phone build) behaves
    // exactly as it did before v0.20.2.
    let since_id = q.get("sinceId").map(String::as_str).unwrap_or("");
    let limit = q.get("limit").and_then(|s| s.parse::<i64>().ok()).unwrap_or(200).clamp(1, 500);
    let state = app.state::<AppState>();
    let guard = state.db.lock().unwrap();
    let conn = guard.as_ref().ok_or("vault not initialized".to_string())?;
    let objects = crate::commands::objects::list_since_core(conn, since, since_id, limit)?;
    let (next_cursor, next_cursor_id) = if objects.len() as i64 >= limit {
        match objects.last() {
            Some(last) => (
                Some(crate::commands::objects::watermark_of(conn, &last.id)?),
                Some(last.id.clone()),
            ),
            None => (None, None),
        }
    } else {
        (None, None)
    };
    Ok(Json(ObjectsPage {
        objects,
        server_time: crate::commands::objects::now_ms(),
        next_cursor,
        next_cursor_id,
    }))
}

pub(crate) async fn create_object(
    State(app): State<AppHandle>,
    axum::Extension(caller): axum::Extension<CallerDevice>,
    Json(input): Json<IncomingObject>,
) -> Result<Json<TesseractObject>, ApiError> {
    let state = app.state::<AppState>();
    let guard = state.db.lock().unwrap();
    let conn = guard.as_ref().ok_or("vault not initialized".to_string())?;
    refuse_unless_paired(conn, &caller)?;
    Ok(Json(crate::commands::objects::upsert_object_core(conn, &input)?))
}

/// D8: `Partial<TesseractObject>` plus the `modifiedAt` the client last saw, for the
/// LWW staleness check — not part of `ObjectPatch` itself, which is server-timestamp-
/// owned everywhere else.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PatchRequest {
    #[serde(flatten)]
    patch: ObjectPatch,
    modified_at: i64,
}

pub(crate) async fn patch_object(
    State(app): State<AppHandle>,
    axum::Extension(caller): axum::Extension<CallerDevice>,
    Path(id): Path<String>,
    Json(req): Json<PatchRequest>,
) -> Result<Response, ApiError> {
    let state = app.state::<AppState>();
    let guard = state.db.lock().unwrap();
    let conn = guard.as_ref().ok_or("vault not initialized".to_string())?;
    refuse_unless_paired(conn, &caller)?;
    let current = crate::commands::objects::fetch_one(conn, &id)?;
    if current.modified_at > req.modified_at {
        return Ok((StatusCode::CONFLICT, Json(current)).into_response());
    }
    let updated = crate::commands::objects::patch_object_core(conn, &id, &req.patch)?;
    Ok(Json(updated).into_response())
}

// --- GET /collections ---

pub(crate) async fn list_collections(
    State(app): State<AppHandle>,
) -> Result<Json<Vec<crate::models::Collection>>, ApiError> {
    let state = app.state::<AppState>();
    let guard = state.db.lock().unwrap();
    let conn = guard.as_ref().ok_or("vault not initialized".to_string())?;
    Ok(Json(crate::commands::canvas::list_collections_core(conn)?))
}

// --- GET /insights?status=pending, POST /insights/:id/{approve,dismiss} ---

pub(crate) async fn list_insights(
    State(app): State<AppHandle>,
) -> Result<Json<Vec<crate::models::Insight>>, ApiError> {
    let state = app.state::<AppState>();
    let guard = state.db.lock().unwrap();
    let conn = guard.as_ref().ok_or("vault not initialized".to_string())?;
    Ok(Json(crate::insights::actions::list_pending_core(conn)?))
}

pub(crate) async fn approve_insight(
    State(app): State<AppHandle>,
    axum::Extension(caller): axum::Extension<CallerDevice>,
    Path(id): Path<String>,
    Json(options): Json<ApproveOptions>,
) -> Result<StatusCode, ApiError> {
    let state = app.state::<AppState>();
    let mut guard = state.db.lock().unwrap();
    let conn = guard.as_mut().ok_or("vault not initialized".to_string())?;
    refuse_unless_paired(conn, &caller)?;
    crate::insights::actions::approve_core(conn, &id, &options)?;
    Ok(StatusCode::OK)
}

pub(crate) async fn dismiss_insight(
    State(app): State<AppHandle>,
    axum::Extension(caller): axum::Extension<CallerDevice>,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let state = app.state::<AppState>();
    let guard = state.db.lock().unwrap();
    let conn = guard.as_ref().ok_or("vault not initialized".to_string())?;
    refuse_unless_paired(conn, &caller)?;
    crate::insights::actions::dismiss_core(conn, &id)?;
    Ok(StatusCode::OK)
}

// --- GET /search?q=&limit= (v0.25, ADR-0037) ---

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SearchResponse {
    /// Ranked Object ids and nothing else. The phone already holds every Object — that
    /// is what Sync is for — so sending titles or snippets would pay twice for a
    /// comparison neither side needed the payload to make (ADR-0037). It also keeps
    /// this route out of the business of describing an Object: there is exactly one
    /// materialisation path on the phone, and it is the phone's own `rowToObject`.
    ids: Vec<String>,
    /// D3: what actually ran. See `search::remote_search_mode`.
    mode: &'static str,
}

/// The phone's half of semantic search. Authenticated like every route but `/pair`
/// (ADR-0032), so the device check in `auth_middleware` covers it — a new route is
/// exactly where that gets forgotten, and this one inherits it by construction rather
/// than by remembering.
///
/// Thin by design: clamp, call `run_search_core`, project to ids. The ranking itself is
/// the desktop's one implementation (see that function's header). v0.32: no cleartext
/// gate any more — the query only ever travels inside iroh's encryption.
pub(crate) async fn search(
    State(app): State<AppHandle>,
    Query(q): Query<HashMap<String, String>>,
) -> Result<Json<SearchResponse>, ApiError> {
    let query = q.get("q").map(String::as_str).unwrap_or("").trim().to_string();
    let limit = crate::search::clamp_remote_limit(q.get("limit").and_then(|s| s.parse::<i64>().ok()));

    // An empty `q` is answered without running anything. The Tauri command treats a
    // blank query as "list everything matching the filters", which is the right answer
    // for a desktop screen with a filter bar and the wrong one here: the phone sends no
    // filters, so that branch would return the whole Vault to a client that only ever
    // asks after the user has typed.
    if query.is_empty() {
        return Ok(Json(SearchResponse { ids: Vec::new(), mode: crate::search::remote_search_mode(false) }));
    }

    let found = crate::search::run_search_core(
        &app,
        &query,
        &crate::search::filter::FilterSpec::default(),
        limit,
    )
    .await?;
    Ok(Json(SearchResponse {
        ids: found.results.iter().map(|o| o.id.clone()).collect(),
        mode: crate::search::remote_search_mode(found.vector_used),
    }))
}

// --- GET /tombstones?since= (D7/ADR-0014) ---

pub(crate) async fn list_tombstones(
    State(app): State<AppHandle>,
    Query(q): Query<HashMap<String, String>>,
) -> Result<Json<Vec<crate::models::Tombstone>>, ApiError> {
    let since = q.get("since").and_then(|s| s.parse::<i64>().ok()).unwrap_or(0);
    let state = app.state::<AppState>();
    let guard = state.db.lock().unwrap();
    let conn = guard.as_ref().ok_or("vault not initialized".to_string())?;
    Ok(Json(crate::trash::list_tombstones_core(conn, since)?))
}

// --- Attachments ---

pub(crate) async fn list_attachments(
    State(app): State<AppHandle>,
    Path(object_id): Path<String>,
) -> Result<Json<Vec<Attachment>>, ApiError> {
    let state = app.state::<AppState>();
    let vault = state.vault.lock().unwrap().clone().ok_or("vault not initialized".to_string())?;
    let guard = state.db.lock().unwrap();
    let conn = guard.as_ref().ok_or("vault not initialized".to_string())?;
    Ok(Json(crate::commands::attachments::list_for_object_core(conn, &vault, &object_id)?))
}

/// Streamed download (D-risk item: mobile-captured photos/video can be large) — a
/// `tokio::fs::File` wrapped directly into the response body, never buffered whole.
pub(crate) async fn get_attachment(
    State(app): State<AppHandle>,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    let state = app.state::<AppState>();
    let vault = state.vault.lock().unwrap().clone().ok_or("vault not initialized".to_string())?;
    let att = {
        let guard = state.db.lock().unwrap();
        let conn = guard.as_ref().ok_or("vault not initialized".to_string())?;
        crate::commands::attachments::get_by_id_core(conn, &vault, &id)?
    };
    let file = tokio::fs::File::open(&att.file_path)
        .await
        .map_err(|e| ApiError(StatusCode::NOT_FOUND, e.to_string()))?;
    let stream = tokio_util::io::ReaderStream::new(file);
    let body = Body::from_stream(stream);
    let mime = att.mime_type.unwrap_or_else(|| "application/octet-stream".to_string());
    Ok(([(header::CONTENT_TYPE, mime)], body).into_response())
}

/// v0.31.21: streamed to disk, never held in memory.
///
/// This was the v0.10 §7 risk item — a buffered upload, capped only by the router's
/// `DefaultBodyLimit`, "flagged as a revisit if real usage ever pushes near the cap".
/// v0.31.13 made that true: the phone's Attach button sends a file the user picked from
/// disk, up to the 200 MB per-file cap, where before this route only ever saw a photo or a
/// voice memo. A 200 MB `Bytes` is 200 MB of the desktop's heap, and a retry overlapping a
/// stalled upload (v0.31.14 frees the sync slot while the abandoned run keeps going) is
/// two of them.
///
/// The body goes to a uniquely named `.part` file beside its destination and is renamed
/// over it once it is whole, so a connection that dies half way can never leave a
/// truncated file that the `attachments` row says is complete. The size is checked while
/// reading, because `DefaultBodyLimit` bounds the extractors that buffer and does not see
/// a raw `Body`.
///
/// v0.32 (D4): every write the upload makes inside the Vault is ordered against a revoke:
/// creating the `attachments` folder and the `.part` file, each batch of the body written
/// into it, the rename and the row. Each one runs under the revoke gate
/// (`write_while_paired`), behind a check that the device is still paired, with the
/// database lock taken for that check (and the row) only, never across file I/O. A revoke
/// waits on the gate before it returns, so a write that passed its check before the
/// revoke's row lands before the revoke returns, and every write after it is refused. The
/// `.part` sits inside the Vault (renaming across drives isn't atomic), so its bytes count
/// as Vault writes too (Stage B review, round 3). The read loop also stops when the device
/// is revoked (its cancellation token). Generic over `Backend` so the in-process adapter
/// tests run it.
pub(crate) async fn put_attachment<B: Backend>(
    State(backend): State<B>,
    axum::Extension(caller): axum::Extension<CallerDevice>,
    Path(id): Path<String>,
    headers: axum::http::HeaderMap,
    Query(q): Query<HashMap<String, String>>,
    body: Body,
) -> Result<Json<Attachment>, ApiError> {
    let object_id = q
        .get("objectId")
        .cloned()
        .ok_or_else(|| ApiError(StatusCode::BAD_REQUEST, "objectId query param required".into()))?;
    let mime = headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("application/octet-stream")
        .to_string();
    let state = backend.app_state();
    let vault = state.vault.lock().unwrap().clone().ok_or("vault not initialized".to_string())?;
    // Refused before anything is read: a bad id or content type must not cost 200 MB of
    // disk first. Only the path: the folder is made by the first gated write.
    let (rel, abs) = crate::commands::attachments::attachment_path(&vault, &id, &mime)
        .map_err(|e| ApiError(StatusCode::BAD_REQUEST, e))?;

    // Unique per request, not `<id>.part`: two uploads of the same attachment can overlap
    // (a retry while an abandoned run's upload is still going), and sharing one temp file
    // would interleave their bytes into a file that then renames over the real one.
    let temp = abs.with_extension(format!("{}.part", uuid::Uuid::now_v7()));
    let idle = std::time::Duration::from_secs(crate::server::UPLOAD_IDLE_SECS);
    let gated = {
        let (backend, caller) = (backend.clone(), caller.clone());
        move |file: &mut Option<std::fs::File>, path: &std::path::Path, chunks: &[axum::body::Bytes]| {
            write_while_paired(backend.app_state(), &caller, || {
                backend.run_part_write(|| write_part(file, path, chunks))
            })
        }
    };
    let streamed =
        stream_to_file(body, &temp, backend.max_attachment_bytes(), idle, &caller.cancel, gated).await;
    if let Err(e) = streamed {
        let _ = tokio::fs::remove_file(&temp).await;
        return Err(e);
    }

    // The commit runs after every await above has finished, in `spawn_blocking`: the rename
    // is a blocking call into the Vault's folder, and a slow or hung Vault drive must hold
    // up neither a runtime thread nor, since it runs without the database lock, every other
    // database user.
    let commit = (backend.clone(), temp.clone());
    let committed = tokio::task::spawn_blocking(move || {
        let (backend, temp) = commit;
        let state = backend.app_state();
        write_while_paired(state, &caller, || {
            std::fs::rename(&temp, &abs).map_err(|e| ApiError(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
            let guard = state.db.lock().unwrap();
            let conn = guard.as_ref().ok_or("vault not initialized".to_string())?;
            crate::commands::attachments::record_attachment(conn, &id, &object_id, &rel, &abs, &mime)
                .map_err(ApiError::from)
        })
    })
    .await
    .unwrap_or_else(|e| Err(ApiError::from(e.to_string())));
    if committed.is_err() {
        let _ = tokio::fs::remove_file(&temp).await;
    }
    committed.map(Json)
}

/// v0.32 (D4, Stage B review round 3): how much of the body the upload gathers before it
/// writes it to the `.part` file, in one blocking call with one paired check. Large enough
/// that the check, the gate and the hop to a blocking thread cost nothing next to the
/// bytes; small enough that the body held in memory stays a few MiB per upload.
pub(crate) const PART_WRITE_BATCH: usize = 1024 * 1024;

/// v0.32 (D4): one blocking write of `chunks` to the upload's `.part` file at `path`. The
/// first creates the file, and the `attachments` folder if it is missing; `file` keeps it
/// open between writes. The upload runs this inside `write_while_paired`, so creating
/// the file and every batch of bytes are ordered against a revoke like the rename is.
pub(crate) fn write_part(
    file: &mut Option<std::fs::File>,
    path: &std::path::Path,
    chunks: &[axum::body::Bytes],
) -> Result<(), ApiError> {
    use std::io::Write;
    let io = |e: std::io::Error| ApiError(StatusCode::INTERNAL_SERVER_ERROR, e.to_string());
    let file = match file {
        Some(file) => file,
        None => {
            if let Some(parent) = path.parent() {
                std::fs::create_dir_all(parent).map_err(io)?;
            }
            file.insert(std::fs::File::create(path).map_err(io)?)
        }
    };
    for chunk in chunks {
        file.write_all(chunk).map_err(io)?;
    }
    Ok(())
}

/// v0.31.21: the request body to `path`, a chunk at a time, refusing past `max`.
///
/// `max` is enforced here rather than by a body-limit layer: this handler takes the raw
/// `Body` so it can stream, and nothing else counts the bytes. No `sync_all` — the rename
/// that follows makes a half-written file invisible, and an fsync of 200 MB on the sync
/// path costs more than the only thing it would add (surviving a power cut mid-upload,
/// which the phone retries anyway).
///
/// v0.31.24: `idle` bounds the wait for each chunk. A client that closes the connection
/// ends the stream at once, but one that just goes silent (a phone switched to airplane
/// mode sends nothing at all, not even a close) left the read waiting for ever, holding a
/// growing `.part` (2026-10-04, test desktop: 40 MB kept 183 s, until the client gave up).
///
/// v0.32 (D4): `cancel` is the device's revoke token. A revoke stops the read between
/// chunks, with the file closed, so the caller can remove it. Every write goes through
/// `write` (the upload's is `write_part` under the revoke gate), on a blocking thread:
/// the first chunk at once, so the `.part` exists as soon as bytes arrive, then batches
/// of `PART_WRITE_BATCH`. One write runs while the next batch is read, and at most one,
/// so the writes land in order. Every way out waits for the write in flight and closes
/// the file first, so nothing is written to it after this returns.
pub(crate) async fn stream_to_file<W>(
    body: Body,
    path: &std::path::Path,
    max: u64,
    idle: std::time::Duration,
    cancel: &tokio_util::sync::CancellationToken,
    write: W,
) -> Result<u64, ApiError>
where
    W: Fn(&mut Option<std::fs::File>, &std::path::Path, &[axum::body::Bytes]) -> Result<(), ApiError>
        + Clone
        + Send
        + 'static,
{
    let mut part = PartWriter { write, path: path.to_path_buf(), file: None, in_flight: None };
    let read = read_body_into(body, max, idle, cancel, &mut part).await;
    let settled = part.settle().await;
    drop(part);
    let total = read?;
    settled?;
    Ok(total)
}

async fn read_body_into<W>(
    body: Body,
    max: u64,
    idle: std::time::Duration,
    cancel: &tokio_util::sync::CancellationToken,
    part: &mut PartWriter<W>,
) -> Result<u64, ApiError>
where
    W: Fn(&mut Option<std::fs::File>, &std::path::Path, &[axum::body::Bytes]) -> Result<(), ApiError>
        + Clone
        + Send
        + 'static,
{
    let mut stream = body.into_data_stream();
    let mut total: u64 = 0;
    let mut batch: Vec<axum::body::Bytes> = Vec::new();
    let mut batched = 0usize;
    let mut started = false;
    loop {
        let waited = tokio::select! {
            waited = tokio::time::timeout(idle, stream.next()) => waited,
            () = cancel.cancelled() => {
                return Err(ApiError(StatusCode::UNAUTHORIZED, "this device is no longer paired".into()));
            }
        };
        let Ok(next) = waited else {
            return Err(ApiError(
                StatusCode::REQUEST_TIMEOUT,
                format!("the upload stalled: nothing arrived for {} s", idle.as_secs()),
            ));
        };
        let Some(chunk) = next else { break };
        let chunk = chunk.map_err(|e| ApiError(StatusCode::BAD_REQUEST, e.to_string()))?;
        total += chunk.len() as u64;
        if total > max {
            return Err(ApiError(
                StatusCode::PAYLOAD_TOO_LARGE,
                format!("attachment is over the {max}-byte limit"),
            ));
        }
        batched += chunk.len();
        batch.push(chunk);
        if !started || batched >= PART_WRITE_BATCH {
            started = true;
            batched = 0;
            part.start(std::mem::take(&mut batch)).await?;
        }
    }
    // The rest of the body, or, for an empty one, the file itself.
    if !started || !batch.is_empty() {
        part.start(batch).await?;
    }
    Ok(total)
}

/// The `.part` file's writes, one at a time on a blocking thread.
struct PartWriter<W> {
    write: W,
    path: PathBuf,
    /// The open file between writes: `None` before the first write creates it, and while
    /// a write has it.
    file: Option<std::fs::File>,
    in_flight: Option<tokio::task::JoinHandle<(Option<std::fs::File>, Result<(), ApiError>)>>,
}

impl<W> PartWriter<W>
where
    W: Fn(&mut Option<std::fs::File>, &std::path::Path, &[axum::body::Bytes]) -> Result<(), ApiError>
        + Clone
        + Send
        + 'static,
{
    /// Wait for the write in flight, if there is one, and take back the file.
    async fn settle(&mut self) -> Result<(), ApiError> {
        let Some(task) = self.in_flight.take() else { return Ok(()) };
        match task.await {
            Ok((file, written)) => {
                self.file = file;
                written
            }
            Err(e) => Err(ApiError(StatusCode::INTERNAL_SERVER_ERROR, e.to_string())),
        }
    }

    /// Start writing `chunks` once the previous write has finished. Doesn't wait for this
    /// one: the next `start` or `settle` does.
    async fn start(&mut self, chunks: Vec<axum::body::Bytes>) -> Result<(), ApiError> {
        self.settle().await?;
        let (write, path, mut file) = (self.write.clone(), self.path.clone(), self.file.take());
        self.in_flight = Some(tokio::task::spawn_blocking(move || {
            let written = write(&mut file, &path, &chunks);
            (file, written)
        }));
        Ok(())
    }
}

// --- POST /sync/run ---

pub(crate) async fn run_sync(
    State(app): State<AppHandle>,
    axum::Extension(caller): axum::Extension<CallerDevice>,
) -> Result<Json<crate::sync::SyncSummary>, ApiError> {
    // v0.32 (D4): the run writes on this phone's behalf, so it carries the phone with it.
    // Before each of its writes it checks, under the database lock that write takes, that
    // the phone is still paired, and once it isn't, the run stops there and answers 401
    // (`sync::Requester`). A revoke that lands mid-run therefore leaves nothing written
    // after it returns. The toolbar and tray runs pass nobody and are never stopped.
    //
    // v0.13 D9: HTTP-triggered sync bypasses the unreviewed-import gate outright — a
    // phone hitting this endpoint has no UI to show the "review now / sync anyway"
    // dialog Board.tsx shows the desktop caller. No settings flag scoped for this yet.
    crate::sync::run_sync_for(app, Some(true), crate::sync::Requester::Phone(caller))
        .await
        .map(Json)
        .map_err(ApiError::from)
}

// --- Tags / relationships (v0.11 D11 amendment — see docs/records/KNOWN_ISSUES.md §v0.10/§v0.11:
// these were never in v0.10's original contract; mobile's object detail sheet needs
// tag read+write and read-only backlinks) ---

pub(crate) async fn list_tags(
    State(app): State<AppHandle>,
) -> Result<Json<Vec<crate::models::Tag>>, ApiError> {
    let state = app.state::<AppState>();
    let guard = state.db.lock().unwrap();
    let conn = guard.as_ref().ok_or("vault not initialized".to_string())?;
    Ok(Json(crate::commands::tags::list_tags_core(conn)?))
}

/// v0.11 D11: a single object's current tags — the note detail sheet's read side
/// (added alongside `list_tags` once it became clear there was no way to show a
/// note's own tags without this; see docs/records/KNOWN_ISSUES.md §v0.10/§v0.11).
pub(crate) async fn list_object_tags(
    State(app): State<AppHandle>,
    Path(object_id): Path<String>,
) -> Result<Json<Vec<crate::models::Tag>>, ApiError> {
    let state = app.state::<AppState>();
    let guard = state.db.lock().unwrap();
    let conn = guard.as_ref().ok_or("vault not initialized".to_string())?;
    Ok(Json(crate::commands::tags::tags_for_object(conn, &object_id).map_err(|e| e.to_string())?))
}

#[derive(Deserialize)]
pub(crate) struct AddTagBody {
    name: String,
}

pub(crate) async fn add_tag(
    State(app): State<AppHandle>,
    axum::Extension(caller): axum::Extension<CallerDevice>,
    Path(object_id): Path<String>,
    Json(body): Json<AddTagBody>,
) -> Result<Json<crate::models::Tag>, ApiError> {
    let state = app.state::<AppState>();
    let guard = state.db.lock().unwrap();
    let conn = guard.as_ref().ok_or("vault not initialized".to_string())?;
    refuse_unless_paired(conn, &caller)?;
    Ok(Json(crate::commands::tags::add_tag_core(conn, &object_id, &body.name)?))
}

pub(crate) async fn remove_tag(
    State(app): State<AppHandle>,
    axum::Extension(caller): axum::Extension<CallerDevice>,
    Path((object_id, tag_id)): Path<(String, String)>,
) -> Result<StatusCode, ApiError> {
    let state = app.state::<AppState>();
    let guard = state.db.lock().unwrap();
    let conn = guard.as_ref().ok_or("vault not initialized".to_string())?;
    refuse_unless_paired(conn, &caller)?;
    crate::commands::tags::remove_tag_core(conn, &object_id, &tag_id)?;
    Ok(StatusCode::OK)
}

pub(crate) async fn list_relationships(
    State(app): State<AppHandle>,
    Path(object_id): Path<String>,
) -> Result<Json<crate::models::RelationshipList>, ApiError> {
    let state = app.state::<AppState>();
    let guard = state.db.lock().unwrap();
    let conn = guard.as_ref().ok_or("vault not initialized".to_string())?;
    Ok(Json(crate::commands::relationships::list_relationships_core(conn, &object_id)?))
}

// --- v0.27 (ADR-0042): the phone reports itself, and parks a channel ---

/// What the phone says about its own sync state, at the end of every run.
///
/// D1: the desktop stores this rather than working it out. `last_seen_at` cannot
/// distinguish a pull from a health probe and cannot see the phone's push queue at
/// all, so a status the desktop inferred would be confidently wrong exactly when it
/// mattered.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SyncReport {
    /// `objects.needs_push` on the phone, after the run it is reporting on.
    pending_objects: i64,
    /// `attachments.needs_push` on the phone.
    pending_attachments: i64,
    /// `"ok"`, `"syncing"`, or the phone's own error string for the run. Stored and
    /// rendered verbatim — mobile calls it the only diagnostic that device has.
    ///
    /// Every field here is remote text or a remote number on its way into the
    /// desktop's UI, and **none of it is sanitised in this file**:
    /// `record_sync_report` owns that, because the axum layer is untested by policy
    /// and a guard written here would be a guard with no test.
    status: String,
}

pub(crate) async fn sync_report(
    State(app): State<AppHandle>,
    axum::Extension(caller): axum::Extension<CallerDevice>,
    Json(body): Json<SyncReport>,
) -> Result<StatusCode, ApiError> {
    let now = crate::commands::objects::now_ms();
    {
        let state = app.state::<AppState>();
        let guard = state.db.lock().unwrap();
        let conn = guard.as_ref().ok_or("vault not initialized".to_string())?;
        crate::pairing::record_sync_report(
            conn,
            &caller.id,
            now,
            &body.status,
            body.pending_objects,
            body.pending_attachments,
        )
        .map_err(|e| e.to_string())?;
    }
    // So the Inbox pill repaints on the report rather than on its 30s fallback poll.
    let _ = app.emit("device-report", &caller.id);
    Ok(StatusCode::OK)
}

/// v0.30.3 (D2): `DELETE /devices/me` — the phone's **Disconnect**, revoking itself.
///
/// Keyed by `CallerDevice`, so it can only ever revoke the device whose token made the
/// request; there is no id in the path to get wrong or to aim at another phone. Without
/// it a phone could only forget its own token, leaving a live row on the desktop that
/// still counts toward `max_devices` — at a limit of 1, a phone that disconnected itself
/// could not pair again until someone found the leftover row.
pub(crate) async fn revoke_self(
    State(app): State<AppHandle>,
    axum::Extension(caller): axum::Extension<CallerDevice>,
) -> Result<StatusCode, ApiError> {
    let now = crate::commands::objects::now_ms();
    // v0.32 (D4): through `revoke_gated` like every other revoke. The row is revoked, so
    // nothing authenticates as this device from here on, its token trips now, and the 204
    // waits until none of its writes outside the database is still in flight (off the
    // runtime, since that wait blocks). Closing its connections waits a moment, or the
    // close would race this very 204 off the wire and the phone would see a dropped
    // connection instead of its Disconnect succeeding.
    let (revoking, cancel, id) = (app.clone(), caller.cancel.clone(), caller.id.clone());
    tokio::task::spawn_blocking(move || {
        crate::pairing::revoke_gated(
            revoking.state::<AppState>().inner(),
            |conn| crate::pairing::revoke_device_core(conn, &id, now),
            |_| cancel.cancel(),
        )
    })
    .await
    .map_err(|e| ApiError::from(e.to_string()))??;
    let id = caller.id.clone();
    tokio::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
        crate::pairing::after_revoke(&app, std::slice::from_ref(&id));
    });
    Ok(StatusCode::NO_CONTENT)
}

/// How long a parked long-poll waits before answering "nothing".
///
/// Under a minute on purpose: many mobile networks and proxies drop an idle
/// connection at 60s, and a timeout the *server* controls returns a clean empty list
/// where a dropped socket returns an error the phone would have to classify.
pub(crate) const COMMAND_POLL_SECS: u64 = 25;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CommandsResponse {
    commands: Vec<super::presence::DeviceCommand>,
}

/// D3/D4: an ordinary authenticated GET that blocks. Being ordinary is the point —
/// it rides whatever HTTP transport exists, so v0.22's native pinned-HTTPS module
/// (ADR-0033 D8) carries it unchanged, where a WebSocket would need a second pinning
/// path of its own.
///
/// While parked this holds **no database lock**: `auth_middleware` takes and releases
/// it before `next.run`, and holding one across a 25-second await would serialise
/// every other request in the app behind this one.
pub(crate) async fn device_commands(
    State(app): State<AppHandle>,
    axum::Extension(caller): axum::Extension<CallerDevice>,
) -> Json<CommandsResponse> {
    let (rx, _registration) = super::presence::register(&app, &caller.id);
    // `_registration` is the RAII guard. It must live to the end of this function:
    // dropping it early — or never creating it — leaves the device marked connected
    // after the request is gone, which is what makes the desktop's "Sync now" lie.
    //
    // v0.32 (D4): a revoke ends the park at once, as well as closing the connection.
    let commands = tokio::select! {
        waited = tokio::time::timeout(std::time::Duration::from_secs(COMMAND_POLL_SECS), rx) => match waited {
            // A command arrived.
            Ok(Ok(cmd)) => vec![cmd],
            // Timed out, or this park was displaced by a newer one (D5). Both mean "go
            // away with nothing" — the phone reconnects either way.
            _ => vec![],
        },
        () = caller.cancel.cancelled() => vec![],
    };
    Json(CommandsResponse { commands })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// v0.31.1: `PatchRequest` flattens `ObjectPatch`, and a flattened field goes
    /// through serde's buffered path — check the double option survives it, so the
    /// HTTP route clears a title on `null` exactly like the IPC command.
    #[test]
    fn v0_31_1_the_http_patch_body_can_clear_a_title() {
        let clear: PatchRequest = serde_json::from_str(r#"{ "title": null, "modifiedAt": 5 }"#).unwrap();
        assert_eq!(clear.patch.title, Some(None));
        let absent: PatchRequest = serde_json::from_str(r#"{ "modifiedAt": 5 }"#).unwrap();
        assert_eq!(absent.patch.title, None);
        let set: PatchRequest = serde_json::from_str(r#"{ "title": "x", "modifiedAt": 5 }"#).unwrap();
        assert_eq!(set.patch.title, Some(Some("x".to_string())));
    }

    /// v0.31.11 (ADR-0050): the `/health` body carries the mode under the name and
    /// with the spellings the phone reads. The handler itself needs a running app;
    /// this pins what it serialises.
    #[test]
    fn v0_31_11_health_carries_the_transcription_mode() {
        use crate::vault::TranscriptionMode;
        for (mode, spelled) in [
            (TranscriptionMode::Both, "both"),
            (TranscriptionMode::Phone, "phone"),
            (TranscriptionMode::Desktop, "desktop"),
        ] {
            let body = serde_json::to_value(HealthResponse {
                ok: true,
                vault_id: "v".to_string(),
                version: "0.0.0".to_string(),
                server_time: 1,
                pending_jobs: 0,
                desktop_name: None,
                transcription_mode: mode,
                transcription_mode_changed_at: 4242,
                iroh_addrs: vec![],
                relay_url: None,
            })
            .unwrap();
            assert_eq!(body["transcriptionMode"], spelled);
            // v0.31.22: the phone compares this with its own pending change.
            assert_eq!(body["transcriptionModeChangedAt"], 4242);
        }
    }
    /// v0.31.21: the upload goes to disk a chunk at a time, and the cap is counted across
    /// the whole body. A per-chunk check would pass this and still let a 200 MB body
    /// through in 64 KB pieces, which is the bug the streaming rewrite could have shipped.
    #[tokio::test]
    async fn v0_31_21_a_streamed_body_lands_on_disk() {
        let dir = std::env::temp_dir().join(format!("tsr-upload-{}", uuid::Uuid::now_v7()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("payload.bin");

        let total = stream_to_file(Body::from(b"hello phone".to_vec()), &path, 1024, std::time::Duration::from_secs(5), &Default::default(), write_part).await.unwrap();
        assert_eq!(total, 11);
        assert_eq!(std::fs::read(&path).unwrap(), b"hello phone");
        std::fs::remove_dir_all(&dir).ok();
    }

    #[tokio::test]
    async fn v0_31_21_a_body_over_the_cap_is_refused_while_it_reads() {
        let dir = std::env::temp_dir().join(format!("tsr-upload-{}", uuid::Uuid::now_v7()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("payload.bin");

        let err = stream_to_file(Body::from(vec![7u8; 200]), &path, 100, std::time::Duration::from_secs(5), &Default::default(), write_part).await.err().unwrap();
        assert_eq!(err.0, StatusCode::PAYLOAD_TOO_LARGE);
        std::fs::remove_dir_all(&dir).ok();
    }

    #[tokio::test]
    async fn v0_31_21_the_cap_counts_every_chunk_together() {
        let dir = std::env::temp_dir().join(format!("tsr-upload-{}", uuid::Uuid::now_v7()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("payload.bin");

        // Three chunks, each well under the cap, 150 bytes in all.
        let chunks: Vec<Result<axum::body::Bytes, std::io::Error>> =
            (0..3).map(|_| Ok(axum::body::Bytes::from(vec![1u8; 50]))).collect();
        let body = Body::from_stream(futures_util::stream::iter(chunks));
        let err = stream_to_file(body, &path, 100, std::time::Duration::from_secs(5), &Default::default(), write_part).await.err().unwrap();
        assert_eq!(err.0, StatusCode::PAYLOAD_TOO_LARGE, "the cap must be the body's total, not a chunk's");

        // 150 bytes fits when the cap allows it, so the refusal above is the cap talking.
        let chunks: Vec<Result<axum::body::Bytes, std::io::Error>> =
            (0..3).map(|_| Ok(axum::body::Bytes::from(vec![1u8; 50]))).collect();
        let body = Body::from_stream(futures_util::stream::iter(chunks));
        assert_eq!(stream_to_file(body, &path, 1000, std::time::Duration::from_secs(5), &Default::default(), write_part).await.unwrap(), 150);
        std::fs::remove_dir_all(&dir).ok();
    }

    /// v0.32 (Stage B review, round 3): what gating the `.part` writes costs. A 200 MB body
    /// in 64 KiB chunks goes to disk the pre-round-3 way (a `tokio::fs::File`, one
    /// `write_all` per chunk) and the gated way (`write_part` in `PART_WRITE_BATCH` batches,
    /// each behind `write_while_paired`'s gate and paired check). Ignored: it measures, it
    /// doesn't check. Run it with
    /// `cargo test --lib v0_32_bench_part_writes -- --ignored --nocapture`.
    #[tokio::test(flavor = "multi_thread")]
    #[ignore]
    async fn v0_32_bench_part_writes() {
        use tokio::io::AsyncWriteExt;
        const CHUNKS: usize = 3200; // 200 MiB in 64 KiB pieces
        let piece = axum::body::Bytes::from(vec![7u8; 64 * 1024]);
        let body = || {
            let chunks: Vec<Result<axum::body::Bytes, std::io::Error>> = (0..CHUNKS).map(|_| Ok(piece.clone())).collect();
            Body::from_stream(futures_util::stream::iter(chunks))
        };
        let vault = crate::test_support::TestVault::new();
        let key = iroh::SecretKey::generate().public();
        let (device, _) = crate::pairing::register_device_core(&vault.conn, "Phone", "android", &key.to_string(), 1).unwrap();
        let state = std::sync::Arc::new(AppState::new());
        *state.db.lock().unwrap() = Some(crate::db::open(&vault.vault_path().join("test.db")).unwrap());
        let caller = CallerDevice { id: device.id, key, cancel: Default::default() };
        let dir = vault.vault_path().join("attachments");
        std::fs::create_dir_all(&dir).unwrap();
        let mb = (CHUNKS * 64 * 1024) as f64 / (1024.0 * 1024.0);

        for round in 0..3 {
            let path = dir.join(format!("old-{round}.part"));
            let started = std::time::Instant::now();
            let mut file = tokio::fs::File::create(&path).await.unwrap();
            let mut stream = body().into_data_stream();
            while let Some(chunk) = stream.next().await {
                file.write_all(&chunk.unwrap()).await.unwrap();
            }
            file.flush().await.unwrap();
            drop(file);
            let old = started.elapsed();
            std::fs::remove_file(&path).unwrap();

            let path = dir.join(format!("new-{round}.part"));
            let gated = {
                let (state, caller) = (state.clone(), caller.clone());
                move |file: &mut Option<std::fs::File>, path: &std::path::Path, chunks: &[axum::body::Bytes]| {
                    write_while_paired(&state, &caller, || write_part(file, path, chunks))
                }
            };
            let started = std::time::Instant::now();
            let total = stream_to_file(body(), &path, u64::MAX, std::time::Duration::from_secs(30), &caller.cancel, gated)
                .await
                .unwrap();
            let new = started.elapsed();
            assert_eq!(total, (CHUNKS * 64 * 1024) as u64);
            assert_eq!(std::fs::metadata(&path).unwrap().len(), total);
            std::fs::remove_file(&path).unwrap();

            println!(
                "round {round}: tokio::fs per chunk {:.0} ms ({:.0} MiB/s), gated batches {:.0} ms ({:.0} MiB/s)",
                old.as_secs_f64() * 1000.0,
                mb / old.as_secs_f64(),
                new.as_secs_f64() * 1000.0,
                mb / new.as_secs_f64(),
            );
        }
        *state.db.lock().unwrap() = None;
    }

    /// v0.32 (D4): the phone's transcription-mode write against a revoke. `config.json` and
    /// its mirror sit outside the database, so the write is ordered against a revoke by the
    /// revoke gate (`write_while_paired`, `pairing::revoke_gated`), never by holding the
    /// database lock across the files (Stage B review, round 2).
    mod mode_write {
        use super::super::*;
        use crate::test_support::TestVault;
        use crate::vault::{set_transcription_mode_at, StoredMode, TranscriptionMode};
        use std::path::Path;
        use std::sync::mpsc;
        use std::time::Duration;

        /// Long enough for a revoke that isn't held back to have returned.
        const BRIEF: Duration = Duration::from_millis(300);
        /// A bound on every wait that should succeed, so a regression fails instead of hanging.
        const LONG: Duration = Duration::from_secs(10);

        /// A paired phone: the `AppState` the server shares (its database and revoke gate),
        /// the `CallerDevice` `auth_middleware` hands its request, a `config.json` with the
        /// default mode, and where the Vault mirror of it goes.
        struct Phone {
            state: AppState,
            caller: CallerDevice,
            path: PathBuf,
            mirror: PathBuf,
        }

        /// The Vault comes back separately because its `Connection` isn't `Sync`, and the
        /// tests share `&Phone`'s parts across threads. Bind it first (`let (_vault, phone)`),
        /// so the phone's connection closes before the Vault's folder is deleted.
        fn paired_phone() -> (TestVault, Phone) {
            let vault = TestVault::new();
            let key = iroh::SecretKey::generate().public();
            let (device, _) =
                crate::pairing::register_device_core(&vault.conn, "Phone", "android", &key.to_string(), 1).unwrap();
            let state = AppState::new();
            *state.db.lock().unwrap() = Some(crate::db::open(&vault.vault_path().join("test.db")).unwrap());
            let path = vault.vault_path().join("config.json");
            std::fs::write(&path, r#"{"vaultPath":"C:/vault","serverEnabled":true}"#).unwrap();
            let mirror = vault.vault_path().join(crate::vault::VAULT_CONFIG_MIRROR);
            let caller = CallerDevice { id: device.id, key, cancel: Default::default() };
            (vault, Phone { state, caller, path, mirror })
        }

        /// The revoke as every revoke path runs it (`pairing::revoke_gated`): the row, then the
        /// request's token, then the wait for the phone's writes still in flight.
        fn revoke(state: &AppState, caller: &CallerDevice) {
            crate::pairing::revoke_gated(
                state,
                |conn| crate::pairing::revoke_device_core(conn, &caller.id, 2),
                |_| caller.cancel.cancel(),
            )
            .unwrap();
        }

        fn paired(state: &AppState, caller: &CallerDevice) -> bool {
            crate::server::still_paired(state.db.lock().unwrap().as_ref().unwrap(), caller)
        }

        /// The phone's mode write, stuck inside its mirror write the way a hung Vault drive
        /// would stick it: `config.json` is written, then the mirror waits for `release`
        /// before it writes. `entered` says the write got that far.
        fn stalled_write(
            state: &AppState,
            caller: &CallerDevice,
            path: &Path,
            mirror: &Path,
            entered: mpsc::Sender<()>,
            release: mpsc::Receiver<()>,
        ) -> Result<StoredMode, ApiError> {
            write_while_paired(state, caller, || {
                set_transcription_mode_at(path, TranscriptionMode::Desktop, 10, |_| {
                    entered.send(()).unwrap();
                    release.recv_timeout(LONG).expect("the test never released the write");
                    std::fs::write(mirror, b"mirrored").unwrap();
                })
                .map_err(ApiError::from)
            })
        }

        /// `cond`, polled for up to `LONG`.
        fn eventually(cond: impl Fn() -> bool) -> bool {
            let until = std::time::Instant::now() + LONG;
            while std::time::Instant::now() < until {
                if cond() {
                    return true;
                }
                std::thread::sleep(Duration::from_millis(10));
            }
            false
        }

        /// A phone's mode write stuck on a hung Vault drive holds no database lock, so the
        /// rest of the app (the desktop's screens, every other phone request, a revoke's row)
        /// goes on. Fix round r1 held the database lock across the files, and every database
        /// user waited on the drive.
        #[test]
        fn v0_32_a_stalled_mode_write_leaves_the_database_free() {
            let (_vault, phone) = paired_phone();
            let Phone { state, caller, path, mirror } = &phone;
            let (entered_tx, entered) = mpsc::channel();
            let (release, release_rx) = mpsc::channel();
            let (free, stored) = std::thread::scope(|s| {
                let writer = s.spawn(move || stalled_write(state, caller, path, mirror, entered_tx, release_rx));
                entered.recv_timeout(LONG).expect("the write never reached its mirror");
                let free = match state.db.try_lock() {
                    Ok(guard) => {
                        let conn = guard.as_ref().unwrap();
                        conn.query_row("SELECT COUNT(*) FROM devices", [], |r| r.get::<_, i64>(0)).unwrap() == 1
                    }
                    Err(_) => false,
                };
                release.send(()).unwrap();
                (free, writer.join().unwrap())
            });
            assert!(free, "the database lock was held while the phone's write waited on the drive");
            assert!(stored.unwrap().changed);
            assert!(mirror.exists());
        }

        /// The user presses Disconnect while the phone's mode write is stuck on its drive.
        /// The revoke takes effect at once (the row is revoked while the write still waits),
        /// but it returns only once the write has landed, mirror included, so nothing is
        /// written for the phone after it returns. Then the phone's next change is a 401 and
        /// `config.json` keeps its bytes.
        #[test]
        fn v0_32_a_revoke_during_a_stalled_mode_write_returns_after_it_lands() {
            let (_vault, phone) = paired_phone();
            let Phone { state, caller, path, mirror } = &phone;
            let (entered_tx, entered) = mpsc::channel();
            let (release, release_rx) = mpsc::channel();
            let (returned_tx, returned) = mpsc::channel();
            let (row_landed, returned_early, stored) = std::thread::scope(|s| {
                let writer = s.spawn(move || stalled_write(state, caller, path, mirror, entered_tx, release_rx));
                entered.recv_timeout(LONG).expect("the write never reached its mirror");
                s.spawn(move || {
                    revoke(state, caller);
                    // What the next request would find the moment the revoke returns.
                    returned_tx.send(mirror.exists()).unwrap();
                });
                let row_landed = eventually(|| !paired(state, caller));
                let returned_early = returned.recv_timeout(BRIEF).is_ok();
                release.send(()).unwrap();
                (row_landed, returned_early, writer.join().unwrap())
            });
            assert!(row_landed, "the revoke's row waited for the stalled write");
            assert!(!returned_early, "the revoke returned while the phone's write was still in flight");
            let stored = stored.expect("the write passed its check before the revoke, so it lands");
            assert!(stored.changed);
            assert_eq!(stored.mode, TranscriptionMode::Desktop);
            assert!(returned.recv_timeout(LONG).expect("the revoke never returned"), "the mirror landed first");

            let bytes = std::fs::read(path).unwrap();
            let refused = write_while_paired(state, caller, || {
                set_transcription_mode_at(path, TranscriptionMode::Phone, 20, |_| panic!("no mirror either"))
                    .map_err(ApiError::from)
            })
            .err()
            .expect("refused");
            assert_eq!(refused.0, StatusCode::UNAUTHORIZED);
            assert_eq!(refused.1, crate::server::NO_LONGER_PAIRED);
            assert_eq!(std::fs::read(path).unwrap(), bytes, "config.json unchanged after the revoke");
        }

        /// A revoke started between the check and the write (fix round r1's interleaving).
        /// Its row lands, but it can't return until the write is in.
        #[test]
        fn v0_32_a_revoke_between_the_mode_check_and_its_write_waits_for_the_write() {
            let (_vault, phone) = paired_phone();
            let Phone { state, caller, path, .. } = &phone;
            let (stored, revoke_returned_first) = std::thread::scope(|s| {
                write_while_paired(state, caller, || {
                    let (done, returned) = mpsc::channel();
                    s.spawn(move || {
                        revoke(state, caller);
                        let _ = done.send(());
                    });
                    let revoke_returned_first = returned.recv_timeout(BRIEF).is_ok();
                    let stored =
                        set_transcription_mode_at(path, TranscriptionMode::Desktop, 10, |_| {}).map_err(ApiError::from)?;
                    Ok((stored, revoke_returned_first))
                })
                .unwrap()
            });
            assert!(!revoke_returned_first, "the revoke returned before the setting was written");
            assert!(stored.changed);
            assert_eq!(stored.mode, TranscriptionMode::Desktop);
            assert!(!paired(state, caller), "the revoke landed");
        }

        /// A revoke that lands after the request was authenticated and before its check
        /// (only the row written so far, the token not yet tripped): 401, nothing written.
        #[test]
        fn v0_32_a_mode_change_from_a_revoked_row_writes_nothing() {
            let (_vault, phone) = paired_phone();
            let Phone { state, caller, path, .. } = &phone;
            crate::pairing::revoke_device_core(state.db.lock().unwrap().as_ref().unwrap(), &caller.id, 2).unwrap();
            let bytes = std::fs::read(path).unwrap();
            let refused = write_while_paired(state, caller, || {
                set_transcription_mode_at(path, TranscriptionMode::Phone, 20, |_| {}).map_err(ApiError::from)
            })
            .err()
            .expect("refused");
            assert_eq!(refused.0, StatusCode::UNAUTHORIZED);
            assert_eq!(std::fs::read(path).unwrap(), bytes);
        }
    }

    /// v0.32 (D4, Stage B review round 2): the phone's writes outside the database run inside
    /// `write_while_paired`, under the revoke gate, and the upload's rename runs before the
    /// commit takes the database lock, not under it. Either written another way compiles and
    /// passes every runtime test that doesn't stall a drive: outside the gate, a revoke can
    /// return before the write lands; under the database lock, a hung Vault drive stalls every
    /// database user. Test modules and comments are skipped.
    #[test]
    fn v0_32_the_phones_file_writes_hold_the_revoke_gate() {
        let text = include_str!("handlers.rs");
        let live = text.split("#[cfg(test)]").next().unwrap();
        let code: Vec<&str> = live.lines().filter(|l| !l.trim_start().starts_with("//")).collect();
        // `write_part` is the upload's `.part` writes (Stage B review, round 3): every use but
        // its definition, so passing it bare to `stream_to_file`, ungated, is caught too.
        let writes = ["std::fs::rename(", "crate::vault::set_transcription_mode(", "write_config", "mutate_config", "write_part"];
        let mut found = 0;
        let mut offenders = Vec::new();
        for (i, line) in code.iter().enumerate() {
            if !writes.iter().any(|w| line.contains(w)) || line.contains("fn write_part(") {
                continue;
            }
            found += 1;
            let opened = code[..i].iter().rposition(|l| l.contains("write_while_paired("));
            match opened {
                Some(at) if i - at <= 4 => {
                    if code[at..i].iter().any(|l| l.contains(".db.lock()")) {
                        offenders.push(format!("under the database lock: {}", line.trim()));
                    }
                }
                _ => offenders.push(format!("outside write_while_paired: {}", line.trim())),
            }
        }
        assert_eq!(found, 3, "the scan should find the mode write, the upload's .part writes and its rename");
        assert!(offenders.is_empty(), "phone file writes not ordered by the revoke gate: {offenders:#?}");
    }
}
