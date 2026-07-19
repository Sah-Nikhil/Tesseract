//! v0.10 Desktop backend/infra (ADR-0009). A thin axum HTTP skin over the same
//! `core` functions the Tauri IPC commands call (D11) — the phone and desktop UI
//! can never disagree about behavior, because there is only one implementation of
//! each. Runs only while "Phone sync" is enabled in Settings (D1, off by default).

mod handlers;

use crate::vault::AppState;
use axum::extract::{Request, State};
use axum::http::{header, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, patch, post};
use axum::Router;
use std::net::SocketAddr;
use tauri::{AppHandle, Manager};

/// D1: fixed default, Settings-editable.
pub const DEFAULT_PORT: u16 = 7414;

/// D4: shell out to the Tailscale CLI first (authoritative if present); fall back to
/// scanning local interfaces for the CGNAT range (100.64.0.0/10) — covers app-store
/// install variants that lack the CLI. Re-run each time the pairing pane opens, not
/// cached, since the address can change between opens.
pub fn detect_tailscale_addr() -> Option<String> {
    let mut cmd = std::process::Command::new("tailscale");
    cmd.args(["ip", "-4"]);
    // Windows: console-subsystem child would flash a cmd window from a GUI app.
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    if let Ok(out) = cmd.output() {
        if out.status.success() {
            let addr = String::from_utf8_lossy(&out.stdout).trim().to_string();
            if !addr.is_empty() {
                return Some(addr);
            }
        }
    }
    if_addrs::get_if_addrs().ok()?.into_iter().find_map(|iface| {
        let std::net::IpAddr::V4(v4) = iface.addr.ip() else { return None };
        let octets = v4.octets();
        // 100.64.0.0/10: first octet 100, second octet 64-127.
        (octets[0] == 100 && (64..=127).contains(&octets[1])).then(|| v4.to_string())
    })
}

/// D4: first non-loopback, non-CGNAT private IPv4 — the LAN fallback address.
pub fn detect_lan_addr() -> Option<String> {
    if_addrs::get_if_addrs().ok()?.into_iter().find_map(|iface| {
        if iface.is_loopback() {
            return None;
        }
        let std::net::IpAddr::V4(v4) = iface.addr.ip() else { return None };
        let o = v4.octets();
        let is_cgnat = o[0] == 100 && (64..=127).contains(&o[1]);
        let is_private = o[0] == 10
            || (o[0] == 172 && (16..=31).contains(&o[1]))
            || (o[0] == 192 && o[1] == 168);
        (is_private && !is_cgnat).then(|| v4.to_string())
    })
}

/// D1: bearer-token check on every route, `/health` included — an unauthenticated
/// health probe would leak Vault existence, and the phone always has the token
/// anyway. Reads the token from config fresh each request (cheap file read; fine at
/// one-phone-occasionally-syncing scale, same tolerance this codebase already
/// accepts elsewhere for N+1-ish queries at personal-Vault scale).
async fn auth_middleware(State(app): State<AppHandle>, req: Request, next: Next) -> Response {
    let provided = req
        .headers()
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "));
    let expected = crate::vault::read_config(&app).and_then(|c| c.api_token);
    match (provided, expected) {
        (Some(p), Some(e)) if p == e => next.run(req).await,
        _ => (StatusCode::UNAUTHORIZED, "unauthorized").into_response(),
    }
}

fn router(app: AppHandle) -> Router {
    Router::new()
        .route("/health", get(handlers::health))
        .route("/objects", get(handlers::list_objects).post(handlers::create_object))
        .route("/objects/:id", patch(handlers::patch_object))
        .route("/objects/:id/attachments", get(handlers::list_attachments))
        .route(
            "/attachments/:id",
            get(handlers::get_attachment).put(handlers::put_attachment),
        )
        .route("/collections", get(handlers::list_collections))
        .route("/insights", get(handlers::list_insights))
        .route("/insights/:id/approve", post(handlers::approve_insight))
        .route("/insights/:id/dismiss", post(handlers::dismiss_insight))
        .route("/tombstones", get(handlers::list_tombstones))
        .route("/sync/run", post(handlers::run_sync))
        // v0.11 D11 amendment: tags/relationships were never in v0.10's original
        // contract, but mobile's object detail sheet needs to read/write tags and
        // read backlinks (see KNOWN_ISSUES.md §v0.10/§v0.11).
        .route("/tags", get(handlers::list_tags))
        .route("/objects/:id/tags", get(handlers::list_object_tags).post(handlers::add_tag))
        .route("/objects/:id/tags/:tag_id", axum::routing::delete(handlers::remove_tag))
        .route("/objects/:id/relationships", get(handlers::list_relationships))
        .layer(axum::extract::DefaultBodyLimit::max(210 * 1024 * 1024)) // ~200MB cap + headroom
        .layer(middleware::from_fn_with_state(app.clone(), auth_middleware))
        .with_state(app)
}

/// D1: bind `0.0.0.0:{port}`, spawn on the existing tokio runtime, store the join
/// handle so `stop` can abort it. Also starts the D5 mDNS advertisement.
pub async fn start(app: &AppHandle) -> Result<(), String> {
    let state = app.state::<AppState>();
    if state.server_handle.lock().unwrap().is_some() {
        return Ok(()); // already running
    }
    let cfg = crate::vault::read_config(app).ok_or("vault not initialized")?;
    let port = cfg.server_port;

    let listener = tokio::net::TcpListener::bind(SocketAddr::from(([0, 0, 0, 0], port)))
        .await
        .map_err(|e| format!("failed to bind port {port}: {e}"))?;
    let router = router(app.clone());
    let handle = tauri::async_runtime::spawn(async move {
        let _ = axum::serve(listener, router).await;
    });
    *state.server_handle.lock().unwrap() = Some(handle);

    crate::pairing::start_mdns(app, port);
    Ok(())
}

/// Aborts the server task + tears down mDNS. Cheap and idempotent — safe to call
/// even if nothing is running (Settings toggle-off, app shutdown).
pub async fn stop(app: &AppHandle) {
    let state = app.state::<AppState>();
    if let Some(handle) = state.server_handle.lock().unwrap().take() {
        handle.abort();
    }
    crate::pairing::stop_mdns(app);
}
