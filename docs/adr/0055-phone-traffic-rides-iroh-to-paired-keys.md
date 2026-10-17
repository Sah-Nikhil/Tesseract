# 0055 — Phone traffic rides iroh, encrypted to the paired keys

**Status:** accepted as the direction (2026-10-17, the user's decisions after
[`E2E_ENCRYPTION_RESEARCH.md`](../research/E2E_ENCRYPTION_RESEARCH.md)). **The transport switch
is conditional:** it takes effect only if the prototype gate in
[`v0.32-iroh-transport.md`](../plans/v0.32-iroh-transport.md) passes. If the gate fails, this ADR
is marked rejected and v0.22 (pinned TLS, ADR-0033 still reserved for it) is the plan again.
**The gate passed on 2026-10-18** (the user's call; evidence in `docs/records/mobile_test.md`
§ v0.32-A), so the transport switch stands and Stage B is built.
Amends [ADR-0009](0009-laptop-only-backend-for-v1.md) (transport order;
one small always-on relay) and [ADR-0032](0032-the-pairing-code-is-not-the-token.md) (a device is
its token **and** its key).

## Context

Every phone → desktop request is plain `http://` with a bearer token. Over Tailscale the link is
encrypted by WireGuard, but Tailscale's coordination server hands out the keys. On the local
Wi-Fi fallback it is readable by anyone on the network (off by default since v0.24.11). The user
asked for traffic that only the paired desktop and phone can read, the way WhatsApp does it.

The research found that the desktop *is* the other endpoint, so there is no server in the middle
to protect against. What's needed is an authenticated, encrypted channel whose trust root is not
held by any middle party. The Signal Protocol solves a different problem: asynchronous delivery
through an untrusted server, with a per-message ratchet. Here it would cost a lot (AGPLv3,
"unsupported outside Signal", no React Native binding) and would break under the phone's ten or
so concurrent request sources. iroh gives an always-on QUIC + TLS 1.3 channel in which both
sides prove an Ed25519 key, and it also solves reachability, which is the reason Tailscale is
there today. The separate connectivity research reached the same recommendation: prototype iroh
before writing any v0.22 code, so that the phone's networking layer is not written twice.

## Decision

**All Vault traffic between the phone and the desktop goes through iroh, and the desktop serves
only paired keys.**

- **One encrypted path, no plain HTTP.** The axum router is served over iroh (HTTP/1.1, one
  request per QUIC stream). The TCP listener on 7414, `choose_bind`, the `_tesseract._tcp` mDNS
  advert, `allowLanFallback`, the cleartext search gate and `usesCleartextTraffic` all go.
- **Tailscale is a secondary path, not a second protocol.** When both devices are on a tailnet,
  the desktop's tailnet address is one of the direct addresses iroh may dial. The traffic is
  still iroh inside WireGuard. Nothing is served outside iroh.
- **The pairing QR stays the trust root.** It carries the desktop's `EndpointId` (its public
  key), a relay URL and direct-address hints. The phone dials that key and nothing else. A future
  account server may help *find* the desktop. It may never silently change which key the phone
  trusts: a changed key means re-pairing, or a verification code compared on both screens.
- **A device is its token and its key.** At `/pair` the desktop records the phone's `EndpointId`
  (`devices.endpoint_id`). Every request needs the token's hash **and** the matching key **and**
  `revoked_at IS NULL`. Unknown keys are refused at the handshake, except while a Pairing Code is
  on screen, and then only `/pair` answers them. Revoking a phone closes its live connections.
  Turning Phone sync off closes them all.
- **Relay.** The prototype uses n0's free public relay. Before a release ships this transport,
  the relay is our own `iroh-relay` on a small VM: Azure for Students credit first, then a
  ~$6/month DigitalOcean droplet in Bangalore, always behind a stable DNS name so moving hosts
  never needs a re-pair. This amends ADR-0009's "no always-on box": the relay is a dumb forwarder
  of ciphertext. It holds no Vault data, does no compute, and losing it delays sync away from home
  without losing anything. It can see IP addresses, timing and byte counts.
- **Identity keys stay on the device.** The desktop's 32-byte secret is OS-protected (Windows
  DPAPI, Mac Keychain) in `app_config_dir`, never in `config.json` or its Vault mirror
  (ADR-0046), and never in a backup. Restoring a Vault on a new machine gives a new key, so phones
  re-pair. The phone's secret is wrapped by a non-exportable Android Keystore key and never
  reaches JavaScript. Recovery tied to a future account (an encrypted key backup fetched after
  login and unlocked by a passphrase only the user holds) is left to the accounts ADR. The key
  file format must leave room for it.
- **Same-Wi-Fi sync with no internet** returns in full in a later sub-phase, through iroh's
  mDNS address lookup (v0.32.3). Until then it works only while the desktop's direct address
  stored from the QR is still valid. Once that address changes, the relay is needed to find the
  desktop again.

## Considered options

- **Signal Protocol (libsignal, Double Ratchet)** — rejected: AGPLv3 and unsupported outside
  Signal, no React Native binding, ratchet state breaks under concurrent requests and Android
  process death, and its extra guarantee (recovery from a transient session-key leak) is narrow
  here.
- **v0.22 pinned TLS over Tailscale/LAN** — the fallback if the gate fails. It encrypts but does
  not replace Tailscale, and it proves which phone is connecting only if mTLS is added on top.
- **App-layer Noise or libsodium** — rejected: a bespoke protocol with hand-rolled file
  chunking. The v0.22 plan had already rejected that shape.
- **Heroku dyno, Oracle Always Free or n0-only for the relay** — not chosen. Heroku: no UDP,
  daily restarts. Oracle: idle VMs are reclaimed. n0-only: no uptime promise.

## Consequences

- Every paired phone re-pairs once (migration 0025 revokes them), and the phone and desktop must
  ship together.
- The phone gains a Rust native library (iroh plus a small HTTP client) built with the NDK and
  checked for Android's 16 KiB page alignment. The APK grows, likely by 7–12 MB (to be measured).
- `scripts/api-smoke.ps1` can no longer `curl` the desktop, so a small Rust client replaces it.
- One small server exists. Its cost and upkeep are the price of not depending on Tailscale's
  control plane or n0's goodwill.
- Data at rest (plaintext SQLite on both sides, Android auto-backup) and unsigned OTA updates are
  untouched by this ADR. v0.32.1 and v0.32.2 cover the last two.
