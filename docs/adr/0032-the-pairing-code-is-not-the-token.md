# 0032 — The pairing code is not the token

**Status:** accepted (2026-08-05). **Extended by [ADR-0042](0042-the-phone-reports-itself-and-holds-the-channel.md)** (v0.27: the phone reports its own sync state and holds a channel); v0.30.3 added a second revoke caller (the phone's own Disconnect) without changing any rule here. *(Pointer added 2026-09-24.)* **Amended by [ADR-0055](0055-phone-traffic-rides-iroh-to-paired-keys.md)** (2026-10-17, conditional on v0.32's gate): a device is its token and its iroh key. Corrects the pairing mechanism introduced by [ADR-0009](0009-laptop-only-backend-for-v1.md) (laptop-only backend) in v0.10. Interacts with [ADR-0026](0026-os-state-lives-in-the-os-app-behaviour-lives-in-config.md) (the app outlives its window, so an approval prompt must raise one). **ADR-0033 is reserved** (number held, not yet written) for the transport decision this one deliberately leaves open.

## Context

From v0.10 until v0.21, the desktop's Phone-sync auth was one string.

`VaultConfig.api_token` held 32 random bytes, hex-encoded, minted the first time Phone sync was switched on. `auth_middleware` compared the request's `Authorization: Bearer …` against it. And `pairing_info` put **that same string inside the QR code** on the Settings screen, alongside the addresses and the Vault id.

The design has one property that reads as simplicity and is actually the defect: the QR *is* the credential. Everything else follows.

### Anyone who has seen the screen has permanent access

Scanning was never the gate. A photograph, a screenshot, a screen share, a glance across a desk — each of those is the whole secret, and it never expired and was never consumed. There was no window during which the code was live and no state in which it stopped being live. The only revocation was rotating the token, which cut off every device at once.

### The server could not tell one phone from two

Not "did not" — *could not*. There was no device identity anywhere in the system, so there was nothing to count, nothing to name, nothing to show in a list, and nothing to revoke individually. A request either presented the string or it didn't.

This is worth stating precisely because the feature originally asked for was a **cap** on paired devices, and a cap is unbuildable on this foundation. Counting requires identity. The identity has to come first, and once it exists the cap is a `SELECT COUNT(*)` — while the thing that actually answers the user's question ("what is connected, and how do I remove that one?") turns out to be the list, not the number.

### The transport was never the boundary either

The server bound `0.0.0.0` unconditionally and the client speaks plain `http://` — Android required `usesCleartextTraffic: true` to permit it at all. On the Tailscale path that is harmless: WireGuard is underneath. On the local-network fallback it means an attacker able to intercept traffic reads the entire sync and lifts a token that then pulls the whole Vault at leisure, from anywhere that can reach the port.

That is a real exposure and it is **not** what this ADR fixes; see Consequences.

## Decision

**The QR carries a short-lived, single-use Pairing Code. A Pairing Code buys a prompt, not access. Approving that prompt mints a per-device token, and a device is a row that can be named, counted, dated and revoked on its own.**

Vocabulary, since the two are constantly confused: a **Pairing Code** is the ephemeral thing in the QR; a **token** is the long-lived credential a **Device** holds. They are never the same value. See CONTEXT.md.

### D1 — The code is not a credential

`POST /pair` takes `{ code, deviceName, platform }` and returns `{ token, deviceId, vaultId }`. The code appears in the QR; the token never does. A stolen QR is worth something only inside its window, only once, and only to somebody who can also get an Approve pressed on the desktop.

### D2 — Codes live in memory

`AppState.pairing_code`, not `config.json` and not SQLite. A code that survived a restart would be a code nobody is looking at, and there is never more than one outstanding. Nothing to persist, nowhere for a stale one to hide.

### D3 — 16 random bytes, hex

It is scanned, never typed, so there is no reason to trade entropy for readability.

### D4 — TTL 120 s, single-use, five attempts

The single-use property is the real lock: it is what makes a photographed QR useless and what refuses a second phone scanning the same still-fresh code. The TTL bounds a code left on screen. The attempt cap bounds an unauthenticated route from being an unbounded oracle — it is not what makes guessing hard, 128 bits is.

Each refusal has its own status and its own sentence (`401` wrong, `409` already used, `410` expired or locked). Collapsing them into one 401 is what makes a pairing screen useless: "someone already paired with this" is the sentence the user needs.

### D5 — Approval is always required

No setting. One fewer branch through the most security-sensitive route in the app, and pairing happens twice a year, so the friction costs nothing. It is a second lock rather than the primary one — D4 already stops a stale QR — but it is the lock the user can *see*, and it is the one that catches the case where the code has not leaked and the request is still not wanted.

### D6 — `POST /pair` long-polls

The request blocks on the answer, up to 90 s, via a `oneshot` channel and a timeout. The alternative — 202 plus a `/pair/status` route the phone polls — needs two endpoints, a second piece of pending state, and its own timeout, to produce the same experience. Here the phone's "waiting for approval" state is simply an in-flight request.

The phone's client timeout is set *past* the server's, so the server's answer always wins the race. An abort on the phone would otherwise leave the user watching a device that gave up while the laptop still had the dialog open.

### D7 — One pending pairing at a time

A second concurrent `POST /pair` gets 409. This is a single-user Vault (ADR-0009); a queue would be machinery for a situation that does not occur. It is also what keeps D6's held connection from being a resource-exhaustion vector on the one unauthenticated route.

### D8 — Approving shows the window first

Since v0.19.7 (ADR-0026) the app outlives its window and can be running with only a tray icon. An event emitted into a hidden webview is a request that silently times out, so `show_main_window` runs *before* the emit. The dialog also asks `pending_pairing` on mount, because a webview that reloaded would miss the event entirely.

### D9 — Tokens are stored hashed

`devices.token_hash` is the sha256; the plaintext is returned once and never written down. Verifying a token is the only thing the server needs to do with one, so the ability to read one back is a capability with no caller.

**Be precise about what this buys.** It protects the database at rest — a snapshot on a backup drive, a copied Vault folder. It does **nothing** for the wire. A token sniffed in flight on the LAN fallback is fully live until revoked, and nothing tells the user it happened. Any future summary of this release that implies otherwise is wrong.

### D10 — `last_seen_at` is throttled to once a minute per device

The auth middleware runs on every request and a sync run is many requests. An unthrottled write puts the db lock in the hot path of every page of every pull. The consequence is that the column is approximate and must never be rendered as a precise timestamp for a recent value.

### D11 — `max_devices`, default 2, checked before the prompt

Never raise a prompt for something that must then be refused. Lowering the cap revokes nothing — it refuses the *next* device — because revocation is an explicit act with a name attached to it.

The cap is deliberately the least important thing in this ADR. It was the original request; the device list is what actually answers it.

### D12 — The upgrade drops `api_token`, and every paired phone stops syncing

No legacy device row. The alternative — migrating the old shared token into `devices` as "Existing phone" — was rejected because an unnamed grandfathered row, in a list whose entire purpose is knowing what is connected, defeats the feature on day one.

The cost is real and is accepted: on upgrade, the phone 401s. That is only tolerable because of D13.

### D13 — A 401 un-pairs the phone, and the phone says so

`clearPairing` had existed in the mobile codebase since v0.11 and was **called from nowhere**. A 401 became a generic `ApiError` that every screen swallowed. Worse, `probeHealth` returned `false` for any non-ok response, so a revoked phone reported *"desktop unreachable (tried Tailscale, LAN, and mDNS rediscovery)"* — sending the user to debug a network that was working perfectly.

So: a 401 on any authenticated endpoint clears the stored pairing and notifies a subscribable store; `PairingGate` re-reads on that notification rather than once on mount; the pairing screen renders a reason banner. Without this, D12 is a silent breakage, and "silent breakage" is the failure mode this codebase already knows it is worst at.

### D14 — The local-network fallback becomes a switch, default on

`allow_lan_fallback`. On, the server binds `0.0.0.0` and advertises over mDNS, exactly as before. Off, it binds the Tailscale address alone and skips mDNS entirely.

**Off means the port is not present on the LAN at all**, which is a stronger statement than "present and refusing" — an unreachable port needs no crypto, and a listener that rejects strangers is still a listener that a valid stolen token can reach. Defaulting it *off* was considered and rejected: it would break every working setup on upgrade, and this release already breaks every pairing.

What was actually wrong before was not that the fallback existed. It was that it was invisible and unstoppable.

### D15 — Fallback off with no Tailscale is a refusal to start

`choose_bind` returns an error naming both remedies, and Settings surfaces it. The alternative — quietly binding `0.0.0.0` anyway with a warning — puts the user on the cleartext path they just opted out of, which is the exact situation the switch exists to prevent.

## Consequences

- **A leaked QR is now worth nothing after two minutes, or after one use, whichever comes first.** The threat that motivated this — someone who has merely *seen* the pairing screen — is closed.
- **Revocation is per-device and the list explains itself.** Revoked rows are tombstones, not deletes, so a phone that stopped syncing has a visible reason. Every auth lookup therefore carries `revoked_at IS NULL`; a query that forgets it silently re-authenticates every device ever removed.
- **`POST /pair` is the first and only unauthenticated route in the app.** Every guard on it is hand-written — TTL, single-use, attempt cap, device cap, one-at-a-time, and its own 4KB body limit rather than the 210MB attachment one. The policy lives in a pure `PairingCode` seam precisely because the axum surface here is deliberately untested (`src-tauri/CLAUDE.md`); a future guard added only to the handler is a guard with no test.
- **The wire is still cleartext on the LAN fallback, and that is now the largest remaining hole.** Per-device revocable tokens shrink the blast radius; the switch makes the exposure visible and stoppable. Neither encrypts anything. **ADR-0033 (v0.22)** takes the per-Vault self-signed cert with its fingerprint pinned out-of-band through the pairing QR — which is the correct trust channel and is available precisely *because* of the mechanism this ADR introduces. Two alternatives were examined and rejected there: a cert baked into every build (the private key ships with the app, so it is encryption without authentication) and app-layer AEAD keyed by the device token (lighter on the phone, arguably better authenticated, but a bespoke protocol with no forward secrecy where replay and nonce handling would be hand-rolled).
- **Amended v0.24.11: the LAN fallback ships off.** This ADR's D14 defaulted it **on**, reasoning that defaulting it off "would break every working setup on upgrade". That was wrong on its own terms — `write_config` serialises every field, so every config it has ever written carries an explicit `allowLanFallback`, and `#[serde(default)]` fires only for a missing one. No upgrade was ever at stake; what the default actually bought was a *fresh* Vault putting a cleartext port on the Wi-Fi without anyone choosing it. `default_allow_lan_fallback()` now returns `false`, `choose_bind`'s refusal is unchanged, and the first-run screen says what the switch costs before the user reaches Settings.
- **Token expiry is deliberately deferred, and this is the note for whoever builds it.** `devices` has `created_at`, `last_seen_at` and `revoked_at` but **no expiry column**, so a token is valid until a human revokes it — the reason a token lifted off the cleartext path is a permanent compromise rather than a bounded one. Bounding it needs a migration (`devices.expires_at`) *plus* renewal on the phone, and the renewal half is where the danger is. Two failure modes to design around before writing any of it. **(1) A desktop that is off for longer than the TTL strands the phone**: it cannot renew against a machine it cannot reach, so the token dies and the user re-scans a QR — which is recoverable, but it is a papercut aimed at the owner, not at an attacker. **(2) A racing renewal locks the device out silently**: a sync run is many concurrent requests, so two can both be handed a fresh token and the loser writes a stale one — the same "a UI whose only exit is a callback that may never fire" shape as v0.21's `PairingGate` hang, except the dead end is in storage rather than in a render. Neither is a reason not to build it; both are reasons not to build it casually. **ADR-0033's encrypted transport removes the threat expiry defends against**, which is why it is sequenced first.
- **The desktop can now interrupt the user because of something a phone did.** That is new, and it is why the prompt is bounded (90 s), single (D7) and window-raising (D8) rather than a toast that can be missed.
- The ambiguity removed here is the same *shape* as ADR-0023, 0024 and 0028: one value carrying two claims. `api_token` was simultaneously "the invitation" and "the credential", and every gesture that meant one bought the other. That is the fourth instance, and the pattern is now explicit enough to check for during design rather than after.
