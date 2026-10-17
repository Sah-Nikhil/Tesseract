//! v0.32 Stage A (ADR-0055): the iroh prototype's desktop half.
//!
//! An iroh endpoint serves the **same** router as the TCP listener, beside it, so the
//! phone can reach every route over QUIC that is end-to-end encrypted to this desktop's
//! key. Only a TesseractTest build turns the `iroh-proto` feature on. Auth is unchanged:
//! still the bearer token, with no check yet that the peer's key belongs to the token's
//! device (that's Stage B's D2). Each request logs the peer key so the gate runs can see
//! who connected.
//!
//! The HTTP layer is `iroh-http-core`, which Stage B replaces with our own adapter (D1).
//! Keep this file thin: what Stage B reuses is the QR fields and the start/stop wiring,
//! not this bridge.
//!
//! **Known Stage A exposure.** iroh-http-core owns the endpoint, so there is no handshake
//! hook: any peer that learns the endpoint id can connect, and only the token keeps it
//! out of the Vault. The connection caps and the request timeout below bound what such a
//! peer can hold open. Stage B rejects unknown keys at the handshake (D3).

use axum::extract::{ConnectInfo, Request};
use axum::Router;
use iroh_http_core::{IrohEndpoint, NodeOptions, RemoteNodeId, ServeOptions};
use std::convert::Infallible;
use std::net::SocketAddr;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use tauri::{AppHandle, Manager};
use tower::ServiceExt;

/// The running endpoint and the server generation it was started for, so `stop` can cut
/// live connections (gate A6) and the pairing pane can read its id and addresses.
static ENDPOINT: Mutex<Option<(u64, IrohEndpoint)>> = Mutex::new(None);

/// Held across the whole of `start` and `stop`, including the awaits. Without it a
/// `stop` landing while `bind` is in flight finds nothing to close, and the `start`
/// then publishes an endpoint nobody will ever stop.
static LIFECYCLE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// The key file, in the app's config folder. A plain file only because this is the
/// prototype; Stage B moves it to DPAPI / Keychain (D6), and it must never go into
/// `config.json`, which is mirrored into the Vault (ADR-0046).
const KEY_FILE: &str = "iroh-proto.key";

/// The crate uses one timeout for the request head **and** the whole request, so it is
/// a compromise. Long enough for `POST /pair` (90 s for the user to approve), the 25 s
/// command poll and a 200 MB transfer at about 0.35 MB/s; short enough that a peer
/// trickling a request head can't hold a connection slot for long.
const REQUEST_TIMEOUT_MS: u64 = 10 * 60 * 1000;

/// One phone pools one connection, so these are far above real use. Without a total cap
/// the crate allows unlimited connections, and the per-peer cap alone is bypassed by
/// minting new keys.
const MAX_TOTAL_CONNECTIONS: usize = 32;
const MAX_CONNECTIONS_PER_PEER: usize = 4;

/// The phone's iroh key, put on every request the bridge forwards. Read by the pairing
/// approval dialog, which otherwise could only show the stand-in address.
pub(crate) use super::IrohPeer;

/// What the pairing QR carries for an iroh dial.
pub struct IrohInfo {
    pub endpoint_id: String,
    /// Relay URLs and `ip:port` direct addresses, as iroh-http-core reports them.
    pub addrs: Vec<String>,
}

pub fn info() -> Option<IrohInfo> {
    let guard = ENDPOINT.lock().unwrap();
    let (_, ep) = guard.as_ref()?;
    let addr = ep.node_addr();
    Some(IrohInfo { endpoint_id: addr.id, addrs: addr.addrs })
}

/// Read the key, or mint one only when the file genuinely doesn't exist. Any other read
/// error, or a file of the wrong size, fails: a fresh key silently breaks every paired
/// phone's trust in this desktop (D6). `create_new` means a second writer can't replace
/// a key the first already wrote; `start` is serialised anyway.
fn load_or_create_key(dir: &std::path::Path) -> Result<[u8; 32], String> {
    let path = dir.join(KEY_FILE);
    match std::fs::read(&path) {
        Ok(bytes) => {
            return <[u8; 32]>::try_from(bytes.as_slice())
                .map_err(|_| format!("{} is not a 32-byte key; not replacing it", path.display()))
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(format!("failed to read {}: {e}; not replacing it", path.display())),
    }
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let key = iroh_http_core::generate_secret_key().map_err(|e| e.to_string())?;
    use std::io::Write;
    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&path)
        .map_err(|e| format!("failed to create {}: {e}", path.display()))?;
    file.write_all(&key)
        .and_then(|()| file.sync_all())
        .map_err(|e| format!("failed to write {}: {e}", path.display()))?;
    eprintln!("[tesseract] iroh: minted a new desktop key at {}", path.display());
    Ok(key)
}

/// The axum router as the service iroh-http-core serves: swap the body types both ways
/// and keep the request's extensions, which carry the peer's `RemoteNodeId`.
fn bridge(
    router: Router,
) -> impl tower::Service<
    axum::http::Request<iroh_http_core::Body>,
    Response = axum::http::Response<iroh_http_core::Body>,
    Error = Infallible,
    Future = impl Send,
> + Clone
       + Send
       + Sync
       + 'static {
    // `pair_rate_limit` and `pair` read the peer's socket address, which a relayed QUIC
    // peer doesn't meaningfully have. One fixed address puts every iroh pairing attempt
    // in one budget: a temporary global limit for Stage A (D5 makes it global on
    // purpose). The approval dialog shows the peer key instead (`IrohPeer`).
    let iroh_peer = SocketAddr::from(([0, 0, 0, 0], 0));
    tower::service_fn(move |req: axum::http::Request<iroh_http_core::Body>| {
        let router = router.clone();
        async move {
            let (mut parts, body) = req.into_parts();
            let peer = parts.extensions.get::<RemoteNodeId>().map(|p| p.0.to_string());
            eprintln!(
                "[tesseract] iroh {} {} from {}",
                parts.method,
                parts.uri.path(),
                peer.as_deref().unwrap_or("<no peer id>")
            );
            parts.extensions.insert(ConnectInfo(iroh_peer));
            if let Some(peer) = peer {
                parts.extensions.insert(IrohPeer(peer));
            }
            let req = Request::from_parts(parts, axum::body::Body::new(body));
            let res = match router.oneshot(req).await {
                Ok(res) => res,
                Err(never) => match never {},
            };
            Ok::<_, Infallible>(res.map(iroh_http_core::Body::new))
        }
    })
}

/// Both body limits sit just above the attachment cap, which the upload route still
/// enforces itself; the crate's 16 MiB default would refuse a large attachment.
fn serve_options() -> ServeOptions {
    let limit = super::MAX_ATTACHMENT_BYTES as usize + 1024 * 1024;
    ServeOptions {
        request_timeout_ms: Some(REQUEST_TIMEOUT_MS),
        max_request_body_wire_bytes: Some(limit),
        max_request_body_decoded_bytes: Some(limit),
        max_total_connections: Some(MAX_TOTAL_CONNECTIONS),
        max_connections_per_peer: Some(MAX_CONNECTIONS_PER_PEER),
        ..Default::default()
    }
}

/// Bind the endpoint and serve `router` on it, for server generation `generation`.
/// `router` is the already-guarded one (`stop_guard`), so a request on a stopped
/// server's connection is refused here too. An error fails the server's start, so the
/// status pill and the retry loop see it and the QR never goes out without iroh fields.
pub async fn start(app: &AppHandle, router: Router, generation: u64) -> Result<(), String> {
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    start_with(&dir, NodeOptions::default(), router, generation, &super::SERVER_GENERATION).await
}

async fn start_with(
    key_dir: &std::path::Path,
    options: NodeOptions,
    router: Router,
    generation: u64,
    current: &AtomicU64,
) -> Result<(), String> {
    let _lifecycle = LIFECYCLE.lock().await;
    // A leftover endpoint from an earlier generation is closed, never reused: its
    // router's `stop_guard` refuses every request.
    let stale = {
        let mut guard = ENDPOINT.lock().unwrap();
        match guard.as_ref() {
            Some((gen, _)) if *gen == generation => return Ok(()),
            Some(_) => guard.take().map(|(_, ep)| ep),
            None => None,
        }
    };
    if let Some(ep) = stale {
        ep.close_force().await;
    }

    let key = load_or_create_key(key_dir)?;
    let endpoint = IrohEndpoint::bind(NodeOptions { key: Some(key), ..options })
        .await
        .map_err(|e| format!("iroh endpoint failed to start: {e}"))?;

    // Phone sync was switched off (or restarted) while the bind was in flight.
    if current.load(Ordering::SeqCst) != generation {
        endpoint.close_force().await;
        return Ok(());
    }
    // The endpoint keeps the serve cycle; `close_force` in `stop` ends it.
    let _handle = iroh_http_core::serve(endpoint.clone(), serve_options(), bridge(router));
    eprintln!("[tesseract] iroh endpoint {} serving", endpoint.node_id());
    *ENDPOINT.lock().unwrap() = Some((generation, endpoint));
    Ok(())
}

/// Close every connection at once, with no drain, so "Phone sync off" cuts a phone that
/// is already connected (gate A6).
pub async fn stop() {
    let _lifecycle = LIFECYCLE.lock().await;
    let endpoint = ENDPOINT.lock().unwrap().take();
    if let Some((_, ep)) = endpoint {
        ep.close_force().await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::routing::{get, put};
    use iroh_http_core::{NetworkingOptions, StackConfig};
    use std::sync::atomic::AtomicUsize;
    use std::sync::Arc;

    /// Relay off, loopback only: the tests never touch the network.
    fn local_options() -> NodeOptions {
        NodeOptions {
            networking: NetworkingOptions {
                disabled: true,
                bind_addrs: vec!["127.0.0.1:0".into()],
                ..Default::default()
            },
            ..Default::default()
        }
    }

    async fn local_endpoint() -> IrohEndpoint {
        IrohEndpoint::bind(local_options()).await.unwrap()
    }

    fn addr_of(ep: &IrohEndpoint, id: iroh::EndpointId) -> iroh::EndpointAddr {
        let mut addr = iroh::EndpointAddr::new(id);
        for a in ep.raw().addr().ip_addrs() {
            addr = addr.with_ip_addr(*a);
        }
        addr
    }

    async fn body_bytes(res: axum::http::Response<iroh_http_core::Body>) -> Vec<u8> {
        axum::body::to_bytes(axum::body::Body::new(res.into_body()), usize::MAX)
            .await
            .unwrap()
            .to_vec()
    }

    /// The real routes read the peer key and a `ConnectInfo`; without the latter,
    /// `pair_rate_limit` and `pair` answer 500. `calls` counts every handler run.
    fn test_router(calls: Arc<AtomicUsize>) -> Router {
        let who_calls = calls.clone();
        let poll_calls = calls.clone();
        Router::new()
            .route(
                "/who",
                get(move |axum::Extension(peer): axum::Extension<IrohPeer>,
                          ConnectInfo(addr): ConnectInfo<SocketAddr>| {
                    who_calls.fetch_add(1, Ordering::SeqCst);
                    async move { format!("{} {}", peer.0, addr) }
                }),
            )
            .route(
                "/size",
                put(|body: axum::body::Body| async move {
                    let bytes = axum::body::to_bytes(body, usize::MAX).await.unwrap();
                    bytes.len().to_string()
                }),
            )
            .route(
                // Stands in for the 25 s `GET /devices/me/commands` long poll.
                "/poll",
                get(move || {
                    poll_calls.fetch_add(1, Ordering::SeqCst);
                    async {
                        tokio::time::sleep(std::time::Duration::from_secs(25)).await;
                        "late"
                    }
                }),
            )
    }

    fn get_req(server: &IrohEndpoint, path: &str) -> axum::http::Request<iroh_http_core::Body> {
        axum::http::Request::get(path)
            .header(axum::http::header::HOST, server.node_id())
            .body(iroh_http_core::Body::empty())
            .unwrap()
    }

    #[tokio::test]
    async fn v0_32_the_router_sees_the_peer_key_and_a_connect_info() {
        let server = local_endpoint().await;
        let client = local_endpoint().await;
        let calls = Arc::new(AtomicUsize::new(0));
        let _serve =
            iroh_http_core::serve(server.clone(), serve_options(), bridge(test_router(calls)));

        let addr = addr_of(&server, server.raw().id());
        let res = iroh_http_core::fetch_request(
            &client,
            &addr,
            get_req(&server, "/who"),
            &StackConfig::default(),
        )
        .await
        .unwrap();
        assert_eq!(res.status(), 200);
        let text = String::from_utf8(body_bytes(res).await).unwrap();
        assert_eq!(text, format!("{} 0.0.0.0:0", client.node_id()));
    }

    /// iroh-http-core refuses request bodies over 16 MiB by default, which would reject
    /// every large attachment upload (gate A5 sends 200 MB).
    #[tokio::test]
    async fn v0_32_an_upload_over_the_crate_default_limit_gets_through() {
        let server = local_endpoint().await;
        let client = local_endpoint().await;
        let calls = Arc::new(AtomicUsize::new(0));
        let _serve =
            iroh_http_core::serve(server.clone(), serve_options(), bridge(test_router(calls)));

        let size = 20 * 1024 * 1024;
        assert!(size > iroh_http_core::DEFAULT_MAX_REQUEST_BODY_BYTES);
        let req = axum::http::Request::put("/size")
            .header(axum::http::header::HOST, server.node_id())
            .body(iroh_http_core::Body::full(vec![7u8; size]))
            .unwrap();
        let addr = addr_of(&server, server.raw().id());
        let res = iroh_http_core::fetch_request(&client, &addr, req, &StackConfig::default())
            .await
            .unwrap();
        assert_eq!(res.status(), 200);
        assert_eq!(String::from_utf8(body_bytes(res).await).unwrap(), size.to_string());
    }

    /// The desktop side of gate A3: the right address with the wrong key fails, and no
    /// handler runs.
    #[tokio::test]
    async fn v0_32_the_wrong_desktop_key_never_reaches_the_router() {
        let server = local_endpoint().await;
        let client = local_endpoint().await;
        let calls = Arc::new(AtomicUsize::new(0));
        let _serve = iroh_http_core::serve(
            server.clone(),
            serve_options(),
            bridge(test_router(calls.clone())),
        );

        let impostor = iroh::SecretKey::generate().public();
        let cfg = StackConfig::default().with_timeout(Some(std::time::Duration::from_secs(10)));
        let result = iroh_http_core::fetch_request(
            &client,
            &addr_of(&server, impostor),
            get_req(&server, "/who"),
            &cfg,
        )
        .await;
        assert!(result.is_err(), "a connection to the wrong key must not succeed");
        assert_eq!(calls.load(Ordering::SeqCst), 0, "no handler may run for the wrong key");
    }

    /// Gate A6's desktop half: closing the endpoint ends a parked long poll well inside
    /// five seconds, instead of letting it run its 25 s.
    #[tokio::test]
    async fn v0_32_closing_the_endpoint_ends_a_parked_long_poll() {
        let server = local_endpoint().await;
        let client = local_endpoint().await;
        let calls = Arc::new(AtomicUsize::new(0));
        let _serve = iroh_http_core::serve(
            server.clone(),
            serve_options(),
            bridge(test_router(calls.clone())),
        );

        let addr = addr_of(&server, server.raw().id());
        let req = get_req(&server, "/poll");
        let poll = tokio::spawn(async move {
            iroh_http_core::fetch_request(&client, &addr, req, &StackConfig::default()).await
        });
        // Wait for the handler to be parked, not merely for the request to be sent.
        for _ in 0..100 {
            if calls.load(Ordering::SeqCst) > 0 {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
        assert_eq!(calls.load(Ordering::SeqCst), 1, "the poll never reached its handler");

        let closed_at = std::time::Instant::now();
        server.close_force().await;
        let result = tokio::time::timeout(std::time::Duration::from_secs(5), poll)
            .await
            .expect("the parked poll outlived the close by more than 5 s")
            .unwrap();
        assert!(result.is_err(), "a closed endpoint must not answer the poll");
        assert!(closed_at.elapsed() < std::time::Duration::from_secs(5));
    }

    /// The lifecycle, in one test because `ENDPOINT` is process-wide: a start whose
    /// generation was overtaken while it bound publishes nothing; a restart replaces the
    /// old endpoint; `stop` leaves none.
    #[tokio::test]
    async fn v0_32_a_start_overtaken_by_a_stop_publishes_nothing() {
        let dir = std::env::temp_dir().join(format!("iroh-proto-{}", uuid::Uuid::now_v7()));
        let current = AtomicU64::new(7);
        let calls = Arc::new(AtomicUsize::new(0));

        // Generation 6 was already superseded when its bind finished.
        start_with(&dir, local_options(), test_router(calls.clone()), 6, &current).await.unwrap();
        assert!(info().is_none(), "a stale start must not publish an endpoint");

        start_with(&dir, local_options(), test_router(calls.clone()), 7, &current).await.unwrap();
        let first = info().expect("the current generation publishes").endpoint_id;

        // Same key file, so a restart keeps the desktop's identity.
        current.store(8, Ordering::SeqCst);
        start_with(&dir, local_options(), test_router(calls.clone()), 8, &current).await.unwrap();
        let second = info().expect("a restart publishes").endpoint_id;
        assert_eq!(first, second, "a restart must keep the desktop key");
        assert_eq!(ENDPOINT.lock().unwrap().as_ref().map(|(g, _)| *g), Some(8));

        stop().await;
        assert!(info().is_none(), "stop must leave no endpoint");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn v0_32_a_wrong_size_key_file_is_refused_not_replaced() {
        let dir = std::env::temp_dir().join(format!("iroh-proto-{}", uuid::Uuid::now_v7()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join(KEY_FILE), b"short").unwrap();
        assert!(load_or_create_key(&dir).is_err());
        assert_eq!(std::fs::read(dir.join(KEY_FILE)).unwrap(), b"short");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
