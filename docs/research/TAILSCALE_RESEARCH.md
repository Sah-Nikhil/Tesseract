# Tailscale and Tesseract: research notes

Follow-up 2026-10-15: [remote connectivity research](REMOTE_CONNECTIVITY_RESEARCH.md) covers how
T3 Code does remote access, iroh's new Android AAR and HTTP crates, relay hosting, and fallbacks.

Follow-up 2026-10-02: [embedded connectivity feasibility and migration research](EMBEDDED_CONNECTIVITY_RESEARCH.md)
updates the embedding recommendation, Windows library constraints, tailscale-rs status,
Android build requirements, relay choices, and ADR numbering. This file retains its dated findings.

Written 2026-09-25. Four questions: what Tesseract uses Tailscale for, why it needs a separate
Tailscale app on both the phone and the PC, whether Tailscale is open source, and which parts
of it Tesseract actually needs. I checked the Tesseract half against the code and the ADRs, not
against memory. Vendor claims are marked as vendor claims. Sources are at the end.

Like the Jev and Laya notes beside it, this is a dated snapshot and decides nothing.
ADR-0009 still settles the transport until a new ADR says otherwise.

## The short answer

**What for.** Tailscale carries the phone's sync traffic to the laptop. It does three jobs. It
lets the phone reach the laptop from any network, it encrypts that traffic, and it gives the
desktop an address to listen on that only your own devices can reach. Tesseract contains no
Tailscale code at all. It runs `tailscale ip -4` to learn the laptop's `100.x` address, puts
that address in the pairing QR, and the phone sends plain HTTP to it.

**Why two apps.** Tailscale builds a private network at the operating-system level. Every
device on it runs its own Tailscale node with its own key, signed in to your account. In v0.10
Tesseract chose to detect a running Tailscale instead of embedding one, so installing it is
your job, on both ends.

**Open source?** Mostly. The node software is open under BSD-3-Clause, and on Android the whole
app is open. The Windows tray app, the macOS and iOS apps, and the coordination server that
hands out keys and runs the admin console are closed. Headscale is an open replacement for the
coordination server.

**What we need.** Tesseract uses four things: the node's `100.x` address, WireGuard
encryption, NAT traversal with DERP relays as a fallback, and the coordination server that ties
those together. It uses none of MagicDNS, ACLs, Tailscale SSH, Serve, Funnel, exit nodes, subnet
routers, Taildrop, HTTPS certificates or Tailscale's own device identity.

The part that matters most for your question is that the planned v0.22 (encrypted transport)
takes over the encryption job. Once it ships, the only thing Tailscale does that Tesseract
can't is reach the laptop while you're away from home. If you only sync at home, you won't
need Tailscale at all after v0.22.

**My recommendation.** Before writing any v0.22 code, spend a day or two testing iroh, a Rust
library that gives the same away-from-home reach from inside the app, with no account and no
second app. If it holds up, v0.22 becomes the iroh change and Tailscale goes. If it doesn't,
build v0.22 as planned and Tailscale becomes optional. The reasoning is in section 6.

## 1. What Tesseract uses Tailscale for

### The sync path

Phone sync is an axum HTTP server inside the desktop app, on port 7414, running only while
Settings → Phone sync is on. It speaks plain `http://`. The phone tries three routes in order
(`apps/mobile/src/api/client.ts:191`):

1. The Tailscale address from the QR, `tsAddr`.
2. The Wi-Fi address, `lanAddr`. The desktop leaves it out of the QR while "Allow sync over
   local Wi-Fi" is off (`apps/desktop/src-tauri/src/pairing.rs:579`).
3. mDNS rediscovery of `_tesseract._tcp.local`. The desktop only advertises it while the Wi-Fi
   fallback is on (`server/mod.rs:505`).

If all three fail, the phone reports "desktop unreachable (tried Tailscale, LAN, and mDNS
rediscovery)". Pairing tries one address only, Tailscale first
(`apps/mobile/src/app/pairing.tsx:101`), because the pairing code is single-use and a failed
first try would burn it.

### Every place Tailscale shows up in the code

| Where | What it does |
|---|---|
| `src-tauri/src/server/mod.rs:26` `detect_tailscale_addr` | Runs `tailscale ip -4` with no console window. If the CLI isn't on the PATH, takes the first interface address in `100.64.0.0/10`. |
| `server/mod.rs:355` `choose_bind` | Wi-Fi fallback off means bind the Tailscale address only. No Tailscale address means refuse to start, with a message naming both fixes (ADR-0032 D14, D15). |
| `server/mod.rs:408` `keep_trying` | Retries after 2, 5, 10, 30, then 60 seconds, because at login Tailscale often has no address yet (v0.30.2). |
| `server/mod.rs:471` `tailscale_addr` | Tauri command behind Settings → Phone sync's Tailscale row. |
| `src-tauri/src/pairing.rs:535` | The QR payload, `{ tsAddr, lanAddr, port, vaultId, code }`. |
| `src/screens/Settings.tsx:717` `TailscaleRow` | Shows "Connected · 100.x" or "Not detected. Needed to sync away from home.", with two download links. |
| `src/screens/Settings.tsx:1254` | The "Allow sync over local Wi-Fi" switch, hinted "Not encrypted. Off means Tailscale only." |
| `src/screens/FirstRun.tsx:189` | Tells a new user that Tailscale is the encrypted path. |
| `apps/mobile/src/api/client.ts:454` | Phone semantic search refuses to send a query while the desktop's Wi-Fi fallback is on (v0.25 D6). Today that makes phone semantic search a Tailscale-only feature. |
| `apps/mobile/app.config.ts:40` | `usesCleartextTraffic`, so Android lets the phone send plain HTTP to the laptop. |
| `src-tauri/src/link_preview.rs:259` | Refuses link previews for `100.64.0.0/10` addresses. This has nothing to do with sync. It stops a bookmark pushed from the phone from making the desktop fetch pages on your tailnet (ADR-0039). |
| `src-tauri/Cargo.toml:83` | The `if-addrs` crate, used for the interface scan. |

There is no Tailscale library in `Cargo.toml` or in either `package.json`. The whole
integration is one subprocess call and a range check.

### The three jobs

**Reach.** The laptop sits behind the home router, and the phone on mobile data sits behind the
carrier's NAT. Neither accepts incoming connections. Tailscale's NAT traversal connects them
directly, and when that fails its DERP relays carry the traffic. Nothing else in Tesseract can
do this.

**Encryption.** The server speaks plain HTTP. Over Tailscale, WireGuard encrypts it. Over the
Wi-Fi fallback nothing does, so anyone who can intercept traffic on that network reads the sync
and lifts a bearer token that never expires (`docs/records/KNOWN_ISSUES.md`, v0.21). That is why
the fallback has been off by default since v0.24.11.

**Keeping the port off the Wi-Fi.** With the fallback off, the server binds the `100.x` address
alone, so nothing on the Wi-Fi can even open a connection to port 7414.

One thing Tailscale does not do here is vouch for the phone. Every request still carries a
per-device bearer token (ADR-0032), and Tesseract ignores Tailscale's own idea of which device
is calling.

## 2. Why each device needs its own Tailscale app

### How Tailscale works

Each device runs a Tailscale node. The node makes a WireGuard key pair, and the private key
never leaves the device. Tailscale's coordination server works like a shared drop box for
public keys. It tells each node the other nodes' keys and network addresses and carries no sync
data. The nodes then connect to each other directly, using the same hole-punching tricks as
video calls. When a network blocks that, a DERP relay forwards the packets, which are already
encrypted, so the relay can't read them.

```
          Tailscale coordination server (closed, hosted by Tailscale)
            swaps public keys and addresses, never sees sync data
              /                                        \
  phone: Tailscale app                        laptop: Tailscale service
  holds Android's one VPN slot                + a virtual network adapter
        |                                                |
  Tesseract phone app  ======= WireGuard tunnel ======>  Tesseract desktop
  http://100.x.y.z:7414   direct, or through a DERP      axum on port 7414
                          relay that can't read it
```

### Why the node is a separate app

The node has to live somewhere, and each operating system allows only one kind of place.

- **Android.** The only way one app can carry network traffic for other apps is Android's VPN
  service. The Tailscale app holds it. Android allows one active VPN at a time.
- **Windows.** Tailscale installs a system service and a virtual network adapter, so every
  program on the PC can reach `100.x` addresses. Installing that needs admin rights.

Tesseract could embed a node instead (section 5C), and the v0.10 plan chose not to. Its D4
reads: "No Tailscale SDK/daemon integration — the user runs the Tailscale app (ADR-0009); we
only need to *know our address*." That saved Tesseract a lot of code, and every cost of that
choice lands on you:

- two installs, one Tailscale account, and a sign-in on each device;
- an admin install on the PC;
- the phone's one VPN slot, so you can't run another VPN while Tailscale is on;
- a race at login, where Tesseract can start before Tailscale has an address, hence the v0.30.2
  retry loop;
- two more switches that can be off when sync fails.

### When you can skip it today

Turn on "Allow sync over local Wi-Fi" and sync only at home. That works without Tailscale, with
two costs. Everything on the Wi-Fi is readable, including the token. And phone semantic search
refuses to run. Do this only on a network where you trust every connected device. A hostel,
college or café network doesn't qualify.

## 3. Is Tailscale open source?

Mostly. Tailscale's rule is that the code is open where the operating system is open, and the
GUI is closed where the operating system is closed.

| Part | Runs on | Open? |
|---|---|---|
| `tailscaled` and the `tailscale` CLI | every platform | Open, BSD-3-Clause |
| Android app | your phone | Open, the whole app, BSD-3-Clause |
| Windows tray app | your PC | Closed. The service underneath is open. |
| macOS and iOS apps | Apple devices | Closed GUI around the open core |
| Coordination server and admin console | Tailscale's servers | Closed |
| DERP relay server | Tailscale's servers, or your own | Open |
| WireGuard protocol | everywhere | Open |
| Headscale, a third-party coordination server | your own server | Open, BSD-3-Clause. One tailnet per server. Supports the last 10 releases of every official client. |
| tsnet (Go) and libtailscale (C, with Swift, Python and Ruby bindings) | inside other apps | Open, BSD-3-Clause |
| tailscale-rs (Rust) | inside other apps | Open, BSD-3-Clause, experimental preview |

**Price.** The Personal plan is free. Since 2026-04-08 it allows up to six users and unlimited
user devices. Tesseract uses one user and two devices.

### What the closed part could do

The coordination server decides which public key belongs to which `100.x` address. Tailscale's
own docs say so plainly: "If Tailscale were malicious, and stealthily inserted new nodes into
your network, then Tailscale could send or receive traffic to your existing nodes in plaintext."

For Tesseract this matters a bit more than usual, because the HTTP inside the tunnel is plain. A
node inserted at your laptop's address would receive the phone's bearer token in the clear. A
node that only calls the laptop gets a 401 without a token, so the token gate still holds in
that direction.

It is a theoretical threat that needs Tailscale the company to act against you, and there are
two fixes. **Tailnet Lock** is available on the free Personal plan today: new node keys need a
signature from your own devices before the others will talk to them. v0.22's pinned TLS fixes
it on Tesseract's side later, because it encrypts end to end inside the tunnel.

## 4. Which parts Tesseract actually needs

| Tailscale feature | Used? | Notes |
|---|---|---|
| The node's `100.x` IPv4 address | Yes | In the QR, and the bind address when the Wi-Fi fallback is off |
| WireGuard encryption | Yes | The only encryption on the sync path today |
| NAT traversal and DERP relays | Yes | The away-from-home reach |
| Coordination server and account | Yes, indirectly | Required for everything above |
| `tailscale` CLI | Optional | `tailscale ip -4`, with the interface scan as fallback |
| MagicDNS names | No | The phone stores an IP |
| IPv6 tailnet address | No | `-4` only |
| ACLs | No | The default policy lets every device on the tailnet reach port 7414 |
| Tailscale device identity (WhoIs) | No | Bearer tokens instead |
| Tailscale SSH, Serve, Funnel, exit nodes, subnet routers, Taildrop, `tailscale cert` | No | |
| Tailnet Lock | No | Worth turning on, see section 3 |

Never point Funnel at port 7414. It would put the sync API on the public internet.

Here is the same list turned around, as what sync needs and who provides it:

| What sync needs | Tailscale today | Tesseract's own answer |
|---|---|---|
| Encrypt the Wi-Fi path | Nothing | v0.22 pinned TLS, planned |
| Encrypt the Tailscale path | WireGuard | v0.22 adds TLS inside it |
| Prove the laptop is your laptop | WireGuard keys, trusting the coordination server | v0.22 puts the certificate fingerprint in the QR |
| Prove the phone is your phone | Nothing Tesseract uses | Per-device bearer token, built in v0.21 |
| Find the laptop at home after its IP changes | Nothing | mDNS rediscovery, built in v0.11 |
| Reach the laptop from another network | NAT traversal and DERP | Nothing |
| Keep the port off the Wi-Fi | Binding to `100.x` | Not needed once v0.22 encrypts the Wi-Fi path |

After v0.22, one row is left where Tailscale does something Tesseract can't: reaching the laptop
from another network.

## 5. Ways to drop the second app

### A. Keep Tailscale as it is

No work. Every cost in section 2 stays.

### B. Home-only sync after v0.22, no Tailscale

v0.22 encrypts the Wi-Fi path, which makes the fallback safe to leave on. You turn it on and
uninstall Tailscale on both devices. You lose sync while away from home. ADR-0009's usage
pattern, "processing can wait until I'm back with my laptop", already fits that.

What it needs beyond v0.22 is small: a decision on whether the Wi-Fi switch defaults back to on,
new copy in FirstRun and Settings (both call Tailscale "the encrypted path"), and v0.25's
cleartext gate relaxing, which its own plan already expects.

### C. Embed Tailscale inside Tesseract

The libraries exist:

- **tsnet** is a Go library. It runs a userspace network stack with no virtual adapter, joins
  the tailnet through a login URL or an auth key, and each copy is its own node.
- **libtailscale** wraps tsnet as a C library, with Swift, Python and Ruby bindings.
- **tailscale-rs** is Tailscale's Rust version, announced 2026-04-15 as an "experimental preview
  (do not use it in production yet!)". Its cryptography is unaudited, it lists Linux, macOS and
  Windows but not Android or iOS, and without working NAT traversal yet, all its traffic goes
  through DERP.
- On Android, community projects such as TailSocks and a Dart package already run userspace
  Tailscale inside a single app without taking the VPN slot, so it can be done.

It removes the separate installs and frees the VPN slot. It keeps the Tailscale account and a
sign-in per device, which just moves inside Tesseract. It adds either the Go toolchain and cgo
to the Tauri build or a preview-quality Rust crate, plus a gomobile native module on the phone.

It keeps the dependency and adds build work. I wouldn't do it.

### D. Headscale

Headscale replaces the Tailscale account, but you still install both apps, and someone has to
run the Headscale server somewhere always on and reachable. ADR-0009 rejected it for exactly
that reason, and nothing has changed since.

### E. iroh, inside the app

iroh is a peer-to-peer networking library in Rust from n0. Version 1.0 shipped 2026-06-15,
under MIT and Apache-2.0. You connect to a device by its public key, called an EndpointId,
instead of by IP address. Underneath it is QUIC with TLS 1.3, hole punching, and relays as a
fallback. The relays forward end-to-end encrypted traffic they can't read. Official bindings
cover Python, Node.js, Kotlin and Swift. n0 says about nine connections in ten end up direct,
which is a vendor claim.

Why it fits Tesseract:

- The desktop is Rust, so the crate goes straight into `src-tauri`.
- There's no account. A device's identity is a key pair.
- The pairing QR would carry the laptop's EndpointId, and connecting to that key proves you
  reached that laptop. That is the same trust channel v0.22 D3 picks for its certificate
  fingerprint. So one change would meet v0.22's first two exit criteria, encrypted on every path
  and a wrong laptop failing visibly, and add away-from-home reach on top.
- The phone uses no VPN slot and needs no second app.

How it would plug in. The desktop accepts iroh connections and hands each stream to the
existing axum router through a small adapter, because hyper can serve HTTP over any byte
stream. The handlers, the auth middleware and the routes stay as they are. The phone gets a new
Expo native module over the Kotlin binding. v0.22 D8 already plans a native module for Vault
traffic, and this would put iroh where that plan puts OkHttp with pinning. The module either
speaks HTTP itself or runs a forwarder on the phone's loopback address so `fetch` stays. If it's
a forwarder, it needs its own secret, because any other Android app can connect to a loopback
port.

What it costs:

- **Relays.** n0's public relays are free, rate-limited, "suitable for development and
  testing", and "carry no uptime or performance guarantees". The alternatives are the Pro plan
  at $19 a month, a dedicated relay at $199 a month per region, or hosting the open-source relay
  on your own public server, which is the same objection as Headscale. For one user whose
  relayed traffic is a minority of syncs, the public relays will probably do. That leaves you
  relying on n0's goodwill, which is the same kind of dependency as relying on Tailscale's free
  plan.
- **Discovery.** iroh finds a device by publishing signed records to n0's DNS server or to the
  Mainline DHT. That is another third party.
- **Age.** 1.0 is three months old. There is no React Native package, so the Expo module is
  yours to write and maintain.
- **Android background.** An endpoint inside the app lives only while the app's process does.
  That's fine for foreground sync and for the v0.26 foreground service, and the v0.27 command
  channel already needs the app open.
- **Small changes elsewhere.** `POST /pair` names the caller's IP in the approval dialog, and
  over iroh the caller is a key. v0.22's third exit criterion, no cleartext anywhere, holds only
  if Vault traffic goes through the native module instead of a loopback forwarder.
- **Docs.** It amends ADR-0009 ("Tailscale for remote reachability") and the v0.10 plan's
  "Tailscale's control plane is the only third party", rewrites the v0.22 plan, and changes what
  ADR-0033 says.
- **Unproven here.** Nobody has run it on the real phone.

### F. Others, briefly

- **ZeroTier and NetBird** have the same shape as Tailscale: a separate app on every device.
- **Nebula** needs a "lighthouse" machine with a public address, which is the Headscale problem
  again.
- **Port forwarding with dynamic DNS.** Many home and mobile ISPs put customers behind
  carrier-grade NAT, so there is often no incoming port to forward. Where there is one, it puts
  the sync API on the open internet. No.

## 6. Recommendation

Make v0.22 the step that makes Tailscale optional, and gate how v0.22 is built on a short iroh
test. The reason for the order is that v0.22 already replaces the phone's networking layer
(D8). Building pinned OkHttp first and swapping it for iroh later would mean writing that layer
twice.

1. **Before any v0.22 code, run an iroh test for a day or two.** It passes if:
   - a Tauri dev build with the iroh crate accepts a connection and answers `/health` through
     the existing axum router;
   - a phone dev build, with the Kotlin binding in an Expo module, gets a 200 with a valid token
     and a 401 without one;
   - that works on the same Wi-Fi with the internet unplugged, on mobile data, and on a path
     forced through a relay;
   - a 50 MB photo uploads;
   - you've measured how much it adds to the APK.
2. **If it passes,** rewrite the v0.22 plan around iroh, write ADR-0033 for it, and amend
   ADR-0009. Tailscale is no longer needed.
3. **If it fails,** build v0.22 as planned. Tailscale becomes optional. Keep it for
   away-from-home sync, or drop it and sync at home only.

**The one question only you can answer is whether you need sync while away from home.** If you
don't, skip the iroh test, build v0.22 as planned, and uninstall Tailscale once it ships.

Until then: keep Tailscale, turn on Tailnet Lock, and keep the Wi-Fi fallback off unless you
trust every device on the network.

## 7. Other things I noticed

- **A stale open item.** `docs/records/KNOWN_ISSUES.md:160` still lists Tailscale detection as
  never tested against a real install. The v0.30.2 run in `docs/records/user_test.md:2624`
  stopped and started a real Tailscale and watched the desktop notice, and `api-smoke.ps1` ran
  all 28 steps against the Tailscale address (`user_test.md:2635`). The entry can be closed.
- **The interface scan can pick the wrong address.** When the `tailscale` CLI isn't on the
  PATH, any address in `100.64.0.0/10` counts as Tailscale. That same range is carrier-grade
  NAT space, so a laptop plugged straight into a mobile carrier's modem, or running another mesh
  VPN in that range, would put the wrong address in its QR, and with the fallback off, bind to
  it.
- **The phone never refreshes the Tailscale address.** It keeps the `tsAddr` from the QR
  forever. mDNS rediscovery only fixes the Wi-Fi address (`updateLanAddr`). Tailscale keeps a
  device's address stable, but a laptop removed from the tailnet and added back can get a new
  one, and then the phone can't find it away from home until you re-pair. If that ever bites,
  the cheap fix is for `/health` to return the current `tsAddr` and the phone to save it.
- **Your tailnet can reach port 7414.** With the fallback off, every device on your tailnet can
  open a connection to the sync port, including devices of anyone you invite. The free plan
  allows six users now. They still need a token, and `POST /pair` still needs a live code and
  your Approve click. A Tailscale ACL can limit port 7414 to your own devices.
- **Big photos are slow through a relay.** The v0.10 plan already accepts this for DERP. iroh's
  relays would behave the same.

## Decisions this would need

| Change | Needs |
|---|---|
| Home-only sync without Tailscale after v0.22 | A decision on the Wi-Fi fallback's default, and new FirstRun and Settings copy. v0.25's gate relaxes as its plan already says. |
| iroh replaces Tailscale | A new ADR amending ADR-0009 (next free: 0047), ADR-0033 written for iroh, the v0.22 plan rewritten, and `IMPLEMENTATION_PLAN.md`'s transport note amended |
| Embedding Tailscale | A new ADR, and the Go toolchain or tailscale-rs in the desktop build |
| Tailnet Lock or an ACL for port 7414 | Nothing in the repo. It's a tailnet setting, and `docs/ops/run.md` could mention it. |

## Sources

- [Tailscale: open source at Tailscale](https://tailscale.com/opensource)
- [tailscale/tailscale on GitHub](https://github.com/tailscale/tailscale), for the README on GUI wrappers and the license
- [tailscale/tailscale-android on GitHub](https://github.com/tailscale/tailscale-android)
- [Tailscale: how Tailscale works](https://tailscale.com/blog/how-tailscale-works)
- [Tailscale pricing](https://tailscale.com/pricing) and [the 2026-04-08 pricing update](https://tailscale.com/blog/pricing-v4)
- [Tailscale docs: using Tailscale alongside other VPNs](https://tailscale.com/docs/reference/faq/other-vpns)
- [Tailscale docs: Tailnet Lock](https://tailscale.com/kb/1226/tailnet-lock)
- [Tailscale docs: tsnet](https://tailscale.com/kb/1244/tsnet)
- [tailscale/libtailscale on GitHub](https://github.com/tailscale/libtailscale)
- [Tailscale: an early look at tailscale-rs](https://tailscale.com/blog/tailscale-rs-rust-tsnet-library-preview) and [tailscale/tailscale-rs on GitHub](https://github.com/tailscale/tailscale-rs)
- [TailSocks, userspace Tailscale on Android](https://github.com/Mahesh0253/tailsocks) and [the `tailscale` Dart package](https://pub.dev/packages/tailscale)
- [juanfont/headscale on GitHub](https://github.com/juanfont/headscale) and [Headscale client support](https://headscale.net/stable/about/clients/)
- [iroh: what is iroh](https://docs.iroh.computer/what-is-iroh), [iroh 1.0 announcement](https://www.iroh.computer/blog/v1), [iroh relays](https://docs.iroh.computer/concepts/relays), [iroh pricing](https://www.iroh.computer/pricing), and [TechTimes on iroh 1.0](https://www.techtimes.com/articles/318490/20260616/peer-peer-library-iroh-10-ships-dial-devices-key-not-ip-address.htm)
- Tesseract: ADR-0009, ADR-0032, ADR-0039; `docs/plans/v0.10-desktop-backend.md`,
  `v0.21-device-pairing.md`, `v0.22-encrypted-transport.md`, `v0.25-remote-semantic-search.md`;
  `apps/desktop/src-tauri/src/server/mod.rs`, `pairing.rs`, `vault.rs`, `link_preview.rs`;
  `apps/desktop/src/screens/Settings.tsx`, `FirstRun.tsx`; `apps/mobile/src/api/client.ts`,
  `app/pairing.tsx`, `app.config.ts`; `docs/records/KNOWN_ISSUES.md`, `user_test.md`;
  `docs/ops/run.md`
