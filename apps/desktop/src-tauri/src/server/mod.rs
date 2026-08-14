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
/// health probe would leak Vault existence, and the phone always has a token anyway.
///
/// v0.21 (ADR-0032): the token is no longer one shared string in `config.json`. It is
/// hashed and matched against a `devices` row, which is what makes a phone something
/// the app can name, count and revoke on its own. Two properties this must keep:
///
///   * **`device_for_token` filters `revoked_at IS NULL`.** Losing that clause
///     silently re-authenticates every device ever revoked, with no error anywhere.
///   * **The db lock is taken and released before `next.run`.** It is a
///     `std::sync::Mutex`; holding it across the await would make this future
///     non-`Send` and, worse, serialise every request behind the slowest one.
///
/// This trades v0.10's per-request config file read for a per-request indexed lookup,
/// plus a `last_seen_at` write that is throttled to once a minute per device (D10) —
/// unthrottled, that write would land on the hot path of every page of every pull.
async fn auth_middleware(State(app): State<AppHandle>, req: Request, next: Next) -> Response {
    let provided = req
        .headers()
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .map(str::to_string);
    let Some(token) = provided else {
        return unauthorized();
    };

    let authorized = {
        let state = app.state::<AppState>();
        let guard = state.db.lock().unwrap();
        let Some(conn) = guard.as_ref() else {
            return unauthorized();
        };
        match crate::pairing::device_for_token(conn, &token) {
            Ok(Some((id, last_seen))) => {
                let now = crate::commands::objects::now_ms();
                // Best-effort: a failed last-seen write must not fail the request the
                // user is actually making.
                let _ = crate::pairing::touch_device_if_stale(conn, &id, last_seen, now);
                true
            }
            _ => false,
        }
    };

    if authorized {
        next.run(req).await
    } else {
        unauthorized()
    }
}

fn unauthorized() -> Response {
    (StatusCode::UNAUTHORIZED, "unauthorized").into_response()
}

fn router(app: AppHandle) -> Router {
    // v0.21: `POST /pair` is the **only** unauthenticated route in the app, and it is
    // deliberately kept in its own router rather than punched through the middleware
    // with a path check — a route added to the list below cannot accidentally inherit
    // "no auth required" by sitting next to it.
    //
    // Its body limit is its own, and small. An unauthenticated route inheriting the
    // 210MB attachment limit below is a memory-exhaustion vector that needs no
    // credential at all; a pairing request is a few hundred bytes.
    let public = Router::new()
        .route("/pair", post(handlers::pair))
        .layer(axum::extract::DefaultBodyLimit::max(4 * 1024));

    authenticated(app.clone()).merge(public).with_state(app)
}

fn authenticated(app: AppHandle) -> Router<AppHandle> {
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
        // v0.25 (ADR-0037): the phone sends a query, not a corpus. Authenticated like
        // everything here — sitting inside this router is what gives it the
        // `revoked_at IS NULL` device lookup, rather than a check it could forget.
        .route("/search", get(handlers::search))
        .route("/sync/run", post(handlers::run_sync))
        // v0.11 D11 amendment: tags/relationships were never in v0.10's original
        // contract, but mobile's object detail sheet needs to read/write tags and
        // read backlinks (see KNOWN_ISSUES.md §v0.10/§v0.11).
        .route("/tags", get(handlers::list_tags))
        .route("/objects/:id/tags", get(handlers::list_object_tags).post(handlers::add_tag))
        .route("/objects/:id/tags/:tag_id", axum::routing::delete(handlers::remove_tag))
        .route("/objects/:id/relationships", get(handlers::list_relationships))
        .layer(axum::extract::DefaultBodyLimit::max(210 * 1024 * 1024)) // ~200MB cap + headroom
        .layer(middleware::from_fn_with_state(app, auth_middleware))
}

/// Which interface the server listens on (v0.21 D14).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BindChoice {
    /// The LAN fallback is on: every interface, as it has been since v0.10.
    AllInterfaces,
    /// The LAN fallback is off: the Tailscale interface alone. The port is then not
    /// present on the local network at all — which is a stronger statement than
    /// "present and refusing", because the unencrypted path cannot be reached even by
    /// something holding a valid token.
    TailscaleOnly(std::net::IpAddr),
}

/// D14/D15, pure so it can be tested without a socket. Splitting this out is not
/// ceremony: the failure case is a *refusal to start*, and getting the condition
/// backwards would either expose the LAN silently or brick Phone sync silently.
pub fn choose_bind(allow_lan_fallback: bool, ts_addr: Option<&str>) -> Result<BindChoice, String> {
    if allow_lan_fallback {
        return Ok(BindChoice::AllInterfaces);
    }
    match ts_addr.and_then(|a| a.parse::<std::net::IpAddr>().ok()) {
        Some(ip) => Ok(BindChoice::TailscaleOnly(ip)),
        // D15: refuse loudly rather than quietly falling back to the cleartext path
        // the user just switched off. The message has to name both ways out, because
        // either is a legitimate answer.
        None => Err("No Tailscale address was detected, and the local-network fallback is \
                     turned off, so there is nowhere safe to listen. Start Tailscale, or turn \
                     the local-network fallback back on in Settings → Phone sync."
            .to_string()),
    }
}

/// D1: bind, spawn on the existing tokio runtime, store the join handle so `stop` can
/// abort it. Also starts the D5 mDNS advertisement.
///
/// v0.21 D14: *where* it binds now depends on `allow_lan_fallback`, and the mDNS
/// advertisement follows it — announcing `_tesseract._tcp.local` to a network the
/// server is not listening on would be disclosure with no upside.
pub async fn start(app: &AppHandle) -> Result<(), String> {
    let state = app.state::<AppState>();
    if state.server_handle.lock().unwrap().is_some() {
        return Ok(()); // already running
    }
    let cfg = crate::vault::read_config(app).ok_or("vault not initialized")?;
    let port = cfg.server_port;

    let bind = choose_bind(cfg.allow_lan_fallback, detect_tailscale_addr().as_deref())?;
    let addr = match bind {
        BindChoice::AllInterfaces => SocketAddr::from(([0, 0, 0, 0], port)),
        BindChoice::TailscaleOnly(ip) => SocketAddr::new(ip, port),
    };

    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .map_err(|e| format!("failed to bind {addr}: {e}"))?;
    let router = router(app.clone());
    // v0.21: `into_make_service_with_connect_info` is what gives `POST /pair` the
    // peer address. The approval dialog names where the request came from, and
    // "somewhere on your network" is not a thing a user can act on.
    let service = router.into_make_service_with_connect_info::<SocketAddr>();
    let handle = tauri::async_runtime::spawn(async move {
        let _ = axum::serve(listener, service).await;
    });
    *state.server_handle.lock().unwrap() = Some(handle);

    if cfg.allow_lan_fallback {
        crate::pairing::start_mdns(app, port);
    }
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

#[cfg(test)]
mod tests {
    use super::*;

    /// D14: the fallback on is v0.10's behaviour, unchanged — an upgrade must not
    /// quietly narrow what a working setup can reach.
    #[test]
    fn v0_21_lan_fallback_on_binds_every_interface() {
        assert_eq!(choose_bind(true, Some("100.64.1.2")), Ok(BindChoice::AllInterfaces));
        assert_eq!(
            choose_bind(true, None),
            Ok(BindChoice::AllInterfaces),
            "with the fallback on, Tailscale's absence is irrelevant"
        );
    }

    /// D14: off means the port is not on the LAN at all. Binding `0.0.0.0` and
    /// rejecting requests would leave the cleartext path reachable by anything
    /// holding a token — the switch has to move the listener, not just the policy.
    #[test]
    fn v0_21_lan_fallback_off_binds_tailscale_only() {
        let choice = choose_bind(false, Some("100.64.1.2")).unwrap();
        assert_eq!(choice, BindChoice::TailscaleOnly("100.64.1.2".parse().unwrap()));
    }

    /// D15: no Tailscale and no fallback is a refusal, not a silent downgrade — and
    /// the message must name both ways out, because either is a valid answer.
    #[test]
    fn v0_21_no_tailscale_and_no_fallback_refuses_to_start() {
        let err = choose_bind(false, None).unwrap_err();
        assert!(err.contains("Tailscale"), "must name the thing that isn't running");
        assert!(err.contains("local-network fallback"), "and the switch that would fix it");

        // A garbage address is the same situation as no address: there is still
        // nowhere safe to listen, so it must refuse rather than parse-and-hope.
        assert!(choose_bind(false, Some("not-an-ip")).is_err());
    }
}
