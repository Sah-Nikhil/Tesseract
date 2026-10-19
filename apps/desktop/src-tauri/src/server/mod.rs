//! v0.10 Desktop backend/infra (ADR-0009). A thin axum HTTP skin over the same
//! `core` functions the Tauri IPC commands call (D11) — the phone and desktop UI
//! can never disagree about behavior, because there is only one implementation of
//! each. Runs only while "Phone sync" is enabled in Settings (D1, off by default).
//!
//! v0.32 (ADR-0055): served only over iroh (`iroh_transport`), never plain HTTP. There is
//! no TCP listener, no mDNS advert and no local-network fallback any more: every request
//! is end to end encrypted to this desktop's key, and comes from a paired phone's key.

pub mod firewall;
mod handlers;
pub mod identity;
pub mod iroh_transport;
pub mod presence;

use crate::vault::AppState;
use axum::extract::{Request, State};
use axum::http::{header, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, patch, post};
use axum::Router;
use iroh_transport::{PeerKey, TransportHandle};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager};

/// D1: fixed default, Settings-editable. Since v0.32 a UDP port (D7).
pub const DEFAULT_PORT: u16 = 7414;

/// D4: shell out to the Tailscale CLI first (authoritative if present); fall back to
/// scanning local interfaces for the CGNAT range (100.64.0.0/10) — covers app-store
/// install variants that lack the CLI. Re-run each time the pairing pane opens, not
/// cached, since the address can change between opens.
///
/// v0.32 (D8): it only fills in the QR's tailnet hint now. Tailscale is one more path
/// iroh may dial, not a second protocol.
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
    raw.map(|n| n.trim().to_string()).filter(|n| !n.is_empty())
}

/// D4: the QR's LAN hint (v0.32 D8) — the address a phone on the same Wi-Fi can reach.
///
/// v0.32 (device run 2026-10-19): this used to take the first private IPv4 of any
/// interface, which on a machine with WSL was the `vEthernet (WSL)` adapter's
/// `172.30.128.1`, an address only this machine can reach. Now `pick_lan_addr` decides,
/// from the source address the OS would use for the default route and the adapter list.
/// On Windows the list carries each adapter's interface type and whether it has a default
/// gateway (`windows_adapters`, review r5); elsewhere, or if that call fails, only names.
pub fn detect_lan_addr() -> Option<String> {
    #[cfg(windows)]
    let adapters = windows_adapters().or_else(named_adapters)?;
    #[cfg(not(windows))]
    let adapters = named_adapters()?;
    pick_lan_addr(default_route_source(), &adapters).map(|v4| v4.to_string())
}

/// One network adapter, as `pick_lan_addr` judges it.
pub(crate) struct Adapter {
    /// On Windows the adapter's friendly name ("Wi-Fi", "vEthernet (WSL (Hyper-V
    /// firewall))", "Ethernet 3"); on macOS/Linux the device name ("docker0", "utun3").
    pub name: String,
    /// The driver's own description ("TAP-Windows Adapter V9", "Hyper-V Virtual Ethernet
    /// Adapter"), which names a VPN when the friendly name is just "Ethernet 3". Empty
    /// where the OS doesn't say.
    pub description: String,
    pub ipv4: Vec<std::net::Ipv4Addr>,
    /// Windows' interface type (the IANA `ifType`). `None` where the OS doesn't say.
    pub if_type: Option<u32>,
    /// Whether the adapter has an IPv4 default gateway. `None` where the OS doesn't say.
    pub has_gateway: Option<bool>,
    /// Windows' adapter GUID (`AdapterName`, braces kept as Windows gives them), which the
    /// Network List Manager names a network's adapters by (`firewall::counted_categories`).
    /// Empty where the OS doesn't say.
    pub id: String,
}

/// The adapter list from `if_addrs`: names and addresses only.
fn named_adapters() -> Option<Vec<Adapter>> {
    let ifaces = if_addrs::get_if_addrs().ok()?;
    Some(
        ifaces
            .into_iter()
            .filter_map(|iface| match iface.addr.ip() {
                std::net::IpAddr::V4(v4) => Some(Adapter {
                    name: iface.name,
                    description: String::new(),
                    ipv4: vec![v4],
                    if_type: None,
                    has_gateway: None,
                    id: String::new(),
                }),
                std::net::IpAddr::V6(_) => None,
            })
            .collect(),
    )
}

/// The adapters that are up, from `GetAdaptersAddresses` (IPv4 only, gateways included).
/// `None` when the call fails, and `detect_lan_addr` falls back to `named_adapters`. The
/// firewall row reads it too, to tell a host-only switch's network from a real one.
#[cfg(windows)]
pub(crate) fn windows_adapters() -> Option<Vec<Adapter>> {
    use windows::Win32::Foundation::ERROR_BUFFER_OVERFLOW;
    use windows::Win32::NetworkManagement::IpHelper::{
        GetAdaptersAddresses, GAA_FLAG_INCLUDE_GATEWAYS, GAA_FLAG_SKIP_ANYCAST, GAA_FLAG_SKIP_DNS_SERVER,
        GAA_FLAG_SKIP_MULTICAST, IP_ADAPTER_ADDRESSES_LH,
    };
    use windows::Win32::NetworkManagement::Ndis::IfOperStatusUp;
    use windows::Win32::Networking::WinSock::{AF_INET, SOCKADDR_IN};

    let flags =
        GAA_FLAG_INCLUDE_GATEWAYS | GAA_FLAG_SKIP_ANYCAST | GAA_FLAG_SKIP_MULTICAST | GAA_FLAG_SKIP_DNS_SERVER;
    let mut size = 16 * 1024_u32;
    // `u64`s keep the buffer aligned for the structs Windows writes into it. The list can
    // grow between the size query and the read, hence a few tries.
    let mut buf: Vec<u64>;
    let mut tries = 0;
    loop {
        buf = vec![0; (size as usize).div_ceil(8)];
        let ret = unsafe {
            GetAdaptersAddresses(u32::from(AF_INET.0), flags, None, Some(buf.as_mut_ptr().cast()), &mut size)
        };
        tries += 1;
        match ret {
            0 => break,
            r if r == ERROR_BUFFER_OVERFLOW.0 && tries < 3 => continue,
            _ => return None,
        }
    }
    let mut adapters = Vec::new();
    let mut next = buf.as_ptr() as *const IP_ADAPTER_ADDRESSES_LH;
    while !next.is_null() {
        let a = unsafe { &*next };
        next = a.Next;
        if a.OperStatus != IfOperStatusUp {
            continue;
        }
        let mut ipv4 = Vec::new();
        let mut unicast = a.FirstUnicastAddress;
        while !unicast.is_null() {
            let u = unsafe { &*unicast };
            unicast = u.Next;
            let sockaddr = u.Address.lpSockaddr;
            if !sockaddr.is_null() && unsafe { (*sockaddr).sa_family } == AF_INET {
                let sin = unsafe { &*(sockaddr as *const SOCKADDR_IN) };
                ipv4.push(std::net::Ipv4Addr::from(unsafe { sin.sin_addr.S_un.S_addr }.to_ne_bytes()));
            }
        }
        // Documented as never null; checked anyway, since reading through null is UB.
        let text = |p: windows::core::PWSTR| {
            if p.is_null() {
                String::new()
            } else {
                unsafe { p.to_string() }.unwrap_or_default()
            }
        };
        adapters.push(Adapter {
            name: text(a.FriendlyName),
            description: text(a.Description),
            ipv4,
            if_type: Some(a.IfType),
            has_gateway: Some(!a.FirstGatewayAddress.is_null()),
            id: if a.AdapterName.is_null() { String::new() } else { unsafe { a.AdapterName.to_string() }.unwrap_or_default() },
        });
    }
    Some(adapters)
}

/// The local address the OS would send from to reach the internet, i.e. the address of
/// the interface carrying the default route. Connecting a UDP socket only consults the
/// routing table: no packet leaves the machine, so this works without internet access as
/// long as there is a default route (a home router with its uplink down still counts).
/// `None` when there is no route at all, and `pick_lan_addr` then scans the interfaces.
fn default_route_source() -> Option<std::net::Ipv4Addr> {
    let socket = std::net::UdpSocket::bind((std::net::Ipv4Addr::UNSPECIFIED, 0)).ok()?;
    socket.connect((std::net::Ipv4Addr::new(8, 8, 8, 8), 53)).ok()?;
    match socket.local_addr().ok()?.ip() {
        std::net::IpAddr::V4(v4) if !v4.is_unspecified() => Some(v4),
        _ => None,
    }
}

/// An address a phone on the same LAN could be sent to: RFC 1918 private, which already
/// rules out loopback, link-local (169.254, APIPA) and Tailscale's CGNAT 100.64/10 — the
/// tailnet has its own slot in the QR.
fn is_lan_candidate(v4: std::net::Ipv4Addr) -> bool {
    v4.is_private()
}

/// Windows' interface types for a tunnel: PPP (23), a vendor's virtual adapter (53,
/// which is what Wintun, WireGuard and most VPN clients register) and a tunnel (131).
fn is_tunnel_type(if_type: u32) -> bool {
    matches!(if_type, 23 | 53 | 131)
}

/// Whether the adapter's name or description contains (or starts with) one of the marks.
fn named_like(adapter: &Adapter, contains: &[&str], prefixes: &[&str]) -> bool {
    [&adapter.name, &adapter.description].into_iter().any(|text| {
        let text = text.to_ascii_lowercase();
        contains.iter().any(|m| text.contains(m)) || prefixes.iter().any(|p| text.starts_with(p))
    })
}

/// A tunnel or VPN rather than the LAN, by name: Tailscale, ZeroTier, WireGuard and the
/// common VPN clients' adapters (on Windows often only the description says so: "TAP-Windows
/// Adapter V9" behind "Ethernet 3"), and macOS/Linux tunnel devices ("utun3", "tun0").
/// The corporate VPNs (Cisco AnyConnect, GlobalProtect, FortiClient, Ivanti/Pulse,
/// SonicWall, Check Point) register as plain Ethernet with a gateway, so only the name
/// tells them apart (review r6, L2). Never a bare "virtual": Hyper-V's bridged switch is
/// "Hyper-V Virtual Ethernet Adapter", and this check runs before its gateway can count.
fn is_tunnel_named(adapter: &Adapter) -> bool {
    const CONTAINS: &[&str] = &[
        "tailscale",
        "zerotier",
        "wireguard",
        "wintun",
        "tap-windows",
        "nordlynx",
        "openvpn",
        "mullvad",
        "protonvpn",
        "anyconnect",
        "pangp",
        "globalprotect",
        "fortinet",
        "forticlient",
        "juniper",
        "pulse secure",
        "sonicwall",
        "check point",
    ];
    named_like(adapter, CONTAINS, &["utun", "tun", "tap"])
}

/// A switch that exists only inside this machine (WSL, Hyper-V, Docker and VM host-only
/// networks), by name: "vEthernet (WSL (Hyper-V firewall))", "VMware Network Adapter
/// VMnet8", "VirtualBox Host-Only Network", "docker0", "vboxnet0", "bridge100".
fn is_host_switch_named(adapter: &Adapter) -> bool {
    const CONTAINS: &[&str] = &["vethernet", "hyper-v", "wsl", "docker", "virtualbox", "vmware"];
    named_like(adapter, CONTAINS, &["vboxnet", "vmnet", "virbr", "veth", "br-", "bridge", "lxc"])
}

/// A switch that is never bridged to a physical network, by its exact identity rather than
/// by `is_host_switch_named`'s family name: Hyper-V's `vEthernet (Default Switch)`, WSL's
/// `vEthernet (WSL)` / `vEthernet (WSL (Hyper-V firewall))`, the Windows containers' and
/// old Docker's NAT switches (`vEthernet (nat)`, `vEthernet (DockerNAT)`), VMware's host
/// adapters (`VMware Network Adapter VMnet1`/`VMnet8`, …: a bridged VMnet has no host
/// adapter), VirtualBox's Host-Only adapter, and the Linux/macOS VM and container bridges
/// (`vboxnet0`, `vmnet1`, `virbr0`, `docker0`, `br-…`, `lxcbr0`, `veth…`).
///
/// Any other `vEthernet (…)` is a switch someone named, and may be an external one carrying
/// the real LAN (review r10, M1), so it isn't on this list. The switch name is matched
/// whole, so an external switch named "WSL Bridge" (WSL's bridged mode) is not WSL's.
fn is_known_host_only_named(adapter: &Adapter) -> bool {
    const SWITCHES: &[&str] = &["default switch", "wsl", "wsl (hyper-v firewall)", "nat", "dockernat"];
    const CONTAINS: &[&str] = &["vmware network adapter vmnet", "vmware virtual ethernet adapter", "virtualbox host-only"];
    const PREFIXES: &[&str] = &["vboxnet", "vmnet", "virbr", "docker", "br-", "lxc"];
    [&adapter.name, &adapter.description].into_iter().any(|text| {
        let text = text.trim().to_ascii_lowercase();
        let switch = text.strip_prefix("vethernet (").and_then(|rest| rest.strip_suffix(')'));
        switch.is_some_and(|name| SWITCHES.contains(&name))
            || CONTAINS.iter().any(|m| text.contains(m))
            || PREFIXES.iter().any(|p| text.starts_with(p))
            || (text.starts_with("veth") && !text.starts_with("vethernet"))
    })
}

/// A switch that exists only inside this machine, for the firewall row
/// (`firewall::counted_categories`): a known host-only identity (`is_known_host_only_named`)
/// with no default gateway. No phone reaches the desktop through it, so its network's
/// profile isn't judged (review r9, M1).
///
/// A gateway can only make a switch count, never skip one (review r10, M1): a Hyper-V
/// external switch carries the PC's real LAN whether or not that LAN has a gateway (a
/// static or isolated LAN), so an unknown switch name counts even without one. Skipping
/// it could make the row say "Phones connect directly" while Windows blocks the route;
/// counting a host-only switch someone named costs at most the calm Private-network hint.
pub(crate) fn is_host_only_switch(adapter: &Adapter) -> bool {
    adapter.has_gateway != Some(true) && is_known_host_only_named(adapter)
}

/// Whether a phone could reach this adapter's addresses from the LAN.
///
/// A tunnel never is, by interface type or by name, and neither is any host-switch name
/// (`is_host_switch_named`) without a default gateway. One that has a gateway is the real
/// network card bridged through it: a Hyper-V external switch moves the PC's own address
/// onto "vEthernet (External Switch)" (review r5, M4). Where the OS doesn't report
/// gateways, the name alone decides.
///
/// This is wider than the firewall row's `is_host_only_switch` on purpose (review r10,
/// M1): the QR hint is one address, and a named switch without a gateway is likelier to be
/// a VM's than the LAN; missing it costs only the direct-path hint, and the QR still
/// carries the relay and the tailnet.
fn is_lan_adapter(adapter: &Adapter) -> bool {
    if adapter.if_type.is_some_and(is_tunnel_type) || is_tunnel_named(adapter) {
        return false;
    }
    adapter.has_gateway == Some(true) || !is_host_switch_named(adapter)
}

/// Picks the LAN hint from `route_source` (`default_route_source`) and the machine's
/// adapters, in the order the OS lists them.
///
/// 1. The default route's source address wins when it is a private address on a LAN
///    adapter (`is_lan_adapter`): that is the network the machine is actually using, and
///    of two adapters on the same LAN (Ethernet and Wi-Fi) it is the one the OS prefers.
///    Checking its adapter keeps out a full-tunnel VPN that owns the route.
/// 2. Otherwise (no route, or the route goes through a VPN) the first private address on
///    a LAN adapter, preferring one with a default gateway, then 192.168/16, then 10/8,
///    then 172.16/12 — Docker, WSL and Hyper-V hand out 172.16/12 addresses, so it is the
///    likeliest to be virtual when nothing else says so.
/// 3. `None` when no LAN adapter has a private address. A virtual adapter's address is
///    never a fallback: the phone can't reach it, and the QR still carries the relay and
///    the tailnet hint.
pub(crate) fn pick_lan_addr(
    route_source: Option<std::net::Ipv4Addr>,
    adapters: &[Adapter],
) -> Option<std::net::Ipv4Addr> {
    let candidates = || {
        adapters
            .iter()
            .filter(|a| is_lan_adapter(a))
            .flat_map(|a| a.ipv4.iter().filter(|v4| is_lan_candidate(**v4)).map(move |v4| (a, *v4)))
    };
    if let Some(src) = route_source {
        if candidates().any(|(_, v4)| v4 == src) {
            return Some(src);
        }
    }
    let rank = |(a, v4): &(&Adapter, std::net::Ipv4Addr)| {
        let range = match v4.octets() {
            [192, 168, ..] => 0,
            [10, ..] => 1,
            _ => 2,
        };
        (a.has_gateway != Some(true), range)
    };
    // `min_by_key` keeps the first of equals, so the OS's order breaks ties.
    candidates().min_by_key(rank).map(|(_, v4)| v4)
}

/// v0.32: what the request-facing layers (`auth_middleware`, `pair`, the upload route and
/// the revoke paths) need from the app. The app passes its `AppHandle`; the in-process
/// adapter tests (`iroh_transport::tests`) pass a stand-in, which is what lets the real
/// gate, auth check, pairing flow and upload route run there without a Tauri runtime.
pub(crate) trait Backend: Clone + Send + Sync + 'static {
    fn app_state(&self) -> &AppState;
    /// The Vault id the 401 header and the pairing reply carry.
    fn vault_id(&self) -> Option<String>;
    fn max_devices(&self) -> Option<u32>;
    /// The running transport, for the revoke paths and the set reload after a pairing.
    fn transport(&self) -> Option<Arc<iroh_transport::Shared>>;
    /// Bring the window forward and raise the approval dialog (D8, v0.21).
    fn announce_pairing(&self, request: &crate::pairing::PairingRequest);
    fn pairing_expired(&self, request_id: &str);
    fn devices_changed(&self);
    /// Drop a device's parked long poll (v0.27).
    fn cut_presence(&self, device_id: &str);
    /// The upload cap (v0.31.21). Only the tests lower it, to stay small.
    fn max_attachment_bytes(&self) -> u64 {
        MAX_ATTACHMENT_BYTES
    }
    /// v0.32 (D4): runs one write into an upload's `.part` file (`handlers::write_part`),
    /// inside the revoke gate and after its paired check. Only the tests change it, to
    /// stall a write the way a hung Vault drive would and to count the writes that ran.
    fn run_part_write<T>(&self, write: impl FnOnce() -> T) -> T {
        write()
    }
}

impl Backend for AppHandle {
    fn app_state(&self) -> &AppState {
        self.state::<AppState>().inner()
    }

    fn vault_id(&self) -> Option<String> {
        crate::vault::read_config(self).and_then(|c| c.vault_id)
    }

    fn max_devices(&self) -> Option<u32> {
        crate::vault::read_config(self).map(|c| c.max_devices)
    }

    fn transport(&self) -> Option<Arc<iroh_transport::Shared>> {
        iroh_transport::current().map(|r| r.shared.clone())
    }

    fn announce_pairing(&self, request: &crate::pairing::PairingRequest) {
        // D8: the app outlives its window since v0.19.7 (ADR-0026). An approval dialog
        // emitted into a hidden webview is a request that silently times out, so the
        // window is brought forward *before* the event — the frontend must be there to
        // receive it.
        crate::tray::show_main_window(self);
        let _ = self.emit("pairing-request", request);
    }

    fn pairing_expired(&self, request_id: &str) {
        let _ = self.emit("pairing-request-expired", request_id);
    }

    fn devices_changed(&self) {
        let _ = self.emit("devices-changed", ());
    }

    fn cut_presence(&self, device_id: &str) {
        crate::pairing::cut_channel(self, device_id);
    }
}

/// D1: bearer-token check on every route, `/health` included — an unauthenticated
/// health probe would leak Vault existence, and the phone always has a token anyway.
///
/// v0.21 (ADR-0032): the token is no longer one shared string in `config.json`. It is
/// hashed and matched against a `devices` row, which is what makes a phone something
/// the app can name, count and revoke on its own.
///
/// v0.32 (D2): and the row's key must be the key this request's connection proved.
/// Three properties this must keep:
///
///   * **`PeerKey` is mandatory.** Only the iroh adapter sets it; a request without it
///     is refused here, before any lookup, so no route can be reached by a path that
///     skipped the adapter.
///   * **The lookup is `pairing::authenticate`**: token hash, key and
///     `revoked_at IS NULL` together. Losing any one silently lets in a device that
///     should be out.
///   * **The db lock is taken and released before `next.run`.** It is a
///     `std::sync::Mutex`; holding it across the await would make this future
///     non-`Send` and, worse, serialise every request behind the slowest one.
///
/// This trades v0.10's per-request config file read for a per-request indexed lookup,
/// plus a `last_seen_at` write that is throttled to once a minute per device (D10) —
/// unthrottled, that write would land on the hot path of every page of every pull.
async fn auth_middleware<B: Backend>(State(backend): State<B>, mut req: Request, next: Next) -> Response {
    let peer = req.extensions().get::<PeerKey>().copied();
    let transport = req.extensions().get::<TransportHandle>().cloned();
    let (Some(PeerKey(key)), Some(TransportHandle(shared))) = (peer, transport) else {
        return iroh_transport::not_paired();
    };
    let provided = req
        .headers()
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .map(str::to_string);
    let Some(token) = provided else {
        return unauthorized(&backend);
    };

    // D4: before the lookup, so a revoke that lands after it trips this token.
    let cancel = shared.device_token(&key);
    let device_id = {
        let guard = backend.app_state().db.lock().unwrap();
        let Some(conn) = guard.as_ref() else {
            return unauthorized(&backend);
        };
        match crate::pairing::authenticate(conn, &token, &key.to_string()) {
            Ok(Some((id, last_seen))) => {
                let now = crate::commands::objects::now_ms();
                // Best-effort: a failed last-seen write must not fail the request the
                // user is actually making.
                let _ = crate::pairing::touch_device_if_stale(conn, &id, last_seen, now);
                Some(id)
            }
            _ => None,
        }
    };

    match device_id {
        Some(id) => {
            // v0.27: the two `/devices/me/...` routes act on *the caller*, and the
            // only place the caller's identity exists is the lookup above. Putting it
            // in the request rather than re-deriving it in the handler is what stops
            // a second token→device lookup that could forget `revoked_at IS NULL`.
            req.extensions_mut().insert(CallerDevice { id, key, cancel });
            next.run(req).await
        }
        None => unauthorized(&backend),
    }
}

/// The authenticated device behind the current request, inserted by
/// `auth_middleware`. Present on every route inside the authenticated router and nowhere
/// else, so a handler that asks for it cannot be mounted without auth.
///
/// v0.32 (D4): with the key it authenticated with and the token its revoke trips.
#[derive(Debug, Clone)]
pub(crate) struct CallerDevice {
    pub id: String,
    pub key: iroh::EndpointId,
    pub cancel: tokio_util::sync::CancellationToken,
}

/// v0.32 (D4): is the caller still paired, right now? Every side effect asks this
/// immediately before it commits, **under the database lock it commits with**, because
/// `auth_middleware` authorises once, before the handler starts, and a revoke can land in
/// between. With the check and the write under one lock, a revoke either lands first (and
/// the write is refused) or after (and the write was before it returned).
pub(crate) fn still_paired(conn: &rusqlite::Connection, caller: &CallerDevice) -> bool {
    !caller.cancel.is_cancelled()
        && crate::pairing::device_is_live(conn, &caller.id, &caller.key.to_string()).unwrap_or(false)
}

/// v0.32 (D4): the refusal when `still_paired` says no. Work that runs past one handler
/// (`sync::Requester`) returns it as its error, and `ApiError` turns it into a 401.
pub(crate) const NO_LONGER_PAIRED: &str = "this device is no longer paired";

/// v0.32 (D4): orders a phone's writes that land **outside the database** against every
/// revoke, without holding the database lock while they write.
///
/// A write inside the database checks `still_paired` under the database lock it commits
/// with, and a revoke writes its row under that lock too, so the two are already ordered.
/// A write to a file is not: `config.json`, its mirror inside the Vault and the Vault
/// pointer (the phone's transcription mode), or an upload's file in the Vault's
/// `attachments` folder: the folder, the `.part` file, every batch of its bytes and the
/// rename. Checking under the database lock and writing after releasing it
/// lets a revoke land in between, and holding the database lock across the file write
/// (fix round r1) made a slow or hung Vault drive stall every database user, the revoke
/// included (Stage B review, round 2).
///
/// So such a write holds this gate **shared** from its `still_paired` check to the end of
/// its write (`handlers::write_while_paired`), taking the database lock for the check
/// alone. Every revoke writes its `revoked_at` row and trips the device's token first,
/// then takes the gate **exclusively** for a moment before it returns
/// (`pairing::revoke_gated`, `wait_for_phone_writes`). That wait orders the two:
///
///   * a guarded write whose check ran before the row was revoked still holds the gate,
///     so the revoke returns only after that write has landed;
///   * a guarded write whose check runs after the row was revoked is refused.
///
/// Nothing is written for a device after its revoke returns, and the revoke still takes
/// effect at once when a write is stuck on a hung drive: the row, the token and the
/// connections go first, and only the revoke's return waits for the gate.
///
/// **Lock order, for every lock a phone write or a revoke can hold together: this gate,
/// then the transport's paired set (`iroh_transport::Shared::reload`), then
/// `AppState::vault`, then the database (`AppState::db`), then `vault::CONFIG_MUTATION`.**
/// Take one only while holding nothing to its right. The gate is taken in exactly two
/// places, both with no other lock held: the top of `write_while_paired`, and the end of
/// `revoke_gated`, after the database lock is released and the token trip has run. So:
///
///   * nothing holding the database lock, `CONFIG_MUTATION` or the paired set may take the
///     gate. No revoke from inside a `Requester::write`, a `mutate_config` closure, a
///     `Shared::reload` loader, or a `write_while_paired` write (that one would also wait
///     on its own shared hold);
///   * `phone_write` is never nested. `std::sync::RwLock` may make a new shared hold wait
///     behind a waiting revoke, and the revoke waits for the first hold.
///
/// A `std::sync::RwLock`, never held across an `.await`: its guards aren't `Send`, so the
/// compiler refuses one inside a handler's future. Both sides block on it, so a caller on
/// an async runtime or the main thread runs them in `spawn_blocking`. Poisoning is
/// ignored, because the gate guards no data, only ordering.
#[derive(Default)]
pub struct RevokeGate(std::sync::RwLock<()>);

impl RevokeGate {
    /// Held by a phone's write outside the database, across its `still_paired` check and
    /// the write. Shared, so two phones' writes don't wait on each other.
    pub(crate) fn phone_write(&self) -> std::sync::RwLockReadGuard<'_, ()> {
        self.0.read().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// The last step of every revoke: wait until no guarded write is in flight. Taken and
    /// released at once. By the time a revoke calls this its row is revoked, so a guarded
    /// write that starts later is refused at its check and there is nothing left to hold
    /// back.
    pub(crate) fn wait_for_phone_writes(&self) {
        drop(self.0.write().unwrap_or_else(std::sync::PoisonError::into_inner));
    }
}

/// v0.30.2: sent on every 401, naming the Vault that refused. Mirrored as
/// `VAULT_ID_HEADER` in `packages/shared/src/api.ts`.
pub(crate) const VAULT_ID_HEADER: &str = "x-tesseract-vault-id";

/// v0.30.2: a 401 says *which* Vault refused, because the phone treats a 401 as
/// "this device was revoked" and deletes its only credential — there is no recovery
/// short of re-pairing. That is right when the Vault it paired with said no, and
/// wrong when a *different* Vault is answering on the same address: after an
/// uninstall wiped the config, FirstRun's "Use default" opens a new, empty Vault
/// whose `devices` table knows nobody, and every paired phone threw away a token
/// the real Vault still honoured. The id is not a secret — it is in the pairing QR.
///
/// v0.32 (D3): only a paired key ever gets here. An unpaired one is stopped by the outer
/// gate with a bare 401 (`iroh_transport::not_paired`), which carries no Vault id.
fn unauthorized<B: Backend>(backend: &B) -> Response {
    let mut res = (StatusCode::UNAUTHORIZED, "unauthorized").into_response();
    if let Some(value) = backend.vault_id().and_then(|id| header::HeaderValue::from_str(&id).ok()) {
        res.headers_mut().insert(VAULT_ID_HEADER, value);
    }
    res
}

fn router(app: AppHandle) -> Router {
    assemble(authenticated_routes(), app)
}

/// The whole router around a set of authenticated routes: the auth layer on those, the
/// public `/pair`, and the outer gate (D3) in front of everything. The app's routes and
/// the in-process tests' stand-in routes go through this one function, so the tests run
/// the same layers in the same order.
pub(crate) fn assemble<B: Backend>(authed: Router<B>, backend: B) -> Router {
    // v0.21: `POST /pair` is the **only** unauthenticated route in the app, and it is
    // deliberately kept in its own router rather than punched through the middleware
    // with a path check — a route added to the list below cannot accidentally inherit
    // "no auth required" by sitting next to it.
    //
    // Its body limit is its own, and small. An unauthenticated route inheriting the
    // 210MB attachment limit below is a memory-exhaustion vector that needs no
    // credential at all; a pairing request is a few hundred bytes.
    let public = Router::new()
        .route("/pair", post(handlers::pair::<B>))
        // v0.24.11: the throttle sits here and nowhere else. Layer order matters only
        // in that the body limit should reject an oversized body without spending
        // budget; both are cheap, and neither reaches the handler.
        .layer(middleware::from_fn(pair_rate_limit))
        .layer(axum::extract::DefaultBodyLimit::max(4 * 1024));

    with_auth(authed, backend.clone())
        .merge(public)
        .with_state(backend)
        .layer(middleware::from_fn(iroh_transport::outer_gate))
}

/// The authenticated routes' own layers: the body limit for everything that buffers, and
/// `auth_middleware` around it all.
pub(crate) fn with_auth<B: Backend>(authed: Router<B>, backend: B) -> Router<B> {
    authed
        .layer(axum::extract::DefaultBodyLimit::max(MAX_ATTACHMENT_BYTES as usize))
        .layer(middleware::from_fn_with_state(backend, auth_middleware::<B>))
}

/// v0.24.11: the request budget left, and when its window started. Copied rather than
/// referenced — it is two words, and a `&mut` held across the decision is what made the
/// first draft hold the lock too long.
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
/// buys an attacker four dead codes per minute instead of an unbounded stream.
pub const PAIR_WINDOW: std::time::Duration = std::time::Duration::from_secs(60);
pub const PAIR_BURST: u32 = 20;

/// Spend one request from the budget. **Pure** — takes the budget it finds and returns
/// the budget to store plus whether the request may proceed.
///
/// Split out because the axum surface here is deliberately untested (`CLAUDE.md`: the
/// handlers need a live `AppHandle`), and a rate limiter whose arithmetic has no test
/// is a rate limiter nobody can change safely.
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

/// v0.24.11: a throttle on the one unauthenticated route.
///
/// `PairingCode`'s `MAX_CODE_ATTEMPTS` caps wrong guesses **per code**, and codes
/// regenerate without limit — so five junk requests killed whichever QR was on screen
/// and the cycle repeated forever. The per-code cap protects the code; this protects the
/// *ability to have a claimable code at all*.
///
/// v0.32 (D5): **one budget for every caller**, kept by the running transport. It was
/// per source address, but over iroh a caller is a key, and keys are free to mint, so a
/// per-key budget limits nothing. Only an unpaired key holding a live code, or a paired
/// phone, gets this far at all (the outer gate).
///
/// Deliberately not layered onto the authenticated router: a sync run is many requests
/// per second by design, and a limiter there would be a self-inflicted outage.
///
/// The lock is a `std::sync::Mutex` and is dropped **before** `next.run` — holding it
/// across the await would make this future non-`Send` and serialise every pairing
/// request behind the slowest one, which is the same rule `auth_middleware` states for
/// the db lock.
async fn pair_rate_limit(req: Request, next: Next) -> Response {
    let Some(TransportHandle(shared)) = req.extensions().get::<TransportHandle>().cloned() else {
        return iroh_transport::not_paired();
    };
    let allowed = {
        let mut budget = shared.pair_budget.lock().unwrap();
        let (next_budget, allowed) = spend_pair_budget(*budget, std::time::Instant::now());
        *budget = Some(next_budget);
        allowed
    };

    if !allowed {
        // A sentence, not a bare status: the one legitimate way to see this is a
        // person retrying a fumbled scan, and "429" tells them nothing to do.
        return (
            StatusCode::TOO_MANY_REQUESTS,
            "Too many pairing attempts. Wait a minute and scan again.",
        )
            .into_response();
    }
    next.run(req).await
}

fn authenticated_routes() -> Router<AppHandle> {
    Router::new()
        .route("/health", get(handlers::health))
        .route("/objects", get(handlers::list_objects).post(handlers::create_object))
        .route("/objects/:id", patch(handlers::patch_object))
        .route("/objects/:id/attachments", get(handlers::list_attachments))
        .route(
            "/attachments/:id",
            get(handlers::get_attachment).put(handlers::put_attachment::<AppHandle>),
        )
        .route("/collections", get(handlers::list_collections))
        .route("/insights", get(handlers::list_insights))
        .route("/insights/:id/approve", post(handlers::approve_insight))
        .route("/insights/:id/dismiss", post(handlers::dismiss_insight))
        .route("/tombstones", get(handlers::list_tombstones))
        // v0.25 (ADR-0037): the phone sends a query, not a corpus. Authenticated like
        // everything here — sitting inside this router is what gives it the device
        // check, rather than a check it could forget.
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

/// D1: bind, spawn on the existing tokio runtime, store the join handle so `stop` can
/// abort it.
///
/// v0.32: the endpoint is iroh's, under this Vault's desktop key (D6). A key that can't
/// be read, or a restored Vault with paired phones and no key here, means no server at
/// all until the user acts in Settings (`identity_state`).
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

/// v0.30.2: the wait before retry `attempt` (0-based). Quick at first, then settling at
/// once a minute so a machine that is genuinely offline is not woken every few seconds
/// for the rest of the day.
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
///
/// v0.32 (D6): an identity problem stops the loop. Retrying can't fix a key that won't
/// decrypt or a re-pair nobody has confirmed; the Settings action that does restarts it.
pub fn keep_trying(app: &AppHandle) {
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
            if identity_status().state != IdentityState::Ready {
                return;
            }
            tokio::time::sleep(retry_delay(attempt)).await;
            attempt = attempt.saturating_add(1);
        }
    });
}

/// v0.32 (D6): where the desktop key stands, as Settings shows it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum IdentityState {
    /// Loaded, or minted for a Vault with no paired phones. Also the state before the
    /// first start, when nothing has been read yet.
    #[default]
    Ready,
    /// A restored Vault: live phones, but no key on this machine. The server waits for
    /// "This Vault was paired from another computer. Re-pair your phones."
    NeedsRepairConfirmation,
    /// A key file that can't be decrypted while phones are paired. The server never
    /// quietly mints a new key, which would orphan every phone without a word.
    Unreadable,
}

#[derive(Debug, Clone, Default)]
struct IdentityStatus {
    state: IdentityState,
    error: Option<String>,
    /// The last key loaded, for Settings while the server is off.
    key_short: Option<String>,
}

static IDENTITY: std::sync::Mutex<IdentityStatus> =
    std::sync::Mutex::new(IdentityStatus { state: IdentityState::Ready, error: None, key_short: None });

fn identity_status() -> IdentityStatus {
    IDENTITY.lock().unwrap().clone()
}

fn set_identity(state: IdentityState, error: Option<String>, key: Option<&[u8; 32]>) {
    let mut status = IDENTITY.lock().unwrap();
    status.state = state;
    status.error = error;
    if let Some(key) = key {
        status.key_short = Some(iroh_transport::short_code(&iroh::SecretKey::from_bytes(key).public()));
    }
}

/// D6: this Vault's desktop key, or why the server must not start. Counts live devices
/// first, because what a missing or unreadable key means depends on whether any phone
/// could be orphaned.
fn load_identity(app: &AppHandle, vault_id: &str) -> Result<[u8; 32], String> {
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    let live = {
        let state = app.state::<AppState>();
        let guard = state.db.lock().unwrap();
        let conn = guard.as_ref().ok_or("vault not initialized")?;
        crate::pairing::active_device_count(conn).map_err(|e| e.to_string())? as usize
    };
    match identity::load_or_mint(&dir, vault_id, live) {
        Ok(identity::IdentityLoad::Ready(key)) => {
            set_identity(IdentityState::Ready, None, Some(&key));
            Ok(key)
        }
        Ok(identity::IdentityLoad::NeedsRepairConfirmation) => {
            set_identity(IdentityState::NeedsRepairConfirmation, None, None);
            Err("This Vault was paired from another computer. Re-pair your phones in Settings → \
                 Phone sync to start Phone sync on this one."
                .to_string())
        }
        Ok(identity::IdentityLoad::Unreadable(reason)) => {
            let message = format!(
                "This desktop's key can't be read ({reason}), so Phone sync won't start. Reset \
                 the desktop identity in Settings → Phone sync, then re-pair your phones."
            );
            set_identity(IdentityState::Unreadable, Some(reason), None);
            Err(message)
        }
        Err(e) => Err(format!("could not load this desktop's key: {e}")),
    }
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerStatus {
    /// The listener is bound and serving.
    pub running: bool,
    /// Why the last attempt failed, while it is still failing.
    pub error: Option<String>,
    /// v0.32 (D5): the desktop key's short code, for comparing with the phone's screen.
    pub desktop_key_short: Option<String>,
    /// v0.32: the endpoint's current home relay, else `config.json`'s `relayUrl`.
    pub relay_url: Option<String>,
    /// v0.32 (D7): the UDP port actually bound.
    pub udp_port: Option<u16>,
    /// v0.32 (D7): `serverPort` was taken and the endpoint bound a free port instead.
    pub port_fallback: bool,
    /// v0.32 (D6): `"ready"`, `"needsRepairConfirmation"` or `"unreadable"`.
    pub identity_state: IdentityState,
    pub identity_error: Option<String>,
}

/// v0.30.2: is anything actually listening? `serverEnabled` is what the user asked
/// for; this is what happened.
#[tauri::command]
pub fn server_status(app: AppHandle) -> ServerStatus {
    let state = app.state::<AppState>();
    let running = state.server_handle.lock().unwrap().is_some();
    let transport = iroh_transport::current();
    let identity = identity_status();
    let config_relay = crate::vault::read_config(&app).and_then(|c| c.relay_url);
    ServerStatus {
        running,
        error: if running { None } else { state.server_error.lock().unwrap().clone() },
        desktop_key_short: transport
            .as_ref()
            .map(|t| iroh_transport::short_code(&t.endpoint.id()))
            .or(identity.key_short),
        relay_url: transport.as_ref().and_then(|t| iroh_transport::home_relay(&t.endpoint)).or(config_relay),
        udp_port: transport.as_ref().and_then(|t| t.udp_port),
        port_fallback: transport.as_ref().is_some_and(|t| t.port_fallback),
        identity_state: identity.state,
        identity_error: identity.error,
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

/// How long a firewall read may take before the row gives up on it (review r6, L4). A read
/// takes milliseconds; only a stuck firewall service gets near this.
const FIREWALL_READ_LIMIT: std::time::Duration = std::time::Duration::from_secs(10);

/// `firewall::rule_state` on a blocking thread (COM is set up per thread and the call
/// blocks), given up on after `FIREWALL_READ_LIMIT`: `None`. The thread itself can't be
/// stopped, but the row stops saying "Checking…".
async fn read_firewall() -> Option<firewall::RuleState> {
    read_within(FIREWALL_READ_LIMIT, firewall::rule_state, firewall::RuleState::Unknown).await
}

/// `read` on a blocking thread, or `None` once `limit` has passed.
async fn read_within<T: Send + 'static>(
    limit: std::time::Duration,
    read: impl FnOnce() -> T + Send + 'static,
    failed: impl FnOnce(String) -> T,
) -> Option<T> {
    match tokio::time::timeout(limit, tauri::async_runtime::spawn_blocking(read)).await {
        Ok(Ok(state)) => Some(state),
        Ok(Err(e)) => Some(failed(e.to_string())),
        Err(_) => None,
    }
}

fn no_answer() -> firewall::RuleState {
    firewall::RuleState::Unknown(firewall::NO_ANSWER.to_owned())
}

/// v0.32 (D13): Settings' "Direct connections" row. Read without admin rights, through
/// the firewall's COM object.
#[tauri::command]
pub async fn firewall_state() -> firewall::RuleState {
    read_firewall().await.unwrap_or_else(no_answer)
}

/// v0.32 (D13): the row's **Allow** button: the D13 private-network rule, elevated (one
/// UAC prompt), then the state read again. Declining the prompt answers with that read
/// too, not an error. The reads before and after are time-limited; the UAC prompt isn't,
/// since the user may take a while. A read that doesn't come back before the prompt means
/// no prompt (the command would talk to the same stuck service); one that doesn't come
/// back after it answers `Unknown`, and the row reads again later.
#[tauri::command]
pub async fn firewall_allow() -> Result<firewall::RuleState, String> {
    let Some(before) = read_firewall().await else { return Ok(no_answer()) };
    let kind = firewall::AllowKind::for_state(&before);
    let ran = tauri::async_runtime::spawn_blocking(move || firewall::elevate(kind))
        .await
        .map_err(|e| e.to_string())??;
    // Read with the block rules behind the answer, which `after_allow` remembers when
    // Allow left them in place (review r7, M1).
    let after = read_within(FIREWALL_READ_LIMIT, firewall::read, firewall::Judged::unknown).await;
    Ok(after.map_or_else(no_answer, |after| firewall::after_allow(ran, after)))
}

/// v0.32 (D6): Settings' "Reset desktop identity", behind `confirmAction`. Revokes every
/// phone, mints a new key, and restarts Phone sync under it. The way out of an unreadable
/// key, and the only way to change the key on purpose.
#[tauri::command]
pub async fn reset_desktop_identity(app: AppHandle) -> Result<(), String> {
    remint_identity(&app).await
}

/// v0.32 (D6): the answer to "This Vault was paired from another computer. Re-pair your
/// phones." Revokes the rows the restored Vault arrived with (they would otherwise hold
/// slots against `maxDevices`), mints this machine's key and starts Phone sync.
#[tauri::command]
pub async fn confirm_repair_after_restore(app: AppHandle) -> Result<(), String> {
    if identity_status().state != IdentityState::NeedsRepairConfirmation {
        return Err("There is no re-pair waiting to be confirmed.".to_string());
    }
    remint_identity(&app).await
}

/// Both identity resets: every phone revoked first (so none is left trusting a key this
/// desktop no longer has), the old endpoint stopped, a new key minted, Phone sync started
/// again if it is on.
async fn remint_identity(app: &AppHandle) -> Result<(), String> {
    let vault_id = crate::vault::ensure_vault_id(app)?;
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    // Off the runtime: the revoke's last step waits for any phone write outside the
    // database still in flight (`pairing::revoke_gated`).
    let revoking = app.clone();
    tauri::async_runtime::spawn_blocking(move || crate::pairing::revoke_every_device(&revoking))
        .await
        .map_err(|e| e.to_string())??;
    stop(app).await;
    let key = identity::mint_new(&dir, &vault_id)?;
    set_identity(IdentityState::Ready, None, Some(&key));
    if crate::vault::read_config(app).is_some_and(|c| c.server_enabled) {
        keep_trying(app);
    }
    let _ = app.emit(SERVER_STATUS_EVENT, ());
    Ok(())
}

/// v0.32: a different Vault was opened while a server may be running. Its key and its
/// paired set belong to the Vault that was open before, so it is stopped and, if Phone
/// sync is on, started again for this one.
pub(crate) fn vault_switched(app: &AppHandle, server_enabled: bool) {
    let running = app.state::<AppState>().server_handle.lock().unwrap().is_some();
    if !running {
        if server_enabled {
            keep_trying(app);
        }
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        stop(&app).await;
        if server_enabled {
            keep_trying(&app);
        }
    });
}

/// v0.32 (D7 address refresh): what `/health` tells the phone about where to find this
/// desktop, read from the endpoint at request time.
pub(crate) fn endpoint_hints() -> (Vec<String>, Option<String>) {
    match iroh_transport::current() {
        Some(t) => (iroh_transport::direct_addrs(&t.endpoint), iroh_transport::home_relay(&t.endpoint)),
        None => (Vec::new(), None),
    }
}

async fn bind_and_serve(app: &AppHandle) -> Result<(), String> {
    let _lifecycle = iroh_transport::LIFECYCLE.lock().await;
    let state = app.state::<AppState>();
    if state.server_handle.lock().unwrap().is_some() {
        return Ok(()); // already running
    }
    let cfg = crate::vault::read_config(app).ok_or("vault not initialized")?;
    let vault_id = crate::vault::ensure_vault_id(app)?;
    let key = load_identity(app, &vault_id)?;
    let relay = iroh_transport::Relay::from_config(cfg.relay_url.as_deref())?;

    let window_app = app.clone();
    let shared = iroh_transport::Shared::new(move || {
        crate::pairing::pairing_window_open(window_app.state::<AppState>().inner())
    });
    shared.reload(|| iroh_transport::load_paired_keys(state.inner()));
    let bound =
        iroh_transport::bind(&key, iroh_transport::Listen::Everywhere(cfg.server_port), &relay, &shared).await?;

    // v0.31.24: uploads a quit or crash cut off; a live one is younger than twice the idle limit.
    if let Some(vault) = state.vault.lock().unwrap().clone() {
        sweep_stale_parts(&vault.join("attachments"), std::time::Duration::from_secs(2 * UPLOAD_IDLE_SECS));
    }
    let generation = SERVER_GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
    SERVER_RUNNING.store(true, Ordering::SeqCst);
    let router = stop_guard(router(app.clone()), &SERVER_GENERATION, generation, &SERVER_RUNNING);
    eprintln!(
        "[tesseract] phone sync serving as {} on UDP {:?}{}",
        bound.endpoint.id(),
        bound.udp_port,
        if bound.port_fallback { " (configured port was taken)" } else { "" }
    );
    let handle = tauri::async_runtime::spawn(iroh_transport::serve(bound.endpoint.clone(), shared.clone(), router));
    iroh_transport::publish(iroh_transport::Running {
        endpoint: bound.endpoint,
        shared,
        udp_port: bound.udp_port,
        port_fallback: bound.port_fallback,
    });
    *state.server_handle.lock().unwrap() = Some(handle);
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
/// Aborting the accept loop (`stop`) stops new connections, but a phone's connection
/// kept being served. Seen on the phone: it synced "ok" 12 s after the switch-off, and
/// its next parked long-poll re-registered it as connected after `Presence::clear()`.
/// This layer makes every request on a stopped server's connection a 503 with
/// `Connection: close`, so nothing more is served. (v0.32: stopping now also closes the
/// endpoint and every connection on it; this stays for a request that races the close.)
///
/// v0.31.24: a restart (a port change) also moves the generation on, and the stale
/// connection was told "phone sync is off" while a new server was running (2026-10-04
/// test desktop run). When `running` says a newer server is up, the answer says so and
/// carries `RESTARTED_HEADER`.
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

/// Stops the server: the accept loop, then every connection and the endpoint itself.
/// Cheap and idempotent — safe to call even if nothing is running (Settings toggle-off,
/// app shutdown).
pub async fn stop(app: &AppHandle) {
    let _lifecycle = iroh_transport::LIFECYCLE.lock().await;
    let state = app.state::<AppState>();
    // v0.31.1: first, so a request already in flight on a kept connection is refused
    // from this moment on (`stop_guard`).
    SERVER_GENERATION.fetch_add(1, Ordering::SeqCst);
    SERVER_RUNNING.store(false, Ordering::SeqCst);
    if let Some(handle) = state.server_handle.lock().unwrap().take() {
        handle.abort();
    }
    *state.server_error.lock().unwrap() = None;
    let _ = app.emit(SERVER_STATUS_EVENT, ());
    // v0.32 (D4): Phone sync off closes the endpoint, so a connected phone is cut at
    // once (gate A6), long poll and uploads included.
    if let Some(running) = iroh_transport::take() {
        iroh_transport::shut_down(&running.endpoint, &running.shared).await;
    }
    // v0.27: a parked long-poll's `Registration` would keep that phone marked
    // connected while Phone sync is switched off. Clearing the map is the statement
    // that nothing is reachable any more; the stale handlers then find their slot gone
    // and free nothing on the way out.
    app.state::<presence::Presence>().clear();
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Adapters as `if_addrs` gives them: a name and an address, nothing else.
    fn ifaces(list: &[(&str, &str)]) -> Vec<Adapter> {
        list.iter()
            .map(|(n, a)| Adapter {
                name: n.to_string(),
                description: String::new(),
                ipv4: vec![a.parse().unwrap()],
                if_type: None,
                has_gateway: None,
                id: String::new(),
            })
            .collect()
    }

    /// An adapter as `GetAdaptersAddresses` gives it: with its interface type (6 Ethernet,
    /// 71 Wi-Fi, 53 a vendor's virtual adapter, 131 a tunnel) and whether it has a gateway.
    fn win(name: &str, description: &str, addr: &str, if_type: u32, gateway: bool) -> Adapter {
        Adapter {
            name: name.into(),
            description: description.into(),
            ipv4: vec![addr.parse().unwrap()],
            if_type: Some(if_type),
            has_gateway: Some(gateway),
            id: String::new(),
        }
    }

    /// The test desktop's adapters on 2026-10-19 (`ipconfig`), in the order Windows lists
    /// them: the WSL switch came first, and the old first-private-address rule put
    /// `172.30.128.1` in the QR.
    fn this_machine() -> Vec<Adapter> {
        ifaces(&[
            ("Tailscale", "100.102.140.112"),
            ("vEthernet (WSL (Hyper-V firewall))", "172.30.128.1"),
            ("Ethernet", "192.168.1.4"),
            ("Wi-Fi", "192.168.1.2"),
            ("Loopback Pseudo-Interface 1", "127.0.0.1"),
        ])
    }

    fn ip(s: &str) -> Option<std::net::Ipv4Addr> {
        Some(s.parse().unwrap())
    }

    /// v0.32: the default route's source address is the hint, and of two adapters on the
    /// same LAN it is the one the OS routes through.
    #[test]
    fn v0_32_lan_hint_is_the_default_route_address() {
        assert_eq!(pick_lan_addr(ip("192.168.1.4"), &this_machine()), ip("192.168.1.4"));
        assert_eq!(pick_lan_addr(ip("192.168.1.2"), &this_machine()), ip("192.168.1.2"));
    }

    /// v0.32: with no default route (offline), virtual adapters are skipped and the
    /// physical one wins, whatever order the OS lists them in.
    #[test]
    fn v0_32_lan_hint_skips_virtual_adapters_without_a_route() {
        assert_eq!(pick_lan_addr(None, &this_machine()), ip("192.168.1.4"));
        let busy = ifaces(&[
            ("vEthernet (Default Switch)", "172.25.96.1"),
            ("vEthernet (WSL (Hyper-V firewall))", "172.30.128.1"),
            ("docker0", "172.17.0.1"),
            ("vEthernet (DockerNAT)", "10.0.75.1"),
            ("VMware Network Adapter VMnet1", "192.168.56.1"),
            ("VMware Network Adapter VMnet8", "192.168.153.1"),
            ("VirtualBox Host-Only Network", "192.168.56.1"),
            ("vboxnet0", "192.168.57.1"),
            ("Tailscale", "100.102.140.112"),
            ("Ethernet 2", "169.254.10.20"),
            ("Wi-Fi", "192.168.1.4"),
        ]);
        assert_eq!(pick_lan_addr(None, &busy), ip("192.168.1.4"));
        // A route through a virtual adapter (or a VPN's) is not believed.
        assert_eq!(pick_lan_addr(ip("172.30.128.1"), &busy), ip("192.168.1.4"));
        assert_eq!(pick_lan_addr(ip("100.102.140.112"), &busy), ip("192.168.1.4"));
        // A route source that isn't on any listed adapter falls back to the scan.
        assert_eq!(pick_lan_addr(ip("10.8.0.2"), &busy), ip("192.168.1.4"));
    }

    /// v0.32: an unnamed 172.16/12 adapter ranks below 192.168 and 10, since Docker, WSL
    /// and Hyper-V hand out that range; a lone 172.16/12 LAN still works.
    #[test]
    fn v0_32_lan_hint_prefers_the_less_virtual_ranges() {
        let list = ifaces(&[("Ethernet 3", "172.20.0.5"), ("Ethernet", "10.0.0.7")]);
        assert_eq!(pick_lan_addr(None, &list), ip("10.0.0.7"));
        let office = ifaces(&[("Ethernet", "172.20.0.5")]);
        assert_eq!(pick_lan_addr(None, &office), ip("172.20.0.5"));
        assert_eq!(pick_lan_addr(ip("172.20.0.5"), &office), ip("172.20.0.5"));
    }

    /// Review r5 (M4): the same machine as Windows describes it. The WSL switch has no
    /// gateway, so it stays out on its type-blind name as well.
    #[test]
    fn v0_32_lan_hint_reads_adapter_types_and_gateways() {
        let list = [
            win("Tailscale", "Tailscale Tunnel", "100.102.140.112", 53, false),
            win("vEthernet (WSL (Hyper-V firewall))", "Hyper-V Virtual Ethernet Adapter", "172.30.128.1", 6, false),
            win("Ethernet", "Realtek PCIe GbE Family Controller", "192.168.1.4", 6, true),
            win("Wi-Fi", "Intel(R) Wi-Fi 6 AX201 160MHz", "192.168.1.2", 71, true),
        ];
        assert_eq!(pick_lan_addr(ip("192.168.1.4"), &list), ip("192.168.1.4"));
        assert_eq!(pick_lan_addr(ip("172.30.128.1"), &list), ip("192.168.1.4"));
        assert_eq!(pick_lan_addr(None, &list), ip("192.168.1.4"));
    }

    /// Review r5 (M4, scenario A): a Hyper-V external switch moves the PC's own address
    /// onto a `vEthernet` adapter. Its default gateway says it is the real LAN.
    #[test]
    fn v0_32_lan_hint_trusts_a_bridged_switch_with_a_gateway() {
        let list = [
            win("vEthernet (WSL (Hyper-V firewall))", "Hyper-V Virtual Ethernet Adapter", "172.30.128.1", 6, false),
            win("vEthernet (External Switch)", "Hyper-V Virtual Ethernet Adapter #2", "192.168.1.4", 6, true),
        ];
        assert_eq!(pick_lan_addr(ip("192.168.1.4"), &list), ip("192.168.1.4"));
        assert_eq!(pick_lan_addr(None, &list), ip("192.168.1.4"));
        // Without gateway information the name still rules it out, as before.
        assert_eq!(pick_lan_addr(ip("192.168.1.4"), &ifaces(&[("vEthernet (External Switch)", "192.168.1.4")])), None);
    }

    /// Review r5 (M4, scenario B): a full-tunnel VPN owns the default route from an
    /// adapter with a generic name. Its interface type, or its driver's name, gives it away.
    #[test]
    fn v0_32_lan_hint_never_picks_a_vpn() {
        let wifi = win("Wi-Fi", "Intel(R) Wi-Fi 6 AX201 160MHz", "192.168.1.2", 71, true);
        for vpn in [
            win("Ethernet 3", "WireGuard Tunnel", "10.8.0.2", 53, false),
            win("Ethernet 3", "Microsoft IP-HTTPS Platform Adapter", "10.8.0.2", 131, false),
            win("Ethernet 3", "WAN Miniport (PPP)", "10.8.0.2", 23, false),
            // TAP-Windows registers as Ethernet (6), and may even have a gateway.
            win("Ethernet 3", "TAP-Windows Adapter V9", "10.8.0.2", 6, true),
        ] {
            let list = [vpn, win("Wi-Fi", &wifi.description, "192.168.1.2", 71, true)];
            assert_eq!(pick_lan_addr(ip("10.8.0.2"), &list), ip("192.168.1.2"), "{}", list[0].description);
            assert_eq!(pick_lan_addr(None, &list), ip("192.168.1.2"), "{}", list[0].description);
        }
        for name in ["OpenVPN Wintun", "NordLynx", "Mullvad", "ProtonVPN", "OpenVPN Data Channel Offload", "wintun"] {
            let list = ifaces(&[(name, "10.8.0.2"), ("Wi-Fi", "192.168.1.2")]);
            assert_eq!(pick_lan_addr(ip("10.8.0.2"), &list), ip("192.168.1.2"), "{name}");
        }
        assert!(is_lan_adapter(&wifi));
    }

    /// Review r6 (L4): a firewall read that doesn't come back in time is given up on, so the
    /// row (or Allow's "Waiting…") recovers; one that does is passed through.
    #[tokio::test]
    async fn v0_32_firewall_read_is_given_up_on_after_its_limit() {
        let limit = std::time::Duration::from_millis(100);
        let stuck = read_within(limit, || {
            std::thread::sleep(std::time::Duration::from_millis(1500));
            firewall::RuleState::Allowed
        }, firewall::RuleState::Unknown);
        let started = std::time::Instant::now();
        assert_eq!(stuck.await, None);
        assert!(started.elapsed() < std::time::Duration::from_millis(1000), "{:?}", started.elapsed());
        assert_eq!(read_within(limit, || firewall::RuleState::Missing, firewall::RuleState::Unknown).await, Some(firewall::RuleState::Missing));
        assert_eq!(no_answer(), firewall::RuleState::Unknown("Windows Firewall didn't answer in time".into()));
    }

    /// Review r6 (L2): corporate VPNs register as plain Ethernet (6) with a gateway under a
    /// friendly name like "Ethernet 2"; only the driver's name, or the client's own adapter
    /// name, gives them away. Hyper-V's bridged switch, also "Virtual Ethernet", stays LAN.
    #[test]
    fn v0_32_lan_hint_never_picks_a_corporate_vpn() {
        let wifi = || win("Wi-Fi", "Intel(R) Wi-Fi 6 AX201 160MHz", "192.168.1.2", 71, true);
        for description in [
            "Cisco AnyConnect Secure Mobility Client Virtual Miniport Adapter for Windows x64",
            "PANGP Virtual Ethernet Adapter Secure",
            "GlobalProtect Virtual Ethernet Adapter",
            "Fortinet SSL VPN Virtual Ethernet Adapter",
            "FortiClient Virtual Adapter",
            "Juniper Networks Virtual Adapter",
            "Pulse Secure Virtual Adapter",
            "SonicWall VPN Adapter",
            "Check Point Virtual Network Adapter For Endpoint VPN Client",
        ] {
            let list = [win("Ethernet 2", description, "10.20.30.40", 6, true), wifi()];
            assert_eq!(pick_lan_addr(ip("10.20.30.40"), &list), ip("192.168.1.2"), "{description}");
            assert_eq!(pick_lan_addr(None, &list), ip("192.168.1.2"), "{description}");
        }
        // The client's own name on the adapter, description unknown.
        let list = [win("GlobalProtect", "", "10.20.30.40", 6, true), wifi()];
        assert_eq!(pick_lan_addr(ip("10.20.30.40"), &list), ip("192.168.1.2"));
        let bridged = win("vEthernet (External Switch)", "Hyper-V Virtual Ethernet Adapter #2", "192.168.1.4", 6, true);
        assert!(is_lan_adapter(&bridged));
        assert_eq!(pick_lan_addr(ip("192.168.1.4"), &[bridged]), ip("192.168.1.4"));
    }

    /// Review r5 (M4): with no route, an adapter with a gateway beats one without, whatever
    /// its range (a PC sharing its connection hands out 192.168.137.1 with no gateway).
    #[test]
    fn v0_32_lan_hint_prefers_an_adapter_with_a_gateway() {
        let list = [
            win("Local Area Connection* 10", "Microsoft Wi-Fi Direct Virtual Adapter", "192.168.137.1", 71, false),
            win("Ethernet", "Intel(R) Ethernet Connection I219-V", "10.0.0.7", 6, true),
        ];
        assert_eq!(pick_lan_addr(None, &list), ip("10.0.0.7"));
    }

    /// v0.32: no physical adapter with a private address means no LAN hint at all, never
    /// a virtual adapter's, Tailscale's, a link-local or a loopback address.
    #[test]
    fn v0_32_lan_hint_is_none_rather_than_unreachable() {
        let list = ifaces(&[
            ("vEthernet (WSL (Hyper-V firewall))", "172.30.128.1"),
            ("Tailscale", "100.102.140.112"),
            ("Ethernet", "169.254.3.4"),
            ("Loopback Pseudo-Interface 1", "127.0.0.1"),
        ]);
        assert_eq!(pick_lan_addr(None, &list), None);
        assert_eq!(pick_lan_addr(ip("172.30.128.1"), &list), None);
        assert_eq!(pick_lan_addr(None, &[]), None);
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
            handlers::stream_to_file(body, &path, 1024, std::time::Duration::from_millis(200), &Default::default(), handlers::write_part),
        )
        .await
        .expect("a silent client must not be waited on for ever");
        assert_eq!(res.expect_err("it gives up").0, StatusCode::REQUEST_TIMEOUT);
        let _ = std::fs::remove_file(&path);
    }
}
