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
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use tauri::{AppHandle, Manager};

/// Uniform error → HTTP mapping. Handlers construct `ApiError` directly for the
/// couple of cases that aren't a plain 500 (404/409); everything else `From<String>`
/// defaults to 500, since the `core` fns' `String` errors are almost all "vault not
/// initialized" or a SQL failure — neither is the client's fault.
pub(crate) struct ApiError(StatusCode, String);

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
    server_time: i64,
    pending_jobs: i64,
}

pub(crate) async fn health(State(app): State<AppHandle>) -> Result<Json<HealthResponse>, ApiError> {
    let vault_id = crate::vault::ensure_vault_id(&app)?;
    let state = app.state::<AppState>();
    let guard = state.db.lock().unwrap();
    let conn = guard.as_ref().ok_or("vault not initialized".to_string())?;
    let pending_jobs = crate::jobs::pending_count_core(conn)?;
    Ok(Json(HealthResponse {
        ok: true,
        vault_id,
        version: env!("CARGO_PKG_VERSION").to_string(),
        server_time: crate::commands::objects::now_ms(),
        pending_jobs,
    }))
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
    Json(input): Json<IncomingObject>,
) -> Result<Json<TesseractObject>, ApiError> {
    let state = app.state::<AppState>();
    let guard = state.db.lock().unwrap();
    let conn = guard.as_ref().ok_or("vault not initialized".to_string())?;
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
    Path(id): Path<String>,
    Json(req): Json<PatchRequest>,
) -> Result<Response, ApiError> {
    let state = app.state::<AppState>();
    let guard = state.db.lock().unwrap();
    let conn = guard.as_ref().ok_or("vault not initialized".to_string())?;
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
    Path(id): Path<String>,
    Json(options): Json<ApproveOptions>,
) -> Result<StatusCode, ApiError> {
    let state = app.state::<AppState>();
    let mut guard = state.db.lock().unwrap();
    let conn = guard.as_mut().ok_or("vault not initialized".to_string())?;
    crate::insights::actions::approve_core(conn, &id, &options)?;
    Ok(StatusCode::OK)
}

pub(crate) async fn dismiss_insight(
    State(app): State<AppHandle>,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let state = app.state::<AppState>();
    let guard = state.db.lock().unwrap();
    let conn = guard.as_ref().ok_or("vault not initialized".to_string())?;
    crate::insights::actions::dismiss_core(conn, &id)?;
    Ok(StatusCode::OK)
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

/// v0.10 §7 risk item: buffered (not streamed) upload, capped by the router's
/// `DefaultBodyLimit` (~200MB). Genuine streamed-to-disk upload would keep constant
/// memory on very large files; buffering first is simpler and fine at this device's
/// 16GB RAM budget for the phone-photo/voice-memo sizes this endpoint actually sees
/// — flagged as a revisit if real usage ever pushes near the cap.
pub(crate) async fn put_attachment(
    State(app): State<AppHandle>,
    Path(id): Path<String>,
    headers: axum::http::HeaderMap,
    Query(q): Query<HashMap<String, String>>,
    body: axum::body::Bytes,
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
    let state = app.state::<AppState>();
    let vault = state.vault.lock().unwrap().clone().ok_or("vault not initialized".to_string())?;
    let guard = state.db.lock().unwrap();
    let conn = guard.as_ref().ok_or("vault not initialized".to_string())?;
    Ok(Json(crate::commands::attachments::put_with_id_core(
        conn, &vault, &id, &object_id, &body, &mime,
    )?))
}

// --- POST /sync/run ---

pub(crate) async fn run_sync(
    State(app): State<AppHandle>,
) -> Result<Json<crate::sync::SyncSummary>, ApiError> {
    // v0.13 D9: HTTP-triggered sync bypasses the unreviewed-import gate outright — a
    // phone hitting this endpoint has no UI to show the "review now / sync anyway"
    // dialog Board.tsx shows the desktop caller. No settings flag scoped for this yet.
    crate::sync::run_sync(app, Some(true)).await.map(Json).map_err(ApiError::from)
}

// --- Tags / relationships (v0.11 D11 amendment — see KNOWN_ISSUES.md §v0.10/§v0.11:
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
/// note's own tags without this; see KNOWN_ISSUES.md §v0.10/§v0.11).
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
    let guard = state.db.lock().unwrap();
    let conn = guard.as_ref().ok_or("vault not initialized".to_string())?;
    Ok(Json(crate::commands::tags::add_tag_core(conn, &object_id, &body.name)?))
}

pub(crate) async fn remove_tag(
    State(app): State<AppHandle>,
    Path((object_id, tag_id)): Path<(String, String)>,
) -> Result<StatusCode, ApiError> {
    let state = app.state::<AppState>();
    let guard = state.db.lock().unwrap();
    let conn = guard.as_ref().ok_or("vault not initialized".to_string())?;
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
