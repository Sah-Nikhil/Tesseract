//! v0.32 (ADR-0055): the phone's iroh transport.
//!
//! One iroh endpoint per process, bound lazily by the first call that needs it and
//! closed after `IDLE_STOP` with nothing running (plan D10), and an HTTP/1.1 client
//! that sends one request per QUIC bidirectional stream (ALPN `tesseract/1`, hyper's
//! `http1` client; plan D1, `framing.rs`) to the paired desktop. The desktop serves its
//! normal axum router behind the same framing.
//!
//! **The desktop's key is the address.** Every call dials the pinned `EndpointId` from
//! the pairing. iroh's QUIC/TLS handshake proves the peer holds that key before a
//! stream is opened, so a different desktop fails at the handshake (`WrongKey`) and no
//! request bytes (token included) are ever written to it. A desktop that does not know
//! this phone's key closes the connection with code `0x7401` (`NotPaired`).
//!
//! **The phone's key never reaches JS.** Kotlin unwraps the Device Key from the Android
//! Keystore (plan D9) and hands the 32 bytes to `configure`; this library keeps them for
//! the life of the process so it can bind again after an idle stop.
//!
//! Bodies never cross the bridge as bytes for files: `upload_from_file` streams from
//! disk and `download_to_file` streams to disk, 64 KiB at a time, so a 200 MB
//! attachment never touches the Java or JS heap (gate A5). Small JSON bodies are
//! strings.
//!
//! Everything async runs on this library's own Tokio runtime; the UniFFI future the
//! caller awaits only waits on a `JoinHandle`, and dropping it (a cancelled Kotlin
//! coroutine) aborts the work. `cancel(request_id)` does the same from JS.

mod errors;
mod framing;
mod jni;
mod probe;
mod route;

use std::collections::HashMap;
use std::future::Future;
use std::net::{IpAddr, SocketAddr};
use std::sync::atomic::{AtomicI64, AtomicU64, Ordering};
use std::sync::{Arc, LazyLock, Mutex, OnceLock};
use std::time::{Duration, Instant};

use bytes::Bytes;
use futures_util::TryStreamExt;
use http_body_util::BodyExt;
use iroh::endpoint::{Connection, RecvStream, SendStream};
use tokio::io::AsyncWriteExt;
use zeroize::{Zeroize, Zeroizing};

pub use errors::IrohError;
pub use framing::ALPN;
pub use route::IrohRoute;

use errors::{from_connect_error, from_established};
use framing::{build_request, collect_small, empty_body, established_error, text_body, Exchange};
use route::Window;

uniffi::setup_scaffolding!();

/// Cap on a response read into memory (`request`, and the answer to an upload). An
/// Object page is a few MB; anything near this is a desktop bug, not data.
const MAX_SMALL_BODY: usize = 64 * 1024 * 1024;

/// A file transfer that moves no bytes for this long is abandoned. The same order as
/// the native HTTP client's own read/write stall limit on the old TCP path.
const TRANSFER_STALL: Duration = Duration::from_secs(60);

/// Read size when streaming a file into a request body.
const CHUNK: usize = 64 * 1024;

/// How long a `cancel` for a request that has not registered yet is remembered. The
/// gap it covers (JS abort → the native call reaching `on_runtime`) is milliseconds;
/// the limit only keeps cancels of already-finished requests from piling up. Older
/// entries are pruned whenever a request registers or a cancel is stored
/// (`prune_early_cancels`), so they cannot outlive the next call by more than this.
const EARLY_CANCEL_TTL: Duration = Duration::from_secs(300);

/// The endpoint closes after this long with no call running (plan D10). The command
/// channel's long poll counts as running, so a phone in the foreground keeps it.
const IDLE_STOP: Duration = Duration::from_secs(5 * 60);

/// How often the idle check looks. The endpoint stops between `IDLE_STOP` and
/// `IDLE_STOP + IDLE_CHECK` after the last call ended.
const IDLE_CHECK: Duration = Duration::from_secs(30);

// ── Types that cross the bridge ─────────────────────────────────────────────────

#[derive(Debug, Clone, uniffi::Record)]
pub struct IrohHeader {
    pub name: String,
    pub value: String,
}

/// The desktop to dial: its `EndpointId` (the pairing's `desktopEndpointId`), its home
/// relay URL if the pairing has one, and direct address hints (`ip:port`; a relay URL
/// in this list is accepted too).
#[derive(Debug, Clone, uniffi::Record)]
pub struct IrohPeer {
    pub id: String,
    pub addrs: Vec<String>,
    pub relay_url: Option<String>,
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

/// This phone's identity as the desktop sees it.
#[derive(Debug, Clone, uniffi::Record)]
pub struct IrohIdentity {
    /// The Device Key's `EndpointId`, in iroh's `Display` form.
    pub endpoint_id: String,
    /// `short_code(endpoint_id)`, shown on the pairing screen (plan D5).
    pub short_code: String,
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

// ── Runtime and cancellation ────────────────────────────────────────────────────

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
/// (`next_request_id`) instead of counting itself: the JS runtime can reload (a dev
/// reload) while this library, its endpoint and its running calls stay.
static NEXT_REQUEST_ID: AtomicI64 = AtomicI64::new(1);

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

// ── The Device Key ──────────────────────────────────────────────────────────────

/// What `configure` stored: the Device Key's secret and the DNS servers to bind with.
struct Config {
    key: Zeroizing<[u8; 32]>,
    dns_nameservers: Vec<String>,
}

static CONFIG: Mutex<Option<Config>> = Mutex::new(None);

fn lock_config() -> std::sync::MutexGuard<'static, Option<Config>> {
    CONFIG.lock().unwrap_or_else(|e| e.into_inner())
}

/// The short code both screens show for a key (plan D5, contract "Short code"): the
/// first 8 characters of the `EndpointId`'s `Display` string, ASCII-uppercased. The
/// desktop computes the same for its own key and for each phone's.
pub fn short_code(id: &iroh::PublicKey) -> String {
    id.to_string().chars().take(8).collect::<String>().to_ascii_uppercase()
}

fn identity_of(key: &[u8; 32]) -> IrohIdentity {
    let id = iroh::SecretKey::from_bytes(key).public();
    IrohIdentity { endpoint_id: id.to_string(), short_code: short_code(&id) }
}

/// Hand this library the Device Key (32 secret bytes, unwrapped from the Keystore by
/// Kotlin) and the DNS servers to use; returns the key's public identity. Nothing is
/// bound here: the first call that needs the network binds the endpoint.
///
/// Called again with the same key it only replaces the DNS servers (used from the next
/// bind on). A different key while one is configured is refused: the endpoint, and the
/// desktop's record of this phone, are tied to the first one.
#[uniffi::export]
pub fn configure(secret_key: Vec<u8>, dns_nameservers: Vec<String>) -> Result<IrohIdentity, IrohError> {
    let mut secret_key = secret_key;
    let key: Result<[u8; 32], _> = secret_key.as_slice().try_into();
    secret_key.zeroize();
    let key = Zeroizing::new(
        key.map_err(|_| IrohError::InvalidInput("the device key must be 32 bytes".into()))?,
    );
    let mut config = lock_config();
    if let Some(current) = config.as_mut() {
        if *current.key != *key {
            return Err(IrohError::InvalidInput(
                "a different device key is already configured in this process".into(),
            ));
        }
        current.dns_nameservers = dns_nameservers;
        return Ok(identity_of(&current.key));
    }
    let identity = identity_of(&key);
    *config = Some(Config { key, dns_nameservers });
    Ok(identity)
}

fn configured_identity() -> Option<String> {
    lock_config().as_ref().map(|c| identity_of(&c.key).endpoint_id)
}

/// DNS servers from `configure` (UDP, port 53). Anything that is not a plain IP is
/// skipped, and so is a link-local IPv6 address (it needs an interface scope, which a
/// plain IP parse drops). None left means the system resolver.
fn nameservers(list: &[String]) -> Vec<IpAddr> {
    list.iter()
        .filter_map(|s| {
            let ip: IpAddr = s.trim().parse().ok()?;
            if let IpAddr::V6(v6) = ip {
                if (v6.segments()[0] & 0xffc0) == 0xfe80 {
                    return None;
                }
            }
            Some(ip)
        })
        .collect()
}

// ── The process's endpoint ──────────────────────────────────────────────────────

/// A bound endpoint and the QUIC connections it holds to desktops (one per key; the
/// phone talks to one). Requests share the connection, one stream each.
struct Live {
    ep: iroh::Endpoint,
    conns: tokio::sync::Mutex<HashMap<iroh::PublicKey, Connection>>,
    serial: u64,
}

static NEXT_LIVE: AtomicU64 = AtomicU64::new(1);

impl Live {
    fn new(ep: iroh::Endpoint) -> Self {
        Live {
            ep,
            conns: tokio::sync::Mutex::new(HashMap::new()),
            serial: NEXT_LIVE.fetch_add(1, Ordering::Relaxed),
        }
    }
}

/// The endpoint shared by everything in the process (the UI, the pipeline service and
/// the headless share task), and how many calls are using it.
#[derive(Default)]
struct Slot {
    live: Option<Arc<Live>>,
    active: usize,
    /// When `active` last dropped to 0; `None` while something runs.
    idle_since: Option<Instant>,
}

static SLOT: LazyLock<Mutex<Slot>> = LazyLock::new(Default::default);

/// Only one bind at a time: two first calls at once share the endpoint the first binds.
static BIND: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

fn lock_slot(slot: &'static Mutex<Slot>) -> std::sync::MutexGuard<'static, Slot> {
    slot.lock().unwrap_or_else(|e| e.into_inner())
}

/// One call's hold on the endpoint. While any lease exists the idle stop waits.
struct Lease {
    live: Arc<Live>,
    slot: &'static Mutex<Slot>,
}

impl Drop for Lease {
    fn drop(&mut self) {
        let mut slot = lock_slot(self.slot);
        slot.active = slot.active.saturating_sub(1);
        if slot.active == 0 {
            slot.idle_since = Some(Instant::now());
        }
    }
}

/// A lease on the running endpoint, if there is one that is not closed.
fn try_lease(slot_ref: &'static Mutex<Slot>) -> Option<Lease> {
    let mut slot = lock_slot(slot_ref);
    let live = slot.live.clone()?;
    if live.ep.is_closed() {
        slot.live = None;
        return None;
    }
    slot.active += 1;
    slot.idle_since = None;
    Some(Lease { live, slot: slot_ref })
}

/// Put a freshly bound endpoint in the slot and lease it.
fn install(slot_ref: &'static Mutex<Slot>, live: Arc<Live>) -> Lease {
    let mut slot = lock_slot(slot_ref);
    slot.live = Some(live.clone());
    slot.active += 1;
    slot.idle_since = None;
    Lease { live, slot: slot_ref }
}

/// Whether an endpoint with `active` calls, idle since `idle_since`, has been idle for
/// at least `limit` at `now`.
fn idle_expired(active: usize, idle_since: Option<Instant>, now: Instant, limit: Duration) -> bool {
    active == 0 && idle_since.is_some_and(|since| now.saturating_duration_since(since) >= limit)
}

/// Take endpoint `serial` out of the slot if it has been idle long enough. Under the
/// slot lock, so a call cannot lease it between the check and the take.
fn take_if_idle(slot_ref: &'static Mutex<Slot>, serial: u64, now: Instant, limit: Duration) -> Option<Arc<Live>> {
    let mut slot = lock_slot(slot_ref);
    if slot.live.as_ref().is_some_and(|l| l.serial == serial)
        && idle_expired(slot.active, slot.idle_since, now, limit)
    {
        slot.live.take()
    } else {
        None
    }
}

/// Close endpoint `serial` once it has been idle for `IDLE_STOP`. Ends when it does, or
/// when the slot holds another endpoint (an explicit `stop`, then a new bind).
async fn idle_watch(serial: u64) {
    let mut tick = tokio::time::interval(IDLE_CHECK);
    tick.tick().await;
    loop {
        tick.tick().await;
        if !lock_slot(&SLOT).live.as_ref().is_some_and(|l| l.serial == serial) {
            return;
        }
        if let Some(live) = take_if_idle(&SLOT, serial, Instant::now(), IDLE_STOP) {
            live.ep.close().await;
            return;
        }
    }
}

/// The running endpoint, leased, binding it first if needed. Returns how long the bind
/// took when this call did it. Runs on the library's runtime.
async fn lease() -> Result<(Lease, Option<i64>), IrohError> {
    if let Some(lease) = try_lease(&SLOT) {
        return Ok((lease, None));
    }
    let _bind = BIND.lock().await;
    if let Some(lease) = try_lease(&SLOT) {
        return Ok((lease, None));
    }
    let (key, dns) = {
        let config = lock_config();
        let config = config.as_ref().ok_or(IrohError::NotStarted)?;
        (config.key.clone(), config.dns_nameservers.clone())
    };
    let started = Instant::now();
    let ep = bind_endpoint(&key, &dns).await?;
    let live = Arc::new(Live::new(ep));
    let serial = live.serial;
    let lease = install(&SLOT, live);
    tokio::spawn(idle_watch(serial));
    Ok((lease, Some(millis_since(started))))
}

/// The running endpoint without leasing it (status, network changes, logs).
fn current_live() -> Option<Arc<Live>> {
    lock_slot(&SLOT).live.clone().filter(|l| !l.ep.is_closed())
}

/// Bind the endpoint: n0's relays, address lookup over n0's DNS, the system resolver
/// unless DNS servers were configured, and no incoming ALPNs (the phone only dials).
/// Unlike gate A, the phone publishes nothing to n0's DNS: nobody ever dials the phone,
/// so posting its address would only tell n0 its IP (decided 2026-10-18).
async fn bind_endpoint(key: &[u8; 32], dns: &[String]) -> Result<iroh::Endpoint, IrohError> {
    let transport = iroh::endpoint::QuicTransportConfig::builder()
        .max_concurrent_bidi_streams(128u32.into())
        // Android kernels can advertise UDP segmentation offload and then reject the
        // batched sends; Stage A ran with it off there.
        .enable_segmentation_offload(!cfg!(target_os = "android"))
        .build();
    let mut builder = iroh::Endpoint::builder(iroh::endpoint::presets::Minimal)
        .relay_mode(iroh::RelayMode::Default)
        .address_lookup(iroh::address_lookup::DnsAddressLookup::n0_dns())
        .secret_key(iroh::SecretKey::from_bytes(key))
        .transport_config(transport);
    let servers = nameservers(dns);
    if !servers.is_empty() {
        let mut resolver = iroh::dns::DnsResolver::builder();
        for server in servers {
            resolver = resolver.add_nameserver_config(iroh::dns::NameserverConfig::udp(server));
        }
        builder = builder.dns_resolver(resolver.build());
    }
    builder
        .bind()
        .await
        .map_err(|e| IrohError::Connection(format!("bind: {e}")))
}

// ── The desktop and the connection to it ────────────────────────────────────────

/// The desktop as iroh dials it, plus its id as text for logs and the Host header.
struct Target {
    id: String,
    addr: iroh::EndpointAddr,
    /// Every address hint the pairing gave, for the logs.
    hints: Vec<String>,
}

fn target(peer: &IrohPeer) -> Result<Target, IrohError> {
    let id: iroh::PublicKey = peer
        .id
        .trim()
        .parse()
        .map_err(|e| IrohError::InvalidInput(format!("desktop id {:?}: {e}", peer.id)))?;
    let mut hints = peer.addrs.clone();
    if let Some(url) = peer.relay_url.as_deref().filter(|u| !u.trim().is_empty()) {
        hints.push(url.to_string());
    }
    Ok(Target { id: id.to_string(), addr: endpoint_addr(id, &hints), hints })
}

/// `id` plus every address hint that parses: relay URLs (`scheme://…`) and `ip:port`
/// direct addresses. A hint that doesn't parse is skipped rather than failing the dial:
/// the key is what matters, and address lookup can still find the desktop.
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

/// The open connection to the desktop, dialling one if there is none. `true` when it
/// was already open. One dial at a time: calls that arrive during a dial wait for it
/// and share the result.
async fn connection(live: &Live, target: &Target) -> Result<(Connection, bool), IrohError> {
    let mut conns = live.conns.lock().await;
    if let Some(conn) = conns.get(&target.addr.id) {
        if conn.close_reason().is_none() {
            return Ok((conn.clone(), true));
        }
    }
    conns.remove(&target.addr.id);
    let conn = live
        .ep
        .connect(target.addr.clone(), ALPN)
        .await
        .map_err(|e| from_connect_error(&e))?;
    conns.insert(target.addr.id, conn.clone());
    Ok((conn, false))
}

/// Drop `conn` from the cache if it is still the one there.
async fn forget(live: &Live, id: iroh::PublicKey, conn: &Connection) {
    let mut conns = live.conns.lock().await;
    if conns.get(&id).is_some_and(|c| c.stable_id() == conn.stable_id()) {
        conns.remove(&id);
    }
}

/// A fresh stream to the desktop. A kept connection that can't open one (the desktop
/// restarted, the network moved) is dialled again once; nothing has been sent yet, so
/// the retry can't repeat a request.
async fn open_stream(live: &Live, target: &Target) -> Result<(Connection, SendStream, RecvStream), IrohError> {
    let (conn, reused) = connection(live, target).await?;
    match conn.open_bi().await {
        Ok((send, recv)) => Ok((conn, send, recv)),
        Err(e) if reused => {
            forget(live, target.addr.id, &conn).await;
            let (conn, _) = connection(live, target).await?;
            let (send, recv) = conn
                .open_bi()
                .await
                .map_err(|e| from_established(Some(&e), "opening a stream".into()))?;
            let _ = e;
            Ok((conn, send, recv))
        }
        Err(e) => Err(from_established(Some(&e), "opening a stream".into())),
    }
}

async fn exchange(live: &Live, target: &Target, req: http::Request<framing::RequestBody>) -> Result<Exchange, IrohError> {
    let (conn, send, recv) = open_stream(live, target).await?;
    framing::send(conn, send, recv, req).await
}

// ── The three kinds of call ─────────────────────────────────────────────────────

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

fn header_pairs(headers: Vec<IrohHeader>) -> Vec<(String, String)> {
    headers.into_iter().map(|h| (h.name, h.value)).collect()
}

async fn run_request(
    live: &Live,
    target: &Target,
    req: http::Request<framing::RequestBody>,
) -> Result<IrohResponse, IrohError> {
    let started = Instant::now();
    let window = Window::open(&live.ep, target.addr.id).await;
    let Exchange { parts, body, conn, driver: _driver } = exchange(live, target, req).await?;
    let bytes = collect_small(&conn, body, MAX_SMALL_BODY).await?;
    let len = bytes.len() as i64;
    let elapsed = millis_since(started);
    let route = window.close(&live.ep, target.addr.id, &target.id, &target.hints, Some(&conn)).await;
    Ok(finish(parts, bytes, len, elapsed, route))
}

async fn run_upload(
    live: &Live,
    target: &Target,
    method: &str,
    path: &str,
    headers: Vec<(String, String)>,
    file_path: &str,
) -> Result<IrohResponse, IrohError> {
    let started = Instant::now();
    let window = Window::open(&live.ep, target.addr.id).await;
    let file = tokio::fs::File::open(file_path).await.map_err(file_error(file_path))?;
    let len = file.metadata().await.map_err(file_error(file_path))?.len();

    let progress = Arc::new(AtomicI64::new(0));
    let on_chunk = progress.clone();
    let stream = tokio_util::io::ReaderStream::with_capacity(file, CHUNK)
        .inspect_ok(move |_| on_chunk.store(millis_since(started), Ordering::Relaxed))
        .map_ok(http_body::Frame::data);
    let body = http_body_util::StreamBody::new(stream).boxed_unsync();

    let mut headers = headers;
    if !headers.iter().any(|(name, _)| name.eq_ignore_ascii_case("content-length")) {
        headers.push(("content-length".into(), len.to_string()));
    }
    let req = build_request(&target.id, method, path, &headers, body)?;

    let sent = async {
        let Exchange { parts, body, conn, driver: _driver } = exchange(live, target, req).await?;
        let answer = collect_small(&conn, body, MAX_SMALL_BODY).await?;
        Ok((parts, answer, conn))
    };
    let (parts, answer, conn) = stall_guard(sent, progress, started).await?;
    let elapsed = millis_since(started);
    let route = window.close(&live.ep, target.addr.id, &target.id, &target.hints, Some(&conn)).await;
    Ok(finish(parts, answer, len as i64, elapsed, route))
}

async fn run_download(
    live: &Live,
    target: &Target,
    req: http::Request<framing::RequestBody>,
    dest_path: &str,
) -> Result<IrohResponse, IrohError> {
    let started = Instant::now();
    let window = Window::open(&live.ep, target.addr.id).await;
    let progress = Arc::new(AtomicI64::new(0));
    let on_chunk = progress.clone();
    let received = async {
        let Exchange { parts, mut body, conn, driver: _driver } = exchange(live, target, req).await?;
        if !parts.status.is_success() {
            let answer = collect_small(&conn, body, MAX_SMALL_BODY).await?;
            return Ok((parts, answer, 0i64, conn));
        }
        let mut file = tokio::fs::File::create(dest_path).await.map_err(file_error(dest_path))?;
        let mut written = 0i64;
        while let Some(frame) = body.frame().await {
            let frame = frame.map_err(|e| established_error(&conn, "reading the file", &e))?;
            if let Ok(data) = frame.into_data() {
                file.write_all(&data).await.map_err(file_error(dest_path))?;
                written += data.len() as i64;
                on_chunk.store(millis_since(started), Ordering::Relaxed);
            }
        }
        file.flush().await.map_err(file_error(dest_path))?;
        Ok((parts, Bytes::new(), written, conn))
    };
    let (parts, answer, written, conn) = stall_guard(received, progress, started).await?;
    let elapsed = millis_since(started);
    let route = window.close(&live.ep, target.addr.id, &target.id, &target.hints, Some(&conn)).await;
    Ok(finish(parts, answer, written, elapsed, route))
}

// ── Exported surface ────────────────────────────────────────────────────────────

/// Bind the endpoint now, so the first request doesn't wait for it (optional: every
/// call binds on demand). Idempotent: a running endpoint is reported, not rebound.
#[uniffi::export]
pub async fn start() -> Result<IrohStarted, IrohError> {
    on_runtime(None, async {
        let (lease, bind_ms) = lease().await?;
        Ok(IrohStarted {
            node_id: lease.live.ep.id().to_string(),
            bind_ms: bind_ms.unwrap_or(0),
            already_running: bind_ms.is_none(),
        })
    })
    .await
}

/// Close the endpoint now. The next call binds a new one with the same key.
#[uniffi::export]
pub async fn stop() -> Result<(), IrohError> {
    on_runtime(None, async {
        let live = lock_slot(&SLOT).live.take();
        if let Some(live) = live {
            live.ep.close().await;
        }
        Ok(())
    })
    .await
}

/// A request id no other call in this process has used. JS asks for one before each
/// call, so it can `cancel` that call at any point, even before the call reaches Rust.
#[uniffi::export]
pub fn next_request_id() -> i64 {
    NEXT_REQUEST_ID.fetch_add(1, Ordering::Relaxed)
}

#[uniffi::export]
pub fn status() -> IrohStatus {
    let node_id = configured_identity();
    match current_live() {
        None => IrohStatus { running: false, node_id, home_relay: None, direct_addrs: vec![] },
        Some(live) => IrohStatus {
            running: true,
            node_id: Some(live.ep.id().to_string()),
            home_relay: route::home_relay(&live.ep),
            direct_addrs: route::own_direct_addrs(&live.ep),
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
    let target = target(&peer)?;
    let body = body.map(text_body).unwrap_or_else(empty_body);
    let req = build_request(&target.id, &method, &path, &header_pairs(headers), body)?;
    on_runtime(
        Some(request_id),
        with_limit(timeout_ms, async move {
            let (lease, _) = lease().await?;
            run_request(&lease.live, &target, req).await
        }),
    )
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
    let target = target(&peer)?;
    on_runtime(
        Some(request_id),
        with_limit(timeout_ms, async move {
            let (lease, _) = lease().await?;
            run_upload(&lease.live, &target, &method, &path, header_pairs(headers), &file_path).await
        }),
    )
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
    let target = target(&peer)?;
    let req = build_request(&target.id, "GET", &path, &header_pairs(headers), empty_body())?;
    on_runtime(
        Some(request_id),
        with_limit(timeout_ms, async move {
            let (lease, _) = lease().await?;
            run_download(&lease.live, &target, req, &dest_path).await
        }),
    )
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
/// code, so Kotlin's `ConnectivityManager` callbacks call this (iroh 1.3 docs on
/// `Endpoint::network_change`). A no-op while no endpoint is running: the next bind
/// starts from the current network anyway.
#[uniffi::export]
pub async fn network_change() -> Result<(), IrohError> {
    on_runtime(None, async {
        if let Some(live) = current_live() {
            live.ep.network_change().await;
        }
        Ok(())
    })
    .await
}

/// How the endpoint currently reaches `peer_id`, for logs. `unknown -` while no
/// endpoint is running.
#[uniffi::export]
pub async fn peer_route(peer_id: String) -> Result<IrohRoute, IrohError> {
    let id: iroh::PublicKey = peer_id
        .trim()
        .parse()
        .map_err(|e| IrohError::InvalidInput(format!("desktop id {peer_id:?}: {e}")))?;
    on_runtime(None, async move {
        let Some(live) = current_live() else {
            return Ok(route::not_measured("unknown", None, None));
        };
        let conn = live.conns.lock().await.get(&id).cloned();
        Ok(route::route_to(&live.ep, id, conn.as_ref()).await)
    })
    .await
}

/// Gate A3's negative half, kept as a diagnostic: dial a direct socket the real
/// desktop has open right now, expecting a *different* key (a freshly generated one),
/// and report what that proves. `A3 pass` only when our TLS verifier refused the key
/// that socket presented; `A3 FAIL` if a connection completed; `A3 inconclusive: <why>`
/// for everything else, including no direct route to dial.
#[uniffi::export]
pub async fn probe_wrong_key(peer: IrohPeer, timeout_ms: i64) -> Result<String, IrohError> {
    let real = target(&peer)?;
    let timeout = Duration::from_millis(timeout_ms.max(1) as u64);
    on_runtime(None, async move {
        let (lease, _) = lease().await?;
        Ok(probe::probe(&lease.live.ep, real.addr.id, timeout).await)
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

    // ── Keys ────────────────────────────────────────────────────────────────────

    /// Contract "Short code": the first 8 characters of the EndpointId's Display
    /// string, uppercased. Pinned against a fixed key so a change of either half (the
    /// length, the case, or iroh's Display form) fails here.
    #[test]
    fn v0_32_short_code_is_the_first_8_display_characters_uppercased() {
        let id = iroh::SecretKey::from_bytes(&[7u8; 32]).public();
        let display = id.to_string();
        let code = short_code(&id);
        assert_eq!(code.len(), 8);
        assert_eq!(code, display[..8].to_ascii_uppercase());
        assert!(code.chars().all(|c| !c.is_ascii_lowercase()), "{code}");
        // iroh 1.3's Display is lowercase hex; the desktop side shows the same 8.
        assert!(display.chars().all(|c| c.is_ascii_hexdigit()), "{display}");
        assert_eq!(identity_of(&[7u8; 32]).short_code, code);
        assert_eq!(identity_of(&[7u8; 32]).endpoint_id, display);
    }

    #[test]
    fn v0_32_a_peer_id_parses_in_display_and_base32_form() {
        let id = iroh::SecretKey::from_bytes(&[9u8; 32]).public();
        let peer = |text: String| IrohPeer { id: text, addrs: vec![], relay_url: None };
        assert_eq!(target(&peer(id.to_string())).unwrap().addr.id, id);
        // Stage A's pairings carried the lowercase base32 form; it still dials.
        let b32 = iroh_base32(id.as_bytes());
        assert_eq!(target(&peer(b32)).unwrap().addr.id, id);
        assert!(matches!(target(&peer("not a key".into())), Err(IrohError::InvalidInput(_))));
    }

    fn iroh_base32(bytes: &[u8]) -> String {
        const ALPHABET: &[u8; 32] = b"abcdefghijklmnopqrstuvwxyz234567";
        let mut out = String::new();
        let (mut buffer, mut bits) = (0u32, 0u32);
        for &b in bytes {
            buffer = (buffer << 8) | u32::from(b);
            bits += 8;
            while bits >= 5 {
                bits -= 5;
                out.push(ALPHABET[((buffer >> bits) & 31) as usize] as char);
            }
        }
        if bits > 0 {
            out.push(ALPHABET[((buffer << (5 - bits)) & 31) as usize] as char);
        }
        out
    }

    #[test]
    fn v0_32_the_relay_url_and_addrs_reach_the_dialled_address() {
        let id = iroh::SecretKey::from_bytes(&[3u8; 32]).public();
        let peer = IrohPeer {
            id: id.to_string(),
            addrs: vec!["192.168.1.4:7414".into(), "100.64.0.2:7414".into(), "nonsense".into(), "10.0.0.1:0".into()],
            relay_url: Some("https://relay.example.org./".into()),
        };
        let t = target(&peer).unwrap();
        let ips: Vec<String> = t.addr.ip_addrs().map(|a| a.to_string()).collect();
        assert_eq!(ips.len(), 2, "{ips:?}");
        assert!(ips.contains(&"192.168.1.4:7414".to_string()));
        assert!(ips.contains(&"100.64.0.2:7414".to_string()));
        let relays: Vec<String> = t.addr.relay_urls().map(|u| u.to_string()).collect();
        assert_eq!(relays, vec!["https://relay.example.org./".to_string()]);
        // No relay URL, or an empty one, adds none.
        let bare = IrohPeer { relay_url: Some("  ".into()), ..peer };
        assert_eq!(target(&bare).unwrap().addr.relay_urls().count(), 0);
    }

    #[test]
    fn v0_32_nameservers_take_plain_ips_only() {
        let list = vec![
            "1.1.1.1".to_string(),
            " 2001:4860:4860::8888 ".to_string(),
            "fe80::1".to_string(),
            "fe80::1%3".to_string(),
            "dns.google".to_string(),
        ];
        let got: Vec<String> = nameservers(&list).iter().map(|s| s.to_string()).collect();
        assert_eq!(got, vec!["1.1.1.1".to_string(), "2001:4860:4860::8888".to_string()]);
        assert!(nameservers(&[]).is_empty());
    }

    // ── The idle stop ──────────────────────────────────────────────────────────

    #[test]
    fn v0_32_the_endpoint_is_idle_only_with_nothing_running_for_the_whole_limit() {
        let limit = Duration::from_secs(300);
        let t0 = Instant::now();
        assert!(!idle_expired(0, None, t0 + limit * 2, limit), "never idle: still the first call");
        assert!(!idle_expired(0, Some(t0), t0 + limit - Duration::from_secs(1), limit));
        assert!(idle_expired(0, Some(t0), t0 + limit, limit));
        assert!(!idle_expired(1, Some(t0), t0 + limit * 2, limit), "a call is running");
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

    /// A lease holds the idle stop off; once the last lease is gone the endpoint is
    /// taken out after the limit, and only that endpoint.
    #[test]
    fn v0_32_a_leased_endpoint_is_never_stopped_for_idleness() {
        block(async {
            let slot: &'static Mutex<Slot> = Box::leak(Box::default());
            let live = Arc::new(Live::new(local_endpoint(vec![]).await));
            let serial = live.serial;
            let first = install(slot, live.clone());
            let second = try_lease(slot).expect("the installed endpoint leases");
            let later = Instant::now() + IDLE_STOP * 2;
            assert!(take_if_idle(slot, serial, later, IDLE_STOP).is_none());
            drop(first);
            assert!(take_if_idle(slot, serial, later, IDLE_STOP).is_none(), "one call still runs");
            drop(second);
            assert!(take_if_idle(slot, serial + 1, later, IDLE_STOP).is_none(), "another endpoint's watcher");
            assert!(take_if_idle(slot, serial, Instant::now(), IDLE_STOP).is_none(), "idle, but not for long");
            let taken = take_if_idle(slot, serial, later, IDLE_STOP).expect("idle past the limit");
            assert!(lock_slot(slot).live.is_none());
            assert!(try_lease(slot).is_none(), "the next call binds a new endpoint");
            taken.ep.close().await;
        });
    }

    #[test]
    fn v0_32_a_closed_endpoint_is_not_leased() {
        block(async {
            let slot: &'static Mutex<Slot> = Box::leak(Box::default());
            let live = Arc::new(Live::new(local_endpoint(vec![]).await));
            drop(install(slot, live.clone()));
            live.ep.close().await;
            assert!(try_lease(slot).is_none());
            assert!(lock_slot(slot).live.is_none());
        });
    }

    // ── Loopback: a stand-in desktop on 127.0.0.1 ──────────────────────────────

    /// What the stand-in desktop does with each stream.
    #[derive(Clone, Copy)]
    enum Serve {
        /// Read the whole request stream to its end (so the phone must finish it), then
        /// answer `200` with `request bytes=<n> fin=yes` and the request's first line.
        EchoAfterFin,
        /// Answer `GET` with `n` bytes of a known pattern, `Content-Length` set.
        Download(usize),
    }

    fn pattern(n: usize) -> Vec<u8> {
        (0..n).map(|i| (i % 251) as u8).collect()
    }

    async fn serve_stream(mode: Serve, mut send: SendStream, mut recv: RecvStream) {
        let response = match mode {
            Serve::EchoAfterFin => {
                let request = recv.read_to_end(8 * 1024 * 1024).await.expect("the phone finished its half");
                let head_end = request.windows(4).position(|w| w == b"\r\n\r\n").expect("a request head") + 4;
                let first_line = String::from_utf8_lossy(&request[..request.iter().position(|b| *b == b'\r').unwrap()]).into_owned();
                let text = format!("request bytes={} fin=yes {first_line}", request.len() - head_end);
                format!("HTTP/1.1 200 OK\r\ncontent-length: {}\r\n\r\n{text}", text.len()).into_bytes()
            }
            Serve::Download(n) => {
                let mut res = format!("HTTP/1.1 200 OK\r\ncontent-length: {n}\r\n\r\n").into_bytes();
                res.extend(pattern(n));
                res
            }
        };
        send.write_all(&response).await.unwrap();
        send.finish().unwrap();
        let _ = send.stopped().await;
    }

    /// The desktop: accepts connections on `ALPN` (through `hooks` when given) and
    /// serves every stream with `mode`.
    async fn desktop(
        mode: Serve,
        refuse_all: bool,
    ) -> (iroh::Endpoint, SocketAddr, tokio::task::JoinHandle<()>) {
        let mut builder = iroh::Endpoint::builder(iroh::endpoint::presets::Minimal)
            .relay_mode(iroh::RelayMode::Disabled)
            .alpns(vec![ALPN.to_vec()])
            .bind_addr("127.0.0.1:0")
            .unwrap();
        if refuse_all {
            builder = builder.hooks(RefuseAll);
        }
        let ep = builder.bind().await.unwrap();
        let accept = ep.clone();
        let server = tokio::spawn(async move {
            while let Some(incoming) = accept.accept().await {
                tokio::spawn(async move {
                    let Ok(connecting) = incoming.accept() else { return };
                    let Ok(conn) = connecting.await else { return };
                    while let Ok((send, recv)) = conn.accept_bi().await {
                        tokio::spawn(serve_stream(mode, send, recv));
                    }
                });
            }
        });
        let socket = *ep.addr().ip_addrs().next().expect("a direct address");
        (ep, socket, server)
    }

    /// The desktop's D3 hook in miniature: every key is unknown.
    #[derive(Debug)]
    struct RefuseAll;

    impl iroh::endpoint::EndpointHooks for RefuseAll {
        async fn after_handshake<'a>(
            &'a self,
            _conn: &'a Connection,
        ) -> iroh::endpoint::AfterHandshakeOutcome {
            iroh::endpoint::AfterHandshakeOutcome::Reject {
                // The contract literal, not `NOT_PAIRED_CODE`: the two must agree.
                error_code: iroh::endpoint::VarInt::from_u32(0x7401),
                reason: b"not paired".to_vec(),
            }
        }
    }

    fn peer_at(id: iroh::PublicKey, socket: SocketAddr) -> Target {
        target(&IrohPeer { id: id.to_string(), addrs: vec![socket.to_string()], relay_url: None }).unwrap()
    }

    fn get(target: &Target, path: &str) -> http::Request<framing::RequestBody> {
        build_request(&target.id, "GET", path, &[], empty_body()).unwrap()
    }

    /// A request goes out on its own stream, the phone finishes the stream after the
    /// body (the desktop reads to the end before answering), and the answer comes back
    /// whole. Two requests share one QUIC connection.
    #[test]
    fn v0_32_a_request_finishes_its_stream_and_reuses_the_connection() {
        block(async {
            let (desktop, socket, server) = desktop(Serve::EchoAfterFin, false).await;
            let phone = Live::new(local_endpoint(vec![]).await);
            let t = peer_at(desktop.id(), socket);

            let res = tokio::time::timeout(Duration::from_secs(10), run_request(&phone, &t, get(&t, "/health")))
                .await
                .expect("an unfinished stream would leave the desktop waiting")
                .unwrap();
            assert_eq!(res.status, 200);
            assert_eq!(res.body, "request bytes=0 fin=yes GET /health HTTP/1.1");

            let body = text_body("{\"since\":0}".into());
            let req = build_request(&t.id, "POST", "/sync/pull", &[("content-type".into(), "application/json".into())], body).unwrap();
            let res = tokio::time::timeout(Duration::from_secs(10), run_request(&phone, &t, req)).await.unwrap().unwrap();
            assert_eq!(res.body, "request bytes=11 fin=yes POST /sync/pull HTTP/1.1");
            assert_eq!(phone.conns.lock().await.len(), 1, "both requests used one connection");

            server.abort();
            phone.ep.close().await;
            desktop.close().await;
        });
    }

    /// A file upload streams from disk with its length, and is finished after the last
    /// byte; a file download streams to disk byte for byte.
    #[test]
    fn v0_32_files_stream_both_ways_over_loopback() {
        block(async {
            let dir = std::env::temp_dir().join(format!("tesseract-iroh-test-{}", next_request_id()));
            std::fs::create_dir_all(&dir).unwrap();
            let source = dir.join("up.bin");
            std::fs::write(&source, pattern(300_000)).unwrap();

            let (desktop_up, socket, server_up) = desktop(Serve::EchoAfterFin, false).await;
            let phone = Live::new(local_endpoint(vec![]).await);
            let t = peer_at(desktop_up.id(), socket);
            let res = tokio::time::timeout(
                Duration::from_secs(20),
                run_upload(&phone, &t, "PUT", "/attachments/x", vec![], source.to_str().unwrap()),
            )
            .await
            .unwrap()
            .unwrap();
            assert_eq!(res.status, 200);
            assert_eq!(res.bytes, 300_000);
            assert_eq!(res.body, "request bytes=300000 fin=yes PUT /attachments/x HTTP/1.1");

            let (desktop_down, socket, server_down) = desktop(Serve::Download(1_000_000), false).await;
            let t = peer_at(desktop_down.id(), socket);
            let dest = dir.join("down.bin");
            let res = tokio::time::timeout(
                Duration::from_secs(20),
                run_download(&phone, &t, get(&t, "/attachments/y"), dest.to_str().unwrap()),
            )
            .await
            .unwrap()
            .unwrap();
            assert_eq!(res.status, 200);
            assert_eq!(res.bytes, 1_000_000);
            assert_eq!(res.body, "");
            assert!(std::fs::read(&dest).unwrap() == pattern(1_000_000), "the file matches byte for byte");

            server_up.abort();
            server_down.abort();
            phone.ep.close().await;
            desktop_up.close().await;
            desktop_down.close().await;
            let _ = std::fs::remove_dir_all(&dir);
        });
    }

    /// The desktop's hook refuses our key with 0x7401: the call fails `NotPaired`, not
    /// as a network error (contract "Handshake refusal code").
    #[test]
    fn v0_32_a_desktop_that_refuses_the_key_is_not_paired() {
        block(async {
            let (desktop, socket, server) = desktop(Serve::EchoAfterFin, true).await;
            let phone = Live::new(local_endpoint(vec![]).await);
            let t = peer_at(desktop.id(), socket);
            let result = tokio::time::timeout(Duration::from_secs(10), run_request(&phone, &t, get(&t, "/health")))
                .await
                .expect("the refusal arrives at once");
            assert!(matches!(result, Err(IrohError::NotPaired(_))), "{result:?}");

            server.abort();
            phone.ep.close().await;
            desktop.close().await;
        });
    }

    /// The pinned key is someone else's at that address: TLS refuses it and the call
    /// fails `WrongKey` before any stream exists (contract "Wrong desktop key").
    #[test]
    fn v0_32_another_key_at_the_desktop_address_is_wrong_key() {
        block(async {
            let (desktop, socket, server) = desktop(Serve::EchoAfterFin, false).await;
            let phone = Live::new(local_endpoint(vec![]).await);
            let pinned = iroh::SecretKey::generate().public();
            let t = peer_at(pinned, socket);
            let result = tokio::time::timeout(Duration::from_secs(10), run_request(&phone, &t, get(&t, "/health")))
                .await
                .expect("the refusal arrives at once");
            assert!(matches!(result, Err(IrohError::WrongKey(_))), "{result:?}");

            server.abort();
            phone.ep.close().await;
            desktop.close().await;
        });
    }

    /// A desktop that only speaks another protocol stops the handshake, but not over a
    /// key: that stays "unreachable".
    #[test]
    fn v0_32_a_refused_alpn_is_a_handshake_failure() {
        block(async {
            let other = local_endpoint(vec![b"not-tesseract".to_vec()]).await;
            let accept = other.clone();
            let server = tokio::spawn(async move {
                while let Some(incoming) = accept.accept().await {
                    if let Ok(connecting) = incoming.accept() {
                        let _ = connecting.await;
                    }
                }
            });
            let socket = *other.addr().ip_addrs().next().unwrap();
            let phone = Live::new(local_endpoint(vec![]).await);
            let t = peer_at(other.id(), socket);
            let result = tokio::time::timeout(Duration::from_secs(10), run_request(&phone, &t, get(&t, "/health")))
                .await
                .expect("the refusal arrives at once");
            assert!(matches!(result, Err(IrohError::Handshake(_))), "{result:?}");

            server.abort();
            phone.ep.close().await;
            other.close().await;
        });
    }

    /// How the desktop saw the end of one request stream.
    async fn desktop_sees_end_of(
        write: impl FnOnce(framing::QuicIo) -> std::pin::Pin<Box<dyn Future<Output = ()> + Send>>,
        body_taken: bool,
    ) -> String {
        let desktop = local_endpoint(vec![ALPN.to_vec()]).await;
        let accept = desktop.clone();
        let (tx, rx) = tokio::sync::oneshot::channel::<String>();
        let server = tokio::spawn(async move {
            let incoming = accept.accept().await.unwrap();
            let conn = incoming.accept().unwrap().await.unwrap();
            let (_send, mut recv) = conn.accept_bi().await.unwrap();
            let seen = match recv.read_to_end(1024 * 1024).await {
                Ok(bytes) => format!("finished after {} bytes", bytes.len()),
                Err(e) => format!("broken: {e}"),
            };
            let _ = tx.send(seen);
            conn.closed().await;
        });
        let socket = *desktop.addr().ip_addrs().next().unwrap();
        let phone = Live::new(local_endpoint(vec![]).await);
        let t = peer_at(desktop.id(), socket);
        let (_conn, send, recv) = open_stream(&phone, &t).await.unwrap();
        let taken = Arc::new(std::sync::atomic::AtomicBool::new(body_taken));
        write(framing::QuicIo::new(send, recv, taken)).await;
        let seen = tokio::time::timeout(Duration::from_secs(10), rx).await.unwrap().unwrap();
        server.abort();
        phone.ep.close().await;
        desktop.close().await;
        seen
    }

    /// A cancelled upload (its stream dropped before the body was taken) resets the
    /// stream: the desktop sees a broken request, never a finished short one. A flush
    /// after the body was taken finishes it.
    #[test]
    fn v0_32_a_dropped_upload_resets_and_a_taken_body_finishes() {
        block(async {
            let head: &'static [u8] = b"PUT /x HTTP/1.1\r\ncontent-length: 10\r\n\r\n12345";
            let cut = desktop_sees_end_of(
                |mut io| {
                    Box::pin(async move {
                        tokio::io::AsyncWriteExt::write_all(&mut io, head).await.unwrap();
                        tokio::io::AsyncWriteExt::flush(&mut io).await.unwrap();
                        drop(io);
                    })
                },
                false,
            )
            .await;
            assert!(cut.starts_with("broken"), "{cut}");

            let whole = desktop_sees_end_of(
                |mut io| {
                    Box::pin(async move {
                        tokio::io::AsyncWriteExt::write_all(&mut io, head).await.unwrap();
                        tokio::io::AsyncWriteExt::flush(&mut io).await.unwrap();
                        // Dropped unfinished, this would be a reset: only the flush
                        // can have finished it.
                        drop(io);
                    })
                },
                true,
            )
            .await;
            assert_eq!(whole, format!("finished after {} bytes", head.len()));
        });
    }
}
