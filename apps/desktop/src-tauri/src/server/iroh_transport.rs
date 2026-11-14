//! v0.32 Stage B (ADR-0055): the server's only transport.
//!
//! Every phone request rides iroh's QUIC, end to end encrypted to this desktop's key,
//! and every connection proves the phone's key during the handshake. This file is our
//! own small HTTP-over-iroh adapter (plan D1), in place of the prototype's
//! `iroh-http-core`, whose `serve` owned the endpoint and so could neither refuse a key
//! at the handshake nor close one phone's connections:
//!
//! `Endpoint::accept` → the handshake hook (D3) → `Connection::accept_bi` → one HTTP/1.1
//! request per QUIC stream, served by hyper → the axum router.
//!
//! Three gates, outermost first:
//!
//! 1. **The handshake hook** (`Gate`) refuses any key that isn't paired, with QUIC close
//!    code `NOT_PAIRED_CODE`, except while a Pairing Code is on screen. A hook sees the key
//!    and the ALPN but not the route, so:
//! 2. **The outer gate** (`outer_gate`) runs in front of the whole router, on every request:
//!    an unpaired key gets `POST /pair` only, and only while the code is still live (checked
//!    per request, so a connection opened before the code expired gets nothing after).
//!    Anything else is a bare 401 with no `x-tesseract-vault-id`.
//! 3. **`auth_middleware`** (`server/mod.rs`) checks the token, the key and `revoked_at`
//!    together (D2). The key comes only from the `PeerKey` extension this file sets.
//!
//! Revocation (D4) goes through `Shared::reload`: a key that leaves the paired set has its
//! cancellation token tripped and its connections closed, which ends a parked long poll or
//! an upload at once. Work a handler had already started re-checks the device before it
//! commits (`server::still_paired`).

use axum::extract::Request;
use axum::http::{Method, StatusCode};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use axum::Router;
use iroh::endpoint::{
    presets, Accepting, AfterHandshakeOutcome, Connection, EndpointHooks, QuicTransportConfig,
    RecvStream, SendStream, VarInt, WeakConnectionHandle,
};
use iroh::{Endpoint, EndpointId, RelayMode, RelayUrl, SecretKey};
use std::collections::{HashMap, HashSet};
use std::net::{Ipv4Addr, SocketAddr};
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::task::{Context, Poll};
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};
use tokio_util::sync::CancellationToken;
use tower::ServiceExt;

/// The QUIC application protocol (D1). The phone's library declares the same string, and
/// a `scripts/lib` test checks that both sources contain `tesseract/1`.
pub const ALPN: &[u8] = b"tesseract/1";

/// D3: the QUIC close code a key that isn't paired sees, at the handshake or when its
/// device is revoked. The phone maps it to `ERR_IROH_NOT_PAIRED` and treats it like a 401
/// from a revoked device.
pub const NOT_PAIRED_CODE: u32 = 0x7401;
pub const NOT_PAIRED_REASON: &[u8] = b"not paired";

/// The close code when Phone sync is switched off. Not `NOT_PAIRED_CODE`: the phone is
/// still paired, the desktop just isn't serving, which the phone shows as unreachable.
const SERVER_OFF_CODE: u32 = 0;

/// One phone keeps one connection; these caps are far above real use. Unpaired keys get a
/// small share of their own, so strangers holding connections open while a code is on
/// screen can't crowd out the phones that are paired.
const MAX_CONNECTIONS: usize = 64;
const MAX_UNPAIRED_CONNECTIONS: usize = 8;

/// Streams one connection may have open at once. The phone has about ten request sources;
/// this matches the prototype's setting.
const MAX_STREAMS_PER_CONNECTION: u32 = 128;

/// hyper's limit on how long a request head may take to arrive, so a peer trickling one
/// can't hold a stream for ever. Bodies have their own idle limit (`stream_to_file`).
const HEADER_READ_TIMEOUT: Duration = Duration::from_secs(30);

/// How long a connection from a key that isn't paired is kept: long enough for a code
/// shown just before it connected to expire and for the user to approve (`/pair` waits
/// up to 90 s), with slack. After that it is closed unless the key was paired meanwhile.
const UNPAIRED_LIFETIME: Duration = Duration::from_secs(
    (crate::pairing::CODE_TTL_MS as u64) / 1000 + crate::pairing::APPROVAL_TIMEOUT_SECS + 30,
);

/// D5: the first 8 characters of a key's Display form, uppercased. Both screens show it so
/// the user can compare them: the approval dialog for the phone's key, Settings for the
/// desktop's. The phone computes the same thing.
pub fn short_code(key: &EndpointId) -> String {
    short_code_of(&key.to_string())
}

/// `short_code` for a key already in its Display form (as `devices.endpoint_id` stores it).
pub fn short_code_of(display: &str) -> String {
    display.chars().take(8).collect::<String>().to_ascii_uppercase()
}

/// D2: the key this request's connection proved during its handshake. Only the adapter
/// puts it on a request, and nothing reads a key from a request body. The authenticated
/// router refuses a request without it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct PeerKey(pub EndpointId);

/// The running transport's shared state, on every request the adapter forwards, so the
/// gates can read the paired set and the cancellation tokens.
#[derive(Clone)]
pub(crate) struct TransportHandle(pub Arc<Shared>);

/// What the handshake hook, the gates and the revoke paths share for one running server.
pub(crate) struct Shared {
    /// D3: the keys of every live device, reloaded from the database after each change.
    paired: RwLock<HashSet<EndpointId>>,
    /// D3: is a Pairing Code on screen and claimable right now?
    pairing_window: Box<dyn Fn() -> bool + Send + Sync>,
    /// D4: a weak handle per live connection, keyed by key, so a revoke can close them.
    conns: Mutex<HashMap<EndpointId, Vec<(usize, WeakConnectionHandle)>>>,
    /// D4: one cancellation token per paired key, carried by each authenticated request.
    tokens: Mutex<HashMap<EndpointId, CancellationToken>>,
    live: AtomicUsize,
    unpaired_live: AtomicUsize,
    /// D5: the one `/pair` request budget for every caller (`server::pair_rate_limit`).
    pub(crate) pair_budget: Mutex<Option<super::PairBudget>>,
}

impl std::fmt::Debug for Shared {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Shared")
            .field("paired", &self.paired.read().map(|p| p.len()).unwrap_or_default())
            .field("live", &self.live.load(Ordering::SeqCst))
            .finish_non_exhaustive()
    }
}

impl Shared {
    pub(crate) fn new(pairing_window: impl Fn() -> bool + Send + Sync + 'static) -> Arc<Self> {
        Arc::new(Self {
            paired: RwLock::new(HashSet::new()),
            pairing_window: Box::new(pairing_window),
            conns: Mutex::new(HashMap::new()),
            tokens: Mutex::new(HashMap::new()),
            live: AtomicUsize::new(0),
            unpaired_live: AtomicUsize::new(0),
            pair_budget: Mutex::new(None),
        })
    }

    pub(crate) fn is_paired(&self, key: &EndpointId) -> bool {
        self.paired.read().unwrap().contains(key)
    }

    pub(crate) fn pairing_window_open(&self) -> bool {
        (self.pairing_window)()
    }

    /// Replace the paired set with what `load` reads, then cut off every key that left it.
    ///
    /// The write lock is held while `load` runs, so two reloads can't interleave and put
    /// back a key a revoke has just removed. `load` takes the database lock itself and
    /// awaits nothing (D3: never hold the DB mutex across an `.await`). A failed load
    /// leaves the set empty: when in doubt, nobody is paired.
    pub(crate) fn reload(&self, load: impl FnOnce() -> Option<HashSet<EndpointId>>) {
        let removed: Vec<EndpointId> = {
            let mut paired = self.paired.write().unwrap();
            let fresh = load().unwrap_or_default();
            let removed = paired.difference(&fresh).copied().collect();
            *paired = fresh;
            removed
        };
        for key in &removed {
            self.cut(key, NOT_PAIRED_CODE, NOT_PAIRED_REASON);
        }
    }

    /// D4: trip the key's token, then close its connections.
    fn cut(&self, key: &EndpointId, code: u32, reason: &[u8]) {
        if let Some(token) = self.tokens.lock().unwrap().remove(key) {
            token.cancel();
        }
        let handles = self.conns.lock().unwrap().remove(key).unwrap_or_default();
        for (_, weak) in handles {
            if let Some(conn) = weak.upgrade() {
                conn.close(VarInt::from_u32(code), reason);
            }
        }
    }

    /// D4: the cancellation token a revoke of `key` trips. Taken by `auth_middleware`
    /// **before** it reads the database: a revoke that lands after that read trips this
    /// very token, and one that lands before it fails the read.
    pub(crate) fn device_token(&self, key: &EndpointId) -> CancellationToken {
        self.tokens.lock().unwrap().entry(*key).or_default().clone()
    }

    /// Phone sync off: every token tripped, every connection closed.
    pub(crate) fn close_all(&self) {
        for (_, token) in self.tokens.lock().unwrap().drain() {
            token.cancel();
        }
        let all: Vec<_> = self.conns.lock().unwrap().drain().collect();
        for (_, handles) in all {
            for (_, weak) in handles {
                if let Some(conn) = weak.upgrade() {
                    conn.close(VarInt::from_u32(SERVER_OFF_CODE), b"phone sync is off");
                }
            }
        }
    }

    /// How `key`'s live connections reach this desktop: `"direct"`, `"relay"`, `"mixed"`
    /// (some of each), or `None` with no live connection.
    pub(crate) fn path_of(&self, key: &EndpointId) -> Option<&'static str> {
        let conns = self.conns.lock().unwrap();
        let (mut direct, mut relay) = (false, false);
        for (_, weak) in conns.get(key)? {
            let Some(conn) = weak.upgrade() else { continue };
            for path in conn.paths().iter().filter(|p| p.is_selected()) {
                direct |= path.is_ip();
                relay |= path.is_relay();
            }
        }
        match (direct, relay) {
            (true, false) => Some("direct"),
            (false, true) => Some("relay"),
            (true, true) => Some("mixed"),
            (false, false) => None,
        }
    }

    /// Record a live connection, or `None` when the unpaired share is full. The returned
    /// guard forgets it when the connection's task ends.
    fn register(self: &Arc<Self>, conn: &Connection, unpaired: bool) -> Option<Registration> {
        if unpaired && self.unpaired_live.fetch_add(1, Ordering::SeqCst) >= MAX_UNPAIRED_CONNECTIONS {
            self.unpaired_live.fetch_sub(1, Ordering::SeqCst);
            return None;
        }
        self.live.fetch_add(1, Ordering::SeqCst);
        let key = conn.remote_id();
        let id = conn.stable_id();
        self.conns.lock().unwrap().entry(key).or_default().push((id, conn.weak_handle()));
        Some(Registration { shared: self.clone(), key, id, unpaired })
    }
}

struct Registration {
    shared: Arc<Shared>,
    key: EndpointId,
    id: usize,
    unpaired: bool,
}

impl Drop for Registration {
    fn drop(&mut self) {
        let mut conns = self.shared.conns.lock().unwrap();
        if let Some(list) = conns.get_mut(&self.key) {
            list.retain(|(id, _)| *id != self.id);
            if list.is_empty() {
                conns.remove(&self.key);
            }
        }
        self.shared.live.fetch_sub(1, Ordering::SeqCst);
        if self.unpaired {
            self.shared.unpaired_live.fetch_sub(1, Ordering::SeqCst);
        }
    }
}

/// D3: the handshake hook. It holds the shared state, never the `Endpoint` (iroh's rule:
/// a hook holding its endpoint keeps it alive for ever).
#[derive(Debug)]
struct Gate(Arc<Shared>);

impl EndpointHooks for Gate {
    fn after_handshake<'a>(
        &'a self,
        conn: &'a Connection,
    ) -> impl std::future::Future<Output = AfterHandshakeOutcome> + Send + 'a {
        let key = conn.remote_id();
        let admitted = self.0.is_paired(&key) || self.0.pairing_window_open();
        async move {
            if admitted {
                AfterHandshakeOutcome::Accept
            } else {
                AfterHandshakeOutcome::Reject {
                    error_code: VarInt::from_u32(NOT_PAIRED_CODE),
                    reason: NOT_PAIRED_REASON.to_vec(),
                }
            }
        }
    }
}

/// D3: in front of the whole router. A paired key passes to the routes (and
/// `auth_middleware`); an unpaired one reaches `POST /pair` only, and only while a code is
/// live, checked now rather than when its connection opened. A request without the
/// adapter's extensions fails closed.
pub(crate) async fn outer_gate(req: Request, next: Next) -> Response {
    let peer = req.extensions().get::<PeerKey>().copied();
    let transport = req.extensions().get::<TransportHandle>().cloned();
    let (Some(PeerKey(key)), Some(TransportHandle(shared))) = (peer, transport) else {
        return not_paired();
    };
    if shared.is_paired(&key) {
        return next.run(req).await;
    }
    let is_pair = req.method() == Method::POST && req.uri().path() == "/pair";
    if is_pair && shared.pairing_window_open() {
        return next.run(req).await;
    }
    not_paired()
}

/// D3: the bare rejection a key that isn't paired gets. **No `x-tesseract-vault-id`**:
/// a stranger learns nothing about which Vault this is (the `security_findings.md`
/// vault-id finding), and only someone holding a live code reaches anything that says.
pub(crate) fn not_paired() -> Response {
    (StatusCode::UNAUTHORIZED, "not paired").into_response()
}

/// Which relay the endpoint uses (D8, `config.json` `relayUrl`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Relay {
    /// No relay at all: the in-process tests, which never touch the network.
    #[cfg_attr(not(test), allow(dead_code))]
    Disabled,
    /// iroh's default relays (n0's), until v0.32.4 brings our own.
    Default,
    Custom(RelayUrl),
}

impl Relay {
    /// Unset is the default relays; anything set must parse, or the server refuses to
    /// start and says why rather than quietly using a relay nobody chose.
    pub(crate) fn from_config(url: Option<&str>) -> Result<Self, String> {
        match url.map(str::trim).filter(|u| !u.is_empty()) {
            None => Ok(Self::Default),
            Some(u) => u.parse::<RelayUrl>().map(Self::Custom).map_err(|e| {
                format!("config.json's relayUrl ({u}) isn't a relay address: {e}")
            }),
        }
    }
}

/// Where the endpoint listens.
#[derive(Debug, Clone, Copy)]
pub(crate) enum Listen {
    /// The app: IPv4 on every interface at this port (D7), plus iroh's own IPv6 socket on
    /// a port of its choosing, which may fail to bind without failing the endpoint. The QR
    /// hints are IPv4 only, so only the IPv4 port needs to stay put across restarts.
    Everywhere(u16),
    /// The tests: IPv4 loopback alone, so no firewall prompt and no network.
    #[cfg_attr(not(test), allow(dead_code))]
    Loopback(u16),
}

impl Listen {
    fn port(self) -> u16 {
        match self {
            Self::Everywhere(p) | Self::Loopback(p) => p,
        }
    }

    fn with_port(self, port: u16) -> Self {
        match self {
            Self::Everywhere(_) => Self::Everywhere(port),
            Self::Loopback(_) => Self::Loopback(port),
        }
    }
}

/// A bound endpoint, and what Settings and the QR need to know about the bind.
pub(crate) struct Bound {
    pub endpoint: Endpoint,
    /// The IPv4 UDP port actually bound, read back from the socket.
    pub udp_port: Option<u16>,
    /// The configured port was taken, so the endpoint bound a free one (D7).
    pub port_fallback: bool,
}

/// D7: bind at the configured port, and if that fails, once more at port 0. iroh doesn't
/// fall back by itself: a used port fails the bind. The relay works either way, and the QR
/// carries whatever port was really bound.
pub(crate) async fn bind(
    secret: &[u8; 32],
    listen: Listen,
    relay: &Relay,
    shared: &Arc<Shared>,
) -> Result<Bound, String> {
    let port = listen.port();
    match build(secret, listen, relay, shared).await {
        Ok(endpoint) => Ok(Bound { udp_port: udp_port(&endpoint), endpoint, port_fallback: false }),
        Err(first) if port != 0 => {
            eprintln!("[tesseract] UDP port {port} is unavailable ({first}); binding a free port");
            let endpoint = build(secret, listen.with_port(0), relay, shared)
                .await
                .map_err(|e| format!("phone sync could not open a UDP port: {e}"))?;
            Ok(Bound { udp_port: udp_port(&endpoint), endpoint, port_fallback: true })
        }
        Err(e) => Err(format!("phone sync could not open a UDP port: {e}")),
    }
}

async fn build(
    secret: &[u8; 32],
    listen: Listen,
    relay: &Relay,
    shared: &Arc<Shared>,
) -> Result<Endpoint, String> {
    let mode = match relay {
        Relay::Disabled => RelayMode::Disabled,
        Relay::Default => RelayMode::Default,
        Relay::Custom(url) => RelayMode::custom([url.clone()]),
    };
    let transport = QuicTransportConfig::builder()
        .max_concurrent_bidi_streams(MAX_STREAMS_PER_CONNECTION.into())
        .build();
    let builder = Endpoint::builder(presets::Minimal)
        .secret_key(SecretKey::from_bytes(secret))
        .alpns(vec![ALPN.to_vec()])
        .relay_mode(mode)
        .transport_config(transport)
        .hooks(Gate(shared.clone()));
    let mut builder = match listen {
        Listen::Everywhere(port) => builder.bind_addr(SocketAddr::from((Ipv4Addr::UNSPECIFIED, port))),
        Listen::Loopback(port) => builder
            .clear_ip_transports()
            .bind_addr(SocketAddr::from((Ipv4Addr::LOCALHOST, port))),
    }
    .map_err(|e| e.to_string())?;
    // With n0's relays, publish this endpoint's relay to n0's DNS as the prototype did, so
    // the phone can still look the desktop up by key if its stored relay goes stale. A
    // custom relay (v0.32.4) publishes nowhere.
    if *relay == Relay::Default {
        builder = builder.address_lookup(iroh::address_lookup::PkarrPublisher::n0_dns());
    }
    builder.bind().await.map_err(|e| e.to_string())
}

fn udp_port(endpoint: &Endpoint) -> Option<u16> {
    endpoint.bound_sockets().iter().find(|a| a.is_ipv4()).map(|a| a.port())
}

/// The endpoint's current direct `ip:port` addresses (D7 address refresh, `/health`).
pub(crate) fn direct_addrs(endpoint: &Endpoint) -> Vec<String> {
    endpoint.addr().ip_addrs().map(|a| a.to_string()).collect()
}

/// The endpoint's current home relay, if it has one yet.
pub(crate) fn home_relay(endpoint: &Endpoint) -> Option<String> {
    endpoint.addr().relay_urls().next().map(|u| u.to_string())
}

/// Every live device's key, read from the Vault, for `Shared::reload`. `None` when no
/// Vault is open or the read fails, which empties the set.
pub(crate) fn load_paired_keys(state: &crate::vault::AppState) -> Option<HashSet<EndpointId>> {
    let guard = state.db.lock().unwrap();
    let conn = guard.as_ref()?;
    let ids = crate::pairing::live_endpoint_ids(conn).ok()?;
    Some(ids.iter().filter_map(|id| id.parse().ok()).collect())
}

/// D1: the accept loop. Runs until the endpoint closes; each connection gets its own task.
pub(crate) async fn serve(endpoint: Endpoint, shared: Arc<Shared>, router: Router) {
    while let Some(incoming) = endpoint.accept().await {
        if shared.live.load(Ordering::SeqCst) >= MAX_CONNECTIONS {
            incoming.refuse();
            continue;
        }
        let Ok(accepting) = incoming.accept() else { continue };
        tokio::spawn(serve_connection(accepting, shared.clone(), router.clone()));
    }
}

async fn serve_connection(accepting: Accepting, shared: Arc<Shared>, router: Router) {
    // The handshake hook (D3) runs inside this await; a refused key ends here.
    let Ok(conn) = accepting.await else { return };
    let peer = conn.remote_id();
    let unpaired = !shared.is_paired(&peer);
    let Some(_registration) = shared.register(&conn, unpaired) else {
        conn.close(VarInt::from_u32(SERVER_OFF_CODE), b"busy");
        return;
    };
    let deadline = unpaired.then(|| tokio::time::Instant::now() + UNPAIRED_LIFETIME);
    loop {
        let next = conn.accept_bi();
        let accepted = match deadline {
            Some(at) if !shared.is_paired(&peer) => match tokio::time::timeout_at(at, next).await {
                Ok(accepted) => accepted,
                // Paired while it waited: keep serving, with no deadline from now on.
                Err(_) if shared.is_paired(&peer) => continue,
                Err(_) => {
                    conn.close(VarInt::from_u32(NOT_PAIRED_CODE), NOT_PAIRED_REASON);
                    break;
                }
            },
            _ => next.await,
        };
        let Ok((send, recv)) = accepted else { break };
        tokio::spawn(serve_stream(send, recv, peer, shared.clone(), router.clone()));
    }
}

/// One request on one stream. Keep-alive is off, so hyper finishes our send half after
/// the response. Half-close is on, because the phone finishes its send half as soon as
/// the request body is out and only then waits for the answer.
async fn serve_stream(
    send: SendStream,
    recv: RecvStream,
    peer: EndpointId,
    shared: Arc<Shared>,
    router: Router,
) {
    let io = hyper_util::rt::TokioIo::new(QuicStream { send, recv });
    let service = hyper::service::service_fn(move |mut req: hyper::Request<hyper::body::Incoming>| {
        req.extensions_mut().insert(PeerKey(peer));
        req.extensions_mut().insert(TransportHandle(shared.clone()));
        router.clone().oneshot(req.map(axum::body::Body::new))
    });
    let _ = hyper::server::conn::http1::Builder::new()
        .keep_alive(false)
        .half_close(true)
        .timer(hyper_util::rt::TokioTimer::new())
        .header_read_timeout(HEADER_READ_TIMEOUT)
        .serve_connection(io, service)
        .await;
}

/// A QUIC bidirectional stream as one byte pipe, for hyper. Shutting down the write side
/// is QUIC's `finish()`.
struct QuicStream {
    send: SendStream,
    recv: RecvStream,
}

impl AsyncRead for QuicStream {
    fn poll_read(self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &mut ReadBuf<'_>) -> Poll<std::io::Result<()>> {
        AsyncRead::poll_read(Pin::new(&mut self.get_mut().recv), cx, buf)
    }
}

impl AsyncWrite for QuicStream {
    fn poll_write(self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &[u8]) -> Poll<std::io::Result<usize>> {
        AsyncWrite::poll_write(Pin::new(&mut self.get_mut().send), cx, buf)
    }

    fn poll_flush(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        AsyncWrite::poll_flush(Pin::new(&mut self.get_mut().send), cx)
    }

    fn poll_shutdown(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        AsyncWrite::poll_shutdown(Pin::new(&mut self.get_mut().send), cx)
    }
}

/// The running server's endpoint and what `server_status`, the QR and `/health` read from
/// it. One at a time; `server::start` and `server::stop` swap it under `LIFECYCLE`.
pub(crate) struct Running {
    pub endpoint: Endpoint,
    pub shared: Arc<Shared>,
    pub udp_port: Option<u16>,
    pub port_fallback: bool,
}

static CURRENT: Mutex<Option<Arc<Running>>> = Mutex::new(None);

/// Held across the whole of `server::start` and `server::stop`, awaits included, so a stop
/// landing while a bind is in flight can't miss the endpoint it is meant to close.
pub(crate) static LIFECYCLE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

pub(crate) fn current() -> Option<Arc<Running>> {
    CURRENT.lock().unwrap().clone()
}

pub(crate) fn publish(running: Running) {
    *CURRENT.lock().unwrap() = Some(Arc::new(running));
}

pub(crate) fn take() -> Option<Arc<Running>> {
    CURRENT.lock().unwrap().take()
}

/// D4: "Phone sync off closes the endpoint" — every token tripped and every connection
/// closed at once, then the endpoint itself.
pub(crate) async fn shut_down(endpoint: &Endpoint, shared: &Shared) {
    shared.close_all();
    endpoint.close().await;
}

/// The client half of the adapter, the way the phone uses it: one request per fresh QUIC
/// stream, our send half finished as soon as the request body is out, then the whole
/// response. Used by the in-process tests and `examples/iroh_smoke.rs`.
pub mod client {
    use super::*;
    use hyper::body::{Body, Bytes, Frame, SizeHint};

    /// Send `req` on a new stream of `conn` and return the response, its body still
    /// streaming.
    pub async fn send<B>(
        conn: &Connection,
        req: hyper::Request<B>,
    ) -> Result<hyper::Response<hyper::body::Incoming>, String>
    where
        B: Body<Data = Bytes> + Send + Unpin + 'static,
        B::Error: Into<Box<dyn std::error::Error + Send + Sync>>,
    {
        let (send, recv) = conn.open_bi().await.map_err(|e| e.to_string())?;
        let body_done = Arc::new(AtomicBool::new(false));
        let io = hyper_util::rt::TokioIo::new(ClientStream { send, recv, body_done: body_done.clone() });
        let (mut sender, connection) =
            hyper::client::conn::http1::handshake(io).await.map_err(|e| e.to_string())?;
        tokio::spawn(connection);
        sender
            .send_request(req.map(|inner| FinishOnEnd { inner, done: body_done }))
            .await
            .map_err(|e| e.to_string())
    }

    /// The stream for the client side: like `QuicStream`, plus `finish()` on the first
    /// flush after the request body has ended, which hyper issues once the last of it
    /// has been written.
    struct ClientStream {
        send: SendStream,
        recv: RecvStream,
        body_done: Arc<AtomicBool>,
    }

    impl AsyncRead for ClientStream {
        fn poll_read(self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &mut ReadBuf<'_>) -> Poll<std::io::Result<()>> {
            AsyncRead::poll_read(Pin::new(&mut self.get_mut().recv), cx, buf)
        }
    }

    impl AsyncWrite for ClientStream {
        fn poll_write(self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &[u8]) -> Poll<std::io::Result<usize>> {
            AsyncWrite::poll_write(Pin::new(&mut self.get_mut().send), cx, buf)
        }

        fn poll_flush(self: Pin<&mut Self>, _cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
            let this = self.get_mut();
            if this.body_done.swap(false, Ordering::SeqCst) {
                let _ = this.send.finish();
            }
            Poll::Ready(Ok(()))
        }

        fn poll_shutdown(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
            AsyncWrite::poll_shutdown(Pin::new(&mut self.get_mut().send), cx)
        }
    }

    /// A request body that says when it has ended, so `ClientStream` knows when to
    /// finish. hyper asks `is_end_stream` before reading an empty body at all, and after
    /// each frame of a sized one, so both places raise the flag.
    struct FinishOnEnd<B> {
        inner: B,
        done: Arc<AtomicBool>,
    }

    impl<B> Body for FinishOnEnd<B>
    where
        B: Body<Data = Bytes> + Unpin,
    {
        type Data = Bytes;
        type Error = B::Error;

        fn poll_frame(
            self: Pin<&mut Self>,
            cx: &mut Context<'_>,
        ) -> Poll<Option<Result<Frame<Bytes>, B::Error>>> {
            let this = self.get_mut();
            let polled = Pin::new(&mut this.inner).poll_frame(cx);
            if matches!(polled, Poll::Ready(None)) || this.inner.is_end_stream() {
                this.done.store(true, Ordering::SeqCst);
            }
            polled
        }

        fn is_end_stream(&self) -> bool {
            let ended = self.inner.is_end_stream();
            if ended {
                self.done.store(true, Ordering::SeqCst);
            }
            ended
        }

        fn size_hint(&self) -> SizeHint {
            self.inner.size_hint()
        }
    }
}


/// v0.32 Stage B, plan § Verification "Adapter, in process": two iroh endpoints with the
/// relay disabled, talking over loopback, through the real hook, outer gate,
/// `auth_middleware`, `/pair` handler and upload route (`server::assemble`). Only the
/// routes that need a Tauri runtime are stand-ins: `/health`, `/objects` and a 25 s
/// `/poll` in place of the command long poll.
#[cfg(test)]
mod tests {
    use super::*;
    use crate::pairing::PairingRequest;
    use crate::server::{handlers, Backend};
    use crate::test_support::TestVault;
    use crate::vault::AppState;
    use axum::http::HeaderMap;
    use axum::routing::{get, put};
    use http_body_util::{BodyExt, Full, StreamBody};
    use hyper::body::{Bytes, Frame};

    const SECS_5: Duration = Duration::from_secs(5);

    #[derive(Clone)]
    struct TestBackend {
        state: Arc<AppState>,
        vault_id: String,
        transport: Arc<Mutex<Option<Arc<Shared>>>>,
        announced: tokio::sync::mpsc::UnboundedSender<PairingRequest>,
        max_bytes: u64,
        part_writes: Arc<PartWrites>,
    }

    /// What the upload's `.part` writes did (`Backend::run_part_write`), and a way to stall
    /// one inside the revoke gate the way a hung Vault drive would.
    #[derive(Default)]
    struct PartWrites {
        /// Writes that ran: past the gate and the paired check, into `write_part`.
        started: AtomicUsize,
        finished: AtomicUsize,
        /// Writes that started after `revoked` was set (the revoke had returned).
        late: AtomicUsize,
        revoked: std::sync::atomic::AtomicBool,
        /// The write (counting from 1) that waits for `release`; 0 for none.
        stall_at: AtomicUsize,
        stalled: tokio::sync::Notify,
        released: (Mutex<bool>, std::sync::Condvar),
    }

    impl PartWrites {
        fn release(&self) {
            *self.released.0.lock().unwrap() = true;
            self.released.1.notify_all();
        }
    }

    impl Backend for TestBackend {
        fn app_state(&self) -> &AppState {
            &self.state
        }
        fn vault_id(&self) -> Option<String> {
            Some(self.vault_id.clone())
        }
        fn max_devices(&self) -> Option<u32> {
            Some(4)
        }
        fn transport(&self) -> Option<Arc<Shared>> {
            self.transport.lock().unwrap().clone()
        }
        fn announce_pairing(&self, request: &PairingRequest) {
            let _ = self.announced.send(request.clone());
        }
        fn pairing_expired(&self, _request_id: &str) {}
        fn devices_changed(&self) {}
        fn cut_presence(&self, _device_id: &str) {}
        fn max_attachment_bytes(&self) -> u64 {
            self.max_bytes
        }
        fn run_part_write<T>(&self, write: impl FnOnce() -> T) -> T {
            let w = &self.part_writes;
            let n = w.started.fetch_add(1, Ordering::SeqCst) + 1;
            if w.revoked.load(Ordering::SeqCst) {
                w.late.fetch_add(1, Ordering::SeqCst);
            }
            if n == w.stall_at.load(Ordering::SeqCst) {
                w.stalled.notify_one();
                // Bounded, so a regression fails instead of hanging the suite.
                let released =
                    w.released.1.wait_timeout_while(w.released.0.lock().unwrap(), Duration::from_secs(10), |r| !*r);
                drop(released.unwrap());
            }
            let out = write();
            w.finished.fetch_add(1, Ordering::SeqCst);
            out
        }
    }

    /// Counts every stand-in handler run, so a test can say "no route was reached".
    #[derive(Clone, Default)]
    struct Runs {
        any: Arc<AtomicUsize>,
        polls: Arc<AtomicUsize>,
    }

    fn test_router(backend: TestBackend, runs: Runs) -> Router {
        let (health, objects, poll, polls) = (runs.any.clone(), runs.any.clone(), runs.any.clone(), runs.polls);
        let authed = Router::new()
            .route(
                "/health",
                get(move || {
                    health.fetch_add(1, Ordering::SeqCst);
                    async { "ok" }
                }),
            )
            .route(
                "/objects",
                get(move || {
                    objects.fetch_add(1, Ordering::SeqCst);
                    async { "[]" }
                }),
            )
            .route("/attachments/:id", put(handlers::put_attachment::<TestBackend>))
            .route(
                "/poll",
                get(move || {
                    poll.fetch_add(1, Ordering::SeqCst);
                    polls.fetch_add(1, Ordering::SeqCst);
                    async {
                        tokio::time::sleep(Duration::from_secs(25)).await;
                        "late"
                    }
                }),
            );
        crate::server::assemble(authed, backend)
    }

    struct Harness {
        vault: TestVault,
        backend: TestBackend,
        server: Endpoint,
        shared: Arc<Shared>,
        announcements: tokio::sync::mpsc::UnboundedReceiver<PairingRequest>,
        runs: Runs,
        _serve: tokio::task::JoinHandle<()>,
    }

    impl Harness {
        async fn new() -> Self {
            Self::with_cap(crate::server::MAX_ATTACHMENT_BYTES).await
        }

        async fn with_cap(max_bytes: u64) -> Self {
            let vault = TestVault::new();
            let state = Arc::new(AppState::new());
            *state.db.lock().unwrap() = Some(crate::db::open(&vault.vault_path().join("test.db")).unwrap());
            *state.vault.lock().unwrap() = Some(vault.vault_path().to_path_buf());
            let (announced, announcements) = tokio::sync::mpsc::unbounded_channel();
            let backend = TestBackend {
                state: state.clone(),
                vault_id: uuid::Uuid::now_v7().to_string(),
                transport: Arc::default(),
                announced,
                max_bytes,
                part_writes: Arc::default(),
            };
            let window = state.clone();
            let shared = Shared::new(move || crate::pairing::pairing_window_open(&window));
            shared.reload(|| load_paired_keys(&state));
            *backend.transport.lock().unwrap() = Some(shared.clone());
            let secret = SecretKey::generate().to_bytes();
            let bound = bind(&secret, Listen::Loopback(0), &Relay::Disabled, &shared).await.unwrap();
            let runs = Runs::default();
            let router = test_router(backend.clone(), runs.clone());
            let _serve = tokio::spawn(serve(bound.endpoint.clone(), shared.clone(), router));
            Self { vault, backend, server: bound.endpoint, shared, announcements, runs, _serve }
        }

        fn state(&self) -> &AppState {
            &self.backend.state
        }

        /// A device row for `key`, as an approved `/pair` leaves it, and the set reload
        /// that follows an approval.
        fn pair(&self, key: &EndpointId) -> (String, String) {
            let (device, token) =
                crate::pairing::register_device_core(&self.vault.conn, "Phone", "android", &key.to_string(), 1)
                    .unwrap();
            self.shared.reload(|| load_paired_keys(self.state()));
            (device.id, token)
        }

        /// Put a Pairing Code on screen, issued `age_ms` ago.
        fn show_code(&self, age_ms: i64) -> String {
            let code = crate::pairing::PairingCode::issue(crate::commands::objects::now_ms() - age_ms);
            let text = code.code.clone();
            *self.state().pairing_code.lock().unwrap() = Some(code);
            text
        }

        /// The full revoke path, as the Settings button runs it (D4): through
        /// `revoke_gated`, on the server's own database handle, so it also waits out an
        /// upload's commit already under way.
        fn revoke(&self, id: &str) {
            crate::pairing::revoke_gated(
                self.state(),
                |conn| crate::pairing::revoke_device_core(conn, id, 2),
                |_| crate::pairing::after_revoke(&self.backend, &[id.to_string()]),
            )
            .unwrap();
        }

        fn attachments_dir(&self) -> std::path::PathBuf {
            self.vault.vault_path().join("attachments")
        }

        fn attachment_rows(&self) -> i64 {
            self.vault.conn.query_row("SELECT COUNT(*) FROM attachments", [], |r| r.get(0)).unwrap()
        }

        /// Every file in `attachments/`, `.part` files included.
        fn attachment_files(&self) -> Vec<String> {
            std::fs::read_dir(self.attachments_dir())
                .map(|d| d.flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect())
                .unwrap_or_default()
        }

        async fn wait_for_part(&self) {
            for _ in 0..250 {
                if self.attachment_files().iter().any(|f| f.ends_with(".part")) {
                    return;
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
            panic!("the upload never started writing its .part file");
        }

        /// No row, and nothing on disk: neither the finished file nor a `.part`. Waits a
        /// little, because the handler's cleanup runs after the client has its error.
        async fn assert_nothing_written(&self) {
            for _ in 0..250 {
                if self.attachment_files().is_empty() {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
            assert_eq!(self.attachment_files(), Vec::<String>::new(), "no file and no .part may remain");
            assert_eq!(self.attachment_rows(), 0, "and no row");
        }
    }

    impl Drop for Harness {
        fn drop(&mut self) {
            // Windows won't delete an open database, and `TestVault` removes the folder.
            *self.backend.state.db.lock().unwrap() = None;
        }
    }

    async fn client() -> Endpoint {
        Endpoint::builder(presets::Minimal)
            .relay_mode(RelayMode::Disabled)
            .clear_ip_transports()
            .bind_addr(SocketAddr::from((Ipv4Addr::LOCALHOST, 0)))
            .unwrap()
            .bind()
            .await
            .unwrap()
    }

    fn addr_of(server: &Endpoint) -> iroh::EndpointAddr {
        let mut addr = iroh::EndpointAddr::new(server.id());
        for a in server.bound_sockets() {
            addr = addr.with_ip_addr(a);
        }
        addr
    }

    async fn connect(client: &Endpoint, server: &Endpoint) -> Connection {
        client.connect(addr_of(server), ALPN).await.expect("the QUIC handshake completes")
    }

    /// The application close code a connection ended with, if it was closed by the peer.
    async fn close_code(conn: &Connection) -> Option<u64> {
        match tokio::time::timeout(SECS_5, conn.closed()).await.expect("the connection closes") {
            iroh::endpoint::ConnectionError::ApplicationClosed(close) => Some(close.error_code.into_inner()),
            _ => None,
        }
    }

    struct Answer {
        status: StatusCode,
        headers: HeaderMap,
        body: String,
    }

    async fn answer(res: hyper::Response<hyper::body::Incoming>) -> Answer {
        let (parts, body) = res.into_parts();
        let bytes = body.collect().await.map(|b| b.to_bytes()).unwrap_or_default();
        Answer { status: parts.status, headers: parts.headers, body: String::from_utf8_lossy(&bytes).into_owned() }
    }

    fn request(method: Method, path: &str, token: Option<&str>) -> axum::http::request::Builder {
        let mut req = hyper::Request::builder().method(method).uri(path).header(axum::http::header::HOST, "desktop");
        if let Some(token) = token {
            req = req.header(axum::http::header::AUTHORIZATION, format!("Bearer {token}"));
        }
        req
    }

    async fn get_(conn: &Connection, path: &str, token: Option<&str>) -> Result<Answer, String> {
        let req = request(Method::GET, path, token).body(Full::new(Bytes::new())).unwrap();
        Ok(answer(client::send(conn, req).await?).await)
    }

    async fn post_pair(conn: &Connection, code: &str) -> Result<Answer, String> {
        let body = serde_json::json!({ "code": code, "deviceName": "Pixel", "platform": "android" });
        let req = request(Method::POST, "/pair", None)
            .header(axum::http::header::CONTENT_TYPE, "application/json")
            .body(Full::new(Bytes::from(body.to_string())))
            .unwrap();
        Ok(answer(client::send(conn, req).await?).await)
    }

    /// An upload whose body the test feeds a chunk at a time.
    fn streamed_upload(
        conn: Connection,
        token: &str,
        path: &str,
    ) -> (tokio::sync::mpsc::Sender<Bytes>, tokio::task::JoinHandle<Result<Answer, String>>) {
        let (tx, rx) = tokio::sync::mpsc::channel::<Bytes>(4);
        let chunks = futures_util::stream::unfold(rx, |mut rx| async move {
            rx.recv().await.map(|b| (Ok::<_, std::io::Error>(Frame::data(b)), rx))
        });
        let req = request(Method::PUT, path, Some(token))
            .header(axum::http::header::CONTENT_TYPE, "image/png")
            .body(StreamBody::new(Box::pin(chunks)))
            .unwrap();
        let task = tokio::spawn(async move { Ok(answer(client::send(&conn, req).await?).await) });
        (tx, task)
    }

    const CHUNK: usize = 64 * 1024;

    fn chunk() -> Bytes {
        Bytes::from(vec![7u8; CHUNK])
    }

    // ---- the three gates -------------------------------------------------------------

    #[tokio::test]
    async fn v0_32_health_with_the_paired_key_and_token_is_200() {
        let h = Harness::new().await;
        let phone = client().await;
        let (_, token) = h.pair(&phone.id());
        let conn = connect(&phone, &h.server).await;
        let res = get_(&conn, "/health", Some(&token)).await.unwrap();
        assert_eq!((res.status, res.body.as_str()), (StatusCode::OK, "ok"));
        // One stream per request: a second request on the same connection works too.
        assert_eq!(get_(&conn, "/health", Some(&token)).await.unwrap().status, StatusCode::OK);
    }

    /// D2: the token alone is not enough. A paired phone sending another phone's token
    /// is refused by `auth_middleware`, and that refusal names the Vault (it is a paired
    /// key, so the 401 is the ordinary "revoked or another Vault" one).
    #[tokio::test]
    async fn v0_32_the_right_token_from_another_key_is_401() {
        let h = Harness::new().await;
        let (a, b) = (client().await, client().await);
        let (_, token_a) = h.pair(&a.id());
        let (_, token_b) = h.pair(&b.id());
        let conn = connect(&b, &h.server).await;
        assert_eq!(get_(&conn, "/health", Some(&token_b)).await.unwrap().status, StatusCode::OK);
        let before = h.runs.any.load(Ordering::SeqCst);

        let stolen = get_(&conn, "/health", Some(&token_a)).await.unwrap();
        assert_eq!(stolen.status, StatusCode::UNAUTHORIZED);
        assert_eq!(
            stolen.headers.get(crate::server::VAULT_ID_HEADER).and_then(|v| v.to_str().ok()),
            Some(h.backend.vault_id.as_str())
        );
        assert_eq!(h.runs.any.load(Ordering::SeqCst), before, "no handler ran for the stolen token");
    }

    /// D3: no code on screen, so a key nobody paired is closed at the handshake with
    /// `0x7401` and never reaches a route.
    #[tokio::test]
    async fn v0_32_an_unknown_key_outside_the_pairing_window_is_refused_at_the_handshake() {
        let h = Harness::new().await;
        let paired = client().await;
        let (_, token) = h.pair(&paired.id());
        let stranger = client().await;
        let conn = connect(&stranger, &h.server).await;
        assert!(get_(&conn, "/health", Some(&token)).await.is_err(), "nothing answers a refused key");
        assert_eq!(close_code(&conn).await, Some(NOT_PAIRED_CODE as u64));
        assert_eq!(h.runs.any.load(Ordering::SeqCst), 0);
    }

    /// D3: while a code is live an unknown key may connect, but every route except
    /// `POST /pair` is a bare 401, with or without a (stolen) token, and without the
    /// Vault id. `/pair` itself answers.
    #[tokio::test]
    async fn v0_32_inside_the_window_an_unknown_key_reaches_pair_only() {
        let h = Harness::new().await;
        let paired = client().await;
        let (_, stolen) = h.pair(&paired.id());
        h.show_code(0);
        let stranger = client().await;
        let conn = connect(&stranger, &h.server).await;

        for path in ["/health", "/objects"] {
            for token in [None, Some(stolen.as_str())] {
                let res = get_(&conn, path, token).await.unwrap();
                assert_eq!(res.status, StatusCode::UNAUTHORIZED, "{path} with {token:?}");
                assert_eq!(res.body, "not paired", "the outer gate answered, not a route");
                assert!(res.headers.get(crate::server::VAULT_ID_HEADER).is_none(), "no Vault id for a stranger");
            }
        }
        assert_eq!(h.runs.any.load(Ordering::SeqCst), 0);

        // `/pair` is reached: a wrong code gets the handler's own sentence.
        let res = post_pair(&conn, "0000").await.unwrap();
        assert_eq!(res.status, StatusCode::UNAUTHORIZED);
        assert!(res.body.contains("isn't valid"), "the /pair handler answered: {}", res.body);
    }

    /// D3: the window is checked per request, so a connection made while the code was
    /// live gets nothing once it has expired, not even `/pair` with that code.
    #[tokio::test]
    async fn v0_32_a_connection_opened_before_the_code_expired_gets_nothing_after() {
        let h = Harness::new().await;
        let code = h.show_code(crate::pairing::CODE_TTL_MS - 1_500);
        let stranger = client().await;
        let conn = connect(&stranger, &h.server).await;
        tokio::time::sleep(Duration::from_millis(2_000)).await;

        let res = post_pair(&conn, &code).await.unwrap();
        assert_eq!((res.status, res.body.as_str()), (StatusCode::UNAUTHORIZED, "not paired"));
        assert!(res.headers.get(crate::server::VAULT_ID_HEADER).is_none());
        assert!(h.state().pending_pair.lock().unwrap().is_none(), "nothing was reserved");
        assert_eq!(get_(&conn, "/health", None).await.unwrap().body, "not paired");
    }

    /// D2: `PeerKey` is mandatory. A request that never came through the adapter (no
    /// extensions at all), or one missing only the key, is refused before any route or
    /// lookup, even with a valid token.
    #[tokio::test]
    async fn v0_32_a_request_without_a_peer_key_fails_closed() {
        let h = Harness::new().await;
        let phone = client().await;
        let (_, token) = h.pair(&phone.id());
        let health = |exts: Option<(Option<PeerKey>, Option<TransportHandle>)>| {
            let mut req = axum::http::Request::get("/health")
                .header(axum::http::header::AUTHORIZATION, format!("Bearer {token}"))
                .body(axum::body::Body::empty())
                .unwrap();
            if let Some((peer, transport)) = exts {
                if let Some(peer) = peer {
                    req.extensions_mut().insert(peer);
                }
                if let Some(transport) = transport {
                    req.extensions_mut().insert(transport);
                }
            }
            req
        };

        // The whole router, as the adapter would see it, but without its extensions.
        let full = test_router(h.backend.clone(), h.runs.clone());
        let res = full.clone().oneshot(health(None)).await.unwrap();
        assert_eq!(res.status(), StatusCode::UNAUTHORIZED);

        // The authenticated layer alone (no outer gate in front): the key is still required.
        let runs = h.runs.any.clone();
        let authed_only = crate::server::with_auth(
            Router::new().route(
                "/health",
                get(move || {
                    runs.fetch_add(1, Ordering::SeqCst);
                    async { "ok" }
                }),
            ),
            h.backend.clone(),
        )
        .with_state(h.backend.clone());
        let res = authed_only
            .clone()
            .oneshot(health(Some((None, Some(TransportHandle(h.shared.clone()))))))
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::UNAUTHORIZED);
        assert_eq!(h.runs.any.load(Ordering::SeqCst), 0, "no handler ran");

        // And with the key the same request passes, so the refusals above were the key.
        let res = authed_only
            .oneshot(health(Some((Some(PeerKey(phone.id())), Some(TransportHandle(h.shared.clone()))))))
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
    }

    // ---- /pair (D5) --------------------------------------------------------------------

    /// D5: one prompt at a time, reserved atomically with its key. A second phone using a
    /// fresh code while the first waits is refused, the first prompt stays as it was, and
    /// the fresh code isn't burned. Approving the first registers the first phone's key.
    #[tokio::test]
    async fn v0_32_a_second_pair_never_overwrites_the_first_prompt() {
        let mut h = Harness::new().await;
        let code1 = h.show_code(0);
        let (first, second) = (client().await, client().await);
        let conn1 = connect(&first, &h.server).await;
        let pairing = tokio::spawn(async move { post_pair(&conn1, &code1).await.map(|a| (a, conn1)) });
        let prompt = tokio::time::timeout(SECS_5, h.announcements.recv()).await.unwrap().unwrap();
        assert_eq!(prompt.key_short, short_code(&first.id()));

        let code2 = h.show_code(0);
        let conn2 = connect(&second, &h.server).await;
        let res = post_pair(&conn2, &code2).await.unwrap();
        assert_eq!(res.status, StatusCode::CONFLICT);
        assert!(res.body.contains("already waiting"), "{}", res.body);
        {
            let slot = h.state().pending_pair.lock().unwrap();
            let pending = slot.as_ref().expect("the first prompt is still pending");
            assert_eq!(pending.request_id, prompt.request_id);
            assert_eq!(pending.endpoint_id, first.id().to_string());
        }
        let now = crate::commands::objects::now_ms();
        assert!(
            h.state().pairing_code.lock().unwrap().as_ref().unwrap().blocked_by(now).is_none(),
            "the refusal did not burn the second code"
        );

        crate::pairing::answer_pending(h.state(), &prompt.request_id, true).unwrap();
        let (res, conn1) = pairing.await.unwrap().unwrap();
        assert_eq!(res.status, StatusCode::OK, "{}", res.body);
        let token = serde_json::from_str::<serde_json::Value>(&res.body).unwrap()["token"]
            .as_str()
            .unwrap()
            .to_string();
        assert_eq!(get_(&conn1, "/health", Some(&token)).await.unwrap().status, StatusCode::OK);
        assert!(h.shared.is_paired(&first.id()) && !h.shared.is_paired(&second.id()));
    }

    /// `/pair` waits up to 90 s for the user. Nothing on the path (QUIC idle timeout,
    /// hyper, the adapter) may cut it off first, which is what the prototype's 60 s
    /// request timeout would have done. Then the new key works, on a new connection too.
    #[tokio::test]
    async fn v0_32_a_pair_approved_after_61_seconds_still_completes() {
        let mut h = Harness::new().await;
        let code = h.show_code(0);
        let phone = client().await;
        let conn = connect(&phone, &h.server).await;
        let pairing = tokio::spawn(async move { post_pair(&conn, &code).await.map(|a| (a, conn)) });
        let prompt = tokio::time::timeout(SECS_5, h.announcements.recv()).await.unwrap().unwrap();

        tokio::time::sleep(Duration::from_secs(61)).await;
        crate::pairing::answer_pending(h.state(), &prompt.request_id, true).unwrap();
        let (res, conn) = pairing.await.unwrap().unwrap();
        assert_eq!(res.status, StatusCode::OK, "{}", res.body);
        let token = serde_json::from_str::<serde_json::Value>(&res.body).unwrap()["token"]
            .as_str()
            .unwrap()
            .to_string();
        assert_eq!(get_(&conn, "/health", Some(&token)).await.unwrap().status, StatusCode::OK);
        let fresh = connect(&phone, &h.server).await;
        assert_eq!(get_(&fresh, "/health", Some(&token)).await.unwrap().status, StatusCode::OK);
    }

    // ---- revocation (D4) -------------------------------------------------------------

    #[tokio::test]
    async fn v0_32_revoking_closes_a_parked_long_poll() {
        let h = Harness::new().await;
        let phone = client().await;
        let (id, token) = h.pair(&phone.id());
        let conn = connect(&phone, &h.server).await;
        let poll_conn = conn.clone();
        let poll = tokio::spawn(async move { get_(&poll_conn, "/poll", Some(&token)).await });
        for _ in 0..250 {
            if h.runs.polls.load(Ordering::SeqCst) > 0 {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert_eq!(h.runs.polls.load(Ordering::SeqCst), 1, "the poll never parked");

        h.revoke(&id);
        let ended = tokio::time::timeout(SECS_5, poll).await.expect("the poll outlived the revoke").unwrap();
        assert!(ended.is_err(), "a revoked phone's poll is cut, not answered");
        assert_eq!(close_code(&conn).await, Some(NOT_PAIRED_CODE as u64));
        let again = connect(&phone, &h.server).await;
        assert_eq!(close_code(&again).await, Some(NOT_PAIRED_CODE as u64), "and it can't come back");
    }

    /// D4: `auth_middleware` let the upload in, then the device was revoked before the
    /// body finished. The last check before the commit refuses: no row and no file. Only
    /// the row is revoked here (the connection stays up), so it is that check, not the
    /// connection closing, that stops the write.
    #[tokio::test]
    async fn v0_32_a_revoke_before_an_upload_commits_leaves_no_row_and_no_file() {
        let h = Harness::new().await;
        let phone = client().await;
        let (id, token) = h.pair(&phone.id());
        let object = crate::test_support::make_object(&h.vault.conn, "image", "photo");
        let conn = connect(&phone, &h.server).await;
        let (tx, upload) = streamed_upload(conn, &token, &format!("/attachments/att1?objectId={object}"));
        tx.send(chunk()).await.unwrap();
        h.wait_for_part().await;

        crate::pairing::revoke_device_core(&h.vault.conn, &id, 2).unwrap();
        tx.send(chunk()).await.unwrap();
        drop(tx);
        let res = tokio::time::timeout(SECS_5, upload).await.unwrap().unwrap().unwrap();
        assert_eq!(res.status, StatusCode::UNAUTHORIZED, "{}", res.body);
        h.assert_nothing_written().await;
    }

    /// D4: the full revoke mid-upload trips the device's token and closes its
    /// connection, so the upload stops at once and leaves nothing behind.
    #[tokio::test]
    async fn v0_32_revoking_during_an_upload_cuts_it_off() {
        let h = Harness::new().await;
        let phone = client().await;
        let (id, token) = h.pair(&phone.id());
        let object = crate::test_support::make_object(&h.vault.conn, "image", "photo");
        let conn = connect(&phone, &h.server).await;
        let (tx, upload) = streamed_upload(conn, &token, &format!("/attachments/att1?objectId={object}"));
        tx.send(chunk()).await.unwrap();
        h.wait_for_part().await;

        h.revoke(&id);
        let res = tokio::time::timeout(SECS_5, upload).await.expect("the upload outlived the revoke").unwrap();
        assert!(res.is_err() || res.as_ref().is_ok_and(|a| a.status == StatusCode::UNAUTHORIZED));
        h.assert_nothing_written().await;
    }

    /// D4: Phone sync off closes the endpoint, and with it every phone's connection.
    #[tokio::test]
    async fn v0_32_closing_the_endpoint_closes_everything() {
        let h = Harness::new().await;
        let (a, b) = (client().await, client().await);
        let (_, token_a) = h.pair(&a.id());
        let (_, token_b) = h.pair(&b.id());
        let (conn_a, conn_b) = (connect(&a, &h.server).await, connect(&b, &h.server).await);
        let polls = [(conn_a.clone(), token_a), (conn_b.clone(), token_b)]
            .map(|(conn, token)| tokio::spawn(async move { get_(&conn, "/poll", Some(&token)).await }));
        for _ in 0..250 {
            if h.runs.polls.load(Ordering::SeqCst) >= 2 {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert_eq!(h.runs.polls.load(Ordering::SeqCst), 2);

        shut_down(&h.server, &h.shared).await;
        for poll in polls {
            let ended = tokio::time::timeout(SECS_5, poll).await.expect("a poll outlived the close").unwrap();
            assert!(ended.is_err());
        }
        assert!(conn_a.close_reason().is_some() && conn_b.close_reason().is_some());
        let late = client().await;
        assert!(
            tokio::time::timeout(SECS_5, late.connect(addr_of(&h.server), ALPN)).await.map_or(true, |r| r.is_err()),
            "a closed endpoint accepts nobody"
        );
    }

    // ---- uploads over the adapter (v0.31.21 rules, D1 framing) ----------------------

    /// The cap is the body's total, counted while streaming across chunks, never a
    /// chunk's size: 24 chunks of 64 KiB under a 1 MiB cap is a 413 with nothing left.
    /// The same route under the cap commits, so the refusal is the cap talking.
    #[tokio::test]
    async fn v0_32_an_upload_over_the_cap_is_413_counted_across_chunks() {
        let h = Harness::with_cap(1024 * 1024).await;
        let phone = client().await;
        let (_, token) = h.pair(&phone.id());
        let object = crate::test_support::make_object(&h.vault.conn, "image", "photo");

        let conn = connect(&phone, &h.server).await;
        let (tx, upload) = streamed_upload(conn.clone(), &token, &format!("/attachments/big?objectId={object}"));
        for _ in 0..24 {
            if tx.send(chunk()).await.is_err() {
                break; // the server answered and stopped reading
            }
        }
        drop(tx);
        let res = tokio::time::timeout(SECS_5, upload).await.unwrap().unwrap().unwrap();
        assert_eq!(res.status, StatusCode::PAYLOAD_TOO_LARGE);
        h.assert_nothing_written().await;

        let (tx, upload) = streamed_upload(conn, &token, &format!("/attachments/small?objectId={object}"));
        for _ in 0..8 {
            tx.send(chunk()).await.unwrap();
        }
        drop(tx);
        let res = tokio::time::timeout(SECS_5, upload).await.unwrap().unwrap().unwrap();
        assert_eq!(res.status, StatusCode::OK, "{}", res.body);
        assert_eq!(h.attachment_rows(), 1);
        assert_eq!(std::fs::metadata(h.attachments_dir().join("small.png")).unwrap().len(), 8 * CHUNK as u64);
    }

    /// The phone's framing (contract): request, then `finish()` on its send half, then it
    /// reads the answer. Written byte by byte here so nothing hides the half-close.
    #[tokio::test]
    async fn v0_32_the_server_answers_after_the_client_half_closes() {
        let h = Harness::new().await;
        let phone = client().await;
        let (_, token) = h.pair(&phone.id());
        let conn = connect(&phone, &h.server).await;
        let (mut send, mut recv) = conn.open_bi().await.unwrap();
        let head = format!("GET /health HTTP/1.1\r\nHost: desktop\r\nAuthorization: Bearer {token}\r\n\r\n");
        send.write_all(head.as_bytes()).await.unwrap();
        send.finish().unwrap();
        let raw = tokio::time::timeout(SECS_5, recv.read_to_end(64 * 1024)).await.unwrap().unwrap();
        let text = String::from_utf8_lossy(&raw);
        assert!(text.starts_with("HTTP/1.1 200"), "{text}");
        assert!(text.ends_with("ok"), "the whole body, then the server finished its half: {text}");
    }

    /// A raw upload declaring `declared` bytes, of which only `sent` go out before the
    /// test does something rude to the stream.
    async fn raw_upload(
        h: &Harness,
        conn: &Connection,
        token: &str,
    ) -> (SendStream, RecvStream) {
        let object = crate::test_support::make_object(&h.vault.conn, "image", "photo");
        let (mut send, recv) = conn.open_bi().await.unwrap();
        let head = format!(
            "PUT /attachments/raw?objectId={object} HTTP/1.1\r\nHost: desktop\r\n\
             Authorization: Bearer {token}\r\nContent-Type: image/png\r\nContent-Length: {}\r\n\r\n",
            8 * CHUNK
        );
        send.write_all(head.as_bytes()).await.unwrap();
        send.write_all(&chunk()).await.unwrap();
        h.wait_for_part().await;
        (send, recv)
    }

    /// The client finishes its send half with the body half sent: hyper sees the stream
    /// end short of `Content-Length`, and the upload is abandoned.
    #[tokio::test]
    async fn v0_32_a_half_close_mid_body_leaves_no_part_and_no_row() {
        let h = Harness::new().await;
        let phone = client().await;
        let (_, token) = h.pair(&phone.id());
        let conn = connect(&phone, &h.server).await;
        let (mut send, _recv) = raw_upload(&h, &conn, &token).await;
        send.finish().unwrap();
        h.assert_nothing_written().await;
    }

    #[tokio::test]
    async fn v0_32_a_stream_reset_mid_upload_leaves_no_part_and_no_row() {
        let h = Harness::new().await;
        let phone = client().await;
        let (_, token) = h.pair(&phone.id());
        let conn = connect(&phone, &h.server).await;
        let (mut send, _recv) = raw_upload(&h, &conn, &token).await;
        send.reset(VarInt::from_u32(7)).unwrap();
        h.assert_nothing_written().await;
    }

    /// The phone cancels: its connection goes, mid-body.
    #[tokio::test]
    async fn v0_32_a_client_cancel_mid_body_leaves_no_part_and_no_row() {
        let h = Harness::new().await;
        let phone = client().await;
        let (_, token) = h.pair(&phone.id());
        let conn = connect(&phone, &h.server).await;
        let (_send, _recv) = raw_upload(&h, &conn, &token).await;
        conn.close(VarInt::from_u32(0), b"cancelled");
        h.assert_nothing_written().await;
    }

    // ---- the .part writes against a revoke (D4, Stage B review round 3) --------------

    /// An upload whose second `.part` write is stuck on the Vault drive, inside the revoke
    /// gate: the first chunk has created the file, and a full batch more is being written.
    /// Then another batch is sent behind it.
    async fn upload_stalled_in_a_part_write(h: &Harness, conn: Connection, token: &str) -> tokio::task::JoinHandle<Result<Answer, String>> {
        let object = crate::test_support::make_object(&h.vault.conn, "image", "photo");
        h.backend.part_writes.stall_at.store(2, Ordering::SeqCst);
        let (tx, upload) = streamed_upload(conn, token, &format!("/attachments/att1?objectId={object}"));
        tx.send(chunk()).await.unwrap();
        h.wait_for_part().await;
        let batch = handlers::PART_WRITE_BATCH / CHUNK;
        for _ in 0..batch {
            tx.send(chunk()).await.unwrap();
        }
        tokio::time::timeout(SECS_5, h.backend.part_writes.stalled.notified()).await.expect("the second write stalls");
        for _ in 0..batch {
            tx.send(chunk()).await.unwrap();
        }
        // The test keeps the body open: `tx` lives in the task until the upload ends.
        tokio::spawn(async move {
            tx.closed().await;
        });
        upload
    }

    /// The revoke as `revoke_gated` runs it, on a blocking thread as the Settings command
    /// does. `then` is the revoke's middle step. Answers how many `.part` writes had
    /// finished at the moment it returned.
    fn revoke_on_a_thread(
        h: &Harness,
        id: &str,
        close: bool,
    ) -> tokio::task::JoinHandle<usize> {
        let (backend, id) = (h.backend.clone(), id.to_string());
        tokio::task::spawn_blocking(move || {
            crate::pairing::revoke_gated(
                backend.app_state(),
                |conn| crate::pairing::revoke_device_core(conn, &id, 2),
                |_| {
                    if close {
                        crate::pairing::after_revoke(&backend, std::slice::from_ref(&id));
                    }
                },
            )
            .unwrap();
            let w = &backend.part_writes;
            w.revoked.store(true, Ordering::SeqCst);
            w.finished.load(Ordering::SeqCst)
        })
    }

    fn row_revoked(h: &Harness, id: &str) -> bool {
        h.vault
            .conn
            .query_row("SELECT revoked_at IS NOT NULL FROM devices WHERE id = ?1", [id], |r| r.get(0))
            .unwrap()
    }

    /// D4, Stage B review round 3: the `.part` file is in the Vault, so its bytes are Vault
    /// writes. A batch stuck on the drive holds the revoke gate: the revoke's row lands at
    /// once, but the revoke returns only after that batch is written, and no write starts
    /// after it returns. The upload then ends with no `.part` and no row.
    #[tokio::test]
    async fn v0_32_a_revoke_waits_for_a_stalled_part_write_and_nothing_is_written_after() {
        let h = Harness::new().await;
        let phone = client().await;
        let (id, token) = h.pair(&phone.id());
        let conn = connect(&phone, &h.server).await;
        let upload = upload_stalled_in_a_part_write(&h, conn, &token).await;

        let mut revoke = revoke_on_a_thread(&h, &id, true);
        for _ in 0..250 {
            if row_revoked(&h, &id) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert!(row_revoked(&h, &id), "the revoke's row waited for the stalled write");
        assert!(
            tokio::time::timeout(Duration::from_millis(300), &mut revoke).await.is_err(),
            "the revoke returned while a .part write was still in flight"
        );
        let w = &h.backend.part_writes;
        assert_eq!(w.finished.load(Ordering::SeqCst), 1, "only the first write is in");

        w.release();
        let finished_at_return = tokio::time::timeout(SECS_5, revoke).await.expect("the revoke returns").unwrap();
        assert_eq!(finished_at_return, 2, "the stalled write landed before the revoke returned");
        let res = tokio::time::timeout(SECS_5, upload).await.expect("the upload ends").unwrap();
        assert!(res.is_err() || res.as_ref().is_ok_and(|a| a.status == StatusCode::UNAUTHORIZED));
        h.assert_nothing_written().await;
        assert_eq!(w.late.load(Ordering::SeqCst), 0, "a .part write ran after the revoke returned");
        assert_eq!(w.started.load(Ordering::SeqCst), 2, "no write ran after the stalled one");
    }

    /// The same stall, with only the revoke's row and gate (the connection stays up and the
    /// token isn't tripped), so the body keeps coming after the revoke returns. Every batch
    /// after it, the one already read and the ones sent later, is refused at its check:
    /// the upload is a 401 with no `.part` and no row.
    #[tokio::test]
    async fn v0_32_after_a_revoke_returns_no_further_part_bytes_are_written() {
        let h = Harness::new().await;
        let phone = client().await;
        let (id, token) = h.pair(&phone.id());
        let conn = connect(&phone, &h.server).await;
        let object = crate::test_support::make_object(&h.vault.conn, "image", "photo");
        let w = &h.backend.part_writes;
        w.stall_at.store(2, Ordering::SeqCst);
        let (tx, upload) = streamed_upload(conn, &token, &format!("/attachments/att1?objectId={object}"));
        tx.send(chunk()).await.unwrap();
        h.wait_for_part().await;
        let batch = handlers::PART_WRITE_BATCH / CHUNK;
        for _ in 0..batch {
            tx.send(chunk()).await.unwrap();
        }
        tokio::time::timeout(SECS_5, w.stalled.notified()).await.expect("the second write stalls");
        for _ in 0..batch {
            tx.send(chunk()).await.unwrap();
        }

        let mut revoke = revoke_on_a_thread(&h, &id, false);
        assert!(
            tokio::time::timeout(Duration::from_millis(300), &mut revoke).await.is_err(),
            "the revoke returned while a .part write was still in flight"
        );
        w.release();
        let finished_at_return = tokio::time::timeout(SECS_5, revoke).await.expect("the revoke returns").unwrap();
        assert_eq!(finished_at_return, 2);
        for _ in 0..batch {
            if tx.send(chunk()).await.is_err() {
                break; // the server answered and stopped reading
            }
        }
        drop(tx);
        let res = tokio::time::timeout(SECS_5, upload).await.unwrap().unwrap().unwrap();
        assert_eq!(res.status, StatusCode::UNAUTHORIZED, "{}", res.body);
        h.assert_nothing_written().await;
        assert_eq!(w.late.load(Ordering::SeqCst), 0, "a .part write ran after the revoke returned");
        assert_eq!(w.started.load(Ordering::SeqCst), 2);
    }

    // ---- the port (D7) and the short code (D5) ---------------------------------------

    /// D7: the configured port is used when it is free; when it is taken the endpoint
    /// binds another, says so, and the QR's hints carry the port really bound.
    #[tokio::test]
    async fn v0_32_a_taken_udp_port_falls_back_and_the_qr_carries_the_real_port() {
        let shared = Shared::new(|| false);
        let secret = SecretKey::generate().to_bytes();

        let free = std::net::UdpSocket::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        let bound = bind(&secret, Listen::Loopback(free), &Relay::Disabled, &shared).await.unwrap();
        assert_eq!((bound.udp_port, bound.port_fallback), (Some(free), false), "a free port is kept");

        let taken = bound.udp_port.unwrap();
        let second = bind(&secret, Listen::Loopback(taken), &Relay::Disabled, &shared).await.unwrap();
        assert!(second.port_fallback, "the configured port was in use");
        let real = second.udp_port.expect("a port was bound");
        assert_ne!(real, taken);

        let hints = crate::pairing::direct_hints(Some("192.168.1.20"), Some("100.70.1.2"), second.udp_port);
        assert_eq!(hints, vec![format!("192.168.1.20:{real}"), format!("100.70.1.2:{real}")]);
        let qr = crate::pairing::qr_payload(&second.endpoint.id().to_string(), None, &hints, "vault", "code");
        assert_eq!(qr["addrs"][0], format!("192.168.1.20:{real}"));
        bound.endpoint.close().await;
        second.endpoint.close().await;
    }

    /// Contract D5: the first 8 characters of the key's Display form, uppercased.
    #[test]
    fn v0_32_the_short_code_is_the_keys_first_eight_characters_uppercased() {
        let key = SecretKey::generate().public();
        let display = key.to_string();
        assert_eq!(short_code(&key), display[..8].to_ascii_uppercase());
        assert_eq!(short_code_of("abcdef0123456789"), "ABCDEF01");
    }
}
