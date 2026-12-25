//! v0.10 Desktop backend/infra (ADR-0009). A thin axum HTTP skin over the same
//! `core` functions the Tauri IPC commands call (D11) — the phone and desktop UI
//! can never disagree about behavior, because there is only one implementation of
//! each. Runs only while "Phone sync" is enabled in Settings (D1, off by default).

pub(crate) mod announce;
pub(crate) mod compat;
pub(crate) mod handlers;
pub mod presence;

use crate::vault::AppState;
use axum::extract::{Request, State};
use axum::http::{header, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, patch, post};
use axum::Router;
use std::net::SocketAddr;
use std::sync::atomic::{AtomicU64, Ordering};
use tauri::{AppHandle, Emitter, Manager};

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

/// v0.30.3: what the phone calls this desktop — the OS's own machine name (on Windows,
/// Settings → System → About → "Device name"), never an address. `None` when the OS
/// won't say, and the phone then falls back to "your desktop".
pub(crate) fn desktop_name() -> Option<String> {
    clean_desktop_name(sysinfo::System::host_name())
}

/// Trims, and treats an empty name as no name, so the phone never shows a blank line.
pub(crate) fn clean_desktop_name(raw: Option<String>) -> Option<String> {
    // macOS answers with its network name, "Nishants-MacBook-Air.local".
    raw.map(|n| n.trim().trim_end_matches(".local").to_string()).filter(|n| !n.is_empty())
}

/// D4: the LAN fallback address the pairing QR and mDNS advertise.
///
/// 2026-11-22: it used to be the *first* private IPv4 in Windows' adapter list, and on a
/// PC with WSL that was the WSL virtual switch (`vEthernet (WSL …)`, 172.30.x.x), which
/// no phone can reach, so pairing over local Wi-Fi did nothing at all. Now every adapter
/// is ranked (`pick_lan_addr`): virtual switches and VPN adapters are skipped, home-router
/// ranges beat the rest, and among equals the adapter the PC uses to reach the internet
/// (`outbound_v4`) wins. The outbound address alone isn't trusted: a full-tunnel VPN with a
/// private address (10.8.0.2) is "outbound" too, and a phone on Wi-Fi can't reach it.
pub fn detect_lan_addr() -> Option<String> {
    let ifaces = if_addrs::get_if_addrs().ok()?;
    pick_lan_addr(
        ifaces.into_iter().filter(|i| !i.is_loopback()).filter_map(|i| match i.addr.ip() {
            std::net::IpAddr::V4(v4) => Some((i.name, v4)),
            std::net::IpAddr::V6(_) => None,
        }),
        outbound_v4(),
    )
}

/// A private, non-CGNAT IPv4 (Tailscale's 100.64/10 is CGNAT and has its own address).
fn is_lan_v4(v4: std::net::Ipv4Addr) -> bool {
    let o = v4.octets();
    let is_cgnat = o[0] == 100 && (64..=127).contains(&o[1]);
    let is_private =
        o[0] == 10 || (o[0] == 172 && (16..=31).contains(&o[1])) || (o[0] == 192 && o[1] == 168);
    is_private && !is_cgnat
}

/// The local address of the route to the internet. `connect` on a UDP socket sends
/// nothing; it only asks the OS which source address it would use. None when offline.
fn outbound_v4() -> Option<std::net::Ipv4Addr> {
    let sock = std::net::UdpSocket::bind("0.0.0.0:0").ok()?;
    sock.connect("8.8.8.8:80").ok()?;
    match sock.local_addr().ok()?.ip() {
        std::net::IpAddr::V4(v4) => Some(v4),
        std::net::IpAddr::V6(_) => None,
    }
}

/// The pick from `(adapter name, address)` pairs. Skips non-LAN addresses and adapters
/// whose name says virtual switch or VPN; then prefers 192.168/16 over 10/8 over 172.16/12
/// (home routers hand out the first; VPNs favour 10/8; WSL and Docker live in 172.16/12);
/// among equal ranges the PC's outbound address wins. Pure, so the ranking has a test.
pub(crate) fn pick_lan_addr(
    ifaces: impl IntoIterator<Item = (String, std::net::Ipv4Addr)>,
    outbound: Option<std::net::Ipv4Addr>,
) -> Option<String> {
    const SKIP: [&str; 14] = [
        "vethernet", "wsl", "hyper-v", "docker", "virtualbox", "vmware", "vbox",
        "vpn", "wireguard", "wintun", "openvpn", "nordlynx", "zerotier", "tap-",
    ];
    let range = |v4: std::net::Ipv4Addr| match v4.octets() {
        [192, 168, ..] => 0,
        [10, ..] => 1,
        _ => 2,
    };
    ifaces
        .into_iter()
        .filter(|(name, v4)| {
            let n = name.to_ascii_lowercase();
            is_lan_v4(*v4) && !SKIP.iter().any(|v| n.contains(v))
        })
        .min_by_key(|(_, v4)| (range(*v4), Some(*v4) != outbound))
        .map(|(_, v4)| v4.to_string())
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
async fn auth_middleware(State(app): State<AppHandle>, mut req: Request, next: Next) -> Response {
    let device_id = {
        let state = app.state::<AppState>();
        let guard = state.db.lock().unwrap();
        let Some(conn) = guard.as_ref() else {
            return unauthorized(&app);
        };
        caller_for_request(conn, req.headers(), crate::commands::objects::now_ms())
    };

    match device_id {
        Some(id) => {
            // v0.27: the two `/devices/me/...` routes act on *the caller*, and the
            // only place the caller's identity exists is the lookup above. Putting it
            // in the request rather than re-deriving it in the handler is what stops
            // a second token→device lookup that could forget `revoked_at IS NULL`.
            req.extensions_mut().insert(CallerDevice(id));
            next.run(req).await
        }
        None => unauthorized(&app),
    }
}

/// v0.35 review: the middleware's decision, split out so it has a test that sends real
/// requests through a router (`v0_35_versions_refuse_a_missing_or_revoked_token`): the
/// device for a `Bearer` token that is live (`device_for_token` filters `revoked_at IS
/// NULL`), or `None` for no header, another scheme, or an unknown or revoked token.
pub(crate) fn caller_for_request(
    conn: &rusqlite::Connection,
    headers: &axum::http::HeaderMap,
    now: i64,
) -> Option<String> {
    let token = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))?;
    match crate::pairing::device_for_token(conn, token) {
        Ok(Some((id, last_seen))) => {
            // Best-effort: a failed last-seen write must not fail the request the
            // user is actually making.
            let _ = crate::pairing::touch_device_if_stale(conn, &id, last_seen, now);
            Some(id)
        }
        _ => None,
    }
}

/// v0.37.1 round 10 (ADR-0059): the sync protocol gate, after `auth_middleware`. A phone whose
/// protocol is not this desktop's reaches only the routes about itself
/// (`compat::open_to_any_protocol`); everything else answers 426 and changes nothing. The
/// caller's `PeerCompat` rides the request so `handlers::sync_report` can name the device to
/// update. The db lock is released before `next.run`, as in `auth_middleware`.
async fn compat_middleware(State(app): State<AppHandle>, mut req: Request, next: Next) -> Response {
    let decision = {
        let state = app.state::<AppState>();
        let guard = state.db.lock().unwrap();
        let caller = req.extensions().get::<CallerDevice>().map(|c| c.0.clone());
        compat_gate(guard.as_ref(), caller.as_deref(), &req, crate::commands::objects::now_ms())
    };
    match decision {
        Ok(compat) => {
            req.extensions_mut().insert(compat);
            next.run(req).await
        }
        Err(refusal) => {
            if let (true, Some(caller)) = (refusal.recorded, req.extensions().get::<CallerDevice>()) {
                // So Settings → Phone sync names the phone to update at once.
                let _ = app.emit("device-report", &caller.0);
            }
            refusal.into_response()
        }
    }
}

/// The gate's decision for one authenticated request, split out so a router test can run it
/// (`v0_37_1_round10_an_older_phone_reaches_only_the_routes_about_itself`): `Ok` with the
/// caller's compatibility when the request may go on, or the 426 to send (`GateRefusal`). A
/// refusal records `compat::device_status` on the caller's row
/// (`pairing::record_incompatible_peer`), the one place the desktop can show which device needs
/// the update when the phone is too old to say so itself.
pub(crate) fn compat_gate(
    conn: Option<&rusqlite::Connection>,
    caller: Option<&str>,
    req: &Request,
    now: i64,
) -> Result<compat::PeerCompat, GateRefusal> {
    let header = req.headers().get(compat::SYNC_PROTOCOL_HEADER).and_then(|v| v.to_str().ok());
    let peer = compat::peer_compat(header);
    if peer == compat::PeerCompat::Compatible || compat::open_to_any_protocol(req.method(), req.uri().path()) {
        return Ok(peer);
    }
    let recorded = match (conn, caller, compat::device_status(peer)) {
        (Some(conn), Some(id), Some(status)) => {
            crate::pairing::record_incompatible_peer(conn, id, now, status).unwrap_or(0) > 0
        }
        _ => false,
    };
    Err(GateRefusal { body: compat::refusal_body(peer), recorded })
}

/// A request the sync protocol gate refused: the 426 body, and whether the caller's device row
/// changed (the middleware then tells the frontend).
pub(crate) struct GateRefusal {
    body: serde_json::Value,
    recorded: bool,
}

impl IntoResponse for GateRefusal {
    fn into_response(self) -> Response {
        (StatusCode::UPGRADE_REQUIRED, axum::Json(self.body)).into_response()
    }
}

/// The authenticated device behind the current request, inserted by
/// `auth_middleware`. Present on every route inside `authenticated()` and nowhere
/// else, so a handler that asks for it cannot be mounted without auth.
#[derive(Debug, Clone)]
pub(crate) struct CallerDevice(pub String);

/// v0.30.2: sent on every 401, naming the Vault that refused. Mirrored as
/// `VAULT_ID_HEADER` in `packages/shared/src/api.ts`.
pub(crate) const VAULT_ID_HEADER: &str = "x-tesseract-vault-id";

/// v0.30.2: a 401 says *which* Vault refused, because the phone treats a 401 as
/// "this device was revoked" and deletes its only credential — there is no recovery
/// short of re-pairing. That is right when the Vault it paired with said no, and
/// wrong when a *different* Vault is answering on the same address: after an
/// uninstall wiped the config, FirstRun's "Use default" opens a new, empty Vault
/// whose `devices` table knows nobody, and every paired phone threw away a token
/// the real Vault still honoured. The id is not a secret — it is in the pairing QR
/// and, with the LAN fallback on, in the mDNS TXT record.
fn unauthorized(app: &AppHandle) -> Response {
    let mut res = (StatusCode::UNAUTHORIZED, "unauthorized").into_response();
    let vault_id = crate::vault::read_config(app).and_then(|c| c.vault_id);
    if let Some(value) = vault_id.and_then(|id| header::HeaderValue::from_str(&id).ok()) {
        res.headers_mut().insert(VAULT_ID_HEADER, value);
    }
    res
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
        // v0.24.11: the throttle sits here and nowhere else. Layer order matters only
        // in that the body limit should reject an oversized body without spending
        // budget; both are cheap, and neither reaches the handler.
        .layer(middleware::from_fn(pair_rate_limit))
        .layer(axum::extract::DefaultBodyLimit::max(4 * 1024));

    authenticated(app.clone()).merge(public).with_state(app)
}

/// v0.24.11: the request budget one source address has left, and when its window
/// started. Copied rather than referenced — it is two words, and a `&mut` through a
/// `HashMap` entry is what made the first draft hold the lock across the decision.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PairBudget {
    window_start: std::time::Instant,
    remaining: u32,
}

/// How long one budget lasts, and how many requests it holds.
///
/// A real phone sends **one** `POST /pair` per pairing attempt, and a person retrying
/// a bad scan sends a handful. Twenty a minute is far above that and far below what
/// lockout churn needs: five wrong guesses kill a displayed code, so a burst of 20
/// buys an attacker four dead codes per minute per address instead of an unbounded
/// stream. `scripts/api-smoke.ps1` sends one.
pub const PAIR_WINDOW: std::time::Duration = std::time::Duration::from_secs(60);
pub const PAIR_BURST: u32 = 20;

/// Stop the map growing without bound. Only reached by something making requests from
/// many addresses, which is the case that would grow it.
const PAIR_BUCKET_CAP: usize = 1024;

/// Spend one request from a source's budget. **Pure** — takes the budget it finds and
/// returns the budget to store plus whether the request may proceed.
///
/// Split out because the axum surface here is deliberately untested (`CLAUDE.md`: the
/// handlers need a live `AppHandle`), and a rate limiter whose arithmetic has no test
/// is a rate limiter nobody can change safely. Same seam-extraction as `choose_bind`.
///
/// A window is a fixed refill, not a sliding one: cheaper, and the difference only
/// shows up in how an attacker's 20 requests bunch inside a minute they were always
/// going to get.
pub fn spend_pair_budget(
    current: Option<PairBudget>,
    now: std::time::Instant,
) -> (PairBudget, bool) {
    let fresh = PairBudget { window_start: now, remaining: PAIR_BURST };
    let budget = match current {
        // A budget whose window has closed is a new budget, not a topped-up one —
        // otherwise a source that went quiet for an hour would come back with credit
        // it never earned.
        Some(b) if now.duration_since(b.window_start) < PAIR_WINDOW => b,
        _ => fresh,
    };
    if budget.remaining == 0 {
        return (budget, false);
    }
    (PairBudget { remaining: budget.remaining - 1, ..budget }, true)
}

/// Forget budgets whose window has closed. Called only when the map is over its cap —
/// pruning on every request would walk the whole map to save nothing.
fn prune_pair_budgets(
    buckets: &mut std::collections::HashMap<std::net::IpAddr, PairBudget>,
    now: std::time::Instant,
) {
    if buckets.len() <= PAIR_BUCKET_CAP {
        return;
    }
    buckets.retain(|_, b| now.duration_since(b.window_start) < PAIR_WINDOW);
}

static PAIR_BUDGETS: std::sync::LazyLock<
    std::sync::Mutex<std::collections::HashMap<std::net::IpAddr, PairBudget>>,
> = std::sync::LazyLock::new(Default::default);

/// v0.24.11: per-source-address throttle on the one unauthenticated route.
///
/// `PairingCode`'s `MAX_CODE_ATTEMPTS` caps wrong guesses **per code**, and codes
/// regenerate without limit — so five junk requests killed whichever QR was on screen
/// and the cycle repeated forever, from anywhere on the network or from a web page the
/// user happened to open (nothing here validates `Origin` or `Host`). The per-code cap
/// protects the code; this protects the *ability to have a claimable code at all*.
///
/// Deliberately not layered onto the authenticated router: a sync run is many requests
/// per second by design, and a limiter there would be a self-inflicted outage.
///
/// The lock is a `std::sync::Mutex` and is dropped **before** `next.run` — holding it
/// across the await would make this future non-`Send` and serialise every pairing
/// request behind the slowest one, which is the same rule `auth_middleware` states for
/// the db lock.
async fn pair_rate_limit(
    axum::extract::ConnectInfo(remote): axum::extract::ConnectInfo<SocketAddr>,
    req: Request,
    next: Next,
) -> Response {
    let now = std::time::Instant::now();
    let allowed = {
        let mut buckets = PAIR_BUDGETS.lock().unwrap();
        prune_pair_budgets(&mut buckets, now);
        let (next_budget, allowed) = spend_pair_budget(buckets.get(&remote.ip()).copied(), now);
        buckets.insert(remote.ip(), next_budget);
        allowed
    };

    if !allowed {
        // A sentence, not a bare status: the one legitimate way to see this is a
        // person retrying a fumbled scan, and "429" tells them nothing to do.
        return (
            StatusCode::TOO_MANY_REQUESTS,
            "Too many pairing attempts from this address. Wait a minute and scan again.",
        )
            .into_response();
    }
    next.run(req).await
}

fn authenticated(app: AppHandle) -> Router<AppHandle> {
    Router::new()
        .route("/health", get(handlers::health))
        .route("/objects", get(handlers::list_objects).post(handlers::create_object))
        .route("/objects/:id", patch(handlers::patch_object))
        .route("/objects/:id/attachments", get(handlers::list_attachments))
        // v0.35 (ADR-0055): a Note's history, read-only. Inside `authenticated()` like
        // every route but `/pair`; a test checks they stay here.
        .route("/objects/:id/versions", get(handlers::list_object_versions))
        .route("/objects/:id/versions/:version_id", get(handlers::get_object_version))
        // ADR-0055 amendment: the phone restores through the desktop's restore.
        .route("/objects/:id/versions/:version_id/restore", post(handlers::restore_object_version))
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
        // read backlinks (see docs/records/KNOWN_ISSUES.md §v0.10/§v0.11).
        .route("/tags", get(handlers::list_tags))
        .route("/objects/:id/tags", get(handlers::list_object_tags).post(handlers::add_tag))
        .route("/objects/:id/tags/:tag_id", axum::routing::delete(handlers::remove_tag))
        .route("/objects/:id/relationships", get(handlers::list_relationships))
        // v0.27 (ADR-0042): the two routes that are about the *phone* rather than
        // about the Vault. `sync-report` is how the desktop learns what the phone's
        // own queue looks like — it cannot be inferred from `last_seen_at` — and
        // `commands` is the long-poll the phone parks so a desktop "Sync now" has
        // somewhere to land. Both act on the caller, via `CallerDevice`.
        .route(
            "/devices/me/sync-report",
            // Its own small limit, for the same reason `/pair` has one: a report is a
            // few hundred bytes, and inheriting the 210MB attachment cap below would
            // make it a memory-exhaustion vector. A route-level layer runs inside the
            // router-level one, so this is what the handler sees.
            post(handlers::sync_report)
                .layer(axum::extract::DefaultBodyLimit::max(4 * 1024)),
        )
        .route("/devices/me/commands", get(handlers::device_commands))
        // v0.30.3: the phone's Disconnect. Acts on the caller only, like the two above.
        .route("/devices/me", axum::routing::delete(handlers::revoke_self))
        // v0.31.11 (ADR-0050): the phone changes who transcribes its memos. A body of
        // a few bytes, so it carries the small limit `sync-report` does.
        .route(
            "/settings/transcription-mode",
            axum::routing::put(handlers::set_transcription_mode)
                .layer(axum::extract::DefaultBodyLimit::max(4 * 1024)),
        )
        // v0.37 (ADR-0058, 2026-12-08): the phone changes when an incomplete transcript is
        // kept as it is. Same small body limit.
        .route(
            "/settings/partial-accept-after",
            axum::routing::put(handlers::set_partial_accept_after)
                .layer(axum::extract::DefaultBodyLimit::max(4 * 1024)),
        )
        // v0.37.1 round 3: personal romanizations, read and merged by the phone each sync
        // (round 6: with deletes).
        .route(
            "/romanize-overrides",
            axum::routing::get(handlers::list_romanize_overrides)
                .put(handlers::put_romanize_overrides)
                .layer(axum::extract::DefaultBodyLimit::max(256 * 1024)),
        )
        // v0.37.1 (ADR-0060, 2026-12-10): the phone changes the script Hindi transcripts are
        // shown in. Same small body limit.
        .route(
            "/settings/hindi-script",
            axum::routing::put(handlers::set_hindi_script)
                .layer(axum::extract::DefaultBodyLimit::max(4 * 1024)),
        )
        .layer(axum::extract::DefaultBodyLimit::max(MAX_ATTACHMENT_BYTES as usize))
        // v0.37.1 round 10 (ADR-0059): inside auth (the layer added last runs first), so an
        // unknown or revoked token is a 401 whatever protocol it claims, and the gate knows the
        // caller it records the refusal against.
        .layer(middleware::from_fn_with_state(app.clone(), compat_middleware))
        .layer(middleware::from_fn_with_state(app, auth_middleware))
}

/// v0.31.21: the biggest attachment the server accepts, ~200 MB plus header headroom.
///
/// Both halves read it: the `DefaultBodyLimit` layer bounds every buffered extractor on
/// the authenticated router, and `handlers::put_attachment` counts against it while it
/// streams, because a raw `Body` is not what that layer sees. The phone refuses a file
/// over 200 MB before sending (`ShareItem.MAX_BYTES`), so a request that trips this is a
/// bug or something that is not the phone.
pub(crate) const MAX_ATTACHMENT_BYTES: u64 = 210 * 1024 * 1024;

/// v0.31.24: an upload that receives nothing for this long is abandoned and its `.part`
/// removed (`handlers::stream_to_file`). Long enough for a slow link between chunks; a
/// phone on mobile data stalls for seconds, not a minute.
pub(crate) const UPLOAD_IDLE_SECS: u64 = 60;

/// v0.31.24: remove upload `.part` files in `dir` not written to for `older_than`. A live
/// upload writes at least every `UPLOAD_IDLE_SECS` (or is abandoned), so anything older is
/// left from an upload the app never finished, e.g. one cut off by a quit or a crash.
/// Best-effort: a file that can't be removed is left for the next start.
pub(crate) fn sweep_stale_parts(dir: &std::path::Path, older_than: std::time::Duration) -> usize {
    let Ok(entries) = std::fs::read_dir(dir) else { return 0 };
    let now = std::time::SystemTime::now();
    let mut removed = 0;
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("part") {
            continue;
        }
        let stale = entry
            .metadata()
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| now.duration_since(t).ok())
            .is_some_and(|age| age >= older_than);
        if stale && std::fs::remove_file(&path).is_ok() {
            removed += 1;
        }
    }
    removed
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
    let result = bind_and_serve(app).await;
    // v0.30.2: every start records its outcome, so the pill can say "on, but not
    // listening, and here is why" instead of rendering a switch that is lying.
    let state = app.state::<AppState>();
    *state.server_error.lock().unwrap() = result.as_ref().err().cloned();
    let _ = app.emit(SERVER_STATUS_EVENT, ());
    result
}

/// v0.30.2: fired whenever the listener's state may have changed. The frontend
/// re-reads `server_status` on it.
pub const SERVER_STATUS_EVENT: &str = "server-status";

/// v0.30.2: the wait before retry `attempt` (0-based). Quick at first, because the
/// common failure is Tailscale finishing its login a few seconds after ours, then
/// settling at once a minute so a machine that is genuinely offline is not woken
/// every few seconds for the rest of the day.
pub(crate) fn retry_delay(attempt: u32) -> std::time::Duration {
    const STEPS: [u64; 5] = [2, 5, 10, 30, 60];
    std::time::Duration::from_secs(STEPS[(attempt as usize).min(STEPS.len() - 1)])
}

/// v0.30.2: start the server, and keep trying until it binds or Phone sync is
/// switched off. Returns at once; the loop runs on the async runtime. A second call
/// while one loop is alive is a no-op (`server_retrying`), so a toggle during a
/// retry cannot stack loops.
///
/// Checks `server_enabled` from `config.json` on every pass rather than capturing
/// it, because the user switching Phone sync off mid-retry is exactly the case
/// where a captured `true` would bind a port they just closed.
pub fn keep_trying(app: &AppHandle) {
    use std::sync::atomic::Ordering;
    if app.state::<AppState>().server_retrying.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        // RAII, per src-tauri/CLAUDE.md: a panic or early return must not leave the
        // flag set, or no later loop would ever start.
        struct Release(AppHandle);
        impl Drop for Release {
            fn drop(&mut self) {
                self.0.state::<AppState>().server_retrying.store(false, Ordering::SeqCst);
            }
        }
        let _release = Release(app.clone());
        let mut attempt = 0u32;
        loop {
            let enabled = crate::vault::read_config(&app).is_some_and(|c| c.server_enabled);
            if !enabled || app.state::<AppState>().server_handle.lock().unwrap().is_some() {
                return;
            }
            match start(&app).await {
                Ok(()) => return,
                Err(e) => eprintln!("[tesseract] phone sync could not start (attempt {}): {e}", attempt + 1),
            }
            tokio::time::sleep(retry_delay(attempt)).await;
            attempt = attempt.saturating_add(1);
        }
    });
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerStatus {
    /// The listener is bound and serving.
    pub running: bool,
    /// Why the last attempt failed, while it is still failing.
    pub error: Option<String>,
}

/// v0.30.2: is anything actually listening? `serverEnabled` is what the user asked
/// for; this is what happened.
#[tauri::command]
pub fn server_status(app: AppHandle) -> ServerStatus {
    let state = app.state::<AppState>();
    let running = state.server_handle.lock().unwrap().is_some();
    ServerStatus {
        running,
        error: if running { None } else { state.server_error.lock().unwrap().clone() },
    }
}

/// Settings → Phone sync's Tailscale row: this machine's Tailscale address, or `None`
/// when Tailscale isn't installed, signed in or running.
///
/// Its own command rather than a field on `server_status`, for two reasons. The Inbox
/// pill polls `server_status` every 30s for as long as the app runs, and this spawns
/// `tailscale ip -4` each time it is asked. And the row used to read the address off
/// `pairing_info`, which only runs when you press "Show pairing code", so a connected
/// machine said "Not detected" until you did. `spawn_blocking` because the child
/// process is synchronous and a sync command runs on the main thread.
#[tauri::command]
pub async fn tailscale_addr() -> Option<String> {
    tauri::async_runtime::spawn_blocking(detect_tailscale_addr)
        .await
        .ok()
        .flatten()
}

async fn bind_and_serve(app: &AppHandle) -> Result<(), String> {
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
    // v0.31.24: uploads a quit or crash cut off; a live one is younger than twice the idle limit.
    if let Some(vault) = state.vault.lock().unwrap().clone() {
        sweep_stale_parts(&vault.join("attachments"), std::time::Duration::from_secs(2 * UPLOAD_IDLE_SECS));
    }
    let generation = SERVER_GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
    SERVER_RUNNING.store(true, Ordering::SeqCst);
    let router = stop_guard(router(app.clone()), &SERVER_GENERATION, generation, &SERVER_RUNNING);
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

/// v0.31.1: bumped by every start and every stop. Each started router remembers the
/// value it started with (`stop_guard`); once it moves on, that router refuses.
static SERVER_GENERATION: AtomicU64 = AtomicU64::new(0);

/// v0.31.24: whether a server is running now, so a stale connection is told the truth.
static SERVER_RUNNING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// v0.31.24: set on a stale connection's refusal while a newer server runs. The phone
/// retries such a request once, on a fresh connection (`api/client.ts`).
pub const RESTARTED_HEADER: &str = "x-tesseract-restarted";

/// v0.31.1: "Phone sync off" must reach a phone that is already connected.
///
/// Aborting the accept loop (`stop`) closes the listener, but hyper's per-connection
/// tasks are separate: a phone's keep-alive connections stayed open and kept being
/// served. Seen on the phone: it synced "ok" 12 s after the switch-off, and its next
/// parked long-poll re-registered it as connected after `Presence::clear()`. This layer
/// makes every request on a stopped server's connection a 503 with `Connection: close`,
/// so hyper closes the connection after answering and nothing more is served.
///
/// v0.31.24: a restart (the local-Wi-Fi switch, a port change) also moves the
/// generation on, and the stale connection was told "phone sync is off" while a new
/// server was running (2026-10-04 test desktop run). When `running` says a newer server
/// is up, the answer says so and carries `RESTARTED_HEADER`.
fn stop_guard(
    router: Router,
    current: &'static AtomicU64,
    mine: u64,
    running: &'static std::sync::atomic::AtomicBool,
) -> Router {
    router.layer(middleware::from_fn(move |req: Request, next: Next| async move {
        if current.load(Ordering::SeqCst) != mine {
            let restarted = running.load(Ordering::SeqCst);
            let text = if restarted {
                "phone sync restarted on this desktop; try again"
            } else {
                "phone sync is off on this desktop"
            };
            let mut res = (StatusCode::SERVICE_UNAVAILABLE, text).into_response();
            res.headers_mut().insert(header::CONNECTION, header::HeaderValue::from_static("close"));
            if restarted {
                res.headers_mut().insert(RESTARTED_HEADER, header::HeaderValue::from_static("1"));
            }
            return res;
        }
        next.run(req).await
    }))
}

/// Aborts the server task + tears down mDNS. Cheap and idempotent — safe to call
/// even if nothing is running (Settings toggle-off, app shutdown).
pub async fn stop(app: &AppHandle) {
    let state = app.state::<AppState>();
    // v0.31.1: first, so a request already in flight on a kept-alive connection is
    // refused from this moment on (`stop_guard`).
    SERVER_GENERATION.fetch_add(1, Ordering::SeqCst);
    SERVER_RUNNING.store(false, Ordering::SeqCst);
    if let Some(handle) = state.server_handle.lock().unwrap().take() {
        handle.abort();
    }
    *state.server_error.lock().unwrap() = None;
    let _ = app.emit(SERVER_STATUS_EVENT, ());
    crate::pairing::stop_mdns(app);
    // v0.27: aborting the accept loop does not cancel the per-connection tasks hyper
    // already spawned, so a parked long-poll can outlive the listener by up to its
    // 25s timeout — and its `Registration` would keep that phone marked connected
    // while Phone sync is switched off. Clearing the map is the statement that
    // nothing is reachable any more; the stale handlers then find their slot gone
    // and free nothing on the way out. (v0.31.1: a kept-alive connection outlived it
    // for much longer than 25 s and served new requests; `stop_guard` closes those.)
    app.state::<presence::Presence>().clear();
}

#[cfg(test)]
mod tests {
    use super::*;

    /// v0.37.1 round 10 (ADR-0059): real requests through a router whose two middlewares make
    /// the production decisions (`caller_for_request`, then `compat_gate`) against a real
    /// migrated Vault. Auth still comes first; an older phone (no protocol header) reaches only
    /// the routes about itself, gets 426 elsewhere, and its row names it as the device to update;
    /// a newer phone names this desktop; the same protocol passes.
    #[tokio::test]
    async fn v0_37_1_round10_an_older_phone_reaches_only_the_routes_about_itself() {
        use crate::test_support::TestVault;
        use axum::routing::delete;
        use rusqlite::params;
        use std::sync::{Arc, Mutex};

        let v = TestVault::new();
        for (id, token, revoked) in [("dev-live", "live-token", None), ("dev-gone", "gone-token", Some(5_i64))] {
            v.conn
                .execute(
                    "INSERT INTO devices (id, name, platform, token_hash, token_prefix, created_at, revoked_at) \
                     VALUES (?1, 'phone', 'android', ?2, 'abcdef', 1, ?3)",
                    params![id, crate::pairing::hash_token(token), revoked],
                )
                .unwrap();
        }
        type Db = Arc<Mutex<rusqlite::Connection>>;
        let db: Db = Arc::new(Mutex::new(crate::db::open(&v.vault_path().join("test.db")).unwrap()));
        async fn auth(State(db): State<Db>, mut req: Request, next: Next) -> Response {
            let caller = caller_for_request(&db.lock().unwrap(), req.headers(), 1_000);
            match caller {
                Some(id) => {
                    req.extensions_mut().insert(CallerDevice(id));
                    next.run(req).await
                }
                None => StatusCode::UNAUTHORIZED.into_response(),
            }
        }
        async fn gate(State(db): State<Db>, req: Request, next: Next) -> Response {
            let caller = req.extensions().get::<CallerDevice>().map(|c| c.0.clone());
            let decision = compat_gate(Some(&db.lock().unwrap()), caller.as_deref(), &req, 2_000);
            match decision {
                Ok(_) => next.run(req).await,
                Err(refusal) => refusal.into_response(),
            }
        }
        let app = Router::new()
            .route("/health", get(|| async { "health" }))
            .route("/objects", get(|| async { "pulled" }).post(|| async { "stored" }))
            .route("/devices/me/sync-report", post(|| async { "reported" }))
            .route("/devices/me", delete(|| async { "revoked" }))
            .layer(middleware::from_fn_with_state(db.clone(), gate))
            .layer(middleware::from_fn_with_state(db.clone(), auth));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let client = reqwest::Client::new();
        let current = compat::SYNC_PROTOCOL.to_string();
        let newer = (compat::SYNC_PROTOCOL + 1).to_string();
        let send = |method: reqwest::Method, path: &str, token: Option<&str>, protocol: Option<&str>| {
            let mut r = client.request(method, format!("{base}{path}"));
            if let Some(t) = token {
                r = r.bearer_auth(t);
            }
            if let Some(p) = protocol {
                r = r.header(compat::SYNC_PROTOCOL_HEADER, p);
            }
            r.send()
        };
        let status_of = |db: &Db| -> Option<String> {
            db.lock()
                .unwrap()
                .query_row("SELECT last_sync_status FROM devices WHERE id = 'dev-live'", [], |r| r.get(0))
                .unwrap()
        };
        use reqwest::Method as M;

        // Authentication first, whatever protocol is claimed.
        assert_eq!(send(M::POST, "/objects", None, Some(&current)).await.unwrap().status(), 401);
        assert_eq!(send(M::POST, "/objects", Some("gone-token"), Some(&current)).await.unwrap().status(), 401);
        assert_eq!(send(M::GET, "/health", Some("gone-token"), None).await.unwrap().status(), 401);

        // An older phone: the routes about itself answer, the Vault's routes refuse and change nothing.
        for (m, p) in [(M::GET, "/health"), (M::POST, "/devices/me/sync-report")] {
            assert_eq!(send(m.clone(), p, Some("live-token"), None).await.unwrap().status(), 200, "{m} {p}");
        }
        assert_eq!(status_of(&db), None, "an open route records nothing");
        for (m, p) in [(M::POST, "/objects"), (M::GET, "/objects")] {
            let res = send(m.clone(), p, Some("live-token"), None).await.unwrap();
            assert_eq!(res.status(), 426, "{m} {p}");
            let body: serde_json::Value = res.json().await.unwrap();
            assert_eq!(body["error"], compat::SYNC_PROTOCOL_REFUSED);
            assert_eq!(body["update"], "phone");
        }
        let older = status_of(&db).unwrap();
        assert!(older.contains("update Tesseract on this phone"), "{older}");

        // A newer phone names this desktop.
        let res = send(M::POST, "/objects", Some("live-token"), Some(&newer)).await.unwrap();
        assert_eq!(res.status(), 426);
        assert_eq!(res.json::<serde_json::Value>().await.unwrap()["update"], "desktop");
        assert!(status_of(&db).unwrap().contains("update Tesseract on this desktop"));

        // The same protocol passes.
        let res = send(M::POST, "/objects", Some("live-token"), Some(&current)).await.unwrap();
        assert_eq!((res.status().as_u16(), res.text().await.unwrap()), (200, "stored".to_string()));

        // Disconnect stays open to an older phone, so it can always free its slot.
        assert_eq!(send(M::DELETE, "/devices/me", Some("live-token"), None).await.unwrap().status(), 200);
        server.abort();
    }

    /// The production router wires the gate inside auth (the layer added last runs first), and
    /// the report handler stores the desktop's sentence for an incompatible phone.
    #[test]
    fn v0_37_1_round10_the_gate_sits_inside_auth_and_names_the_device_to_update() {
        // A Windows checkout can hold CRLF; the scans below look for an LF function end.
        let src = include_str!("mod.rs").replace("\r\n", "\n");
        let start = src.find("fn authenticated(app: AppHandle)").unwrap();
        let body = &src[start..start + src[start..].find("\n}\n").unwrap()];
        let gate = body.find("from_fn_with_state(app.clone(), compat_middleware)").expect("gate layered");
        let auth = body.find("from_fn_with_state(app, auth_middleware)").expect("auth layered");
        assert!(gate < auth, "auth must be the outer layer");
        let handlers = include_str!("handlers.rs").replace("\r\n", "\n");
        let report = &handlers[handlers.find("pub(crate) async fn sync_report").unwrap()..];
        let report = &report[..report.find("\n}\n").unwrap()];
        assert!(report.contains("super::compat::device_status(compat)"));
        assert!(report.contains("&status,"));
        let health = &handlers[handlers.find("pub(crate) async fn health").unwrap()..];
        assert!(health[..health.find("\n}\n").unwrap()].contains("sync_protocol: super::compat::SYNC_PROTOCOL"));
    }

    /// 2026-11-22: the user's PC lists the WSL switch (172.30.128.1) before Ethernet and
    /// Wi-Fi, and the old "first private address" put it in the pairing QR.
    #[test]
    fn v0_36_lan_addr_skips_the_wsl_switch_and_prefers_192_168() {
        use std::net::Ipv4Addr;
        let pcs = || {
            vec![
                ("Tailscale".to_string(), Ipv4Addr::new(100, 102, 140, 112)),
                ("vEthernet (WSL (Hyper-V firewall))".to_string(), Ipv4Addr::new(172, 30, 128, 1)),
                ("Ethernet".to_string(), Ipv4Addr::new(192, 168, 1, 4)),
                ("Wi-Fi".to_string(), Ipv4Addr::new(192, 168, 1, 2)),
            ]
        };
        // Among the two home-router addresses, the outbound one wins.
        assert_eq!(pick_lan_addr(pcs(), Some(Ipv4Addr::new(192, 168, 1, 2))).as_deref(), Some("192.168.1.2"));
        assert_eq!(pick_lan_addr(pcs(), Some(Ipv4Addr::new(192, 168, 1, 4))).as_deref(), Some("192.168.1.4"));
        // Offline (no outbound): still never the WSL switch.
        assert_eq!(pick_lan_addr(pcs(), None).as_deref(), Some("192.168.1.4"));
        // An unnamed 172.x adapter loses to a 10.x one on range alone.
        let other = vec![
            ("{GUID-1}".to_string(), Ipv4Addr::new(172, 17, 0, 1)),
            ("{GUID-2}".to_string(), Ipv4Addr::new(10, 0, 0, 7)),
        ];
        assert_eq!(pick_lan_addr(other, None).as_deref(), Some("10.0.0.7"));
        // Only CGNAT and virtual switches: nothing to advertise.
        let none = vec![
            ("Tailscale".to_string(), Ipv4Addr::new(100, 64, 0, 1)),
            ("vEthernet (Default Switch)".to_string(), Ipv4Addr::new(172, 20, 0, 1)),
        ];
        assert_eq!(pick_lan_addr(none, None), None);
    }

    /// 2026-11-22 review: a full-tunnel VPN with a private address is the outbound route,
    /// but a phone on Wi-Fi can't reach it. Wi-Fi must still win.
    #[test]
    fn v0_36_lan_addr_ignores_a_private_vpn_default_route() {
        use std::net::Ipv4Addr;
        let vpn = Ipv4Addr::new(10, 8, 0, 2);
        let named = vec![
            ("OpenVPN Data Channel Offload".to_string(), vpn),
            ("Wi-Fi".to_string(), Ipv4Addr::new(192, 168, 1, 2)),
        ];
        assert_eq!(pick_lan_addr(named, Some(vpn)).as_deref(), Some("192.168.1.2"));
        // A VPN adapter with an unhelpful name still loses to Wi-Fi's home-router range.
        let unnamed = vec![
            ("{GUID-VPN}".to_string(), vpn),
            ("Wi-Fi".to_string(), Ipv4Addr::new(192, 168, 1, 2)),
        ];
        assert_eq!(pick_lan_addr(unnamed, Some(vpn)).as_deref(), Some("192.168.1.2"));
    }

    /// v0.30.2: the header name is written twice — here and in the shared API
    /// contract the phone reads. Drift is silent: the phone sees no header, falls back
    /// to "every 401 is a revocation", and the bug this header exists for is back.
    #[test]
    fn v0_30_2_the_vault_id_header_matches_the_shared_contract() {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
        let shared = std::fs::read_to_string(root.join("../../../packages/shared/src/api.ts")).unwrap();
        let expected = format!("export const VAULT_ID_HEADER = '{VAULT_ID_HEADER}';");
        assert!(shared.contains(&expected), "packages/shared/src/api.ts must declare {expected}");
    }

    /// v0.31.24: the restart header is written twice too; drifted, the phone never resends.
    #[test]
    fn v0_31_24_the_restarted_header_matches_the_shared_contract() {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
        let shared = std::fs::read_to_string(root.join("../../../packages/shared/src/api.ts")).unwrap();
        let expected = format!("export const RESTARTED_HEADER = '{RESTARTED_HEADER}';");
        assert!(shared.contains(&expected), "packages/shared/src/api.ts must declare {expected}");
    }

    /// v0.30.3: the phone shows this name in place of the desktop's IP, so it must never
    /// be blank — an empty or whitespace name is no name, and the phone says "your desktop".
    #[test]
    fn v0_30_3_the_desktop_name_is_trimmed_and_never_blank() {
        assert_eq!(clean_desktop_name(Some("  NIKHIL-PC \n".into())), Some("NIKHIL-PC".into()));
        assert_eq!(clean_desktop_name(Some("   ".into())), None);
        assert_eq!(clean_desktop_name(None), None);
        assert_eq!(clean_desktop_name(Some("My-MacBook.local".into())), Some("My-MacBook".into()));
        assert!(desktop_name().is_some(), "this machine has a name, and sysinfo can read it");
    }

    /// v0.30.2: quick at first, then once a minute, and never a zero wait — a zero
    /// would turn a machine with no Tailscale into a busy loop.
    #[test]
    fn v0_30_2_retry_backs_off_to_a_minute_and_stays_there() {
        let secs: Vec<u64> = (0..7).map(|a| retry_delay(a).as_secs()).collect();
        assert_eq!(secs, vec![2, 5, 10, 30, 60, 60, 60]);
        assert_eq!(retry_delay(u32::MAX).as_secs(), 60);
    }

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

    // ---- v0.24.11: the /pair throttle -----------------------------------

    /// A burst is spendable exactly once, and what refills it is the window closing —
    /// not time passing generally. Both halves matter: a limiter that never refills
    /// locks the owner out of their own pairing screen, and one that refills early is
    /// not a limit.
    #[test]
    fn v0_24_11_pair_budget_spends_its_burst_then_refuses_until_the_window_closes() {
        let t0 = std::time::Instant::now();
        let mut budget = None;

        for i in 0..PAIR_BURST {
            let (next, allowed) = spend_pair_budget(budget, t0);
            assert!(allowed, "request {i} is inside the burst and must be allowed");
            budget = Some(next);
        }

        let (after, allowed) = spend_pair_budget(budget, t0);
        assert!(!allowed, "the {}th request in one window must be refused", PAIR_BURST + 1);
        budget = Some(after);

        // Still inside the window: still refused. A refused request must not itself
        // reset anything, or an attacker's own traffic would keep the door open.
        let (after, allowed) = spend_pair_budget(budget, t0 + PAIR_WINDOW - ONE_MS);
        assert!(!allowed, "the window has not closed yet");
        budget = Some(after);

        let (_, allowed) = spend_pair_budget(budget, t0 + PAIR_WINDOW);
        assert!(allowed, "the window closed, so the budget is new");
    }

    /// A long-idle source comes back with **one** burst, not with credit for every
    /// window it sat out. The distinction is why a closed window builds a fresh budget
    /// rather than adding to the old one.
    #[test]
    fn v0_24_11_pair_budget_does_not_accumulate_while_idle() {
        let t0 = std::time::Instant::now();
        let idle_for_an_hour = t0 + std::time::Duration::from_secs(3600);

        let spent = PairBudget { window_start: t0, remaining: 0 };
        let mut budget = Some(spent);
        for _ in 0..PAIR_BURST {
            let (next, allowed) = spend_pair_budget(budget, idle_for_an_hour);
            assert!(allowed);
            budget = Some(next);
        }
        let (_, allowed) = spend_pair_budget(budget, idle_for_an_hour);
        assert!(!allowed, "an hour of silence buys one burst, not sixty");
    }

    /// Budgets are per address, so one source exhausting itself must not touch the
    /// phone the user is actually holding. The map keying is what provides this; the
    /// test pins it because "throttled the wrong device" is a silent failure.
    #[test]
    fn v0_24_11_pair_budgets_are_kept_per_source_address() {
        let t0 = std::time::Instant::now();
        let mut buckets: std::collections::HashMap<std::net::IpAddr, PairBudget> =
            Default::default();
        let attacker: std::net::IpAddr = "192.168.1.99".parse().unwrap();
        let phone: std::net::IpAddr = "192.168.1.42".parse().unwrap();

        for _ in 0..PAIR_BURST + 5 {
            let (next, _) = spend_pair_budget(buckets.get(&attacker).copied(), t0);
            buckets.insert(attacker, next);
        }
        let (_, attacker_allowed) = spend_pair_budget(buckets.get(&attacker).copied(), t0);
        assert!(!attacker_allowed);

        let (_, phone_allowed) = spend_pair_budget(buckets.get(&phone).copied(), t0);
        assert!(phone_allowed, "an unrelated address has its own budget");
    }

    /// The map may not grow without bound, and pruning must not evict a source that is
    /// currently being throttled — dropping a spent budget would hand it a fresh one,
    /// turning the cleanup into the bypass.
    #[test]
    fn v0_24_11_pruning_forgets_idle_sources_and_keeps_live_ones() {
        let t0 = std::time::Instant::now();
        let mut buckets: std::collections::HashMap<std::net::IpAddr, PairBudget> =
            Default::default();

        // Under the cap, nothing is walked at all — cheap path, and asserted so a
        // future "prune every request" change is a deliberate one.
        buckets.insert("10.0.0.1".parse().unwrap(), PairBudget { window_start: t0, remaining: 0 });
        prune_pair_budgets(&mut buckets, t0 + std::time::Duration::from_secs(3600));
        assert_eq!(buckets.len(), 1, "under the cap, pruning is a no-op");

        // Over the cap: stale entries go, the live one stays.
        for i in 0..=PAIR_BUCKET_CAP {
            let ip = std::net::IpAddr::V4(std::net::Ipv4Addr::from(0x0a00_0000u32 + i as u32 + 2));
            buckets.insert(ip, PairBudget { window_start: t0, remaining: 0 });
        }
        let live: std::net::IpAddr = "203.0.113.7".parse().unwrap();
        let later = t0 + std::time::Duration::from_secs(3600);
        buckets.insert(live, PairBudget { window_start: later, remaining: 0 });

        prune_pair_budgets(&mut buckets, later);
        assert_eq!(
            buckets.keys().copied().collect::<Vec<_>>(),
            vec![live],
            "an address still inside its window keeps its spent budget",
        );
    }

    const ONE_MS: std::time::Duration = std::time::Duration::from_millis(1);

    /// v0.31.1: stopping must reach a connection the phone already holds. Aborting the
    /// accept loop (what `stop` does) leaves a kept-alive connection being served; the
    /// guard answers its next request with a 503 and closes it, so nothing after that
    /// gets through.
    #[tokio::test]
    async fn v0_31_1_a_stopped_server_refuses_a_kept_alive_connection() {
        static GENERATION: AtomicU64 = AtomicU64::new(1);
        static RUNNING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
        let app = stop_guard(Router::new().route("/ping", get(|| async { "pong" })), &GENERATION, 1, &RUNNING);
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/ping", listener.local_addr().unwrap());
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

        let client = reqwest::Client::new();
        let first = client.get(&url).send().await.unwrap();
        assert_eq!(first.status(), StatusCode::OK);
        assert_eq!(first.text().await.unwrap(), "pong");

        // What `stop` does, in its order.
        GENERATION.fetch_add(1, Ordering::SeqCst);
        server.abort();
        let _ = server.await;

        let second = client.get(&url).send().await.expect("the kept-alive connection answers");
        assert_eq!(second.status(), StatusCode::SERVICE_UNAVAILABLE, "a stopped server serves nothing");
        assert_eq!(second.headers().get(header::CONNECTION).unwrap(), "close");
        let _ = second.text().await;

        assert!(
            client.get(&url).send().await.is_err(),
            "the connection was closed and the listener is gone, so nothing answers"
        );
    }

    /// v0.31.24: after a restart, a stale connection is told the server restarted (with
    /// `RESTARTED_HEADER`, so the phone retries), not that phone sync is off.
    #[tokio::test]
    async fn v0_31_24_a_restarted_server_says_so_on_a_stale_connection() {
        static GENERATION: AtomicU64 = AtomicU64::new(1);
        static RUNNING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(true);
        let app = stop_guard(Router::new().route("/ping", get(|| async { "pong" })), &GENERATION, 1, &RUNNING);
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/ping", listener.local_addr().unwrap());
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let client = reqwest::Client::new();
        assert_eq!(client.get(&url).send().await.unwrap().status(), StatusCode::OK);

        // A restart: the generation moves on twice (stop, start) and a server runs.
        GENERATION.fetch_add(2, Ordering::SeqCst);
        let stale = client.get(&url).send().await.unwrap();
        assert_eq!(stale.status(), StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(stale.headers().get(RESTARTED_HEADER).unwrap(), "1");
        assert!(stale.text().await.unwrap().contains("restarted"), "not 'phone sync is off'");

        // Switched off: the old wording, and no retry header.
        RUNNING.store(false, Ordering::SeqCst);
        let client = reqwest::Client::new();
        let off = client.get(&url).send().await.unwrap();
        assert!(off.headers().get(RESTARTED_HEADER).is_none());
        assert_eq!(off.text().await.unwrap(), "phone sync is off on this desktop");
        server.abort();
    }

    /// v0.31.24: only stale `.part` files go; a live upload's and every finished file stay.
    #[test]
    fn v0_31_24_startup_removes_only_stale_upload_parts() {
        let dir = std::env::temp_dir().join(format!("tess-parts-{}", uuid::Uuid::now_v7()));
        std::fs::create_dir_all(&dir).unwrap();
        let old = dir.join("a.0001.part");
        let fresh = dir.join("b.0002.part");
        let done = dir.join("c.mp4");
        for p in [&old, &fresh, &done] {
            std::fs::write(p, b"x").unwrap();
        }
        let hour_ago = std::time::SystemTime::now() - std::time::Duration::from_secs(3600);
        std::fs::File::options().write(true).open(&old).unwrap().set_modified(hour_ago).unwrap();
        std::fs::File::options().write(true).open(&done).unwrap().set_modified(hour_ago).unwrap();

        assert_eq!(sweep_stale_parts(&dir, std::time::Duration::from_secs(120)), 1);
        assert!(!old.exists(), "an hour-old .part is an upload that never finished");
        assert!(fresh.exists(), "a .part written just now may be a live upload");
        assert!(done.exists(), "a finished attachment is never touched");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// v0.31.24: a body that stops sending is abandoned after the idle limit, not waited on.
    #[tokio::test]
    async fn v0_31_24_a_stalled_upload_gives_up() {
        use futures_util::StreamExt;
        let chunks = futures_util::stream::iter([Ok::<_, std::io::Error>(axum::body::Bytes::from_static(b"first"))])
            .chain(futures_util::stream::pending());
        let body = axum::body::Body::from_stream(chunks);
        let path = std::env::temp_dir().join(format!("tess-stall-{}.part", uuid::Uuid::now_v7()));
        let res = tokio::time::timeout(
            std::time::Duration::from_secs(5),
            handlers::stream_to_file(body, &path, 1024, std::time::Duration::from_millis(200)),
        )
        .await
        .expect("a silent client must not be waited on for ever");
        assert_eq!(res.expect_err("it gives up").0, StatusCode::REQUEST_TIMEOUT);
        let _ = std::fs::remove_file(&path);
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
