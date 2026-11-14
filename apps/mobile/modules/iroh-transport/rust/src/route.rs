//! Which path carried an exchange's bytes, for the gate logs (A5, A8; kept from Stage A).
//!
//! iroh's endpoint-wide socket metrics count UDP payload bytes sent and received over
//! IPv4, IPv6 and the relay (`iroh::metrics::EndpointMetrics::socket`, on by iroh's
//! default `metrics` feature). The phone's endpoint talks to one desktop, so a
//! before/after difference is that desktop's traffic, plus whatever else the endpoint
//! sent meanwhile: other exchanges (counted in `shared`), relay address checks and
//! hole-punching probes. A large transfer drowns that out; a tiny request may not.

use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::{LazyLock, Mutex};

use iroh::endpoint::{Connection, PathId};

/// How an exchange reached the desktop, for the gate logs (A5, A8).
///
/// For `request`, `upload_from_file` and `download_to_file` the kind comes from the
/// bytes the endpoint moved on direct and relay paths while the exchange ran
/// (`kind_from_bytes`), not from which paths happened to be open at the end. For
/// `peer_route` it is the open-path snapshot, and the byte fields are `None`.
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

/// A transfer at least this large also logs its per-transport counters (`paths:`).
const PATHS_LINE_MIN: u64 = 1_000_000;

/// The share of an exchange's bytes one kind of path must carry to name it alone.
const SOLE_PATH_PERCENT: u128 = 95;

/// iroh's endpoint-wide UDP payload byte counters.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct Counters {
    pub ipv4_rx: u64,
    pub ipv4_tx: u64,
    pub ipv6_rx: u64,
    pub ipv6_tx: u64,
    pub relay_rx: u64,
    pub relay_tx: u64,
}

impl Counters {
    pub fn read(ep: &iroh::Endpoint) -> Self {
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
    pub fn since(self, before: Counters) -> Counters {
        Counters {
            ipv4_rx: self.ipv4_rx.saturating_sub(before.ipv4_rx),
            ipv4_tx: self.ipv4_tx.saturating_sub(before.ipv4_tx),
            ipv6_rx: self.ipv6_rx.saturating_sub(before.ipv6_rx),
            ipv6_tx: self.ipv6_tx.saturating_sub(before.ipv6_tx),
            relay_rx: self.relay_rx.saturating_sub(before.relay_rx),
            relay_tx: self.relay_tx.saturating_sub(before.relay_tx),
        }
    }

    pub fn direct(&self) -> u64 {
        self.ipv4_rx
            .saturating_add(self.ipv4_tx)
            .saturating_add(self.ipv6_rx)
            .saturating_add(self.ipv6_tx)
    }

    pub fn relay(&self) -> u64 {
        self.relay_rx.saturating_add(self.relay_tx)
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum PathKind {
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
pub fn kind_from_bytes(direct: u64, relay: u64) -> PathKind {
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
pub struct RemoteView {
    /// Every known address with `open` or `inactive` (iroh's `TransportAddrUsage`).
    pub all: Vec<(String, bool)>,
    pub open_ip: Vec<SocketAddr>,
    pub open_relay: Vec<String>,
}

pub async fn remote_view(ep: &iroh::Endpoint, id: iroh::PublicKey) -> RemoteView {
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

/// This endpoint's own direct addresses, without the placeholder ports some platforms
/// report before a socket is bound (`:0`, `:1`).
pub fn own_direct_addrs(ep: &iroh::Endpoint) -> Vec<String> {
    ep.addr()
        .ip_addrs()
        .filter(|a| a.port() > 1)
        .map(|a| a.to_string())
        .collect()
}

pub fn home_relay(ep: &iroh::Endpoint) -> Option<String> {
    ep.addr().relay_urls().next().map(|u| u.to_string())
}

/// Round-trip time of the connection's first path, when there is a connection.
fn rtt_ms(conn: Option<&Connection>) -> Option<f64> {
    conn.and_then(|c| c.rtt(PathId::ZERO)).map(|d| d.as_secs_f64() * 1000.0)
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
pub struct OverlapSlot {
    seq: u64,
    open: bool,
}

impl OverlapSlot {
    pub fn enter() -> Self {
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
pub struct Window {
    slot: OverlapSlot,
    counters: Counters,
    remote: RemoteView,
}

impl Window {
    pub async fn open(ep: &iroh::Endpoint, id: iroh::PublicKey) -> Self {
        Window {
            slot: OverlapSlot::enter(),
            counters: Counters::read(ep),
            remote: remote_view(ep, id).await,
        }
    }

    /// The route from the bytes moved since `open`, with its log lines. `peer` is the
    /// desktop's id as text; `hints` the pairing's stored addresses.
    pub async fn close(
        mut self,
        ep: &iroh::Endpoint,
        id: iroh::PublicKey,
        peer: &str,
        hints: &[String],
        conn: Option<&Connection>,
    ) -> IrohRoute {
        let moved = Counters::read(ep).since(self.counters);
        let shared = self.slot.close();
        let seq = self.slot.seq;
        let after = remote_view(ep, id).await;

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
        let peer = peer.get(..10).unwrap_or(peer);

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

        IrohRoute {
            kind: kind.as_str().into(),
            addr,
            rtt_ms: rtt_ms(conn),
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
    ep: &iroh::Endpoint,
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
    format!(
        "#{seq} {peer}… route {label} desktop [{}] hints [{}] phone [{}] relay {}",
        desktop.join(", "),
        hints.join(", "),
        own_direct_addrs(ep).join(", "),
        home_relay(ep).unwrap_or_else(|| "-".into())
    )
}

/// The open-path snapshot for `peer_route`: which of the desktop's paths iroh has open
/// right now. An open relay path wins over an open direct one, so this says nothing
/// about where an exchange's bytes went; exchanges are labelled from their bytes
/// instead (`Window`).
pub async fn route_to(ep: &iroh::Endpoint, id: iroh::PublicKey, conn: Option<&Connection>) -> IrohRoute {
    let view = remote_view(ep, id).await;
    let (kind, addr) = if let Some(url) = view.open_relay.first() {
        ("relay", Some(url.clone()))
    } else if let Some(sock) = view.open_ip.first() {
        ("direct", Some(sock.to_string()))
    } else {
        ("unknown", None)
    };
    not_measured(kind, addr, rtt_ms(conn))
}

/// A route that no exchange measured: `peer_route`'s snapshot, or "nothing running".
pub fn not_measured(kind: &str, addr: Option<String>, rtt_ms: Option<f64>) -> IrohRoute {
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

#[cfg(test)]
mod tests {
    use super::*;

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
}
