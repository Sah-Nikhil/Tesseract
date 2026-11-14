# Embedded connectivity for Tesseract

Follow-up 2026-10-15: [remote connectivity research](REMOTE_CONNECTIVITY_RESEARCH.md) covers how
T3 Code does remote access, iroh's new Android AAR and HTTP crates, relay hosting, and fallbacks.

Researched 2026-10-02 against repository commit `104a527` and current primary sources.
Research only. No transport implementation, device test, or architecture decision was made.
ADR-0009 remains accepted; v0.22 remains unbuilt. Recommendations below are engineering
judgments, separate from upstream capabilities and behavior verified in this repository.

**Yes. Tesseract can remove both separate Tailscale apps.** It needs an embedded networking
component on each device and a native mobile request layer. The existing Vault, HTTP handlers,
pairing approval, device tokens, and sync rules can largely stay.

The user clarified the requirement on 2026-10-02: remove Tailscale's proprietary services and
require no separate Tailscale login. Embedding tsnet against Tailscale's hosted service fails
that requirement. The comparison and embedding analysis below remain technical references,
not the selected direction.

**The revised recommendation is to prototype iroh with Tesseract-owned QR pairing.** This
replaces Tailscale connectivity entirely. Each device creates its own key locally; users scan
the desktop's QR and approve the phone. No Tailscale account, API, control server, or DERP
service belongs in the resulting design.

Use replaceable relay and lookup infrastructure. A Tesseract-operated deployment of the
open-source services would keep network enrollment inside the product and allow a self-hosted
option later. Hosted infrastructure from another provider is a separate operating choice;
removing Tailscale does not itself require rejecting every hosting provider. Android build
work, relay cost, and device reliability still need a prototype.

| Requirement | Embedded Tailscale with hosted control | iroh |
|---|---|---|
| One Tesseract installation per device | Yes, including bundled native components | Yes, including bundled native components |
| No separate VPN app or Android VPN slot | Yes, when using an app-owned userspace stack | Yes, using ordinary app networking |
| Remote reach behind home and carrier NAT | Tailscale traversal and relay infrastructure | iroh traversal and configured relays |
| No Tailscale login | No, unless another controller/enrollment design replaces it | Yes, endpoint keys identify peers |
| No infrastructure operated by the user | Yes, with Tailscale hosting | Yes, with hosted lookup and relays |
| No third-party infrastructure dependency | No | No, unless connectivity is limited or infrastructure is self-hosted |
| Access while the laptop sleeps | No | No |
| Existing sync and conflict rules | Retain | Retain, adapting transport framing |

The userspace design comes from [tsnet's documented model](https://tailscale.com/docs/features/tsnet).
Iroh supplies authenticated, encrypted QUIC connections with direct and relay paths, as described
in its [introduction](https://docs.iroh.computer/). These are upstream capabilities, not results
from a Tesseract prototype.

What Tesseract currently does

The desktop is Tauri 2 with Rust, Tokio, and axum 0.7. Mobile is Expo 56 with React Native 0.85
and existing Kotlin native code. Android is the current target; iOS is explicitly parked in
[WHATS_LEFT.md](../../WHATS_LEFT.md). This assessment prioritizes Windows and Android.

| Verified location | Current behavior | Migration consequence |
|---|---|---|
| [server/mod.rs](../../apps/desktop/src-tauri/src/server/mod.rs), `detect_tailscale_addr` | Runs `tailscale ip -4`, then scans `100.64.0.0/10` interfaces | Embedded nodes need their own status API; no OS interface need exist |
| Same file, `choose_bind` and `bind_and_serve` | Binds the OS TCP listener to the Tailscale address, or all IPv4 interfaces with LAN fallback | A userspace address cannot be substituted into the existing OS bind call |
| [pairing.rs](../../apps/desktop/src-tauri/src/pairing.rs), `pairing_info` | QR contains `tsAddr`, `lanAddr`, port, Vault ID, and a one-use code | Version the payload and carry the embedded endpoint's address and trusted identity |
| [client.ts](../../apps/mobile/src/api/client.ts), `resolveBaseUrl` | Uses ordinary HTTP fetch; tries Tailscale, stored LAN, then mDNS | Every Vault request must use the new transport, including health, pair, and unpair |
| Same file and [search/mod.rs](../../apps/desktop/src-tauri/src/search/mod.rs) | Both ends refuse remote semantic search when LAN fallback is enabled | Replace the old privacy gate only after all permitted network paths are encrypted |
| [server/handlers.rs](../../apps/desktop/src-tauri/src/server/handlers.rs), `pair` | Desktop approval waits up to 90 seconds | Native client/proxy timeouts must preserve this; mobile currently allows 100 seconds |
| Same file and [use-command-channel.ts](../../apps/mobile/src/api/use-command-channel.ts) | Commands use a 25-second HTTP long poll, foreground only | Preserve cancellation, reconnect, presence, and revocation behavior |
| [pipeline service](../../apps/mobile/modules/pipeline-service/android/src/main/java/expo/modules/pipelineservice/PipelineForegroundService.kt) | A non-sticky Android `dataSync` foreground service supports pipeline work | This is not an existing always-on transport service |

No Tailscale SDK appears in the desktop Cargo manifest or mobile package manifest. Current
integration discovers and uses an externally installed node. Tesseract itself supplies the
Vault protocol, device authorization, data reconciliation, and offline capture.

**The existing LAN fallback sends readable HTTP and bearer tokens.** Removing Tailscale and
turning that fallback on would remove the remote route and expose network traffic. Keep it off
until authenticated encryption covers the LAN path. The planned
[v0.22 transport work](../plans/v0.22-encrypted-transport.md) addresses this; it has not shipped.

Embedding Tailscale

This section evaluates the original installation-only goal. Its default hosted enrollment
does not meet the clarified requirement. Only the Headscale variant discussed below can
retain this open-source client engine while replacing Tailscale's proprietary services.

Tailscale's open components include its core client and DERP relay server. Its hosted
coordination server is proprietary; Windows and Apple GUI code is not the component needed
here. See [Tailscale's open-source description](https://tailscale.com/opensource).

The core uses [BSD-3-Clause](https://github.com/tailscale/tailscale/blob/main/LICENSE), allowing
redistribution and modification subject to its notice and endorsement conditions. Preserve
license notices and dependency licenses. Access to the hosted service is separately governed
by [service terms](https://tailscale.com/terms). An open-source code license does not grant an
unlimited hosted-service entitlement or permission to present Tailscale's branding as ours.

| Component | Evidence today | Tesseract judgment |
|---|---|---|
| Go `tsnet` | Official embedded userspace node API, with dial/listen and enrollment | Preferred Tailscale engine to evaluate |
| `libtailscale` | C wrapper around tsnet; static/shared builds; POSIX-style descriptors | Useful reference or Android candidate; not a ready Windows integration |
| `tailscale-rs` | Pre-1.0; TCP/UDP and some direct connections implemented; mobile unsupported | Do not make it the current Windows/Android production foundation |
| Full Android Tailscale client | Open source, built around its VPN application | Do not fork the entire client for Tesseract-only traffic |

Upstream `libtailscale` still has an open
[Windows support issue](https://github.com/tailscale/tailscale/issues/7649), and its current
[Go source](https://github.com/tailscale/libtailscale/blob/main/tailscale.go) imports Unix APIs.
Its [C header](https://github.com/tailscale/libtailscale/blob/main/tailscale.h) describes
socketpair/file-descriptor plumbing. Linking this wrapper into Windows Tauri is not a supported
drop-in route. A separate Go executable using tsnet avoids that C wrapper. A custom C ABI is
another option, but then Tesseract owns the ABI, lifetime, and cancellation code.

The current [tailscale-rs README](https://github.com/tailscale/tailscale-rs) lists Windows x86_64,
Linux, and macOS support, explicitly excludes Android and iOS, and warns about compatibility
changes and incomplete NAT traversal. It now supports direct connections in many cases.
The earlier research's claim that all traffic goes through DERP is outdated. Its present
limitations also include automatic key rotation and Tailnet Lock. Reassess it later instead
of choosing it solely because the desktop is Rust.

Reference Tailscale arrangement for the original installation-only goal:

| Part | Proposed responsibility |
|---|---|
| Windows app | Starts and stops a bundled Go tsnet helper with Tesseract; displays enrollment and connection state |
| Desktop helper | Owns its tailnet node, accepts only Tesseract traffic, forwards streams to Rust through a protected local connection |
| Rust server | Keeps the axum routes, Vault access, device tokens, pairing approval, and sync semantics |
| Android app | Owns a small Kotlin Expo module around a Go bridge, through gomobile or a tested JNI/C integration |
| Mobile native client | Dials through embedded tsnet and handles JSON, files, timeouts, and cancellation |
| Hosted Tailscale | Coordinates nodes and provides relay fallback |

The helper is part of Tesseract's installer and lifecycle. Users do not install, configure, or
update another app. Prefer this on Windows over starting with a Rust/Go in-process integration.
The existing application already supervises native subprocesses, although networking needs its
own restart and shutdown rules.

Use tsnet's listener for the private `7414` endpoint. Expose axum only through the protected
local handoff and, if retained, a separately authenticated encrypted LAN listener. Do not bind
axum to `0.0.0.0` merely to make forwarding work. An internal loopback connection is possible,
but loopback alone is not authorization. Restrict the handoff to the helper with an ephemeral
secret or suitable OS IPC permissions, including the otherwise public pairing route.

Keep the HTTP contract first. A transparent stream bridge can preserve planned pinned TLS
through to Rust. A reverse proxy is also possible, but then its TLS termination and forwarding
trust must be specified. In either design, preserve the actual peer identity for pairing
approval and throttling. Today both depend on axum `ConnectInfo<SocketAddr>`; a naive proxy
would make every phone appear to be localhost. Never trust caller-supplied forwarding headers.

On Android, ordinary React Native `fetch` cannot reach a userspace node merely because the node
exists in the same app. Use a dedicated native transport. An authenticated SOCKS bridge feeding
that dedicated HTTP client is an option; it is not a global proxy configuration for all fetches.
Keep AI model downloads and update requests on their existing public HTTPS clients.

This design does not use Android `VpnService`, so it does not occupy the VPN slot. That is
different from forking Tailscale's VPN app. Android permits only one active VPN service per
user/profile, documented in its [VPN guide](https://developer.android.com/develop/connectivity/vpn).
An unrelated active VPN can still block or alter Tesseract's underlying network access; test
coexistence rather than promising universal compatibility.

Enrollment remains a real task. Each embedded installation becomes a new tailnet node, distinct
from the currently installed Tailscale app. Tesseract opens the Tailscale login URL in the
system browser, watches enrollment status, then proceeds to Vault QR pairing. Joining the
tailnet and gaining access to a Vault are separate operations. The documented
[tsnet enrollment flow](https://tailscale.com/docs/features/tsnet/how-to/create-basic-tsnet-app)
also supports auth keys, but interactive login is the better default for personal devices.

Persist node state in private per-installation storage. Use separate identities on desktop and
phone; do not package or clone node state through Vault backups. Keep state across ordinary app
upgrades. Treat reset, reinstall, logout, device removal, and expired credentials as different
events. The [tsnet server API](https://tailscale.com/docs/reference/tsnet-server-api) exposes
persistent state configuration, lifecycle, and a custom control-server URL.

Never ship a reusable enrollment key or an OAuth client secret inside a distributed app.
Never enroll every Tesseract user into the developer's personal tailnet. Keep per-user network
isolation and the existing per-Vault device-token checks. A paired phone being revoked must
lose Vault access even if its Tailscale node remains online.

Replacing Tailscale with iroh

Iroh identifies endpoints by public key. That identity fits a QR containing the desktop's
trusted endpoint ID, Vault ID, one-use code, and route hints. A matching endpoint proves which
transport peer answered; Tesseract's token still determines whether that phone may use the
Vault. Learning an endpoint ID does not grant Vault access.

The current [compatibility matrix](https://docs.iroh.computer/compatibility) covers Windows,
Android, and iOS. Its [FFI project](https://github.com/n0-computer/iroh-ffi) provides Kotlin and
Swift bindings around the Rust core under MIT/Apache-2.0. The
[Kotlin documentation](https://docs.iroh.computer/languages/kotlin) says Android needs source
builds; the published Maven artifact does not cover Android out of the box. No ready Expo
integration was established in this research. Budget for Rust/NDK builds, ABI packaging, and
a maintained Expo module.

Proposed integration:

1. Embed an iroh endpoint in the Rust desktop and a native endpoint in Android.
2. Persist endpoint keys securely. Include the desktop identity in a versioned QR and verify
   it before sending the pairing code or token.
3. Retain HTTP request semantics over an explicitly defined reliable stream adapter. Iroh's
   QUIC transport does not automatically provide HTTP/3 or make axum accept its streams.
   Specify framing, stream lifetime, cancellation, and limits. Avoid rewriting sync as part
   of this experiment. See [iroh's QUIC model](https://docs.iroh.computer/protocols/using-quic).
4. Keep desktop approval, per-phone tokens, conflicts, tombstones, attachment IDs, and command
   polling. Bind peer keys to approved devices if useful, without dropping token revocation.
5. Use configured lookup and relays for changing networks. Retain an encrypted local path
   that can reconnect after both apps restart with no internet.

An endpoint ID proves identity but is not a route. Iroh's
[address lookup](https://docs.iroh.computer/concepts/address-lookup) uses signed records;
defaults use Pkarr publishing with DNS/HTTPS resolution. DHT and mDNS are additional options.
A QR carrying yesterday's addresses alone will not survive every network or relay change.
Choose whether Tesseract uses hosted lookup, explicit relay hints, local discovery, or a
combination. A local discovery response may suggest an address; it must never replace the
trusted identity from pairing.

**Free public iroh relays are not the production plan.** Upstream
[relay guidance](https://docs.iroh.computer/add-a-relay) recommends production deployments use
authenticated shared relays, dedicated relays, or self-hosted relays. A personal experiment
can accept the public service's limitations. A shipped feature needs a declared operating
choice. Relay operators still observe connection metadata and traffic volume; encrypted Vault
content is a separate privacy property.

| Hosted option, checked 2026-10-02 | Published terms relevant here |
|---|---|
| Tailscale Personal | Free for personal use, six users and unlimited user devices; distinguish this from a commercial rollout |
| iroh Community | Free public relays, rate-limited, no uptime guarantee |
| iroh Pro | USD 19/month; shared relays, 5 MB/s rate limit, 100 GB included egress |
| iroh Dedicated | USD 199/month/region as an add-on to Pro; 250 GB included egress |
| Self-hosted infrastructure | Hosting, bandwidth, monitoring, upgrades, and incident handling become ours |

Sources: [Tailscale pricing](https://tailscale.com/pricing),
[iroh pricing](https://www.iroh.computer/pricing). These are dated service prices, not a
Tesseract cost estimate. Direct transfers do not imply that all users will avoid relay costs.
Measure forced-relay behavior and actual bytes. Paid relay access also needs safe credential
delivery; do not embed a project-wide relay secret in the APK. A commercial account-free
experience can require a small token-issuing service even though peers use key identities.

Other alternatives

| Alternative | What it solves | Why it is not my first choice here |
|---|---|---|
| Pinned HTTPS on LAN only | Removes both Tailscale installations with the least new infrastructure | No away-from-home access; viable if delayed home sync is enough |
| Headscale plus embedded clients and own DERP | Can retain open-source Tailscale networking without Tailscale-hosted login or coordination | Requires app-owned enrollment, controller operations, relay operations, and native bridges |
| Embedded WireGuard | Supplies an encrypted tunnel | Does not by itself supply Tailscale's enrollment, discovery, roaming coordination, and relay fallback |
| WebRTC data channels | Encrypted peer connections, NAT traversal, and browser compatibility | Adds signaling/TURN decisions and a data-channel adapter; browser connectivity is not the current requirement |
| libp2p | Peer identities, transports, relay protocols, and hole punching | More protocol configuration than this two-device HTTP application needs |
| A custom public relay with outbound connections | Straightforward reachability when direct connections are unavailable | Always-on operations and bandwidth cost; retain endpoint-authenticated encryption through the relay |
| Bundle the full Tailscale service/VPN app | Hides some installation steps | Retains system service/VPN permissions and maintenance; it does not provide the desired app-only design |

The comparisons use [Headscale's feature list](https://headscale.net/stable/about/features/),
[WireGuard's embedding guide](https://www.wireguard.com/embedding/),
[WebRTC's signaling and ICE documentation](https://webrtc.org/getting-started/peer-connections),
and [libp2p's hole-punching design](https://docs.libp2p.io/concepts/hole-punching).
The preference ranking is specific to Tesseract. Headscale alone does not remove client apps;
Headscale with embedded clients can. It is a viable second choice under the clarified
requirement, provided Tesseract owns enrollment and does not depend on Tailscale services.
Its controller still conflicts with ADR-0009's current decision to avoid operating an
always-on coordination host.

Removing vendor dependencies deliberately

Iroh's default configuration uses n0-operated relays and address lookup. Replacing Tailscale
with those defaults removes Tailscale, but it does not create infrastructure independence.
For the proposed Tesseract-operated design, configure explicit relays and either our own
lookup service or a route-hint strategy with a defined update mechanism. Iroh permits
self-hosted DNS/Pkarr lookup and a minimal configuration without default lookup or relays.
See [iroh's lookup configuration](https://docs.iroh.computer/connecting/dns-address-lookup).

The user-facing flow stays inside Tesseract: install, scan, approve, sync. Relay admission
can use device credentials provisioned by Tesseract without requiring another service login.
That admission design needs abuse controls and recovery behavior; the Vault pairing code
must not become a permanent relay password. A relay forwards encrypted traffic while still
seeing connection metadata, as documented in
[iroh's security model](https://docs.iroh.computer/concepts/security-privacy).

Headscale requires the same care. Its default DERP map uses Tailscale-operated relays.
Replacing the controller alone therefore leaves a Tailscale dependency. Configure our own
DERP map and relay, remove the default map URL, and audit the embedded client for telemetry,
update checks, and other external endpoints. Headscale documents this in its
[DERP configuration](https://headscale.net/stable/ref/derp/). App-owned enrollment would need
an authenticated provisioning flow; never place controller administrator credentials in
the phone app.

Reliable remote connectivity across arbitrary home and carrier NAT still requires reachable
infrastructure for the cases that cannot connect directly. Users need not run that
infrastructure themselves. Tesseract or a hosting provider can operate it. Hosting budget,
bandwidth limits, outages, and abuse handling then become product responsibilities. This
operating choice must be reconciled with ADR-0009 before implementation.

What must survive either migration

- Encrypt and authenticate every network route. Never retry a wrong peer identity through
  plain HTTP. Keep network failure, peer mismatch, expired network enrollment, and revoked
  Vault authorization distinct.
- Keep one-use pairing codes, explicit desktop approval, hashed per-device tokens, and
  `revoked_at IS NULL` checks. Network membership is not Vault authorization.
- Stream attachments by native file path. Do not move a 200 MB payload through JavaScript as
  base64. Preserve partial-transfer cleanup and safe retry behavior.
- Preserve the 25-second command poll and the longer pairing approval window. Cancellation
  must release underlying native work, not only reject a JavaScript promise.
- Start networking for useful work and stop it when disabled. Windows logout, desktop sleep,
  detached Vault storage, Android force-stop, and process death remain real interruptions.
- Reconnect after Wi-Fi/cellular changes with bounded retry. Persist the data queue before
  network work. A transport must never become a prerequisite for local capture.
- Restrict embedded listeners and dial targets. Do not accidentally give the WebView or
  JavaScript a general proxy into every service on the tailnet.
- Review logs and diagnostics for tokens, login URLs, private keys, and Vault content. Ship
  pinned dependency versions and native security updates through Tesseract releases.

Android lifecycle work is required for both choices. The current foreground service uses
`dataSync`, a two-hour wake-lock ceiling, and `START_NOT_STICKY`; it resumes persisted work on
the next launch after process death. It does not establish unlimited background connectivity.
For apps targeting Android 15 or higher, Android limits background `dataSync` foreground
services to six hours per 24-hour period, subject to the documented foreground reset behavior.
Implement timeout handling and obey start restrictions. See
[Android's foreground-service timeout rules](https://developer.android.com/develop/background-work/services/fgs/timeout).

Keep the current foreground-only desktop command channel initially. Always-on phone wakeup
would be separate work involving OS scheduling or push infrastructure. Future iOS support
needs its own suspension and reconnect validation; Swift bindings alone do not solve it.

How to proceed

1. **Freeze acceptance requirements.** Windows plus Android; no separately installed network
   app; no Tailscale account or proprietary service dependency; remote sync; no router
   configuration; preserved offline capture and device revocation. A recurring infrastructure
   budget and hosting ownership remain operating choices.
2. **Run a narrow iroh prototype.** Prove the Android source build, Windows endpoint, QR
   identity exchange, and intended relay/lookup configuration. Disable external Tailscale
   apps. Use a disposable Vault. A proposed timebox is two to four engineering days for the
   initial feasibility spike, not a delivery promise.
3. **Prove the difficult requests.** Pair with approval, perform a health request, transfer
   files above 50 MB and near 200 MB, and hold/cancel the 25-second poll. Measure direct and
   forced-relay routes, memory, battery, and time to reconnect.
4. **Choose from results.** Adopt iroh if Android packaging, connectivity, and relay operations
   pass. If it fails, evaluate embedded tsnet with Headscale, our own DERP, and Tesseract-owned
   enrollment. Pinned LAN HTTPS is the limited fallback if remote infrastructure is declined.
   Retaining Tailscale-hosted login does not satisfy the requirement.
5. **Write the architecture decision.** Amend ADR-0009 through a new decision. Reconcile
   v0.22 and reserved ADR-0033 before changing code. At this snapshot, 0049 is the next free
   ADR number; verify again when implementation starts.
6. **Implement a dedicated Vault transport.** Give it explicit connection, request, file
   transfer, cancellation, status, and shutdown responsibilities. Route health, pairing,
   unpairing, search, sync, and commands through it. Update shared payloads and UI together.
7. **Migrate pairing deliberately.** Embedded Tailscale creates new addresses; iroh creates
   endpoint identities. Prefer a versioned QR and explicit re-pairing for the first rollout.
   Never learn a new trusted key from an unverified connection. Preserve queued captures.
8. **Release after device verification.** Keep the existing installation available during
   development. Retire the old requirement after the new path passes. Avoid shipping two
   permanent transports unless their maintenance cost is justified.

The v0.22 security goals remain useful whichever route wins. Embedded Tailscale can still use
its proposed pinned HTTPS. Iroh can supply peer-authenticated encryption through its own
transport; that would require rewriting the plan's literal HTTPS/certificate requirements.
Keeping a conventional LAN HTTP API still requires its own pinned TLS. An encrypted iroh
remote connection does not protect a second cleartext LAN listener.

Do not copy v0.22's old migration number into implementation. Its planned `0016` predates
migrations already in the repository. Allocate the actual next migration after inspecting the
schema then. Likewise, change semantic-search gating on both ends; changing only the phone
would leave the desktop refusing requests.

Minimum evidence before adoption

| Check | Required result |
|---|---|
| Clean Windows and Android installation | Connectivity works without the external Tailscale apps; no VPN permission for the userspace design |
| Fresh pairing with Tailscale services blocked | No Tailscale login or endpoint dependency; repeat with an already-paired device after restart |
| Custom relay and lookup configuration | No silent fallback to unselected vendor endpoints; verify outbound connections and DNS queries |
| Phone on mobile data, desktop behind home NAT | Pairing, sync, files, and search work |
| Direct UDP blocked | Relay works; latency and file throughput are recorded |
| Both devices restart with internet unavailable | The chosen encrypted LAN fallback reconnects; failure must be explicit if this requirement is dropped |
| Desktop sleep/wake and Wi-Fi/cellular changes | Queue survives; requests reconnect without duplicate effects |
| Wrong desktop key or certificate | Request fails before sending pairing secrets or tokens; no downgrade |
| Revoked device | All Vault access fails even while network enrollment remains valid |
| App update and reinstall | Updates preserve identity; reinstall has a defined enrollment/re-pair flow |
| Foreground/background, force-stop, battery saver | Work stops or resumes as designed; no promise of indefinite background operation |
| Listener and local proxy inspection | No unexpected LAN exposure; local handoff requires authorization; peer attribution remains correct |
| Large files and command cancellation | Bounded memory; cancellation closes native work; retry does not corrupt data |
| Controller/lookup/relay outage | Clear diagnosis, bounded retries, and local capture remain available |

Measure the existing external-Tailscale path first. Compare identical files and networks.
No app-size, battery, throughput, or completion-time numbers were measured in this research.
Most production work is in packaging, lifecycle, pairing migration, failure handling, and
device testing. Budget in weeks after the prototype, not as a dependency swap.

Corrections to the September research

The earlier [TAILSCALE_RESEARCH.md](TAILSCALE_RESEARCH.md) remains a dated snapshot. This review
supersedes its integration recommendation where they differ:

- `tailscale-rs` now reports some direct connections. Its Android/iOS gap remains decisive.
- `libtailscale` is not a ready Windows library. The tsnet helper avoids that specific blocker.
- Iroh's official Kotlin support still entails Android source builds.
- Iroh's public relay service is a prototype option, not the default production recommendation.
- Embedding can remove separate installations, but the user's clarified requirement excludes
  Tailscale-hosted enrollment. Iroh is now the first prototype; Headscale plus embedded clients
  and independent relays is the alternative that retains Tailscale's open-source engine.
- The next free ADR is currently 0049, not the older note's 0047.

Unresolved by documentary research: the iroh Android packaging and stream adapter in this app,
reliable reconnect on the user's phone and carrier, native memory and battery costs, and
the infrastructure operating model. Those are the prototype's questions. None
blocks the architectural feasibility finding; each blocks a claim that this is ready to ship.
