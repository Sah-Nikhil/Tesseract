//! Endpoint handlers — each is a thin adapter (extract → lock → call the shared
//! `core` fn from step 1 → respond) per D11. No business logic lives here.

use crate::models::{
    ApproveOptions, Attachment, IncomingObject, ObjectPatch, TesseractObject,
};
use crate::vault::AppState;
use axum::body::Body;
use axum::extract::{Path, Query, State};
use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use futures_util::StreamExt;
use std::collections::HashMap;
use std::path::PathBuf;
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::AsyncWriteExt;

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
    /// v0.37.1 round 10 (ADR-0059): the sync protocol this desktop speaks. A phone that knows
    /// the field syncs only when it equals its own; one that finds it missing (every desktop
    /// before this) pauses and asks for the desktop to be updated.
    sync_protocol: u32,
    server_time: i64,
    pending_jobs: i64,
    /// v0.25 D6: whether the cleartext local-network fallback is still on.
    ///
    /// The phone reads it here, at resolve time, so it can refuse a remote search
    /// **before composing one**. Learning it from the `/search` response instead would
    /// be a refusal issued after the query had already crossed the wire — which is the
    /// only thing the gate is trying to stop. See `search::remote_search_allowed`.
    lan_fallback_enabled: bool,
    /// v0.30.3: this machine's name, so a phone paired before v0.30.3 learns it on its
    /// next probe instead of only at pairing time. Authenticated like the rest of
    /// `/health`, so only a paired phone ever sees it.
    desktop_name: Option<String>,
    /// v0.31.11 (ADR-0050): who transcribes a phone memo, `"phone"` or `"desktop"`
    /// (v0.37.2, ADR-0061: never the retired `"both"`). The phone reads it on every probe
    /// and adopts it unless it holds a change of its own still to send
    /// (`PUT /settings/transcription-mode`). An older phone adopts `"phone"` from it, which
    /// is its migration off Both.
    transcription_mode: crate::vault::TranscriptionMode,
    /// v0.31.22: when that mode was chosen, epoch ms. The phone compares it with the time
    /// of its own pending change and the newer one wins, instead of the phone's winning
    /// just because it arrives last.
    transcription_mode_changed_at: u64,
    /// v0.37 (ADR-0058, 2026-12-08): when an incomplete phone transcript is kept as it is
    /// (`"1h"` … `"never"`), and when that was chosen. The phone adopts it like the mode.
    partial_accept_after: String,
    partial_accept_after_changed_at: u64,
    /// v0.37.1 (ADR-0060, 2026-12-10): the script a Hindi transcript is shown in (`"latin"` or
    /// `"devanagari"`), and when that was chosen. The phone adopts it like the mode.
    hindi_script: String,
    hindi_script_changed_at: u64,
}

pub(crate) async fn health(State(app): State<AppHandle>) -> Result<Json<HealthResponse>, ApiError> {
    let vault_id = crate::vault::ensure_vault_id(&app)?;
    let cfg = crate::vault::read_config(&app).ok_or("vault not initialized".to_string())?;
    let state = app.state::<AppState>();
    let guard = state.db.lock().unwrap();
    let conn = guard.as_ref().ok_or("vault not initialized".to_string())?;
    let pending_jobs = crate::jobs::pending_count_core(conn)?;
    Ok(Json(HealthResponse {
        ok: true,
        vault_id,
        version: env!("CARGO_PKG_VERSION").to_string(),
        sync_protocol: super::compat::SYNC_PROTOCOL,
        server_time: crate::commands::objects::now_ms(),
        pending_jobs,
        lan_fallback_enabled: cfg.allow_lan_fallback,
        desktop_name: super::desktop_name(),
        transcription_mode: cfg.transcription_mode,
        transcription_mode_changed_at: cfg.transcription_mode_changed_at,
        partial_accept_after: cfg.partial_accept_after.clone(),
        partial_accept_after_changed_at: cfg.partial_accept_after_changed_at,
        hindi_script: cfg.hindi_script.clone(),
        hindi_script_changed_at: cfg.hindi_script_changed_at,
    }))
}

// --- PUT /settings/partial-accept-after (v0.37, ADR-0058 2026-12-08 amendment) ---

/// The phone changing when an incomplete transcript is kept as it is. The same shape and
/// conflict rule as `PUT /settings/transcription-mode`: the body is checked by the pure
/// `vault::partial_accept_after_from_body` (one `400` for every bad body), the newer change
/// wins, and the answer is the value that won.
pub(crate) async fn set_partial_accept_after(
    State(app): State<AppHandle>,
    body: axum::body::Bytes,
) -> Result<Json<StoredPartialAcceptAfterResponse>, ApiError> {
    let (value, changed_at) = crate::vault::partial_accept_after_from_body(&body)
        .map_err(|e| ApiError(StatusCode::BAD_REQUEST, e))?;
    let changed_at = changed_at.unwrap_or_else(|| crate::commands::objects::now_ms() as u64);
    let stored = crate::vault::set_partial_accept_after(&app, &value, changed_at)?;
    if stored.changed {
        let _ = app.emit(crate::vault::SETTINGS_CHANGED_EVENT, ());
    }
    Ok(Json(StoredPartialAcceptAfterResponse { value: stored.value, changed_at: stored.changed_at }))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StoredPartialAcceptAfterResponse {
    value: String,
    changed_at: u64,
}

// --- PUT /settings/hindi-script (v0.37.1, ADR-0060 2026-12-10 amendment) ---

/// The phone changing the script Hindi transcripts are shown in. The same shape and conflict
/// rule as `PUT /settings/transcription-mode`; a change that wins re-derives every memo that
/// follows the setting (`vault::set_hindi_script`), on this desktop's copy only.
pub(crate) async fn set_hindi_script(
    State(app): State<AppHandle>,
    body: axum::body::Bytes,
) -> Result<Json<StoredHindiScriptResponse>, ApiError> {
    let (value, changed_at) =
        crate::vault::hindi_script_from_body(&body).map_err(|e| ApiError(StatusCode::BAD_REQUEST, e))?;
    let changed_at = changed_at.unwrap_or_else(|| crate::commands::objects::now_ms() as u64);
    let stored = crate::vault::set_hindi_script(&app, &value, changed_at)?;
    if stored.changed {
        let _ = app.emit(crate::vault::SETTINGS_CHANGED_EVENT, ());
    }
    Ok(Json(StoredHindiScriptResponse { value: stored.value, changed_at: stored.changed_at }))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StoredHindiScriptResponse {
    value: String,
    changed_at: u64,
}

// --- GET / PUT /romanize-overrides (v0.37.1 round 3, ADR-0060 2026-12-12 amendment) ---

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RomanizeOverridesBody {
    overrides: Vec<crate::ai::romanize::RomanizeOverride>,
}

/// The phone reads every learned spelling on each sync (a small table).
pub(crate) async fn list_romanize_overrides(State(app): State<AppHandle>) -> Result<Json<RomanizeOverridesBody>, ApiError> {
    let state = app.state::<AppState>();
    let guard = state.db.lock().unwrap();
    let conn = guard.as_ref().ok_or("vault not initialized".to_string())?;
    Ok(Json(RomanizeOverridesBody { overrides: crate::ai::romanize::list_overrides(conn)? }))
}

/// The phone sends the spellings it learned and (round 6) the ones it deleted; per word the
/// newer `updatedAt` wins. Round 6: no memo is re-derived (learned spellings apply to new memos
/// only); a change tells the desktop's UI, so an open Settings list refreshes (review N-2).
/// Answers with every spelling and tombstone.
pub(crate) async fn put_romanize_overrides(
    State(app): State<AppHandle>,
    Json(body): Json<RomanizeOverridesBody>,
) -> Result<Json<RomanizeOverridesBody>, ApiError> {
    let state = app.state::<AppState>();
    let mut changed = false;
    let overrides = {
        let guard = state.db.lock().unwrap();
        let conn = guard.as_ref().ok_or("vault not initialized".to_string())?;
        crate::ai::romanize::merge_overrides_notify(conn, &body.overrides, &mut || changed = true)?
    };
    if changed {
        let _ = app.emit(crate::vault::SETTINGS_CHANGED_EVENT, ());
    }
    Ok(Json(RomanizeOverridesBody { overrides }))
}

// --- PUT /settings/transcription-mode (v0.31.11, ADR-0050) ---

/// The phone changing who transcribes its memos. The desktop stays the source of
/// truth: this writes `config.json`, and `/health` serves the new value back.
///
/// The body is taken as bytes and checked by `vault::transcription_mode_from_body`,
/// a pure function with a test, so every malformed body is one `400` and nothing is
/// written. No database lock is taken, and nothing is awaited.
///
/// The event is what makes an open Settings screen show the new value; without it
/// the pane would keep the old one until something else refetched settings.
pub(crate) async fn set_transcription_mode(
    State(app): State<AppHandle>,
    body: axum::body::Bytes,
) -> Result<Json<StoredModeResponse>, ApiError> {
    let (mode, changed_at) = crate::vault::transcription_mode_from_body(&body)
        .map_err(|e| ApiError(StatusCode::BAD_REQUEST, e))?;
    // v0.31.22: a phone older than this phase sends no `changedAt`. Stamping its arrival
    // keeps that phone's behaviour as it was — its change wins unless the desktop is
    // changed after the request lands.
    let changed_at = changed_at.unwrap_or_else(|| crate::commands::objects::now_ms() as u64);
    let stored = crate::vault::set_transcription_mode(&app, mode, changed_at)?;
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
pub(crate) async fn pair(
    State(app): State<AppHandle>,
    axum::extract::ConnectInfo(remote): axum::extract::ConnectInfo<std::net::SocketAddr>,
    Json(req): Json<PairRequest>,
) -> Result<Json<PairResponse>, ApiError> {
    let cfg = crate::vault::read_config(&app).ok_or("vault not initialized".to_string())?;

    // D11: never raise a prompt for something that must then be refused.
    {
        let state = app.state::<AppState>();
        let guard = state.db.lock().unwrap();
        let conn = guard.as_ref().ok_or("vault not initialized".to_string())?;
        if crate::pairing::cap_reached(conn, cfg.max_devices).map_err(|e| e.to_string())? {
            return Err(ApiError(
                StatusCode::CONFLICT,
                format!(
                    "This Vault already has its maximum of {} paired device(s). Revoke one in \
                     Settings → Phone sync, or raise the limit, then scan again.",
                    cfg.max_devices
                ),
            ));
        }
    }

    // D7: one at a time. A queue would be machinery for a situation a single-user
    // Vault does not produce.
    if app.state::<AppState>().pending_pair.lock().unwrap().is_some() {
        return Err(ApiError(
            StatusCode::CONFLICT,
            "Another device is already waiting for approval on the desktop.".into(),
        ));
    }

    // D1/D4: the code gate. Scoped so the lock is released before the await below.
    {
        let state = app.state::<AppState>();
        let mut slot = state.pairing_code.lock().unwrap();
        let Some(code) = slot.as_mut() else {
            return Err(ApiError(
                StatusCode::UNAUTHORIZED,
                "No pairing code is active. Open Settings → Phone sync on the desktop and \
                 choose Show pairing code."
                    .into(),
            ));
        };
        let now = crate::commands::objects::now_ms();
        if let Err(e) = code.claim(&req.code, now) {
            return Err(claim_error(e));
        }
    }

    let request_id = uuid::Uuid::now_v7().to_string();
    let (tx, rx) = tokio::sync::oneshot::channel::<bool>();
    let device_name = req.device_name.trim().to_string();
    {
        let state = app.state::<AppState>();
        *state.pending_pair.lock().unwrap() = Some(crate::pairing::PendingPairing {
            request_id: request_id.clone(),
            device_name: device_name.clone(),
            platform: req.platform.clone(),
            remote_addr: remote.ip().to_string(),
            responder: tx,
        });
    }

    // D8: the app outlives its window since v0.19.7 (ADR-0026). An approval dialog
    // emitted into a hidden webview is a request that silently times out, so the
    // window is brought forward *before* the event — the frontend must be there to
    // receive it.
    crate::tray::show_main_window(&app);
    let _ = app.emit(
        "pairing-request",
        crate::pairing::PairingRequest {
            request_id: request_id.clone(),
            device_name: device_name.clone(),
            platform: req.platform.clone(),
            remote_addr: remote.ip().to_string(),
        },
    );

    let waited = tokio::time::timeout(
        std::time::Duration::from_secs(crate::pairing::APPROVAL_TIMEOUT_SECS),
        rx,
    )
    .await;

    // Clear the slot whichever way this went. A timed-out request that left its
    // pending entry behind would block every later attempt until a restart, and the
    // dialog would still be on screen answering nothing.
    {
        let state = app.state::<AppState>();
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
            let _ = app.emit("pairing-request-expired", &request_id);
            return Err(ApiError(
                StatusCode::REQUEST_TIMEOUT,
                "Nobody approved this request on the desktop in time. Try again.".into(),
            ));
        }
    }

    let vault_id = crate::vault::ensure_vault_id(&app)?;
    let now = crate::commands::objects::now_ms();
    let (device, token) = {
        let state = app.state::<AppState>();
        let guard = state.db.lock().unwrap();
        let conn = guard.as_ref().ok_or("vault not initialized".to_string())?;
        crate::pairing::register_device_core(conn, &device_name, &req.platform, now)
            .map_err(|e| e.to_string())?
    };
    let _ = app.emit("devices-changed", ());

    Ok(Json(PairResponse { token, device_id: device.id, vault_id, desktop_name: super::desktop_name() }))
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
    let page = list_objects_page(conn, since, since_id, limit, crate::commands::objects::now_ms())?;
    Ok(Json(page))
}

/// One pull page, with `serverTime` = `now` (the wall clock, read while the caller holds the
/// database lock). v0.37.2: split out of `list_objects` so a test can pull with a fixed clock
/// and see exactly which later writes the next pull (`since = serverTime`, exclusive) misses.
pub(crate) fn list_objects_page(
    conn: &rusqlite::Connection,
    since: i64,
    since_id: &str,
    limit: i64,
    now: i64,
) -> Result<ObjectsPage, String> {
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
    Ok(ObjectsPage { objects, server_time: now, next_cursor, next_cursor_id })
}

/// v0.36: every write route below runs its write through `announce::write_announced`, so
/// the desktop's screens hear about it (`objects-changed`) once the guard is released, and
/// only when the Object really changed. The write itself is a plain function over the
/// connection (`*_write`), which is what the `v0_36_` tests drive.
pub(crate) async fn create_object(
    State(app): State<AppHandle>,
    Json(input): Json<IncomingObject>,
) -> Result<Json<TesseractObject>, ApiError> {
    let state = app.state::<AppState>();
    let ids = [input.id.clone()];
    let obj = super::announce::write_announced(
        &state.db,
        &ids,
        |conn| create_object_write(conn, &input),
        super::announce::to_app(&app),
    )?;
    Ok(Json(obj))
}

pub(crate) fn create_object_write(conn: &Connection, input: &IncomingObject) -> Result<TesseractObject, ApiError> {
    Ok(crate::commands::objects::upsert_object_core(conn, input)?)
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
    Path(id): Path<String>,
    Json(req): Json<PatchRequest>,
) -> Result<Response, ApiError> {
    let state = app.state::<AppState>();
    let ids = [id.clone()];
    super::announce::write_announced(
        &state.db,
        &ids,
        |conn| patch_object_write(conn, &id, &req),
        super::announce::to_app(&app),
    )
}

pub(crate) fn patch_object_write(conn: &Connection, id: &str, req: &PatchRequest) -> Result<Response, ApiError> {
    let current = crate::commands::objects::fetch_one(conn, id)?;
    if current.modified_at > req.modified_at {
        return Ok(conflict_response(&current));
    }
    // v0.35 (ADR-0055): a Note version recorded by this edit says it came from the phone.
    let updated = crate::commands::objects::patch_object_core_from(
        conn,
        id,
        &req.patch,
        crate::commands::versions::VersionSource::Phone,
    )?;
    Ok(Json(updated).into_response())
}

// --- POST /objects/:id/trash (v0.45.1, ADR-0066) ---

/// `trashed: false` means there is no such Object here: purged already, or a capture whose
/// push hasn't arrived. Not a 404, which is what a desktop without this route answers, and the
/// phone has to tell the two apart (it keeps the delete and asks for an update only for that one).
#[derive(Debug, PartialEq, Eq, Serialize)]
pub(crate) struct TrashResponse {
    pub(crate) trashed: bool,
}

pub(crate) async fn trash_object(
    State(app): State<AppHandle>,
    Path(id): Path<String>,
) -> Result<Json<TrashResponse>, ApiError> {
    let state = app.state::<AppState>();
    let out = super::announce::write_announced_with(
        &state.db,
        |_| Ok(vec![id.clone()]),
        |conn| trash_object_write(conn, &id),
        super::announce::to_app(&app),
    )?;
    Ok(Json(out))
}

/// The desktop's own "Move to Trash". Sent again (the phone resends until it hears back), it
/// changes nothing: an Object already in the Trash keeps the day it went in.
///
/// A Custom Canvas is refused: `delete_object_core` takes everything on it along, and the phone
/// named one Object and can't show the rest.
pub(crate) fn trash_object_write(conn: &Connection, id: &str) -> Result<TrashResponse, ApiError> {
    let kind: Option<String> = conn
        .query_row("SELECT type FROM objects WHERE id = ?1", [id], |r| r.get(0))
        .optional()
        .map_err(|e| e.to_string())?;
    let Some(kind) = kind else {
        return Ok(TrashResponse { trashed: false });
    };
    // By its link as well as its type: the delete follows the link, whatever the type says.
    let hosts = crate::commands::canvas::canvas_of_host(conn, id).map_err(|e| e.to_string())?.is_some();
    if hosts || kind == "custom_canvas" {
        return Err(ApiError(
            StatusCode::UNPROCESSABLE_ENTITY,
            "a Canvas is deleted on the desktop, with everything on it".into(),
        ));
    }
    crate::db::in_savepoint(conn, || crate::commands::objects::delete_object_core(conn, id))?;
    Ok(TrashResponse { trashed: true })
}

// --- GET /objects/:id/versions, GET /objects/:id/versions/:versionId (v0.35, ADR-0055) ---

/// ADR-0055 amendment: every history route answers 403 `lan-fallback-is-cleartext` while
/// the unencrypted local-Wi-Fi fallback is on, exactly as `/search` does — same token
/// (`NOTE_HISTORY_BLOCKED_BY_LAN_FALLBACK` = `REMOTE_SEARCH_BLOCKED_BY_LAN_FALLBACK` in
/// `packages/shared`), checked before the database is touched.
pub(crate) fn history_gate(allow_lan_fallback: bool) -> Result<(), ApiError> {
    if crate::commands::versions::history_allowed(allow_lan_fallback) {
        Ok(())
    } else {
        Err(cleartext_refusal())
    }
}

/// The refusal `/search` and every history route send while the cleartext LAN fallback is
/// on: 403, `application/json`, `{"error":"lan-fallback-is-cleartext"}`. The phone matches
/// on this exact string (`REMOTE_SEARCH_BLOCKED_BY_LAN_FALLBACK` =
/// `NOTE_HISTORY_BLOCKED_BY_LAN_FALLBACK` in `packages/shared`), so it is a stable token,
/// not prose, built in one place so the routes can't drift apart. Both die with v0.22.
pub(crate) const CLEARTEXT_REFUSED: &str = "lan-fallback-is-cleartext";

pub(crate) fn cleartext_refusal() -> ApiError {
    ApiError(StatusCode::FORBIDDEN, CLEARTEXT_REFUSED.into())
}

/// The 409 for a stale write, shared by `PATCH /objects/:id` and the version restore: the
/// current row (the phone takes it, `ConflictError.current`) with the shared contract's
/// `ConflictResponse.error` alongside, as `application/json`. One builder, so the phone's
/// one 409 parser reads both routes the same way.
pub(crate) fn conflict_response(current: &TesseractObject) -> Response {
    let mut body = serde_json::to_value(current).unwrap_or_else(|_| serde_json::json!({}));
    if let Some(map) = body.as_object_mut() {
        map.insert(
            "error".to_string(),
            serde_json::Value::String("stale: the note changed since this device last saw it".to_string()),
        );
    }
    (StatusCode::CONFLICT, Json(body)).into_response()
}

fn history_gate_for(app: &AppHandle) -> Result<(), ApiError> {
    let cfg = crate::vault::read_config(app).ok_or("vault not initialized".to_string())?;
    history_gate(cfg.allow_lan_fallback)
}

/// v0.35 amendment: Tauri event after a phone restore, with the Note's id, so an open
/// History panel (and every Object view) refreshes at once instead of on its 15 s poll.
/// Mirrored as `NOTE_VERSIONS_CHANGED_EVENT` in `apps/desktop/src/lib/api.ts`.
pub(crate) const NOTE_VERSIONS_CHANGED_EVENT: &str = "note-versions-changed";

/// The answer to a phone restore: 200 with the row, 409 with the current row (as PATCH
/// answers a stale write), 410 for a Note in the Trash.
pub(crate) fn restore_response(outcome: crate::commands::versions::PhoneRestore) -> Result<Response, ApiError> {
    use crate::commands::versions::PhoneRestore;
    match outcome {
        PhoneRestore::Restored(row) => Ok(Json(row).into_response()),
        PhoneRestore::Stale(current) => Ok(conflict_response(&current)),
        PhoneRestore::Trashed => Err(ApiError(StatusCode::GONE, "this note is in the Trash".into())),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RestoreRequest {
    pub(crate) modified_at: i64,
}

/// `POST /objects/:id/versions/:versionId/restore` (ADR-0055 amendment): the phone restores
/// through the desktop's own restore (`versions::phone_restore_core`).
pub(crate) async fn restore_object_version(
    State(app): State<AppHandle>,
    Path((id, version_id)): Path<(String, String)>,
    Json(req): Json<RestoreRequest>,
) -> Result<Response, ApiError> {
    history_gate_for(&app)?;
    let state = app.state::<AppState>();
    let ids = [id.clone()];
    let outcome = super::announce::write_announced(
        &state.db,
        &ids,
        |conn| restore_object_version_write(conn, &id, &version_id, req.modified_at),
        super::announce::to_app(&app),
    )?;
    if matches!(outcome, crate::commands::versions::PhoneRestore::Restored(_)) {
        let _ = app.emit(NOTE_VERSIONS_CHANGED_EVENT, &id);
    }
    restore_response(outcome)
}

pub(crate) fn restore_object_version_write(
    conn: &Connection,
    id: &str,
    version_id: &str,
    client_modified_at: i64,
) -> Result<crate::commands::versions::PhoneRestore, ApiError> {
    Ok(crate::commands::versions::phone_restore_core(
        conn,
        id,
        version_id,
        client_modified_at,
        crate::commands::objects::now_ms(),
    )?)
}

/// A Note's history, newest first, without bodies. 404 for an unknown Object, a purged
/// one, or one that isn't a Note (`list_versions_core` says `"not found"`).
pub(crate) async fn list_object_versions(
    State(app): State<AppHandle>,
    Path(id): Path<String>,
) -> Result<Json<crate::commands::versions::ObjectVersionsResponse>, ApiError> {
    history_gate_for(&app)?;
    let state = app.state::<AppState>();
    let guard = state.db.lock().unwrap();
    let conn = guard.as_ref().ok_or("vault not initialized".to_string())?;
    let versions = crate::commands::versions::list_versions_core(conn, &id)?;
    Ok(Json(crate::commands::versions::ObjectVersionsResponse { versions }))
}

/// One version with its body. 404 unless it belongs to that Note.
pub(crate) async fn get_object_version(
    State(app): State<AppHandle>,
    Path((id, version_id)): Path<(String, String)>,
) -> Result<Json<crate::commands::versions::ObjectVersion>, ApiError> {
    history_gate_for(&app)?;
    let state = app.state::<AppState>();
    let guard = state.db.lock().unwrap();
    let conn = guard.as_ref().ok_or("vault not initialized".to_string())?;
    Ok(Json(crate::commands::versions::get_version_core(conn, &id, &version_id)?))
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
    Path(id): Path<String>,
    Json(options): Json<ApproveOptions>,
) -> Result<StatusCode, ApiError> {
    let state = app.state::<AppState>();
    // v0.36: the Objects the insight names (and those carrying a Tag it names), read under
    // the same guard as the approval.
    super::announce::write_announced_with(
        &state.db,
        |conn| super::announce::insight_object_ids(conn, &id),
        |conn| crate::insights::actions::approve_core(conn, &id, &options).map_err(ApiError::from),
        super::announce::to_app(&app),
    )?;
    Ok(StatusCode::OK)
}

pub(crate) async fn dismiss_insight(
    State(app): State<AppHandle>,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    {
        let state = app.state::<AppState>();
        let guard = state.db.lock().unwrap();
        let conn = guard.as_ref().ok_or("vault not initialized".to_string())?;
        crate::insights::actions::dismiss_core(conn, &id)?;
    }
    // v0.36 review (P3-2): an open desktop Insights screen drops the card at once (it has no
    // poll), and the rail badge recounts. After the guard, like every emit here.
    let _ = app.emit(INSIGHTS_CHANGED_EVENT, &id);
    Ok(StatusCode::OK)
}

/// v0.36 review (P3-2): the phone dismissed an insight; payload is its id. Mirrored as
/// `INSIGHTS_CHANGED_EVENT` in `apps/desktop/src/lib/api.ts`.
pub(crate) const INSIGHTS_CHANGED_EVENT: &str = "insights-changed";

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
/// (ADR-0032), so the `revoked_at IS NULL` filter in `auth_middleware` covers it — a
/// new route is exactly where that gets forgotten, and this one inherits it by
/// construction rather than by remembering.
///
/// Thin by design: clamp, gate, call `run_search_core`, project to ids. The ranking
/// itself is the desktop's one implementation (see that function's header).
pub(crate) async fn search(
    State(app): State<AppHandle>,
    Query(q): Query<HashMap<String, String>>,
) -> Result<Json<SearchResponse>, ApiError> {
    // D6: refuse while the cleartext LAN fallback is on. Checked before anything
    // touches the DB or the embedder — the point is that the query is not acted on.
    let cfg = crate::vault::read_config(&app).ok_or("vault not initialized".to_string())?;
    if !crate::search::remote_search_allowed(cfg.allow_lan_fallback) {
        return Err(cleartext_refusal());
    }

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
pub(crate) async fn put_attachment(
    State(app): State<AppHandle>,
    Path(id): Path<String>,
    headers: axum::http::HeaderMap,
    Query(q): Query<HashMap<String, String>>,
    body: Body,
) -> Result<Json<Attachment>, ApiError> {
    let object_id = q
        .get("objectId")
        .cloned()
        .ok_or_else(|| ApiError(StatusCode::BAD_REQUEST, "objectId query param required".into()))?;
    // v0.36.1: parameters dropped (`audio/ogg; codecs=opus` → `audio/ogg`): they are not
    // part of the file's type, and left in they became the file extension and failed its
    // check. `application/ogg` is stored as `audio/ogg` (see `upload_mime`).
    let mime = crate::commands::attachments::upload_mime(
        headers.get(header::CONTENT_TYPE).and_then(|v| v.to_str().ok()),
    );
    let state = app.state::<AppState>();
    let vault = state.vault.lock().unwrap().clone().ok_or("vault not initialized".to_string())?;
    // Refused before anything is read: a bad id or content type must not cost 200 MB of
    // disk first.
    let (rel, abs) = crate::commands::attachments::attachment_dest(&vault, &id, &mime)
        .map_err(|e| ApiError(StatusCode::BAD_REQUEST, e))?;

    // Unique per request, not `<id>.part`: two uploads of the same attachment can overlap
    // (a retry while an abandoned run's upload is still going), and sharing one temp file
    // would interleave their bytes into a file that then renames over the real one.
    let temp = abs.with_extension(format!("{}.part", uuid::Uuid::now_v7()));
    let idle = std::time::Duration::from_secs(crate::server::UPLOAD_IDLE_SECS);
    if let Err(e) = stream_to_file(body, &temp, crate::server::MAX_ATTACHMENT_BYTES, idle).await {
        let _ = tokio::fs::remove_file(&temp).await;
        return Err(e);
    }
    if let Err(e) = tokio::fs::rename(&temp, &abs).await {
        let _ = tokio::fs::remove_file(&temp).await;
        return Err(ApiError(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()));
    }

    // The guard must not be held across an await, so the row is written after every
    // await above has finished. v0.36: announced, so an open memo or note shows the file.
    let ids = [object_id.clone()];
    let attachment = super::announce::write_announced(
        &state.db,
        &ids,
        |conn| {
            crate::commands::attachments::record_attachment(conn, &id, &object_id, &rel, &abs, &mime)
                .map_err(ApiError::from)
        },
        super::announce::to_app(&app),
    )?;
    Ok(Json(attachment))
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
pub(crate) async fn stream_to_file(
    body: Body,
    path: &PathBuf,
    max: u64,
    idle: std::time::Duration,
) -> Result<u64, ApiError> {
    let mut file = tokio::fs::File::create(path)
        .await
        .map_err(|e| ApiError(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    let mut stream = body.into_data_stream();
    let mut total: u64 = 0;
    loop {
        let Ok(next) = tokio::time::timeout(idle, stream.next()).await else {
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
        file.write_all(&chunk)
            .await
            .map_err(|e| ApiError(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    }
    file.flush()
        .await
        .map_err(|e| ApiError(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    Ok(total)
}

// --- POST /sync/run ---

pub(crate) async fn run_sync(
    State(app): State<AppHandle>,
) -> Result<Json<crate::sync::SyncSummary>, ApiError> {
    // v0.13 D9: HTTP-triggered sync bypasses the unreviewed-import gate outright — a
    // phone hitting this endpoint has no UI to show the "review now / sync anyway"
    // dialog Board.tsx shows the desktop caller. No settings flag scoped for this yet.
    let summary = crate::sync::run_sync(app.clone(), Some(true)).await.map_err(ApiError::from)?;
    // v0.36: Sync re-files and re-tags without collecting ids, so it announces an empty
    // list and the desktop refreshes its lists. No lock is held here.
    if super::announce::sync_changed_objects(&summary) {
        super::announce::emit(&app, super::announce::ObjectsChanged { ids: Vec::new() });
    }
    Ok(Json(summary))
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
    Path(object_id): Path<String>,
    Json(body): Json<AddTagBody>,
) -> Result<Json<crate::models::Tag>, ApiError> {
    let state = app.state::<AppState>();
    let ids = [object_id.clone()];
    let tag = super::announce::write_announced(
        &state.db,
        &ids,
        |conn| crate::commands::tags::add_tag_core(conn, &object_id, &body.name).map_err(ApiError::from),
        super::announce::to_app(&app),
    )?;
    Ok(Json(tag))
}

pub(crate) async fn remove_tag(
    State(app): State<AppHandle>,
    Path((object_id, tag_id)): Path<(String, String)>,
) -> Result<StatusCode, ApiError> {
    let state = app.state::<AppState>();
    let ids = [object_id.clone()];
    super::announce::write_announced(
        &state.db,
        &ids,
        |conn| crate::commands::tags::remove_tag_core(conn, &object_id, &tag_id).map_err(ApiError::from),
        super::announce::to_app(&app),
    )?;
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
    axum::Extension(caller): axum::Extension<super::CallerDevice>,
    axum::Extension(compat): axum::Extension<super::compat::PeerCompat>,
    Json(body): Json<SyncReport>,
) -> Result<StatusCode, ApiError> {
    let now = crate::commands::objects::now_ms();
    // v0.37.1 round 10 (ADR-0059): a phone on another sync protocol can still report (its
    // pending counts are true), but its status is the desktop's sentence naming the device to
    // update. An older phone could only say "API error 426".
    let status = super::compat::device_status(compat).map_or(body.status, str::to_string);
    {
        let state = app.state::<AppState>();
        let guard = state.db.lock().unwrap();
        let conn = guard.as_ref().ok_or("vault not initialized".to_string())?;
        crate::pairing::record_sync_report(
            conn,
            &caller.0,
            now,
            &status,
            body.pending_objects,
            body.pending_attachments,
        )
        .map_err(|e| e.to_string())?;
    }
    // So the Inbox pill repaints on the report rather than on its 30s fallback poll.
    let _ = app.emit("device-report", &caller.0);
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
    axum::Extension(caller): axum::Extension<super::CallerDevice>,
) -> Result<StatusCode, ApiError> {
    let now = crate::commands::objects::now_ms();
    {
        let state = app.state::<AppState>();
        let guard = state.db.lock().unwrap();
        let conn = guard.as_ref().ok_or("vault not initialized".to_string())?;
        crate::pairing::revoke_device_core(conn, &caller.0, now).map_err(|e| e.to_string())?;
    }
    // After the lock is released, same rule as every handler here.
    crate::pairing::cut_channel(&app, &caller.0);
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
    axum::Extension(caller): axum::Extension<super::CallerDevice>,
) -> Json<CommandsResponse> {
    let (rx, _registration) = super::presence::register(&app, &caller.0);
    // `_registration` is the RAII guard. It must live to the end of this function:
    // dropping it early — or never creating it — leaves the device marked connected
    // after the request is gone, which is what makes the desktop's "Sync now" lie.
    let waited =
        tokio::time::timeout(std::time::Duration::from_secs(COMMAND_POLL_SECS), rx).await;
    let commands = match waited {
        // A command arrived.
        Ok(Ok(cmd)) => vec![cmd],
        // Timed out, or this park was displaced by a newer one (D5). Both mean "go
        // away with nothing" — the phone reconnects either way.
        _ => vec![],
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
        // v0.37.2: two values; `"both"` is never served.
        for (mode, spelled) in [
            (TranscriptionMode::Phone, "phone"),
            (TranscriptionMode::Desktop, "desktop"),
        ] {
            let body = serde_json::to_value(HealthResponse {
                ok: true,
                vault_id: "v".to_string(),
                version: "0.0.0".to_string(),
                sync_protocol: super::super::compat::SYNC_PROTOCOL,
                server_time: 1,
                pending_jobs: 0,
                lan_fallback_enabled: false,
                desktop_name: None,
                transcription_mode: mode,
                transcription_mode_changed_at: 4242,
                partial_accept_after: "6h".to_string(),
                partial_accept_after_changed_at: 77,
                hindi_script: "devanagari".to_string(),
                hindi_script_changed_at: 88,
            })
            .unwrap();
            assert_eq!(body["transcriptionMode"], spelled);
            // v0.31.22: the phone compares this with its own pending change.
            assert_eq!(body["transcriptionModeChangedAt"], 4242);
            // v0.37.1: and the Hindi script, the same way.
            assert_eq!(body["hindiScript"], "devanagari");
            assert_eq!(body["hindiScriptChangedAt"], 88);
            // v0.37.1 round 10 (ADR-0059): the protocol, under the name the phone reads.
            assert_eq!(body["syncProtocol"], super::super::compat::SYNC_PROTOCOL);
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

        let total = stream_to_file(Body::from(b"hello phone".to_vec()), &path, 1024, std::time::Duration::from_secs(5)).await.unwrap();
        assert_eq!(total, 11);
        assert_eq!(std::fs::read(&path).unwrap(), b"hello phone");
        std::fs::remove_dir_all(&dir).ok();
    }

    #[tokio::test]
    async fn v0_31_21_a_body_over_the_cap_is_refused_while_it_reads() {
        let dir = std::env::temp_dir().join(format!("tsr-upload-{}", uuid::Uuid::now_v7()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("payload.bin");

        let err = stream_to_file(Body::from(vec![7u8; 200]), &path, 100, std::time::Duration::from_secs(5)).await.err().unwrap();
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
        let err = stream_to_file(body, &path, 100, std::time::Duration::from_secs(5)).await.err().unwrap();
        assert_eq!(err.0, StatusCode::PAYLOAD_TOO_LARGE, "the cap must be the body's total, not a chunk's");

        // 150 bytes fits when the cap allows it, so the refusal above is the cap talking.
        let chunks: Vec<Result<axum::body::Bytes, std::io::Error>> =
            (0..3).map(|_| Ok(axum::body::Bytes::from(vec![1u8; 50]))).collect();
        let body = Body::from_stream(futures_util::stream::iter(chunks));
        assert_eq!(stream_to_file(body, &path, 1000, std::time::Duration::from_secs(5)).await.unwrap(), 150);
        std::fs::remove_dir_all(&dir).ok();
    }
}
