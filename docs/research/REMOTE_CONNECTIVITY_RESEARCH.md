# Remote connectivity without a second app: T3 Code, iroh, and the fallbacks

Researched 2026-10-15. Follows [TAILSCALE_RESEARCH.md](TAILSCALE_RESEARCH.md) (2026-09-25) and
[EMBEDDED_CONNECTIVITY_RESEARCH.md](EMBEDDED_CONNECTIVITY_RESEARCH.md) (2026-10-02) and records
only what changed or was newly checked. Research only: no code, no device test, no decision.
ADR-0009 still settles the transport; v0.22 is unbuilt; the next free ADR is 0055.

"Observed" means a primary source, release artifact or upstream source file says so.
"Inferred" means an engineering conclusion drawn from those. Prices are USD, checked 2026-10-15.

## Short answer

1. **T3 Code does not use Tailscale or peer-to-peer for its remote access.** T3 Connect is a
   Cloudflare Tunnel that the app downloads and runs itself (`cloudflared`), plus a T3/Clerk
   account on both ends. Its separate direct mode shells out to an installed `tailscale`
   exactly like Tesseract does today. The tunnel idea fits poorly: it needs an account, it
   publishes the server on a public hostname, and Cloudflare terminates TLS and can read the
   traffic. Two smaller ideas are worth borrowing (section 1).
2. **iroh got easier since 2026-10-02.** There is now an official prebuilt Android AAR on
   Maven Central, so the phone no longer needs a Rust/NDK source build for a prototype, and a
   third-party crate (`iroh-http-core`) already serves HTTP over iroh with the peer's key
   attached to each request. The existing axum 0.7 routes can stay (section 2).
3. **A relay is still required, but it can be ours and small.** `iroh-relay` runs on a
   conventional VPS (not Cloudflare Workers). With the desktop's EndpointId and the relay URL
   in the pairing QR, no n0 lookup service is needed at all (section 3).
4. **If iroh fails, the best fallback is our own outbound WebSocket relay carrying Noise
   ciphertext**, then WebRTC. Headscale, tsnet, tailscale-rs, libp2p, Holepunch, Veilid and
   ngrok all rank lower (section 5).

The recommendation from the 2026-10-02 note stands, with a cheaper prototype: **prototype
iroh first**, using the official AAR on the phone and `iroh-http-core`'s pattern on the
desktop. The one open choice is who runs the relay (section 6).

## 1. How T3 Code does remote access

Checked against [`pingdotgg/t3code@ec1313c8`](https://github.com/pingdotgg/t3code/tree/ec1313c8f8333292506f05a355bb72d308a455d8).
T3 Code is TypeScript: a Node server, an Electron desktop, an Expo/React Native phone app, and a
Cloudflare Worker "relay". MIT licensed.

**Observed: the T3 Connect path.**

| Step | What happens | Source |
|---|---|---|
| Sign in | Host and phone sign in to the same T3 account (Clerk). The phone lists the account's environments; there is no QR in this path. | `docs/user/remote-access.md:6-31`, `apps/mobile/src/features/cloud/ConnectOnboardingRouteScreen.tsx:19-55` |
| Tunnel | T3's relay Worker creates a named Cloudflare Tunnel through Cloudflare's API, a proxied CNAME to `<tunnel-id>.cfargotunnel.com`, and an origin of `http://127.0.0.1:<port>` | `infra/relay/src/environments/ManagedEndpointProvider.ts:1020-1201` |
| Connector | The app downloads `cloudflared` (pinned `2026.10.0`, SHA-256 checked, asks first), then runs `cloudflared tunnel --no-autoupdate ... run` with the token in the environment | `packages/shared/src/relayClient.ts:26-31`, `:443-620`; `apps/server/src/cloud/ManagedEndpointRuntime.ts:527-597` |
| Traffic | Phone talks HTTPS/WSS to the tunnel hostname. The relay Worker is not in the data path, except for automation webhooks. | `docs/internals/t3-connect.md:3-25` |
| Auth | The relay checks the account link and signs a short-lived request; the host issues a two-minute bootstrap credential bound to the phone's DPoP key; the phone swaps it at the host for a scoped session token the relay never sees | `infra/relay/src/environments/EnvironmentConnector.ts:574-703`, `apps/server/src/cloud/CloudLink.ts:1540-1715` |

**Observed: the other paths.** `t3 pair` shows a one-time QR for LAN use
(`apps/server/src/cli/pair.ts`). The Tailscale option runs an external `tailscale` /
`tailscale.exe`, reads `tailscale status --json` and calls `tailscale serve`
(`packages/tailscale/src/tailscale.ts`). No tsnet, iroh or WebRTC anywhere.

**Inferred: what this means for Tesseract.**

- It removes the phone's VPN app, but replaces it with an account, T3's hosted control plane
  (Workers, Durable Objects, Clerk, PlanetScale) and Cloudflare. `relay.t3.codes` is T3's
  service, not something Tesseract can call.
- Public TLS ends at Cloudflare's edge, so Cloudflare can read Vault requests unless Tesseract
  adds its own encryption inside. Pointing a tunnel at port 7414 as it is today would also put
  the Vault API on a public hostname, protected only by the bearer token.
- Cloudflare's own docs add two blockers for us: a production tunnel needs a Cloudflare
  account and a domain, and the edge caps request bodies at 100 MB on Free/Pro.

Worth borrowing whatever transport wins:

- **A supervised, checksum-verified network sidecar.** Download or bundle a pinned binary,
  verify its hash, start and stop it with the app. Tesseract already supervises
  `llama-server` and `whisper-server` this way.
- **A proof-of-possession bootstrap.** The pairing grant is short-lived and bound to a key the
  phone generates, and the long-lived token is minted by the desktop itself. Tesseract's
  one-use code plus desktop approval already does the same job; binding the token to the
  phone's iroh EndpointId (section 2) is the iroh equivalent.

## 2. iroh: what changed

| Topic | 2026-10-02 note | 2026-10-15, observed |
|---|---|---|
| iroh core | 1.0 | `iroh` 1.3.0, released 2026-09-28 |
| Android | Source builds only | Official prebuilt `computer.iroh:iroh-android:1.1.0` on [Maven Central](https://repo1.maven.org/maven2/computer/iroh/iroh-android/maven-metadata.xml) (checked directly). The [official Android example](https://github.com/n0-computer/hello-iroh-ffi/blob/3249baad34fd400005c5397f021677fc2ea1671a/kotlin-android/README.md) needs no Rust or NDK. The Kotlin guide still says source builds; it is stale. |
| React Native | None found | `react-native-iroh` 0.2.2 (Nitro/JSI, builds Rust inside Gradle, one maintainer, 0.x, pins iroh 1.0.3). Usable for a spike, not a foundation. No `expo-iroh` exists. |
| HTTP over iroh | "Write a stream adapter" | `iroh-http-core` 0.6.2: hyper 1 HTTP/1.1, one request per QUIC bi-stream, takes a Tower service, puts the peer's authenticated `RemoteNodeId` in request extensions, 60 s default timeout |

**Android caveats (observed).** The 1.1.0 AAR predates iroh-ffi's 16 KiB page-alignment fix
([iroh-ffi#285](https://github.com/n0-computer/iroh-ffi/issues/285), still open). Google
requires 16 KiB support for Play updates targeting API 35+ from 2027-02-01. The AAR bundles
iroh 1.0.2, behind the desktop's 1.3.0. Size: the arm64 `libiroh_ffi.so` is 6.0 MB compressed,
14.0 MB installed, plus about 0.5 MB for JNA. Android tears down the endpoint's sockets when the
app is backgrounded unless a foreground service owns it, the same limit the 2026-10-02 note
described.

**Inferred: Android route.** Wrap the official AAR in one of the existing Kotlin Expo modules
(call `IrohAndroid.installAndroidContext` first, keep the secret key in encrypted storage).
Treat the AAR as prototype-only until a 16 KiB build exists, or build a narrow crate ourselves
with `cargo-ndk` + UniFFI exposing only endpoint lifecycle, connect, streams and
`network_change()`. Keep request bodies and file streaming in Kotlin so 200 MB never crosses the
JS bridge as one buffer.

**Desktop route.** Observed: axum 0.7's `axum::serve` only takes a `tokio::net::TcpListener`;
axum 0.8 takes any `Listener`. Inferred: stay on 0.7 and drive hyper 1's HTTP/1 connection
directly over each iroh bi-stream, as `iroh-http-core` does, calling the existing `Router` as a
Tower service through a small body adapter. Use one ALPN (for example `tesseract/http/1`) and
one long-lived connection with a stream per request, so the 25-second long poll and a file
transfer don't block each other. Raise the 60 s timeout for file routes.

**Peer identity.** Observed: `Connection::remote_id()` returns the cryptographically
authenticated EndpointId. Inferred: store the phone's EndpointId on its device row at approval
and require both the key and the bearer token on every request. The key replaces the caller IP
that `POST /pair`'s approval dialog shows today. It never replaces the token, and the
`revoked_at IS NULL` filter stays.

## 3. Relay and discovery

**Observed.**

- `iroh-relay` 1.3.0 ships as a binary and the `n0computer/iroh-relay` container. It needs a
  public IP, a DNS name and a TLS certificate (ACME on TCP 80 and 443). UDP 7842 for QUIC address
  discovery is optional. It supports endpoint allowlists, an HTTP auth callout and shared bearer
  tokens, so strangers can be kept off it. It stores no data.
- Cloudflare Workers can't host it: they make outbound TCP only and have no UDP listener. Fly.io
  can, but public UDP needs a dedicated IPv4 ($2/month) and a special bind address.
- iroh 1.3.0 can run with no lookup service (`clear_address_lookup()`), dialling an
  `EndpointAddr` made of the endpoint ID plus relay URLs and any direct addresses.
- n0's plans: Community is free with no auth, a variable rate limit and no uptime promise. Pro is
  $19/month with a 5 MB/s cap (a 200 MB file takes at least 40 s). Dedicated is $199/month per
  region on top of Pro.

**Inferred.**

- The QR carries the protocol version, the desktop EndpointId, one stable relay URL and the
  one-use code. On the LAN, mDNS finds the direct address. Away from home, iroh dials through the
  relay and hole-punches to a direct path when it can. No Pkarr/DNS server and no DHT.
- One small VPS near India or Singapore (512 MB is a conservative start) is enough for one user.
  A fully relayed 200 MB transfer costs about 0.2 GB of egress; direct transfers cost almost
  nothing. Lower the relay's key cache from its million-client default and keep metrics (TCP
  9090) private.
- For a personal prototype, n0's free Community relay is fine and needs no server.

## 4. Will it go direct on Indian networks?

**Observed** ([APNIC](https://stats.labs.apnic.net/ipv6/IN), 30-day): IPv6-capable share is
about 96% on Jio (AS55836), 89% on Airtel mobile (AS45609) and 77% on Airtel broadband (AS24560).
It is much lower on some home ISPs: ACT about 43%, Excitel about 9%, Hathway under 1%. iroh
1.3.0 gathers IPv6 candidates and prefers a working IPv6 path. RFC 6092 home gateways still
drop unsolicited inbound IPv6, so a hole punch is needed even over IPv6.

**Inferred.** IPv6 removes carrier NAT from the picture for most Jio and Airtel phones, which
should help direct connections. It doesn't guarantee one, and no published data measures
hole-punch success on Indian carriers. n0's "about nine in ten direct" is a global vendor claim.
The relay is what makes sync available; a direct path only makes it faster and cheaper. Measure
on the real phone: Jio and Airtel data against the home connection, Wi-Fi ↔ mobile switches,
and an IPv4-only home link.

## 5. Other options, ranked against iroh

| Rank | Option | Why it ranks here |
|---:|---|---|
| — | **iroh** (baseline) | One Rust stack doing keys, QUIC, hole punching and relay fallback; official Android AAR |
| 1 | **Own WebSocket rendezvous + ciphertext relay with Noise** | Both ends dial out, so NAT never matters. Pin the desktop's Noise static key in the QR (`Noise_IK_25519_ChaChaPoly_BLAKE2s`, Rust `snow` 0.10). A Cloudflare Durable Object is free on the free tier ($5/month paid minimum) with no bandwidth charge and a 32 MiB message cap, so files go in about 60 KiB frames. It never goes direct, and the framing, resume and abuse limits are ours to write. |
| 2 | **WebRTC data channels** | Direct paths with standard ICE. `react-native-webrtc` 124.0.7 has an Expo 56 config plugin; Rust side `webrtc-rs` 0.21 (1.0 RC) or `str0m`. Needs signaling, TURN (Cloudflare TURN $0.05/GB after 1 TB free), and chunked SCTP for big files. |
| 3 | Syncthing relay protocol | A good model for an opaque relay, but no Rust/RN client pair, and it never upgrades to direct |
| 4 | Cloudflare Tunnel (T3 Connect's approach) | Account + domain, public hostname, Cloudflare reads plaintext, 100 MB body cap |
| 5 | rust-libp2p | `jvm-libp2p` has no hole punching yet. Rust-on-Android repeats iroh's packaging work with more protocol surface. |
| 6 | Holepunch / Hyperswarm via Bare | A second JS runtime on the phone; the official RN example is experimental and on Expo 55; no Rust desktop side |
| 7 | Headscale + embedded tsnet | Headscale 0.29.5 changes nothing structural. It still needs a control server, our own DERP, a gomobile AAR and enrollment UX. |
| 8 | tailscale-rs 0.6.1 | No Android, no private DERP, incomplete NAT traversal |
| 9 | Veilid 0.5.7, ngrok | Veilid: pre-1.0, Flutter only. ngrok: an account plus $10–20/month. |

IPv6-direct on its own is not an option; it is a candidate path inside iroh or WebRTC.

## 6. What a decision would need

- **Who runs the relay.** n0's free Community relay (no server, no promise), n0 Pro
  ($19/month), or our own `iroh-relay` on a small VPS. Only the last removes every third party
  from the sync path. ADR-0009 rejected running an always-on host for Headscale, so this needs
  an explicit call.
- **Prototype gate** (the 2026-10-02 note's list still applies). Add: Tauri dev build answers
  `/health` through the existing `Router` over iroh; phone gets 200 with a token and 401
  without; same Wi-Fi offline, Jio/Airtel data, and forced relay all work; 200 MB upload; the
  25-second poll survives a Wi-Fi ↔ mobile switch; a wrong desktop key fails before the code
  is sent; release AAB size and 16 KiB alignment checked.
- **Docs once chosen.** A new ADR (0055 or later) amending ADR-0009. Reconcile the v0.22 plan
  and reserved ADR-0033. Update `IMPLEMENTATION_PLAN.md` with the QR payload version, the
  EndpointId column on device rows, and the transport note.

## Sources

T3 Code (commit `ec1313c8f8333292506f05a355bb72d308a455d8`):
[`docs/user/remote-access.md`](https://github.com/pingdotgg/t3code/blob/ec1313c8f8333292506f05a355bb72d308a455d8/docs/user/remote-access.md),
[`docs/internals/t3-connect.md`](https://github.com/pingdotgg/t3code/blob/ec1313c8f8333292506f05a355bb72d308a455d8/docs/internals/t3-connect.md),
[`infra/relay/README.md`](https://github.com/pingdotgg/t3code/blob/ec1313c8f8333292506f05a355bb72d308a455d8/infra/relay/README.md),
[`ManagedEndpointProvider.ts`](https://github.com/pingdotgg/t3code/blob/ec1313c8f8333292506f05a355bb72d308a455d8/infra/relay/src/environments/ManagedEndpointProvider.ts),
[`ManagedEndpointRuntime.ts`](https://github.com/pingdotgg/t3code/blob/ec1313c8f8333292506f05a355bb72d308a455d8/apps/server/src/cloud/ManagedEndpointRuntime.ts),
[`relayClient.ts`](https://github.com/pingdotgg/t3code/blob/ec1313c8f8333292506f05a355bb72d308a455d8/packages/shared/src/relayClient.ts),
[`EnvironmentConnector.ts`](https://github.com/pingdotgg/t3code/blob/ec1313c8f8333292506f05a355bb72d308a455d8/infra/relay/src/environments/EnvironmentConnector.ts),
[`CloudLink.ts`](https://github.com/pingdotgg/t3code/blob/ec1313c8f8333292506f05a355bb72d308a455d8/apps/server/src/cloud/CloudLink.ts),
[`packages/tailscale/src/tailscale.ts`](https://github.com/pingdotgg/t3code/blob/ec1313c8f8333292506f05a355bb72d308a455d8/packages/tailscale/src/tailscale.ts).
[Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/),
[tunnel prerequisites](https://developers.cloudflare.com/tunnel/get-started/),
[upload limits](https://developers.cloudflare.com/support/troubleshooting/http-status-codes/4xx-client-error/error-413/).

iroh:
[iroh v1.3.0](https://github.com/n0-computer/iroh/releases/tag/v1.3.0),
[iroh-ffi v1.1.0](https://github.com/n0-computer/iroh-ffi/releases/tag/v1.1.0),
[Maven `iroh-android`](https://repo1.maven.org/maven2/computer/iroh/iroh-android/),
[hello-iroh-ffi Android example](https://github.com/n0-computer/hello-iroh-ffi/blob/3249baad34fd400005c5397f021677fc2ea1671a/kotlin-android/README.md),
[Kotlin guide](https://docs.iroh.computer/languages/kotlin),
[iroh-ffi#285](https://github.com/n0-computer/iroh-ffi/issues/285),
[Android 16 KiB pages](https://developer.android.com/guide/practices/page-sizes),
[`react-native-iroh`](https://www.npmjs.com/package/react-native-iroh),
[`iroh-http-core`](https://crates.io/crates/iroh-http-core),
[`iroh-h3`](https://github.com/Le-Maz/iroh-h3),
[`iroh-proxy-utils`](https://github.com/n0-computer/iroh-proxy-utils),
[axum 0.7.9 `serve`](https://github.com/tokio-rs/axum/blob/axum-v0.7.9/axum/src/serve.rs),
[axum 0.8.9 `Listener`](https://github.com/tokio-rs/axum/blob/axum-v0.8.9/axum/src/serve/listener.rs),
[self-hosted relay](https://docs.iroh.computer/iroh-services/relays/self-hosted),
[`iroh-relay` source](https://github.com/n0-computer/iroh/tree/v1.3.0/iroh-relay),
[address lookup](https://docs.iroh.computer/concepts/address-lookup),
[iroh pricing](https://www.iroh.computer/pricing),
[Fly.io UDP](https://docs.fly.io/networking/udp-and-tcp),
[Workers sockets](https://developers.cloudflare.com/workers/runtime-apis/tcp-sockets/).

Networks: [APNIC India](https://stats.labs.apnic.net/ipv6/IN),
[Jio AS55836](https://stats.labs.apnic.net/ipv6/AS55836?c=IN&p=1&v=1&w=30&x=1),
[Airtel AS45609](https://stats.labs.apnic.net/ipv6/AS45609?c=IN&p=1&v=1&w=30&x=1),
[Airtel AS24560](https://stats.labs.apnic.net/ipv6/AS24560?c=IN&p=1&v=1&w=30&x=1),
[RFC 6092](https://datatracker.ietf.org/doc/rfc6092/).

Alternatives: [Noise rev 34](https://noiseprotocol.org/noise.html), [`snow`](https://github.com/mcginty/snow),
[UniFFI](https://github.com/mozilla/uniffi-rs),
[Durable Objects limits](https://developers.cloudflare.com/durable-objects/platform/limits/) and
[pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/),
[RFC 8831](https://www.rfc-editor.org/rfc/rfc8831.html),
[Expo `react-native-webrtc` plugin](https://github.com/expo/config-plugins/blob/main/packages/react-native-webrtc/README.md),
[webrtc-rs 0.21](https://webrtc.rs/blog/2026/09/19/announcing-webrtc-v0.21.0.html),
[`str0m`](https://github.com/algesten/str0m),
[Cloudflare TURN](https://developers.cloudflare.com/realtime/turn/faq/),
[Syncthing relay v1](https://docs.syncthing.net/specs/relay-v1.html),
[`jvm-libp2p`](https://github.com/libp2p/jvm-libp2p),
[hello-pear-react-native](https://github.com/holepunchto/hello-pear-react-native),
[Headscale 0.29.5](https://github.com/juanfont/headscale/releases/tag/v0.29.5),
[tailscale-rs 0.6.1](https://crates.io/crates/tailscale/0.6.1),
[`veilid-core`](https://crates.io/crates/veilid-core),
[ngrok pricing](https://ngrok.com/pricing).
