//! v0.32 Stage A (ADR-0055): the phone's iroh transport.
//!
//! One iroh endpoint per process, bound lazily by `start`, and an HTTP/1.1 client that
//! speaks `iroh-http-core`'s wire format (ALPN `iroh-http/2`, one request per QUIC
//! bidirectional stream) to the paired desktop. The desktop serves its normal axum
//! router behind the same protocol, so every route and its bearer-token auth are the
//! ones the TCP path uses.
//!
//! **The desktop's key is the address.** Every call dials the `EndpointId` from the
//! pairing QR. iroh's QUIC/TLS handshake proves the peer holds that key before
//! `fetch_request` opens a stream, so a different desktop fails at the handshake and
//! no request bytes (token included) are ever written to it.
//!
//! Bodies never cross the bridge as bytes for files: `upload_from_file` streams from
//! disk and `download_to_file` streams to disk, 64 KiB at a time, so a 200 MB
//! attachment never touches the Java or JS heap (gate A5). Small JSON bodies are
//! strings.
//!
//! Everything async runs on this library's own Tokio runtime; the UniFFI future the
//! caller awaits only waits on a `JoinHandle`, and dropping it (a cancelled Kotlin
//! coroutine) aborts the work. `cancel(request_id)` does the same from JS.
//!
//! Stage B replaces the HTTP layer (D1) and moves the key into the Android Keystore;
//! the exported surface (`request`, `upload_from_file`, `download_to_file`, `cancel`,
//! `network_change`) is the part meant to survive.

mod jni;

use std::collections::HashMap;
use std::future::Future;
use std::net::SocketAddr;
use std::sync::atomic::{AtomicI64, AtomicU64, Ordering};
use std::sync::{Arc, LazyLock, Mutex, OnceLock};
use std::time::{Duration, Instant};

use bytes::Bytes;
use futures_util::TryStreamExt;
use http_body_util::BodyExt;
use iroh_http_core::{
    fetch_request, Body, DiscoveryOptions, FetchError, IrohEndpoint, NodeOptions, StackConfig,
};
use tokio::io::AsyncWriteExt;

uniffi::setup_scaffolding!();

/// Cap on a response read into memory (`request`, and the answer to an upload). An
/// Object page is a few MB; anything near this is a desktop bug, not data.
const MAX_SMALL_BODY: usize = 64 * 1024 * 1024;

/// A file transfer that moves no bytes for this long is abandoned. The same order as
/// the native HTTP client's own read/write stall limit on the TCP path.
const TRANSFER_STALL: Duration = Duration::from_secs(60);

/// Read size when streaming a file into a request body.
const CHUNK: usize = 64 * 1024;

/// How long a `cancel` for a request that has not registered yet is remembered. The
/// gap it covers (JS abort → the native call reaching `on_runtime`) is milliseconds;
/// the limit only keeps cancels of already-finished requests from piling up. Older
/// entries are pruned whenever a request registers or a cancel is stored
/// (`prune_early_cancels`), so they cannot outlive the next call by more than this.
const EARLY_CANCEL_TTL: Duration = Duration::from_secs(300);

// ── Types that cross the bridge ─────────────────────────────────────────────────

/// Every failure, flattened to its message on the Kotlin side.
#[derive(Debug, thiserror::Error, uniffi::Error)]
#[uniffi(flat_error)]
pub enum IrohError {
    #[error("the iroh endpoint is not running; call start() first")]
    NotStarted,
    #[error("invalid input: {0}")]
    InvalidInput(String),
    /// No connection to the expected key: the QUIC/TLS handshake failed or never
    /// completed. Nothing of the request was sent.
    #[error("handshake failed, no request sent: {0}")]
    Handshake(String),
    /// `start` was given a different key from the one the process's endpoint is
    /// already bound with. Only a process restart can change the identity.
    #[error("the iroh endpoint is already running as {0}; a different key needs an app restart")]
    IdentityMismatch(String),
    #[error("connection failed: {0}")]
    Connection(String),
    #[error("timed out")]
    Timeout,
    #[error("transfer stalled: no bytes moved for {0} s")]
    Stalled(u64),
    #[error("cancelled")]
    Cancelled,
    #[error("file error: {0}")]
    File(String),
    #[error("internal error: {0}")]
    Internal(String),
}

#[derive(Debug, Clone, uniffi::Record)]
pub struct IrohHeader {
    pub name: String,
    pub value: String,
}

/// The desktop to dial: its `EndpointId` (lowercase base32, from the QR's `irohId`)
/// and address hints (`irohAddrs`: relay URLs and `ip:port` direct addresses).
#[derive(Debug, Clone, uniffi::Record)]
pub struct IrohPeer {
    pub id: String,
    pub addrs: Vec<String>,
}

/// How an exchange reached the desktop, for the gate logs (A5, A8).
///
/// For `request`, `upload_from_file` and `download_to_file` the kind comes from the
/// bytes the endpoint moved on direct and relay paths while the exchange ran
/// (`kind_from_bytes`), not from which paths happened to be open at the end. For
/// `peer_route` it is still the open-path snapshot, and the byte fields are `None`.
#[derive(Debug, Clone, uniffi::Record)]
pub struct IrohRoute {
    /// `direct`, `relay`, `mixed` or `unknown`.
    pub kind: String,
    /// For an exchange: the desktop's direct candidates (`ip:port`, joined with `,`) for
    /// `direct` and `mixed`, or the relay URL for `relay`. The candidates are every direct
    /// address open at either end of the exchange, not the one socket that carried the
    /// bytes: the endpoint-wide counters can't tell those apart. For `peer_route`, the
    /// one open path it reports.
    pub addr: Option<String>,
    pub rtt_ms: Option<f64>,
    /// What the log prints after `via`: `direct candidates [<addrs>]`, `relay <url>`,
    /// `mixed (direct candidates [<addrs>] N B, relay <url> N B)` or `unknown -`.
    /// `peer_route` prints `<kind> <addr>`.
    pub label: String,
    /// UDP payload bytes, both directions, on direct (IP) paths during the exchange.
    pub direct_bytes: Option<i64>,
    /// The same on relay paths.
    pub relay_bytes: Option<i64>,
    /// Other exchanges that ran at some point during this one. The byte counters are
    /// the endpoint's, so when this is not 0 they include those exchanges' bytes too.
    pub shared: Option<i64>,
    /// The exchange's number in this process (1, 2, …), also on its `paths:` and
    /// `candidates:` lines, so lines that interleave in the log can be matched up.
    /// `None` from `peer_route`.
    pub seq: Option<i64>,
    /// Per-transport counters, for transfers of at least `PATHS_LINE_MIN` bytes.
    pub paths_line: Option<String>,
    /// What the endpoint knows of the desktop's addresses (and its own), set on the
    /// first exchange of the process and whenever the route changes.
    pub candidates_line: Option<String>,
}

#[derive(Debug, Clone, uniffi::Record)]
pub struct IrohResponse {
    pub status: i32,
    pub headers: Vec<IrohHeader>,
    /// The response body as text. Empty for a successful `download_to_file`, whose
    /// body went to the file.
    pub body: String,
    /// Body bytes read, written to the file, or sent from the file.
    pub bytes: i64,
    pub elapsed_ms: i64,
    pub route: IrohRoute,
}

#[derive(Debug, Clone, uniffi::Record)]
pub struct IrohStarted {
    pub node_id: String,
    /// How long `bind` took; 0 when the endpoint was already running.
    pub bind_ms: i64,
    pub already_running: bool,
}

#[derive(Debug, Clone, uniffi::Record)]
pub struct IrohStatus {
    pub running: bool,
    pub node_id: Option<String>,
    pub home_relay: Option<String>,
    pub direct_addrs: Vec<String>,
}

// ── Process-wide state ──────────────────────────────────────────────────────────

fn runtime() -> &'static tokio::runtime::Runtime {
    static RT: OnceLock<tokio::runtime::Runtime> = OnceLock::new();
    RT.get_or_init(|| {
        tokio::runtime::Builder::new_multi_thread()
            .worker_threads(3)
            .thread_name("tesseract-iroh")
            .enable_all()
            .build()
            .expect("failed to build the iroh runtime")
    })
}

/// iroh recommends one endpoint per application. It lives as long as the process: the
/// normal UI, the pipeline service and the headless share task share one process.
static ENDPOINT: tokio::sync::OnceCell<IrohEndpoint> = tokio::sync::OnceCell::const_new();

/// Work that `cancel(request_id)` can stop, and cancels that arrived first.
#[derive(Default)]
struct Registry {
    /// Running calls, each with the serial of the registration that owns the entry.
    running: HashMap<i64, (u64, tokio::task::AbortHandle)>,
    /// `cancel` calls for ids not (yet) running. JS can abort between handing the
    /// call to the bridge and the call reaching `on_runtime`; without this, that
    /// cancel found nothing and the request still went out.
    cancelled_early: HashMap<i64, Instant>,
}

static REGISTRY: LazyLock<Mutex<Registry>> = LazyLock::new(Default::default);

/// Owner tags for registry entries, so a finished call never removes another's entry.
static NEXT_SERIAL: AtomicU64 = AtomicU64::new(1);

/// Request ids, unique for the life of the process. JS asks for one per call
/// (`next_request_id`) instead of counting itself: the JS runtime can reload (an OTA
/// update, a dev reload) while this library, its endpoint and its running calls stay.
static NEXT_REQUEST_ID: AtomicI64 = AtomicI64::new(1);

fn endpoint() -> Result<IrohEndpoint, IrohError> {
    ENDPOINT.get().cloned().ok_or(IrohError::NotStarted)
}

fn lock_registry() -> std::sync::MutexGuard<'static, Registry> {
    REGISTRY.lock().unwrap_or_else(|e| e.into_inner())
}

/// Keeps a spawned task registered for `cancel` and aborts it when the caller stops
/// waiting, so a dropped future never leaves a transfer running unseen.
struct InFlight {
    id: Option<(i64, u64)>,
    abort: tokio::task::AbortHandle,
}

impl Drop for InFlight {
    fn drop(&mut self) {
        if let Some((id, serial)) = self.id {
            let mut registry = lock_registry();
            // Only our own entry: another call may hold the id by now.
            if registry.running.get(&id).is_some_and(|(owner, _)| *owner == serial) {
                registry.running.remove(&id);
            }
        }
        // A no-op once the task has finished.
        self.abort.abort();
    }
}

/// Spawn `work` and register it under `request_id`, in one step under the registry
/// lock, so a `cancel` is either seen here (and the work never starts) or finds the
/// running entry.
fn spawn_registered<T, F>(
    request_id: Option<i64>,
    work: F,
) -> Result<(tokio::task::JoinHandle<Result<T, IrohError>>, InFlight), IrohError>
where
    T: Send + 'static,
    F: Future<Output = Result<T, IrohError>> + Send + 'static,
{
    let Some(id) = request_id else {
        let handle = runtime().spawn(work);
        let abort = handle.abort_handle();
        return Ok((handle, InFlight { id: None, abort }));
    };
    let mut registry = lock_registry();
    may_register(&mut registry, id, Instant::now())?;
    let handle = runtime().spawn(work);
    let abort = handle.abort_handle();
    let serial = NEXT_SERIAL.fetch_add(1, Ordering::Relaxed);
    registry.running.insert(id, (serial, abort.clone()));
    Ok((handle, InFlight { id: Some((id, serial)), abort }))
}

/// Whether `id` may start now: not cancelled before it arrived (that cancel is used up
/// here) and not already running. Prunes old early cancels first. The caller holds the
/// registry lock until the work is registered.
fn may_register(registry: &mut Registry, id: i64, now: Instant) -> Result<(), IrohError> {
    prune_early_cancels(registry, now);
    if registry.cancelled_early.remove(&id).is_some() {
        return Err(IrohError::Cancelled);
    }
    if registry.running.contains_key(&id) {
        return Err(IrohError::InvalidInput(format!("request id {id} is already in use")));
    }
    Ok(())
}

/// Forget early cancels older than `EARLY_CANCEL_TTL`.
fn prune_early_cancels(registry: &mut Registry, now: Instant) {
    registry
        .cancelled_early
        .retain(|_, at| now.duration_since(*at) < EARLY_CANCEL_TTL);
}

/// Run `work` on this library's runtime and wait for it from whatever executor is
/// polling (UniFFI's, driven from Kotlin). Awaiting a `JoinHandle` needs no Tokio
/// context, so Kotlin never has to enter one.
async fn on_runtime<T, F>(request_id: Option<i64>, work: F) -> Result<T, IrohError>
where
    T: Send + 'static,
    F: Future<Output = Result<T, IrohError>> + Send + 'static,
{
    let (handle, _registered) = spawn_registered(request_id, work)?;
    match handle.await {
        Ok(result) => result,
        Err(e) if e.is_cancelled() => Err(IrohError::Cancelled),
        Err(e) => Err(IrohError::Internal(format!("task failed: {e}"))),
    }
}

/// Bound `work` by `timeout_ms` when it is positive; `None` or 0 means no limit.
async fn with_limit<T>(
    timeout_ms: Option<i64>,
    work: impl Future<Output = Result<T, IrohError>>,
) -> Result<T, IrohError> {
    match timeout_ms.filter(|ms| *ms > 0) {
        Some(ms) => tokio::time::timeout(Duration::from_millis(ms as u64), work)
            .await
            .unwrap_or(Err(IrohError::Timeout)),
        None => work.await,
    }
}

/// End a transfer that has moved no bytes for `TRANSFER_STALL`. `last_progress_ms`
/// is milliseconds since `started` at the last chunk.
async fn stall_guard<T>(
    work: impl Future<Output = Result<T, IrohError>>,
    last_progress_ms: Arc<AtomicI64>,
    started: Instant,
) -> Result<T, IrohError> {
    tokio::pin!(work);
    let mut tick = tokio::time::interval(Duration::from_secs(5));
    loop {
        tokio::select! {
            result = &mut work => return result,
            _ = tick.tick() => {
                let idle = millis_since(started) - last_progress_ms.load(Ordering::Relaxed);
                if idle > TRANSFER_STALL.as_millis() as i64 {
                    return Err(IrohError::Stalled(TRANSFER_STALL.as_secs()));
                }
            }
        }
    }
}

fn millis_since(started: Instant) -> i64 {
    i64::try_from(started.elapsed().as_millis()).unwrap_or(i64::MAX)
}

// ── Keys and addresses ──────────────────────────────────────────────────────────

/// A new 32-byte Ed25519 secret, hex-encoded. The phone calls this once and keeps the
/// result (Stage A: expo-secure-store; Stage B: wrapped by an Android Keystore key).
#[uniffi::export]
pub fn generate_secret_key_hex() -> Result<String, IrohError> {
    let key = iroh_http_core::generate_secret_key()
        .map_err(|e| IrohError::Internal(format!("key generation: {e}")))?;
    Ok(key.iter().map(|b| format!("{b:02x}")).collect())
}

fn parse_secret_key(hex: &str) -> Result<[u8; 32], IrohError> {
    let hex = hex.trim();
    if hex.len() != 64 || !hex.is_ascii() {
        return Err(IrohError::InvalidInput(
            "the secret key must be 64 hex characters".into(),
        ));
    }
    let mut key = [0u8; 32];
    for (i, byte) in key.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&hex[i * 2..i * 2 + 2], 16)
            .map_err(|_| IrohError::InvalidInput("the secret key is not hex".into()))?;
    }
    Ok(key)
}

/// The desktop as iroh dials it, plus its id in canonical form for logs and stats.
struct Target {
    id: String,
    addr: iroh::EndpointAddr,
}

fn target(peer: &IrohPeer) -> Result<Target, IrohError> {
    let parsed = iroh_http_core::parse_node_addr(peer.id.trim())
        .map_err(|e| IrohError::InvalidInput(format!("desktop id {:?}: {e}", peer.id)))?;
    Ok(Target {
        id: iroh_http_core::base32_encode(parsed.node_id.as_bytes()),
        addr: endpoint_addr(parsed.node_id, &peer.addrs),
    })
}

/// `id` plus every address hint that parses. A hint that doesn't is skipped rather than
/// failing the dial: the key is what matters, and discovery can still find the desktop.
fn endpoint_addr(id: iroh::PublicKey, hints: &[String]) -> iroh::EndpointAddr {
    let mut addr = iroh::EndpointAddr::new(id);
    for hint in hints {
        let hint = hint.trim();
        if hint.contains("://") {
            if let Ok(url) = hint.parse::<iroh::RelayUrl>() {
                addr = addr.with_relay_url(url);
            }
        } else if let Ok(sock) = hint.parse::<SocketAddr>() {
            if sock.port() != 0 {
                addr = addr.with_ip_addr(sock);
            }
        }
    }
    addr
}

// ── HTTP over iroh ──────────────────────────────────────────────────────────────

fn build_request(
    target: &Target,
    method: &str,
    path: &str,
    headers: &[IrohHeader],
    body: Body,
) -> Result<http::Request<Body>, IrohError> {
    if !path.starts_with('/') {
        return Err(IrohError::InvalidInput(format!(
            "path must start with '/': {path:?}"
        )));
    }
    let method = http::Method::from_bytes(method.as_bytes())
        .map_err(|_| IrohError::InvalidInput(format!("invalid method {method:?}")))?;
    let mut builder = http::Request::builder()
        .method(method)
        .uri(path)
        .header(http::header::HOST, target.id.as_str());
    for h in headers {
        builder = builder.header(h.name.as_str(), h.value.as_str());
    }
    builder
        .body(body)
        .map_err(|e| IrohError::InvalidInput(format!("request: {e}")))
}

async fn send(
    ep: &IrohEndpoint,
    addr: &iroh::EndpointAddr,
    req: http::Request<Body>,
) -> Result<http::Response<Body>, IrohError> {
    // No response decompression: the desktop serves no compression, and the request
    // carries no Accept-Encoding, so the layer would only add work.
    let cfg = StackConfig::default().with_decompression(false);
    fetch_request(ep, addr, req, &cfg)
        .await
        .map_err(map_fetch_error)
}

/// noq's wording for a QUIC close carrying a TLS alert (`TransportErrorCode`'s
/// `Display` for codes 0x100..0x200). `fetch_request` only hands back the dial error as
/// text, so this is the one way to tell a refused identity from a network failure here.
const TLS_FAILURE_TEXT: &str = "the cryptographic handshake failed";

fn map_fetch_error(e: FetchError) -> IrohError {
    match e {
        // `fetch_request` names a failed dial `connect: …`. No stream (so no request)
        // exists yet whatever the cause, but only a TLS alert means the key was refused;
        // an unreachable relay or address fails here too and is a network failure.
        FetchError::ConnectionFailed { detail, .. } if detail.starts_with("connect:") => {
            if detail.contains(TLS_FAILURE_TEXT) {
                IrohError::Handshake(detail)
            } else if detail.contains("timed out") {
                IrohError::Timeout
            } else {
                IrohError::Connection(format!("no connection, no request sent: {detail}"))
            }
        }
        FetchError::Timeout => IrohError::Timeout,
        FetchError::Cancelled => IrohError::Cancelled,
        other => IrohError::Connection(other.to_string()),
    }
}

async fn collect_small(body: Body) -> Result<Bytes, IrohError> {
    http_body_util::Limited::new(body, MAX_SMALL_BODY)
        .collect()
        .await
        .map(|c| c.to_bytes())
        .map_err(|e| IrohError::Connection(format!("reading the response: {e}")))
}

/// The open-path snapshot for `peer_route`: which of the desktop's paths iroh has open
/// right now. An open relay path wins over an open direct one (`peer_stats` reports it
/// that way), so this says nothing about where an exchange's bytes went, and it must not
/// decide whether a direct path exists: gate A3 picks its socket with `probe_socket_for`.
/// Exchanges are labelled from their bytes instead (`Window`).
async fn route_to(ep: &IrohEndpoint, peer_id: &str) -> IrohRoute {
    let (kind, addr, rtt_ms) = match ep.peer_stats(peer_id).await {
        None => ("unknown", None, None),
        Some(stats) if stats.relay => ("relay", stats.relay_url, stats.rtt_ms),
        Some(stats) => {
            let direct = stats.paths.iter().find(|p| p.active && !p.relay);
            let kind = if direct.is_some() { "direct" } else { "unknown" };
            (kind, direct.map(|p| p.addr.clone()), stats.rtt_ms)
        }
    };
    IrohRoute {
        kind: kind.into(),
        label: format!("{kind} {}", addr.as_deref().unwrap_or("-")),
        addr,
        rtt_ms,
        direct_bytes: None,
        relay_bytes: None,
        shared: None,
        seq: None,
        paths_line: None,
        candidates_line: None,
    }
}

// ── Which path carried an exchange's bytes ──────────────────────────────────────
//
// iroh-http-core keeps its pooled QUIC connection private, so the per-connection
// `Connection::paths()` stats can't be read from here. iroh's endpoint-wide socket
// metrics can: UDP payload bytes sent and received over IPv4, IPv6 and the relay
// (`iroh::metrics::EndpointMetrics::socket`, on by iroh's default `metrics` feature).
// The phone's endpoint talks to one desktop, so a before/after difference is that
// desktop's traffic, plus whatever else the endpoint sent meanwhile: other exchanges
// (counted in `shared`), relay address checks and hole-punching probes. A large
// transfer drowns that out; a tiny request may not.

/// A transfer at least this large also logs its per-transport counters (`paths:`).
const PATHS_LINE_MIN: u64 = 1_000_000;

/// The share of an exchange's bytes one kind of path must carry to name it alone.
const SOLE_PATH_PERCENT: u128 = 95;

/// iroh's endpoint-wide UDP payload byte counters.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
struct Counters {
    ipv4_rx: u64,
    ipv4_tx: u64,
    ipv6_rx: u64,
    ipv6_tx: u64,
    relay_rx: u64,
    relay_tx: u64,
}

impl Counters {
    fn read(ep: &iroh::Endpoint) -> Self {
        let s = &ep.metrics().socket;
        Self {
            ipv4_rx: s.recv_data_ipv4.get(),
            ipv4_tx: s.send_ipv4.get(),
            ipv6_rx: s.recv_data_ipv6.get(),
            ipv6_tx: s.send_ipv6.get(),
            relay_rx: s.recv_data_relay.get(),
            relay_tx: s.send_relay.get(),
        }
    }

    /// What moved between `before` and `self`.
    fn since(self, before: Counters) -> Counters {
        Counters {
            ipv4_rx: self.ipv4_rx.saturating_sub(before.ipv4_rx),
            ipv4_tx: self.ipv4_tx.saturating_sub(before.ipv4_tx),
            ipv6_rx: self.ipv6_rx.saturating_sub(before.ipv6_rx),
            ipv6_tx: self.ipv6_tx.saturating_sub(before.ipv6_tx),
            relay_rx: self.relay_rx.saturating_sub(before.relay_rx),
            relay_tx: self.relay_tx.saturating_sub(before.relay_tx),
        }
    }

    fn direct(&self) -> u64 {
        self.ipv4_rx
            .saturating_add(self.ipv4_tx)
            .saturating_add(self.ipv6_rx)
            .saturating_add(self.ipv6_tx)
    }

    fn relay(&self) -> u64 {
        self.relay_rx.saturating_add(self.relay_tx)
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum PathKind {
    Direct,
    Relay,
    Mixed,
    /// No bytes moved at all.
    Unknown,
}

impl PathKind {
    fn as_str(self) -> &'static str {
        match self {
            PathKind::Direct => "direct",
            PathKind::Relay => "relay",
            PathKind::Mixed => "mixed",
            PathKind::Unknown => "unknown",
        }
    }
}

/// `direct` when at least 95% of the bytes went over direct paths, `relay` when at
/// least 95% went through the relay, `mixed` otherwise, `unknown` when nothing moved.
fn kind_from_bytes(direct: u64, relay: u64) -> PathKind {
    let (direct, relay) = (u128::from(direct), u128::from(relay));
    let total = direct + relay;
    if total == 0 {
        PathKind::Unknown
    } else if direct * 100 >= total * SOLE_PATH_PERCENT {
        PathKind::Direct
    } else if relay * 100 >= total * SOLE_PATH_PERCENT {
        PathKind::Relay
    } else {
        PathKind::Mixed
    }
}

/// The text after `via` in the exchange log line. `candidates` is the desktop's direct
/// candidate list (`direct_candidates`, possibly empty); `relay_url` is `-` when unknown.
/// The direct side is a candidate list on purpose: the counters say how many bytes went
/// over direct paths, not which of the open addresses carried them.
fn route_label(kind: PathKind, candidates: &str, relay_url: &str, direct: u64, relay: u64) -> String {
    match kind {
        PathKind::Direct => format!("direct candidates [{candidates}]"),
        PathKind::Relay => format!("relay {relay_url}"),
        PathKind::Mixed => {
            format!("mixed (direct candidates [{candidates}] {direct} B, relay {relay_url} {relay} B)")
        }
        PathKind::Unknown => "unknown -".into(),
    }
}

/// What the endpoint knows about the desktop's addresses at one moment.
#[derive(Debug, Clone, Default)]
struct RemoteView {
    /// Every known address with `open` or `inactive` (iroh's `TransportAddrUsage`).
    all: Vec<(String, bool)>,
    open_ip: Vec<SocketAddr>,
    open_relay: Vec<String>,
}

async fn remote_view(ep: &iroh::Endpoint, id: iroh::PublicKey) -> RemoteView {
    let mut view = RemoteView::default();
    let Some(info) = ep.remote_info(id).await else {
        return view;
    };
    for a in info.addrs() {
        let open = matches!(a.usage(), iroh::endpoint::TransportAddrUsage::Active);
        let text = match a.addr() {
            iroh::TransportAddr::Ip(sock) => {
                if open {
                    view.open_ip.push(*sock);
                }
                sock.to_string()
            }
            iroh::TransportAddr::Relay(url) => {
                if open {
                    view.open_relay.push(url.to_string());
                }
                url.to_string()
            }
            other => format!("{other:?}"),
        };
        view.all.push((text, open));
    }
    view
}

/// The desktop's direct candidates for an exchange: every direct address open at either
/// end of it, keeping only the IP family that carried bytes when just one did. Joined
/// with `,` (no spaces, so the list stays one token); empty when there are none. Which
/// of them carried the bytes is unknown (see `route_label`).
fn direct_candidates(before: &RemoteView, after: &RemoteView, moved: &Counters) -> String {
    let v4 = moved.ipv4_rx + moved.ipv4_tx > 0;
    let v6 = moved.ipv6_rx + moved.ipv6_tx > 0;
    let mut addrs: Vec<SocketAddr> = Vec::new();
    for a in after.open_ip.iter().chain(&before.open_ip) {
        if !addrs.contains(a) {
            addrs.push(*a);
        }
    }
    if v4 != v6 {
        let family: Vec<SocketAddr> = addrs.iter().copied().filter(|a| a.is_ipv4() == v4).collect();
        if !family.is_empty() {
            addrs = family;
        }
    }
    addrs.iter().map(|a| a.to_string()).collect::<Vec<_>>().join(",")
}

fn relay_url_text(before: &RemoteView, after: &RemoteView) -> String {
    after
        .open_relay
        .first()
        .or(before.open_relay.first())
        .cloned()
        .unwrap_or_else(|| "-".into())
}

/// Which exchanges are running and how many others each has overlapped, for `shared`.
/// One lock covers both, so two exchanges starting at once each count the other exactly
/// once (separate atomics for "running" and "started" could miss or double-count it).
#[derive(Debug, Default)]
struct Overlaps {
    /// The last sequence number handed out; the first exchange is 1.
    last_seq: u64,
    /// Running exchanges by sequence number, with how many others overlapped each so far.
    running: HashMap<u64, u64>,
}

impl Overlaps {
    /// Start an exchange: it overlaps every one running now, and each of those overlaps
    /// it. Returns its sequence number.
    fn enter(&mut self) -> u64 {
        self.last_seq += 1;
        let others = self.running.len() as u64;
        for count in self.running.values_mut() {
            *count += 1;
        }
        self.running.insert(self.last_seq, others);
        self.last_seq
    }

    /// End an exchange. Returns how many others overlapped it at any point: those
    /// running when it started plus those that started before it ended, each once.
    fn leave(&mut self, seq: u64) -> u64 {
        self.running.remove(&seq).unwrap_or(0)
    }
}

static OVERLAPS: LazyLock<Mutex<Overlaps>> = LazyLock::new(Default::default);

fn lock_overlaps() -> std::sync::MutexGuard<'static, Overlaps> {
    OVERLAPS.lock().unwrap_or_else(|e| e.into_inner())
}

/// The route key (`kind addr`, no byte counts) the last exchange reported, so the
/// desktop's candidate addresses are logged once per process and on each change.
static LAST_ROUTE: Mutex<Option<String>> = Mutex::new(None);

/// An exchange's place in `OVERLAPS` until it ends, however it ends: `close` takes the
/// count, and dropping it unclosed (an error, a cancel, a panic) still takes it out.
struct OverlapSlot {
    seq: u64,
    open: bool,
}

impl OverlapSlot {
    fn enter() -> Self {
        OverlapSlot { seq: lock_overlaps().enter(), open: true }
    }

    /// How many other exchanges overlapped this one. Only the first call counts.
    fn close(&mut self) -> u64 {
        if !std::mem::replace(&mut self.open, false) {
            return 0;
        }
        lock_overlaps().leave(self.seq)
    }
}

impl Drop for OverlapSlot {
    fn drop(&mut self) {
        self.close();
    }
}

/// The measurement around one exchange: counters and the desktop's paths when it
/// started, compared with the same when it ends (`close`).
struct Window {
    slot: OverlapSlot,
    counters: Counters,
    remote: RemoteView,
}

impl Window {
    async fn open(ep: &IrohEndpoint, id: iroh::PublicKey) -> Self {
        Window {
            slot: OverlapSlot::enter(),
            counters: Counters::read(ep.raw()),
            remote: remote_view(ep.raw(), id).await,
        }
    }

    /// The route from the bytes moved since `open`, with its log lines.
    async fn close(mut self, ep: &IrohEndpoint, target: &Target, hints: &[String]) -> IrohRoute {
        let moved = Counters::read(ep.raw()).since(self.counters);
        let shared = self.slot.close();
        let seq = self.slot.seq;
        let after = remote_view(ep.raw(), target.addr.id).await;

        let (direct, relay) = (moved.direct(), moved.relay());
        let kind = kind_from_bytes(direct, relay);
        let candidates = direct_candidates(&self.remote, &after, &moved);
        let relay_url = relay_url_text(&self.remote, &after);
        let label = route_label(kind, &candidates, &relay_url, direct, relay);
        let addr = match kind {
            PathKind::Direct | PathKind::Mixed => Some(candidates),
            PathKind::Relay => Some(relay_url),
            PathKind::Unknown => None,
        };
        let peer = target.id.get(..10).unwrap_or(&target.id);

        let paths_line = (direct.saturating_add(relay) >= PATHS_LINE_MIN)
            .then(|| paths_line(seq, peer, &moved, &after, shared));

        let key = format!("{} {}", kind.as_str(), addr.as_deref().unwrap_or("-"));
        let changed = {
            let mut last = LAST_ROUTE.lock().unwrap_or_else(|e| e.into_inner());
            let changed = last.as_deref() != Some(key.as_str());
            *last = Some(key);
            changed
        };
        let candidates_line = changed.then(|| candidates_line(ep, seq, peer, &label, &after, hints));

        let rtt_ms = match ep.peer_stats(&target.id).await {
            Some(stats) => stats.rtt_ms,
            None => None,
        };
        IrohRoute {
            kind: kind.as_str().into(),
            addr,
            rtt_ms,
            label,
            direct_bytes: Some(i64::try_from(direct).unwrap_or(i64::MAX)),
            relay_bytes: Some(i64::try_from(relay).unwrap_or(i64::MAX)),
            shared: Some(i64::try_from(shared).unwrap_or(i64::MAX)),
            seq: Some(i64::try_from(seq).unwrap_or(i64::MAX)),
            paths_line,
            candidates_line,
        }
    }
}

/// `#<seq> <id10>… ipv4 rx=<B> tx=<B> ipv6 rx=<B> tx=<B> relay rx=<B> tx=<B> open [..] shared=<n> …`
fn paths_line(seq: u64, peer: &str, moved: &Counters, after: &RemoteView, shared: u64) -> String {
    let open: Vec<&str> = after.all.iter().filter(|(_, open)| *open).map(|(a, _)| a.as_str()).collect();
    format!(
        "#{seq} {peer}… ipv4 rx={} tx={} ipv6 rx={} tx={} relay rx={} tx={} open [{}] shared={shared} (endpoint-wide counters)",
        moved.ipv4_rx,
        moved.ipv4_tx,
        moved.ipv6_rx,
        moved.ipv6_tx,
        moved.relay_rx,
        moved.relay_tx,
        open.join(", ")
    )
}

/// `#<seq> <id10>… route <label> desktop [<addr> open|inactive, …] hints [..] phone [..] relay <url>`:
/// what iroh holds for the desktop now, the pairing's stored hints, and this endpoint's
/// own direct addresses and home relay.
fn candidates_line(
    ep: &IrohEndpoint,
    seq: u64,
    peer: &str,
    label: &str,
    after: &RemoteView,
    hints: &[String],
) -> String {
    let desktop: Vec<String> = after
        .all
        .iter()
        .map(|(a, open)| format!("{a} {}", if *open { "open" } else { "inactive" }))
        .collect();
    let phone: Vec<String> = ep.direct_socket_addrs().iter().map(|a| a.to_string()).collect();
    format!(
        "#{seq} {peer}… route {label} desktop [{}] hints [{}] phone [{}] relay {}",
        desktop.join(", "),
        hints.join(", "),
        phone.join(", "),
        ep.home_relay().unwrap_or_else(|| "-".into())
    )
}

fn finish(
    parts: http::response::Parts,
    body: Bytes,
    bytes: i64,
    elapsed_ms: i64,
    route: IrohRoute,
) -> IrohResponse {
    let headers = parts
        .headers
        .iter()
        .map(|(name, value)| IrohHeader {
            name: name.as_str().to_string(),
            value: String::from_utf8_lossy(value.as_bytes()).into_owned(),
        })
        .collect();
    IrohResponse {
        status: i32::from(parts.status.as_u16()),
        headers,
        body: String::from_utf8_lossy(&body).into_owned(),
        bytes,
        elapsed_ms,
        route,
    }
}

fn file_error(path: &str) -> impl Fn(std::io::Error) -> IrohError + '_ {
    move |e| IrohError::File(format!("{path}: {e}"))
}

// ── Exported surface ────────────────────────────────────────────────────────────

/// Bind the process's endpoint with this phone's secret key. Idempotent for the same
/// key: a second call returns the running endpoint's id. A *different* key fails with
/// `IdentityMismatch` instead of silently keeping the old identity (a JS reload can
/// hand over a newly stored key while the process's endpoint still holds the first).
/// `dns_nameservers` empty = the system resolver (which needs `IrohJni.installContext`
/// to have run first on Android).
#[uniffi::export]
pub async fn start(
    secret_key_hex: String,
    dns_nameservers: Vec<String>,
) -> Result<IrohStarted, IrohError> {
    let key = parse_secret_key(&secret_key_hex)?;
    on_runtime(None, async move {
        if let Some(ep) = ENDPOINT.get() {
            same_key(ep, &key)?;
            return Ok(IrohStarted {
                node_id: ep.node_id().to_string(),
                bind_ms: 0,
                already_running: true,
            });
        }
        let started = Instant::now();
        let ep = ENDPOINT
            .get_or_try_init(|| async {
                let mut discovery = DiscoveryOptions::default();
                discovery.dns_nameservers = dns_nameservers;
                IrohEndpoint::bind(NodeOptions {
                    key: Some(key),
                    discovery,
                    ..Default::default()
                })
                .await
                .map_err(|e| IrohError::Connection(format!("bind: {e}")))
            })
            .await?;
        // Two first calls can race; the loser's key must match the winner's too.
        same_key(ep, &key)?;
        Ok(IrohStarted {
            node_id: ep.node_id().to_string(),
            bind_ms: millis_since(started),
            already_running: false,
        })
    })
    .await
}

fn same_key(ep: &IrohEndpoint, key: &[u8; 32]) -> Result<(), IrohError> {
    if ep.raw().secret_key().to_bytes() == *key {
        Ok(())
    } else {
        Err(IrohError::IdentityMismatch(ep.node_id().to_string()))
    }
}

/// A request id no other call in this process has used. JS asks for one before each
/// call, so it can `cancel` that call at any point, even before the call reaches Rust.
#[uniffi::export]
pub fn next_request_id() -> i64 {
    NEXT_REQUEST_ID.fetch_add(1, Ordering::Relaxed)
}

#[uniffi::export]
pub fn status() -> IrohStatus {
    match ENDPOINT.get() {
        None => IrohStatus { running: false, node_id: None, home_relay: None, direct_addrs: vec![] },
        Some(ep) => IrohStatus {
            running: ep.transport_alive(),
            node_id: Some(ep.node_id().to_string()),
            home_relay: ep.home_relay(),
            direct_addrs: ep.direct_socket_addrs().iter().map(|a| a.to_string()).collect(),
        },
    }
}

/// One request with a small text body (JSON) and a response read whole into a string.
#[uniffi::export]
#[allow(clippy::too_many_arguments)]
pub async fn request(
    request_id: i64,
    peer: IrohPeer,
    method: String,
    path: String,
    headers: Vec<IrohHeader>,
    body: Option<String>,
    timeout_ms: Option<i64>,
) -> Result<IrohResponse, IrohError> {
    let ep = endpoint()?;
    let target = target(&peer)?;
    let body = match body {
        Some(text) => Body::full(text),
        None => Body::empty(),
    };
    let req = build_request(&target, &method, &path, &headers, body)?;
    on_runtime(Some(request_id), async move {
        let started = Instant::now();
        let window = Window::open(&ep, target.addr.id).await;
        let (parts, bytes) = with_limit(timeout_ms, async {
            let res = send(&ep, &target.addr, req).await?;
            let (parts, body) = res.into_parts();
            Ok((parts, collect_small(body).await?))
        })
        .await?;
        let len = bytes.len() as i64;
        let elapsed = millis_since(started);
        let route = window.close(&ep, &target, &peer.addrs).await;
        Ok(finish(parts, bytes, len, elapsed, route))
    })
    .await
}

/// Send a file as the request body, streamed from disk. `Content-Length` is set from
/// the file's size unless the caller set one.
#[uniffi::export]
#[allow(clippy::too_many_arguments)]
pub async fn upload_from_file(
    request_id: i64,
    peer: IrohPeer,
    method: String,
    path: String,
    headers: Vec<IrohHeader>,
    file_path: String,
    timeout_ms: Option<i64>,
) -> Result<IrohResponse, IrohError> {
    let ep = endpoint()?;
    let target = target(&peer)?;
    on_runtime(Some(request_id), async move {
        let started = Instant::now();
        let window = Window::open(&ep, target.addr.id).await;
        let file = tokio::fs::File::open(&file_path).await.map_err(file_error(&file_path))?;
        let len = file.metadata().await.map_err(file_error(&file_path))?.len();

        let progress = Arc::new(AtomicI64::new(0));
        let on_chunk = progress.clone();
        let stream = tokio_util::io::ReaderStream::with_capacity(file, CHUNK)
            .inspect_ok(move |_| on_chunk.store(millis_since(started), Ordering::Relaxed))
            .map_ok(http_body::Frame::data);
        let body = Body::new(http_body_util::StreamBody::new(stream));

        let mut headers = headers;
        if !headers.iter().any(|h| h.name.eq_ignore_ascii_case("content-length")) {
            headers.push(IrohHeader { name: "content-length".into(), value: len.to_string() });
        }
        let req = build_request(&target, &method, &path, &headers, body)?;

        let exchange = async {
            let res = send(&ep, &target.addr, req).await?;
            let (parts, body) = res.into_parts();
            Ok((parts, collect_small(body).await?))
        };
        let (parts, answer) =
            with_limit(timeout_ms, stall_guard(exchange, progress, started)).await?;
        let elapsed = millis_since(started);
        let route = window.close(&ep, &target, &peer.addrs).await;
        Ok(finish(parts, answer, len as i64, elapsed, route))
    })
    .await
}

/// `GET path` and write a 2xx body to `dest_path`, created or truncated. Any other
/// status leaves the file untouched and returns the body as text. On a failure part of
/// a file may be left behind; the caller removes it (the same contract as the TCP path).
#[uniffi::export]
pub async fn download_to_file(
    request_id: i64,
    peer: IrohPeer,
    path: String,
    headers: Vec<IrohHeader>,
    dest_path: String,
    timeout_ms: Option<i64>,
) -> Result<IrohResponse, IrohError> {
    let ep = endpoint()?;
    let target = target(&peer)?;
    let req = build_request(&target, "GET", &path, &headers, Body::empty())?;
    on_runtime(Some(request_id), async move {
        let started = Instant::now();
        let window = Window::open(&ep, target.addr.id).await;
        let progress = Arc::new(AtomicI64::new(0));
        let on_chunk = progress.clone();
        let exchange = async {
            let res = send(&ep, &target.addr, req).await?;
            let (parts, mut body) = res.into_parts();
            if !parts.status.is_success() {
                return Ok((parts, collect_small(body).await?, 0i64));
            }
            let mut file = tokio::fs::File::create(&dest_path)
                .await
                .map_err(file_error(&dest_path))?;
            let mut written = 0i64;
            while let Some(frame) = body.frame().await {
                let frame =
                    frame.map_err(|e| IrohError::Connection(format!("reading the file: {e}")))?;
                if let Ok(data) = frame.into_data() {
                    file.write_all(&data).await.map_err(file_error(&dest_path))?;
                    written += data.len() as i64;
                    on_chunk.store(millis_since(started), Ordering::Relaxed);
                }
            }
            file.flush().await.map_err(file_error(&dest_path))?;
            Ok((parts, Bytes::new(), written))
        };
        let (parts, answer, written) =
            with_limit(timeout_ms, stall_guard(exchange, progress, started)).await?;
        let elapsed = millis_since(started);
        let route = window.close(&ep, &target, &peer.addrs).await;
        Ok(finish(parts, answer, written, elapsed, route))
    })
    .await
}

/// Stop the request started with `request_id`. `true` if it was running. Otherwise the
/// cancel is remembered (for `EARLY_CANCEL_TTL`), so a call that has not reached
/// `on_runtime` yet is refused when it does instead of going out.
#[uniffi::export]
pub fn cancel(request_id: i64) -> bool {
    let mut registry = lock_registry();
    if let Some((_, handle)) = registry.running.remove(&request_id) {
        handle.abort();
        return true;
    }
    let now = Instant::now();
    prune_early_cancels(&mut registry, now);
    registry.cancelled_early.insert(request_id, now);
    false
}

/// Tell iroh the network changed. Android doesn't expose route changes to native
/// code, so Kotlin's `ConnectivityManager` callback calls this (iroh 1.3 docs on
/// `Endpoint::network_change`).
#[uniffi::export]
pub async fn network_change() -> Result<(), IrohError> {
    let ep = endpoint()?;
    on_runtime(None, async move {
        ep.raw().network_change().await;
        Ok(())
    })
    .await
}

/// How the endpoint currently reaches `peer_id`, for logs.
#[uniffi::export]
pub async fn peer_route(peer_id: String) -> Result<IrohRoute, IrohError> {
    let ep = endpoint()?;
    on_runtime(None, async move { Ok(route_to(&ep, peer_id.trim()).await) }).await
}

// ── Gate A3's negative half ─────────────────────────────────────────────────────

/// How one wrong-key dial ended, before deciding what it proves.
#[derive(Debug, Clone, PartialEq)]
enum ProbeAttempt {
    /// A connection completed although we asked for a key nobody holds: A3 fails.
    Connected,
    /// Our own TLS verifier refused the certificate the socket presented, because its key
    /// is not the one we dialled. The one outcome that is an identity check.
    IdentityRefused(String),
    /// Some other TLS alert, ours or the peer's (a refused ALPN, a refused client
    /// certificate, …). The handshake stopped, but not because the key was compared.
    OtherTls(String),
    /// No answer, a closed or reset connection: says nothing about keys.
    Network(String),
    Timeout,
}

/// The A3 verdict. `socket` is the one direct address the wrong-key dial was allowed to
/// use (see `wrong_key_addr`), or `None` when the desktop has no open direct path right
/// now and nothing was dialled.
fn probe_verdict(attempt: Option<&ProbeAttempt>, socket: Option<SocketAddr>, detail: &str) -> String {
    let (Some(attempt), Some(socket)) = (attempt, socket) else {
        return format!(
            "A3 inconclusive: the desktop has no open direct path right now, nothing dialled ({detail})"
        );
    };
    match attempt {
        ProbeAttempt::Connected => {
            format!("A3 FAIL: a connection completed at {socket} for a key nobody holds ({detail})")
        }
        ProbeAttempt::IdentityRefused(why) => format!(
            "A3 pass: the desktop's socket {socket} presented its own key and TLS refused it ({detail}): {why}"
        ),
        ProbeAttempt::OtherTls(why) => format!(
            "A3 inconclusive: TLS stopped at {socket} for a reason other than the key ({detail}): {why}"
        ),
        ProbeAttempt::Network(why) => format!(
            "A3 inconclusive: network failure at {socket}, not an identity check ({detail}): {why}"
        ),
        ProbeAttempt::Timeout => {
            format!("A3 inconclusive: timed out at {socket}, not an identity check ({detail})")
        }
    }
}

/// QUIC carries a TLS alert as transport error code 0x100 + alert (RFC 9001 § 4.8).
fn is_tls_alert(code: u64) -> bool {
    (0x100..0x200).contains(&code)
}

/// The exact signal of a refused peer key, and nothing wider. In iroh 1.3.0 the dialling
/// side checks the server's raw public key in `ServerCertificateVerifier::verify_server_cert`
/// (`iroh-1.3.0/src/tls/verifier.rs`): a key that is not the dialled `EndpointId` returns
/// `rustls::Error::InvalidCertificate(CertificateError::UnknownIssuer)`. rustls 0.23.46
/// sends that as the `unknown_ca` alert (`From<CertificateError> for AlertDescription`,
/// `rustls-0.23.46/src/error.rs`; `UnknownCA => 0x30` in `src/enums.rs`), and noq-proto
/// 1.3.0 turns it into our own `TransportError { code: Code::crypto(alert), reason:
/// e.to_string() }` (`noq-proto-1.3.0/src/crypto/rustls.rs`, `read_handshake`), where the
/// reason is rustls's `Display`: `invalid peer certificate: UnknownIssuer`. Both the code
/// and the reason have to match. A peer's alert (`ConnectionClosed`) is never this: it is
/// the desktop judging us, not us judging the desktop's key.
const KEY_REFUSED_CODE: u64 = 0x100 | 0x30;
const KEY_REFUSED_REASON: &str = "invalid peer certificate: UnknownIssuer";

fn classify_connection_error(e: &iroh::endpoint::ConnectionError) -> ProbeAttempt {
    use iroh::endpoint::ConnectionError as C;
    match e {
        C::TransportError(t)
            if u64::from(t.code) == KEY_REFUSED_CODE && t.reason == KEY_REFUSED_REASON =>
        {
            ProbeAttempt::IdentityRefused(format!("local TLS: {t}"))
        }
        C::TransportError(t) if is_tls_alert(u64::from(t.code)) => {
            ProbeAttempt::OtherTls(format!("local TLS: {t}"))
        }
        C::ConnectionClosed(c) if is_tls_alert(u64::from(c.error_code)) => {
            ProbeAttempt::OtherTls(format!("peer TLS: {c}"))
        }
        C::TimedOut => ProbeAttempt::Timeout,
        other => ProbeAttempt::Network(other.to_string()),
    }
}

fn classify_connect_error(e: &iroh::endpoint::ConnectError) -> ProbeAttempt {
    use iroh::endpoint::{ConnectError, ConnectingError};
    match e {
        ConnectError::Connection { source, .. } => classify_connection_error(source),
        ConnectError::Connecting {
            source: ConnectingError::ConnectionError { source, .. },
            ..
        } => classify_connection_error(source),
        // `HandshakeFailure` comes after TLS finished (no remote id or no ALPN in the
        // handshake data), so the key was not what stopped it.
        other => ProbeAttempt::Network(other.to_string()),
    }
}

/// Dial `addr` and classify the outcome. The raw iroh dial, not `fetch_request`: that
/// one returns its error as text and goes through the connection pool.
async fn dial_attempt(
    ep: &iroh::Endpoint,
    addr: iroh::EndpointAddr,
    timeout: Duration,
) -> ProbeAttempt {
    match tokio::time::timeout(timeout, ep.connect(addr, iroh_http_core::ALPN)).await {
        Err(_) => ProbeAttempt::Timeout,
        Ok(Ok(conn)) => {
            conn.close(0u32.into(), b"a3 probe");
            ProbeAttempt::Connected
        }
        Ok(Err(e)) => classify_connect_error(&e),
    }
}

/// A key nobody holds, at `socket` and nowhere else: no relay URL and no other address.
/// The key is fresh, so no address lookup (DNS, pkarr) knows it either, and the dial can
/// only go to `socket`. Whatever certificate comes back was presented by that socket.
fn wrong_key_addr(socket: SocketAddr) -> Result<(iroh::EndpointAddr, String), IrohError> {
    let fake_secret = iroh_http_core::generate_secret_key()
        .map_err(|e| IrohError::Internal(format!("key generation: {e}")))?;
    let fake_id = iroh::SecretKey::from_bytes(&fake_secret).public();
    let label = iroh_http_core::base32_encode(fake_id.as_bytes());
    Ok((iroh::EndpointAddr::new(fake_id).with_ip_addr(socket), label))
}

/// The socket A3 dials: an open direct path to the desktop, whether or not a relay path
/// is open too. iroh keeps the relay path open beside a direct one, so asking "is the
/// route direct?" (`route_to`, relay first) would skip the probe exactly when both are up.
fn probe_socket_for(view: &RemoteView) -> Option<SocketAddr> {
    view.open_ip.first().copied()
}

/// Dial a wrong key at `socket` only, and classify what came back.
async fn probe_socket(
    ep: &iroh::Endpoint,
    socket: SocketAddr,
    timeout: Duration,
) -> Result<(ProbeAttempt, String), IrohError> {
    let (addr, label) = wrong_key_addr(socket)?;
    Ok((dial_attempt(ep, addr, timeout).await, label))
}

/// Gate A3's negative half: dial a direct socket the real desktop has open right now
/// (`probe_socket_for`), expecting a *different* key (a freshly generated one), and report what that
/// proves. `A3 pass` only when our TLS verifier refused the key that socket presented;
/// `A3 FAIL` if a connection completed; `A3 inconclusive: <why>` for everything else,
/// including no direct route to dial. The positive half (the real `/health` and the
/// desktop's request counter) is logged by the normal request path.
#[uniffi::export]
pub async fn probe_wrong_key(peer: IrohPeer, timeout_ms: i64) -> Result<String, IrohError> {
    let ep = endpoint()?;
    let real = target(&peer)?;
    let timeout = Duration::from_millis(timeout_ms.max(1) as u64);
    on_runtime(None, async move {
        // The probe's handshake bytes go through the endpoint's counters too, so an
        // exchange running meanwhile counts it in its `shared`.
        let _slot = OverlapSlot::enter();
        let view = remote_view(ep.raw(), real.addr.id).await;
        let Some(socket) = probe_socket_for(&view) else {
            let open: Vec<&str> = view.all.iter().filter(|(_, open)| *open).map(|(a, _)| a.as_str()).collect();
            let detail = format!("open paths [{}]", open.join(", "));
            return Ok(probe_verdict(None, None, &detail));
        };
        let started = Instant::now();
        let (attempt, label) = probe_socket(ep.raw(), socket, timeout).await?;
        let detail = format!(
            "key {}… dialled at {socket} only, after {} ms",
            label.get(..10).unwrap_or(&label),
            millis_since(started)
        );
        Ok(probe_verdict(Some(&attempt), Some(socket), &detail))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Waits on a future from a plain thread, the way UniFFI's executor does. The
    /// throwaway current-thread runtime only drives the outer future; `on_runtime` work
    /// still runs on the library's own runtime, as on the phone.
    fn block<T>(f: impl Future<Output = T>) -> T {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(f)
    }

    #[test]
    fn v0_32_cancel_before_registration_stops_the_request() {
        let id = next_request_id();
        // JS aborted before the call reached Rust: nothing is running under this id yet.
        assert!(!cancel(id));
        let ran = Arc::new(AtomicI64::new(0));
        let flag = ran.clone();
        let result = block(on_runtime(Some(id), async move {
            flag.store(1, Ordering::SeqCst);
            Ok(())
        }));
        assert!(matches!(result, Err(IrohError::Cancelled)), "{result:?}");
        std::thread::sleep(Duration::from_millis(50));
        assert_eq!(ran.load(Ordering::SeqCst), 0, "the work must never start");
        // The early cancel is used up: it does not linger for a later call.
        assert!(!lock_registry().cancelled_early.contains_key(&id));
    }

    #[test]
    fn v0_32_cancel_mid_flight_stops_the_request() {
        let id = next_request_id();
        let canceller = std::thread::spawn(move || {
            // Wait until the call is registered, then cancel it.
            for _ in 0..200 {
                if lock_registry().running.contains_key(&id) {
                    return cancel(id);
                }
                std::thread::sleep(Duration::from_millis(5));
            }
            false
        });
        let result = block(on_runtime(Some(id), async {
            tokio::time::sleep(Duration::from_secs(30)).await;
            Ok(())
        }));
        assert!(canceller.join().unwrap(), "cancel found the running call");
        assert!(matches!(result, Err(IrohError::Cancelled)), "{result:?}");
    }

    #[test]
    fn v0_32_a_finished_call_leaves_another_calls_entry_alone() {
        let id = next_request_id();
        let (_h1, first) = spawn_registered(Some(id), async { Ok(()) }).unwrap();
        // Simulate the entry being taken over (a reused id from a reloaded JS runtime):
        let other = runtime().spawn(async {
            tokio::time::sleep(Duration::from_secs(30)).await;
        });
        lock_registry().running.insert(id, (u64::MAX, other.abort_handle()));
        drop(first);
        assert!(
            lock_registry().running.get(&id).is_some_and(|(s, _)| *s == u64::MAX),
            "the old call's drop must not remove the new call's entry"
        );
        assert!(cancel(id));
    }

    /// Review r2, N1: an early cancel whose request never arrives is dropped once it is
    /// older than the TTL by the next registration, without needing another cancel. On
    /// a registry of its own: other tests call `cancel`, which prunes the shared one.
    #[test]
    fn v0_32_a_stale_early_cancel_is_pruned_when_a_request_registers() {
        let now = Instant::now() + EARLY_CANCEL_TTL + Duration::from_secs(1);
        let mut registry = Registry::default();
        registry.cancelled_early.insert(1, Instant::now());
        registry.cancelled_early.insert(2, now - Duration::from_secs(1));
        may_register(&mut registry, 3, now).unwrap();
        assert!(!registry.cancelled_early.contains_key(&1), "the stale cancel is gone");
        assert!(registry.cancelled_early.contains_key(&2), "a recent cancel is kept");
        // A cancel that is still fresh stops its own request and is used up.
        assert!(matches!(may_register(&mut registry, 2, now), Err(IrohError::Cancelled)));
        assert!(registry.cancelled_early.is_empty());
    }

    #[test]
    fn v0_32_request_ids_never_repeat_in_a_process() {
        let a = next_request_id();
        let b = next_request_id();
        assert!(b > a);
        assert!(a > 0);
    }

    #[test]
    fn v0_32_a3_passes_only_on_identity_refusal_at_a_dialled_socket() {
        let socket: SocketAddr = "192.168.1.9:51234".parse().unwrap();
        let refused = ProbeAttempt::IdentityRefused("unknown ca".into());
        assert!(probe_verdict(Some(&refused), Some(socket), "d").starts_with("A3 pass"));
        assert!(probe_verdict(Some(&refused), Some(socket), "d").contains("192.168.1.9:51234"));
        assert!(probe_verdict(None, None, "d").starts_with("A3 inconclusive: the desktop has no open direct path"));
        let tls = ProbeAttempt::OtherTls("no_application_protocol".into());
        assert!(probe_verdict(Some(&tls), Some(socket), "d").starts_with("A3 inconclusive: TLS"));
        let net = ProbeAttempt::Network("reset".into());
        assert!(probe_verdict(Some(&net), Some(socket), "d").starts_with("A3 inconclusive: network"));
        assert!(probe_verdict(Some(&ProbeAttempt::Timeout), Some(socket), "d").starts_with("A3 inconclusive: timed out"));
        assert!(probe_verdict(Some(&ProbeAttempt::Connected), Some(socket), "d").starts_with("A3 FAIL"));
        assert!(is_tls_alert(0x100 + 42));
        assert!(!is_tls_alert(0x0a));
    }

    /// A response is labelled by where its bytes went, not by which paths were open:
    /// 95% or more on one kind of path names it, anything in between is `mixed`.
    #[test]
    fn v0_32_route_kind_comes_from_the_bytes_each_path_carried() {
        use PathKind::*;
        let cases: &[(u64, u64, PathKind)] = &[
            (0, 0, Unknown),
            (1, 0, Direct),
            (200_000_000, 0, Direct),
            (0, 1, Relay),
            (0, 200_000_000, Relay),
            // Exactly 95% is enough; just under is not.
            (95, 5, Direct),
            (9_499, 501, Mixed),
            (5, 95, Relay),
            (501, 9_499, Mixed),
            (50, 50, Mixed),
            // A large transfer with a little relay chatter (keepalives, the first
            // packets before the direct path opened) is still direct.
            (200_000_000, 300_000, Direct),
            (300_000, 200_000_000, Relay),
            // No overflow at the top of the range.
            (u64::MAX, u64::MAX, Mixed),
            (u64::MAX, 0, Direct),
        ];
        for &(direct, relay, want) in cases {
            assert_eq!(kind_from_bytes(direct, relay), want, "direct {direct} B, relay {relay} B");
        }
    }

    #[test]
    fn v0_32_route_label_keeps_the_log_format() {
        let url = "https://euc1-1.relay.n0.iroh.link./";
        let two = "100.102.140.112:57078,192.168.1.4:57078";
        assert_eq!(route_label(PathKind::Direct, two, url, 10, 0), format!("direct candidates [{two}]"));
        assert_eq!(route_label(PathKind::Direct, "", url, 10, 0), "direct candidates []");
        assert_eq!(route_label(PathKind::Relay, "", url, 0, 10), format!("relay {url}"));
        assert_eq!(
            route_label(PathKind::Mixed, "192.168.1.4:57078", url, 600, 400),
            format!("mixed (direct candidates [192.168.1.4:57078] 600 B, relay {url} 400 B)")
        );
        assert_eq!(route_label(PathKind::Unknown, "", "-", 0, 0), "unknown -");
    }

    #[test]
    fn v0_32_direct_candidates_keep_the_family_that_carried_bytes() {
        let lan: SocketAddr = "192.168.1.4:57078".parse().unwrap();
        let v6: SocketAddr = "[fd00::4]:57078".parse().unwrap();
        let ts: SocketAddr = "100.102.140.112:57078".parse().unwrap();
        let before = RemoteView { open_ip: vec![lan], ..Default::default() };
        let after = RemoteView { open_ip: vec![v6, ts, lan], ..Default::default() };
        let v4_only = Counters { ipv4_rx: 10, ..Default::default() };
        // Both IPv4 addresses stay: the counters can't say which of them carried the bytes.
        assert_eq!(direct_candidates(&before, &after, &v4_only), "100.102.140.112:57078,192.168.1.4:57078");
        let v6_only = Counters { ipv6_tx: 10, ..Default::default() };
        assert_eq!(direct_candidates(&before, &after, &v6_only), "[fd00::4]:57078");
        assert_eq!(direct_candidates(&RemoteView::default(), &RemoteView::default(), &v4_only), "");
        // The counters only ever grow; a reading taken across a restart can't go negative.
        let later = Counters { relay_tx: 5, ..Default::default() };
        assert_eq!(later.since(Counters { relay_tx: 9, ipv4_rx: 3, ..Default::default() }), Counters::default());
    }

    /// Review r3, should-fix 1: iroh keeps a relay path open beside a direct one, and A3
    /// must still dial the direct one then. Only no open direct path skips the probe.
    #[test]
    fn v0_32_a3_dials_the_open_direct_path_even_with_a_relay_open() {
        let lan: SocketAddr = "192.168.1.4:57078".parse().unwrap();
        let url = "https://euc1-1.relay.n0.iroh.link./".to_string();
        let both = RemoteView { open_ip: vec![lan], open_relay: vec![url.clone()], ..Default::default() };
        assert_eq!(probe_socket_for(&both), Some(lan));
        let direct_only = RemoteView { open_ip: vec![lan], ..Default::default() };
        assert_eq!(probe_socket_for(&direct_only), Some(lan));
        let relay_only = RemoteView { open_relay: vec![url], ..Default::default() };
        assert_eq!(probe_socket_for(&relay_only), None);
        assert_eq!(probe_socket_for(&RemoteView::default()), None);
    }

    /// Review r3, should-fix 2: exchanges that overlap each count the other exactly once,
    /// however their starts and ends interleave.
    #[test]
    fn v0_32_shared_counts_each_overlapping_exchange_once() {
        let mut o = Overlaps::default();
        let a = o.enter(); // a alone
        let b = o.enter(); // b starts while a runs
        let c = o.enter(); // c starts while a and b run
        assert_eq!(o.leave(b), 2, "b overlapped a (running at its start) and c (started after)");
        let d = o.enter(); // d starts while a and c run
        assert_eq!(o.leave(a), 3, "a overlapped b, c and d, each once");
        assert_eq!(o.leave(c), 3, "c overlapped a, b and d");
        assert_eq!(o.leave(d), 2, "d overlapped a and c");
        let e = o.enter();
        assert_eq!(o.leave(e), 0, "nothing else ran during e");
        assert_eq!((a, b, c, d, e), (1, 2, 3, 4, 5), "sequence numbers count up from 1");
        assert!(o.running.is_empty());
        // Leaving twice (or with an unknown number) counts nothing.
        assert_eq!(o.leave(a), 0);
    }

    /// An exchange that ends with an error, a cancel or a panic drops its slot unclosed;
    /// it must not stay counted as running, or every later exchange would be `shared`.
    #[test]
    fn v0_32_a_dropped_exchange_stops_counting_as_running() {
        let slot = OverlapSlot::enter();
        let seq = slot.seq;
        assert!(lock_overlaps().running.contains_key(&seq));
        drop(slot);
        assert!(!lock_overlaps().running.contains_key(&seq));

        let mut closed = OverlapSlot::enter();
        let seq = closed.seq;
        closed.close();
        assert!(!lock_overlaps().running.contains_key(&seq));
        assert_eq!(closed.close(), 0, "a second close counts nothing");
    }

    #[test]
    fn v0_32_a3_wrong_key_addr_names_only_the_socket() {
        let socket: SocketAddr = "192.168.1.9:51234".parse().unwrap();
        let (addr, _) = wrong_key_addr(socket).unwrap();
        assert_eq!(addr.ip_addrs().copied().collect::<Vec<_>>(), vec![socket]);
        assert_eq!(addr.relay_urls().count(), 0);
    }

    async fn local_endpoint(alpns: Vec<Vec<u8>>) -> iroh::Endpoint {
        iroh::Endpoint::builder(iroh::endpoint::presets::Minimal)
            .relay_mode(iroh::RelayMode::Disabled)
            .alpns(alpns)
            .bind_addr("127.0.0.1:0")
            .unwrap()
            .bind()
            .await
            .unwrap()
    }

    /// A stand-in desktop on loopback that accepts every handshake it can.
    async fn desktop_on_loopback(
        alpns: Vec<Vec<u8>>,
    ) -> (iroh::Endpoint, SocketAddr, tokio::task::JoinHandle<()>) {
        let desktop = local_endpoint(alpns).await;
        let accept = desktop.clone();
        let server = tokio::spawn(async move {
            while let Some(incoming) = accept.accept().await {
                if let Ok(connecting) = incoming.accept() {
                    let _ = connecting.await;
                }
            }
        });
        let socket = *desktop
            .addr()
            .ip_addrs()
            .next()
            .expect("the desktop endpoint has a direct address");
        (desktop, socket, server)
    }

    /// The real handshake on loopback: a desktop endpoint, dialled at its own socket
    /// with a key it does not hold, is an identity refusal and an `A3 pass`, and the
    /// right key connects.
    #[test]
    fn v0_32_a3_wrong_key_at_the_desktop_socket_is_a_pass() {
        block(async {
            let (desktop, socket, server) = desktop_on_loopback(vec![iroh_http_core::ALPN.to_vec()]).await;
            let phone = local_endpoint(vec![]).await;

            let (attempt, _) = probe_socket(&phone, socket, Duration::from_secs(10)).await.unwrap();
            eprintln!("wrong key: {attempt:?}");
            assert!(matches!(attempt, ProbeAttempt::IdentityRefused(_)), "{attempt:?}");
            assert!(probe_verdict(Some(&attempt), Some(socket), "d").starts_with("A3 pass"));

            let right = iroh::EndpointAddr::new(desktop.id()).with_ip_addr(socket);
            let attempt = dial_attempt(&phone, right, Duration::from_secs(10)).await;
            assert_eq!(attempt, ProbeAttempt::Connected);

            server.abort();
            phone.close().await;
            desktop.close().await;
        });
    }

    /// The counters the label is built from really move: a handshake over loopback
    /// (no relay at all) shows up as IPv4 bytes and nothing on the relay. Without iroh's
    /// `metrics` feature they would read 0 and every exchange would say `unknown`.
    #[test]
    fn v0_32_a_direct_handshake_counts_as_direct_bytes() {
        block(async {
            let (desktop, socket, server) = desktop_on_loopback(vec![iroh_http_core::ALPN.to_vec()]).await;
            let phone = local_endpoint(vec![]).await;

            let before = Counters::read(&phone);
            let right = iroh::EndpointAddr::new(desktop.id()).with_ip_addr(socket);
            assert_eq!(dial_attempt(&phone, right, Duration::from_secs(10)).await, ProbeAttempt::Connected);
            let moved = Counters::read(&phone).since(before);
            eprintln!("loopback handshake: {moved:?}");
            assert!(moved.ipv4_tx > 0 && moved.ipv4_rx > 0, "{moved:?}");
            assert_eq!(moved.relay(), 0);
            assert_eq!(kind_from_bytes(moved.direct(), moved.relay()), PathKind::Direct);

            server.abort();
            phone.close().await;
            desktop.close().await;
        });
    }

    /// A socket that refuses our ALPN stops the handshake before any key is compared
    /// (`no_application_protocol`): a TLS alert, but not an identity check.
    #[test]
    fn v0_32_a3_a_refused_alpn_is_inconclusive() {
        block(async {
            let (desktop, socket, server) = desktop_on_loopback(vec![b"not-iroh-http".to_vec()]).await;
            let phone = local_endpoint(vec![]).await;

            let (attempt, _) = probe_socket(&phone, socket, Duration::from_secs(10)).await.unwrap();
            eprintln!("wrong alpn: {attempt:?}");
            assert!(matches!(attempt, ProbeAttempt::OtherTls(_)), "{attempt:?}");
            assert!(probe_verdict(Some(&attempt), Some(socket), "d").starts_with("A3 inconclusive"));

            server.abort();
            phone.close().await;
            desktop.close().await;
        });
    }

    /// Nobody at the socket: no answer, no identity check.
    #[test]
    fn v0_32_a3_an_unreachable_socket_is_inconclusive() {
        block(async {
            // A loopback UDP port that was free a moment ago and is closed now.
            let socket = std::net::UdpSocket::bind("127.0.0.1:0").unwrap().local_addr().unwrap();
            let phone = local_endpoint(vec![]).await;

            let (attempt, _) = probe_socket(&phone, socket, Duration::from_millis(1500)).await.unwrap();
            eprintln!("unreachable: {attempt:?}");
            assert!(
                matches!(attempt, ProbeAttempt::Timeout | ProbeAttempt::Network(_)),
                "{attempt:?}"
            );
            assert!(probe_verdict(Some(&attempt), Some(socket), "d").starts_with("A3 inconclusive"));

            phone.close().await;
        });
    }
}
