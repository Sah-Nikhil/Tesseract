# End-to-end encryption between desktop and phone: research notes

Written 2026-10-15. The question: can Tesseract encrypt desktop ↔ phone traffic with the Signal
Protocol, or something like it (the way WhatsApp does), so that only the paired desktop and
phone can read it? A follow-up question: the parallel connectivity research proposes iroh in
place of Tailscale. Does iroh already do end-to-end encryption, automatically, and is it better
than Signal?

Three research passes fed this note: external protocol research (Signal, Noise, TLS, mTLS,
libsodium, MLS, HPKE, WhatsApp), external iroh security research (iroh v1.3.0, `iroh-ffi` /
`iroh-android` v1.1.0), and a read-only map of the repo at HEAD `5e1a8e0`. Nothing was built,
installed or run on a device. "Observed" means read in a cited source or in the code at the cited
line; "inferred" means reasoning that has not been checked against a running system.

Like the other notes in this folder, this is a dated snapshot and decides nothing. ADR-0009 and
ADR-0032 still settle the transport and pairing until a new ADR says otherwise; ADR-0033 stays
reserved for v0.22.

Related: [TAILSCALE_RESEARCH.md](TAILSCALE_RESEARCH.md),
[EMBEDDED_CONNECTIVITY_RESEARCH.md](EMBEDDED_CONNECTIVITY_RESEARCH.md),
[`docs/plans/v0.22-encrypted-transport.md`](../plans/v0.22-encrypted-transport.md),
[REMOTE_CONNECTIVITY_RESEARCH.md](REMOTE_CONNECTIVITY_RESEARCH.md) (the iroh connectivity note,
2026-10-15).

## The short answer

**Yes, it can be done, and Signal is the wrong tool for it.** WhatsApp needs message-level
encryption because WhatsApp's own servers sit between the two phones and hold messages until the
recipient comes online. Tesseract has no server in the middle: the desktop *is* the other
endpoint. Any authenticated, encrypted channel that ends inside the desktop app, with a key the
phone learned from the pairing QR, is already end-to-end in the sense the user wants. Pinned
TLS 1.3 (the v0.22 plan) and iroh both give that.

**What Signal adds on top is narrow.** Prekeys and Sesame exist for offline delivery through an
untrusted server; Tesseract does neither. The Double Ratchet's extra guarantee is recovery after
a *transient* leak of live session keys, while the endpoint itself stays clean. It does not help
against malware on the desktop, a stolen unlocked phone, or the plaintext databases. Its cost
here is high: `libsignal` is AGPLv3 and "unsupported outside Signal", it has no React Native
binding, and a ratchet needs strict per-device message order while the phone issues requests from
about ten independent sources at once.

**Does iroh encrypt end to end? Yes, always, with no plaintext mode.** Every iroh connection is
QUIC with TLS 1.3 using raw Ed25519 public keys (RFC 7250), and **both** sides authenticate. A
relay forwards ciphertext it cannot read. If the phone dials the desktop's `EndpointId` taken from
the QR, nobody in the middle can pose as the desktop. If all Vault traffic moves onto iroh, v0.22's
self-signed certificate, QR fingerprint and pinned-HTTPS module become redundant.

**What iroh does not do automatically:**

- **Decide who is allowed in.** iroh proves which key is on the other end, not that the key
  belongs to a paired phone. Tesseract must store each phone's `EndpointId` at pairing, refuse
  unknown or revoked keys, keep the bearer token (`revoked_at IS NULL`), and close live
  connections on revoke.
- **Protect key distribution through an account server.** If the planned account server replaces
  the QR and tells a new phone which key is "your desktop", a compromised server can hand out an
  attacker's key. iroh will then encrypt perfectly to the attacker. The QR, or a verification
  code shown on both screens (as Signal's safety numbers and WhatsApp's security codes do), has
  to remain the root of trust.
- **Ship a safe Android build today.** The official `iroh-android` 1.1.0 AAR embeds core iroh
  **1.0.2**, which three published advisories affect (fixed in 1.1.0), and it does not yet meet
  Android's 16 KiB page alignment. A rebuilt binding is needed before anything ships.

**Is iroh better than Signal?** They do different jobs. iroh is a live, encrypted, mutually
authenticated transport between two online devices, and it also solves reachability, the reason
Tailscale is there. Signal is a message-encryption layer for store-and-forward. For Tesseract,
iroh (or pinned TLS) covers the requirement. A Signal layer on top of iroh would only matter if
Tesseract later stores encrypted messages on a server for offline delivery.

**Recommendation from the research (the user decides):** pick the transport first, then build
only one secure channel.

- If the iroh prototype goes ahead, make iroh the only path for Vault traffic, bind each phone's
  `EndpointId` to its device row, keep the QR as the trust root (account lookup may find
  addresses, never silently change keys), and drop v0.22's TLS module.
- If Tailscale/LAN stays, build v0.22 as planned, optionally adding mTLS so a stolen token is
  useless without the phone's key.
- Not recommended either way: Signal Protocol, MLS, a custom Noise or libsodium channel.

## What the repo does today (observed)

- **Every phone → desktop request is plain `http://`** with a bearer token header
  (`apps/mobile/src/api/client.ts:390,405,746`). The desktop serves plain axum on a
  `tokio::net::TcpListener`, port 7414 (`apps/desktop/src-tauri/src/server/mod.rs:540-555`).
  Android allows it only because of `usesCleartextTraffic: true` (`apps/mobile/app.config.ts:52`).
- **Over Tailscale the traffic is already encrypted between the two devices** by WireGuard.
  The known gap is Tailscale's coordination server, which hands out node keys and could insert a
  node (`TAILSCALE_RESEARCH.md`). Tailnet Lock closes that, but only at the network layer.
- **The LAN fallback is fully readable** by anyone on the Wi-Fi, bearer token included
  (`security_findings.md` §1.1). It has been off by default since v0.24.11.
- **v0.22 is not built.** `Cargo.toml` has no `rustls` server, `rcgen` or `axum-server`; its
  only TLS is `reqwest`'s `rustls-tls` for outbound calls (`Cargo.toml:42`). There is no
  `modules/tesseract-http`. `WHATS_LEFT.md` lists it as not built.
- **The v0.22 plan is stale in four places:** it uses migration 0016 (next is 0025); it claims the
  app has not run on a device since v0.11 (it has, v0.31.12); D9 assumes `sync.ts` holds whole
  photos in JS memory (files have streamed natively since v0.31.12); and it includes iOS work,
  which is parked.
- **Pairing:** QR `{ tsAddr, lanAddr, port, vaultId, code }` (`pairing.rs:561-604`); one-time
  16-byte code; desktop approval prompt; 32-byte token, stored as a sha256 hash in `devices`
  and in `expo-secure-store` on the phone. Tokens never expire (ADR-0032:118 defers expiry to
  encrypted transport).
- **Data at rest is plaintext on both sides.** Desktop SQLite has no SQLCipher; the phone's
  op-sqlite DB has no `encryptionKey` (`src/db/index.ts:61`) and goes into Google auto-backup
  (`allowBackup="true"`). No transport option changes this.
- **Unsigned OTA.** expo-updates has no code signing (`security_findings.md:147`), so whoever
  controls the update channel controls the phone's JS, and with it any E2E client code. This sits
  above every transport choice.

## Options compared

FS = forward secrecy: old traffic stays safe if a long-term key is stolen later. PCS =
post-compromise security: traffic recovers after a *transient* leak of session keys, once a
fresh honest key exchange happens. Neither helps an endpoint the attacker still controls.

| Option | Protects | FS | PCS | Phone proven by key? | Libraries (licence) | Repo size | Main risks here |
|---|---|---|---|---|---|---|---|
| (a) QR-pinned TLS 1.3 (v0.22) | LAN sniffing/MITM; desktop identity even if Tailscale's control plane is compromised | Yes (1-RTT) | New connection only | No, bearer token | `rustls` (Apache/MIT/ISC), OkHttp (Apache-2.0) | M–L | Still needs Tailscale/LAN for reach; forced re-pair; native HTTP module; device-only verification |
| (b) (a) + mTLS | Above, plus a stolen token is useless without the phone's key | Yes | New connection only | Yes | `rustls` client verifier, Android `KeyManagerFactory` | L | `/pair` must accept cert-less TLS; revocation must map cert → device; cert rotation |
| (c) App-layer Noise (`snow`) | Like (a)/(b) if keys are QR-pinned | Pattern-dependent | No | With IK/KK | `snow` 0.10 (Apache/MIT, no audit), `java-noise` (MIT, no audit) | L | Bespoke protocol (rejected in v0.22 plan); 64 KB frame cap → hand-rolled file chunking |
| (d) Signal Double Ratchet per device | Per-message keys; PCS | Per message | Yes | If QR-verified | `libsignal` (**AGPLv3**, "unsupported outside Signal"), no RN binding | XL | ~10 concurrent request sources → ratchet desync; state across Android process death; licence |
| (e) iroh + `iroh-http-core` | Encryption **and** reachability (LAN, hole-punch, relay); replaces Tailscale | Yes (1-RTT) | New connection only | Yes (`EndpointId`) | `iroh` 1.3.0 (Apache/MIT), `iroh-android` 1.1.0 | L–XL + relay ops | AAR embeds iroh 1.0.2 (advisories) and lacks 16 KiB alignment; 0.x adapter crate; account-server trust |
| Not pursued | MLS (group messaging), HPKE (one-way, no FS), libsodium `crypto_kx`/`secretstream` (custom protocol; RN wrapper lacks both) | | | | | | Solve other problems or rebuild TLS by hand |

**Every option** needs a native networking module on the phone (React Native `fetch` has no
trust hook, and attachments must stream from native code by file path). That module is the
largest single item in each option and is the same size whichever protocol sits inside it.

### Threats

| Threat | (a) pinned TLS | (e) iroh with paired keys + token | Signal on top |
|---|---|---|---|
| Wi-Fi eavesdropper or active LAN MITM | Protected | Protected | No change |
| Relay operator | n/a (no relay) | Sees IPs, `EndpointId`s, timing, byte counts; not content. Can drop or delay. | Adds inner ciphertext only |
| Compromised Tailscale coordination server | Protected (pinned cert) | n/a (no Tailscale) | No change |
| Account server swaps the desktop key for a new phone | QR pin resists | **Vulnerable** unless QR or a two-screen verification code is used | **Still vulnerable** if its keys come from the same server |
| Stolen bearer token, no phone key | Works until revoked (unless mTLS) | Blocked by the `EndpointId` allowlist | No change |
| Stolen unlocked phone | Revoke the device | Revoke token and key, close connections | Does not help |
| Desktop malware, plaintext DB theft | Not protected | Not protected | Not protected |
| Transient leak of live session keys | Same connection exposed; fresh handshake recovers | Same | Ratchet recovers within the session |

## iroh in detail

**Observed (iroh v1.3.0 source and docs):**

- TLS 1.3 with RFC 7250 raw public keys; the client presents a key and the server requires one,
  so authentication is mutual. `EndpointId` is the Ed25519 public key, used only to sign the
  handshake; bulk traffic uses ephemeral keys from the TLS key exchange.
- `Connection::remote_id()` gives the authenticated peer key. `EndpointHooks::after_handshake`
  can reject a key before any application data reaches a handler. `iroh-http-core` 0.6.2 puts
  `RemoteNodeId` into each HTTP request's extensions.
- Relays forward encrypted QUIC packets. They see IPs, connection times, byte counts and the
  `EndpointId`s involved.
- Address lookup (n0 DNS/Pkarr, mDNS, a relay URL from the QR) says *where* to dial; the TLS
  handshake decides *who* answered. A bad lookup can cause denial of service, not impersonation.
- **mDNS lookup is a separate crate and is off in the default preset.** The connectivity
  research's "mDNS finds the direct address on the LAN" needs explicit mDNS integration (and on
  Android, the multicast permission).
- Without a stored secret key, `Endpoint::bind` makes a new identity on every launch. The desktop
  must persist its 32-byte secret; `iroh-ffi` 1.1.0 accepts an app-supplied secret.
- iroh enables TLS session tickets, but 0-RTT data only happens through explicit `into_0rtt()`
  calls. 0-RTT data is replayable and lacks forward secrecy.
- `keylog(true)` writes TLS secrets to `SSLKEYLOGFILE` for debugging.
- No public third-party audit of iroh / iroh-relay / `noq` (its Quinn fork) was found.
- Three iroh advisories affect versions up to 1.0.3 (a relay batch DoS rated high, a crafted
  `CustomAddr` panic, mapped-address confusion); none discloses plaintext. `iroh-android` 1.1.0
  resolves core iroh 1.0.2, so it carries all three. `RUSTSEC-2026-0285` (rustls) is fixed in
  iroh 1.3.0's dependency bump.

**Inferred for Tesseract:**

- **Desktop seam.** axum 0.7's `axum::serve` only accepts a `TcpListener`, so `bind_and_serve`
  gains an iroh accept loop that feeds the existing router as a Tower service. Handlers do not
  change. Pieces that assume TCP need rework: `pair_rate_limit` and the pairing dialog use
  `ConnectInfo<SocketAddr>` (`mod.rs:267-279`, `handlers.rs:173,231,247`); `stop_guard`'s
  `Connection: close`; `choose_bind` and Tailscale detection retire; iroh's 60 s default request
  timeout must be raised for attachments.
- **Pairing.** QR v2 carries the desktop `EndpointId` and relay URL. Migration 0025 adds
  `devices.endpoint_id TEXT UNIQUE`, filled from `RemoteNodeId` at `/pair`. `auth_middleware`
  then requires the token hash **and** the matching `endpoint_id` **and** `revoked_at IS NULL`.
  Unknown keys can be refused at connection time except while a pairing code is on screen, which
  also stops the `x-tesseract-vault-id` disclosure to strangers. A per-key rate limit on `/pair`
  is useless (keys are free), so use a global budget.
- **Phone seam.** A Kotlin Expo module owns the endpoint and exposes request, upload-from-file
  and download-to-file. All seven Vault call sites in `client.ts` move to it. The address walk and
  Zeroconf rediscovery collapse into "dial the `EndpointAddr`".
- **Keys at rest.** Desktop secret in `app_config_dir` (not `config.json`, which is mirrored into
  the Vault and its backups by ADR-0046), or Windows DPAPI. Phone secret in `expo-secure-store` or
  a Keystore-wrapped blob. It cannot be a non-exportable Keystore key, because iroh signs with raw
  Ed25519 bytes in process.
- **Background.** The share task's 6 s deadline (`share-task.ts:15`) must cover endpoint cold
  start plus connect, or shares show as "sent later". The 25 s command long poll needs
  network-change handling.
- **Never use either `into_0rtt()` path** for Vault HTTP, and never enable `keylog` in a release.

## Signal and WhatsApp in detail

**Observed:**

- X3DH/PQXDH bootstrap a session while the recipient is offline using server-hosted prekeys. The
  Double Ratchet derives a new key per message and mixes in fresh DH, giving FS and PCS. Sesame
  manages multi-device sessions and retries through the server.
- `libsignal` (Rust core, Java/Android bindings) is **AGPLv3**. Its README says "Use outside of
  Signal is unsupported" and that APIs and bridges change without notice. It has no React Native
  or Hermes binding. `libsignal-protocol-java` (GPLv3) was archived in 2022. `vodozemac`
  (Apache-2.0) is Matrix Olm/Megolm, not Signal.
- This repo has no `LICENSE` file and no licence field (`"private": true`). The AGPL question
  can't be judged from the repo and would need the owner's licence decision and legal review.
- WhatsApp (security whitepaper v9, 2026-02-25): one identity key per device; companion devices
  link by QR; the server holds public prekeys and device lists; senders encrypt one copy per
  recipient device. Meta publishes an auditable key-transparency directory (2023).

**Inferred:**

- What carries over from WhatsApp is one identity per paired device with a visible device list
  and revocation. Tesseract already has per-device tokens and `maxDevices`; per-device keys can
  come from mTLS or iroh without Signal sessions.
- A ratchet over request/response is the worst fit in this codebase. The phone sends concurrent
  requests from at least five independent sources (foreground sync, the pipeline service, the
  share headless task, the command long poll, attachment uploads and downloads). A Double Ratchet
  needs strict per-device order and durable state that survives Android killing the process
  mid-request.

## Account server and key verification

This matters only if the user's plan for accounts goes ahead (an account server that maps a
user to their desktop's key and replaces the QR).

**Security point (inferred):** that moves trust from "the user looked at their own desktop
screen" to "the account server told the phone the truth". A compromised or coerced account server
can give a new phone an attacker's key, and the phone may never reach the real desktop, so the
desktop's approval prompt alone does not stop it. To stay end-to-end against the account
operator:

1. Keep the QR scan as the trust root; the account only helps find addresses.
2. Or, for account-based pairing, show a short verification code derived from **both** endpoint
   keys on the real desktop and the phone, and compare them before any token or Vault data flows
   (Signal safety numbers, WhatsApp security codes).
3. Pin the desktop key on first contact. Never let account lookup silently change it; warn and
   require re-verification on any change.
4. A key-transparency log (WhatsApp's approach) detects server equivocation at scale but is
   likely more than a one-user app needs.

## Open questions for the user

1. **Transport first.** Does the iroh prototype go ahead? If yes, v0.22's TLS work is redundant
   for traffic that moves onto iroh; if no, v0.22 stays the plan.
2. **What "only the paired devices" must mean.** Is "the network and relay can't read it"
   enough, or must a stolen bearer token also be useless without the phone's private key? The
   second needs per-device keys: mTLS with (a), or the `EndpointId` allowlist with (e).
3. **Accounts.** Will logging in add a phone automatically, or must the real desktop (or an
   already trusted phone) verify each new phone's key?
4. **One path or two.** Will any Vault HTTP route remain reachable outside the encrypted channel?
   Any plain listener left running is a bypass.
5. **Key storage and backups.** Where do the desktop and phone identity secrets live, and should
   restoring a backup keep the desktop's identity (no re-pair) or force re-pairing?
6. **Out of scope but adjacent.** Data at rest (SQLCipher, `allowBackup`) and OTA code signing are
   bigger exposure than the ratchet's extra guarantees and are untouched by every option here.

## Sources

Protocol and library sources (observed 2026-10-15):

- [RFC 8446, TLS 1.3](https://www.rfc-editor.org/rfc/rfc8446.html);
  [RFC 9001, QUIC-TLS](https://www.rfc-editor.org/rfc/rfc9001);
  [RFC 7250 raw public keys](https://www.rfc-editor.org/rfc/rfc7250);
  [RFC 9257](https://www.rfc-editor.org/rfc/rfc9257.html) /
  [RFC 9258](https://www.rfc-editor.org/rfc/rfc9258.html) (external PSK; no documented rustls
  or OkHttp API found);
  [RFC 9420, MLS](https://www.rfc-editor.org/rfc/rfc9420.html);
  [RFC 9180, HPKE](https://www.rfc-editor.org/rfc/rfc9180.html)
- Signal: [X3DH](https://signal.org/docs/specifications/x3dh/),
  [PQXDH](https://signal.org/docs/specifications/pqxdh/),
  [Double Ratchet](https://signal.org/docs/specifications/doubleratchet/),
  [Sesame](https://signal.org/docs/specifications/sesame/),
  [libsignal](https://github.com/signalapp/libsignal),
  [safety numbers](https://support.signal.org/hc/en-us/articles/360007060632-What-is-a-safety-number-and-why-do-I-see-that-it-changed),
  [automatic key verification](https://signal.org/blog/automatic-key-verification/)
- WhatsApp: [security whitepaper v9](https://www.whatsapp.com/security/WhatsApp-Security-Whitepaper.pdf),
  [multi-device](https://engineering.fb.com/2021/07/14/security/whatsapp-multi-device/),
  [key transparency](https://engineering.fb.com/2023/04/13/security/whatsapp-key-transparency/)
- Noise: [specification rev 34](https://noiseprotocol.org/noise.html),
  [`snow`](https://docs.rs/crate/snow/latest), [`java-noise`](https://github.com/jchambers/java-noise),
  [WireGuard protocol](https://www.wireguard.com/protocol/)
- TLS libraries: [rustls](https://docs.rs/rustls/latest/rustls/),
  [OkHttp](https://github.com/square/okhttp),
  [Android KeyManagerFactory](https://developer.android.com/reference/javax/net/ssl/KeyManagerFactory),
  [Android Keystore](https://developer.android.com/privacy-and-security/keystore)
- libsodium: [key exchange](https://doc.libsodium.org/key_exchange),
  [secretstream](https://doc.libsodium.org/secret-key_cryptography/secretstream),
  [react-native-libsodium](https://github.com/serenity-kit/react-native-libsodium)
- Tailscale: [control and data planes](https://tailscale.com/kb/1508/control-data-planes),
  [Tailnet Lock](https://tailscale.com/docs/features/tailnet-lock)
- iroh: [security and privacy](https://docs.iroh.computer/concepts/security-privacy),
  [relays](https://docs.iroh.computer/concepts/relays),
  [endpoint hooks](https://docs.iroh.computer/connecting/endpoint-hooks),
  [persistent identity](https://docs.iroh.computer/connecting/creating-endpoint),
  [mDNS lookup](https://docs.iroh.computer/connecting/local-address-lookup),
  [v1.3.0 `tls.rs`](https://github.com/n0-computer/iroh/blob/v1.3.0/iroh/src/tls.rs),
  [v1.3.0 `connection.rs`](https://github.com/n0-computer/iroh/blob/v1.3.0/iroh/src/endpoint/connection.rs),
  [v1.3.0 release](https://github.com/n0-computer/iroh/releases/tag/v1.3.0),
  [`iroh-ffi` v1.1.0 `endpoint.rs`](https://github.com/n0-computer/iroh-ffi/blob/v1.1.0/src/endpoint.rs),
  [`iroh-ffi` v1.1.0 lockfile](https://github.com/n0-computer/iroh-ffi/blob/v1.1.0/Cargo.lock),
  [iroh-ffi#285 (16 KiB alignment)](https://github.com/n0-computer/iroh-ffi/issues/285),
  [`iroh-http-core`](https://crates.io/crates/iroh-http-core)
- iroh advisories: [GHSA-7cq4-mhxw-xw78](https://github.com/n0-computer/iroh/security/advisories/GHSA-7cq4-mhxw-xw78),
  [GHSA-jx4g-cg2x-jc35](https://github.com/n0-computer/iroh/security/advisories/GHSA-jx4g-cg2x-jc35),
  [GHSA-vwh7-9883-83xj](https://github.com/n0-computer/iroh/security/advisories/GHSA-vwh7-9883-83xj),
  [RUSTSEC-2026-0285](https://rustsec.org/advisories/RUSTSEC-2026-0285.html)

Repo sources are cited inline by path and line.
