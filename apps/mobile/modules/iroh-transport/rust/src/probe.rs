//! Gate A3's negative half, kept as a diagnostic (`probeWrongKey` in JS): dial a
//! direct socket the real desktop has open right now with a key nobody holds, and say
//! what the outcome proves.

use std::net::SocketAddr;
use std::time::{Duration, Instant};

use crate::errors::{is_tls_alert, KEY_REFUSED_CODE};
use crate::framing::ALPN;
use crate::route::{remote_view, OverlapSlot, RemoteView};

/// The exact reason text of a refused key (see `errors::KEY_REFUSED_CODE`). The probe
/// asks for the whole of it, not only the prefix the error mapping uses, because a
/// pass here has to be an identity refusal and nothing else.
const KEY_REFUSED_REASON_EXACT: &str = "invalid peer certificate: UnknownIssuer";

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

fn classify_connection_error(e: &iroh::endpoint::ConnectionError) -> ProbeAttempt {
    use iroh::endpoint::ConnectionError as C;
    match e {
        C::TransportError(t)
            if u64::from(t.code) == KEY_REFUSED_CODE && t.reason == KEY_REFUSED_REASON_EXACT =>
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

/// Dial `addr` and classify the outcome, outside the connection cache.
async fn dial_attempt(ep: &iroh::Endpoint, addr: iroh::EndpointAddr, timeout: Duration) -> ProbeAttempt {
    match tokio::time::timeout(timeout, ep.connect(addr, ALPN)).await {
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
fn wrong_key_addr(socket: SocketAddr) -> (iroh::EndpointAddr, String) {
    let fake_id = iroh::SecretKey::generate().public();
    let label = fake_id.to_string();
    (iroh::EndpointAddr::new(fake_id).with_ip_addr(socket), label)
}

/// The socket A3 dials: an open direct path to the desktop, whether or not a relay path
/// is open too. iroh keeps the relay path open beside a direct one, so asking "is the
/// route direct?" (relay first) would skip the probe exactly when both are up.
fn probe_socket_for(view: &RemoteView) -> Option<SocketAddr> {
    view.open_ip.first().copied()
}

/// Dial a wrong key at `socket` only, and classify what came back.
async fn probe_socket(ep: &iroh::Endpoint, socket: SocketAddr, timeout: Duration) -> (ProbeAttempt, String) {
    let (addr, label) = wrong_key_addr(socket);
    (dial_attempt(ep, addr, timeout).await, label)
}

/// The probe against the real desktop `id`: its open direct path, if any.
pub async fn probe(ep: &iroh::Endpoint, id: iroh::PublicKey, timeout: Duration) -> String {
    // The probe's handshake bytes go through the endpoint's counters too, so an
    // exchange running meanwhile counts it in its `shared`.
    let _slot = OverlapSlot::enter();
    let view = remote_view(ep, id).await;
    let Some(socket) = probe_socket_for(&view) else {
        let open: Vec<&str> = view.all.iter().filter(|(_, open)| *open).map(|(a, _)| a.as_str()).collect();
        let detail = format!("open paths [{}]", open.join(", "));
        return probe_verdict(None, None, &detail);
    };
    let started = Instant::now();
    let (attempt, label) = probe_socket(ep, socket, timeout).await;
    let detail = format!(
        "key {}… dialled at {socket} only, after {} ms",
        label.get(..10).unwrap_or(&label),
        started.elapsed().as_millis()
    );
    probe_verdict(Some(&attempt), Some(socket), &detail)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn block<T>(f: impl std::future::Future<Output = T>) -> T {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(f)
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

    #[test]
    fn v0_32_a3_wrong_key_addr_names_only_the_socket() {
        let socket: SocketAddr = "192.168.1.9:51234".parse().unwrap();
        let (addr, _) = wrong_key_addr(socket);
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
    async fn desktop_on_loopback(alpns: Vec<Vec<u8>>) -> (iroh::Endpoint, SocketAddr, tokio::task::JoinHandle<()>) {
        let desktop = local_endpoint(alpns).await;
        let accept = desktop.clone();
        let server = tokio::spawn(async move {
            while let Some(incoming) = accept.accept().await {
                if let Ok(connecting) = incoming.accept() {
                    let _ = connecting.await;
                }
            }
        });
        let socket = *desktop.addr().ip_addrs().next().expect("the desktop endpoint has a direct address");
        (desktop, socket, server)
    }

    /// The real handshake on loopback: a desktop endpoint, dialled at its own socket
    /// with a key it does not hold, is an identity refusal and an `A3 pass`, and the
    /// right key connects.
    #[test]
    fn v0_32_a3_wrong_key_at_the_desktop_socket_is_a_pass() {
        block(async {
            let (desktop, socket, server) = desktop_on_loopback(vec![ALPN.to_vec()]).await;
            let phone = local_endpoint(vec![]).await;

            let (attempt, _) = probe_socket(&phone, socket, Duration::from_secs(10)).await;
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

    /// The counters the route label is built from really move: a handshake over
    /// loopback (no relay at all) shows up as IPv4 bytes and nothing on the relay.
    #[test]
    fn v0_32_a_direct_handshake_counts_as_direct_bytes() {
        use crate::route::{kind_from_bytes, Counters, PathKind};
        block(async {
            let (desktop, socket, server) = desktop_on_loopback(vec![ALPN.to_vec()]).await;
            let phone = local_endpoint(vec![]).await;

            let before = Counters::read(&phone);
            let right = iroh::EndpointAddr::new(desktop.id()).with_ip_addr(socket);
            assert_eq!(dial_attempt(&phone, right, Duration::from_secs(10)).await, ProbeAttempt::Connected);
            let moved = Counters::read(&phone).since(before);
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
            let (desktop, socket, server) = desktop_on_loopback(vec![b"not-tesseract".to_vec()]).await;
            let phone = local_endpoint(vec![]).await;

            let (attempt, _) = probe_socket(&phone, socket, Duration::from_secs(10)).await;
            assert!(matches!(attempt, ProbeAttempt::OtherTls(_)), "{attempt:?}");
            assert!(probe_verdict(Some(&attempt), Some(socket), "d").starts_with("A3 inconclusive"));

            server.abort();
            phone.close().await;
            desktop.close().await;
        });
    }
}
