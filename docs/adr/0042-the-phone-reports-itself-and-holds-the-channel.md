# 0042 — The phone reports itself, and holds the channel

**Status:** accepted (2026-09-14). Extends [ADR-0032](0032-the-pairing-code-is-not-the-token.md), which made a phone a `devices` row the desktop can name, count and revoke, with the question 0032 did not ask: what that row is allowed to *say*. Sequenced under **ADR-0033** (reserved, unwritten — planned in full in [`docs/plans/v0.22-encrypted-transport.md`](../plans/v0.22-encrypted-transport.md)), which is why the channel below is a blocking HTTP GET and not a WebSocket.

## Context

The desktop had no way to answer "is my phone synced?" and was about to be asked to display the answer anyway.

The only device-facing fact it held was `devices.last_seen_at`, written from `auth_middleware` and throttled to one write per minute per device (`LAST_SEEN_THROTTLE_MS`, v0.21 D10). Both the migration header and `IMPLEMENTATION_PLAN.md` already said it was *"approximate by design and must not be rendered as a precise timestamp for a recent value"*. Three things follow from how it is written, and all three matter:

- **It cannot tell what happened.** A pull, a push, an attachment upload and a bare `/health` probe are the same event to it. "The phone talked to us" is the whole of its content.
- **It cannot see the phone's queue.** `objects.needs_push` and `attachments.needs_push` live on the phone. A capture sitting unsent in a pocket is invisible to the desktop by construction, and that capture is exactly what a person means when they ask whether their phone is synced.
- **It cannot tell a failure from silence.** A phone that has been off since Tuesday and a phone that threw `Network request failed` four minutes ago both produce an old timestamp.

Meanwhile the mobile app has had the real answer since v0.19.3. `deriveSyncHealth` (`apps/mobile/src/lib/sync-state.ts`) takes `{ syncing, pendingCount, lastSyncAt, lastSyncStatus }` and produces the five states its header dot paints. Two of those inputs are already persisted in `sync_meta` on **every** attempt, success or throw. The phone was not missing the information; it simply had no way to say it out loud.

The second half of the problem is the direction of the traffic. Every exchange between the two is the phone's idea: it pushes, it pulls, it probes, on launch, on foreground and on a 60-second interval (`use-sync-trigger.ts`). The desktop has never spoken first. So a "Sync now" button on the desktop had nothing to send a command *through* — it would have set a flag the phone would notice on its next sync, which is the moment it would have synced regardless. A button whose effect is indistinguishable from not pressing it is worse than no button, because it teaches the user that sync is broken.

## Decision

**The phone reports its own sync state, and holds a channel open while it is on screen. The desktop never infers either one.**

### The report is data the phone sends, stored on its row

`POST /devices/me/sync-report` carries `{ pendingObjects, pendingAttachments, status }`, and migration 0017 gives `devices` four nullable columns to hold it plus the time it arrived.

It is sent at the **start** of a run as well as at the end. That is the only way "syncing right now" can ever exist on the desktop: the phone is the only party that knows a run has begun, and a report sent only on completion could never distinguish in-flight from finished-a-while-ago.

`status` is `'ok'`, `'syncing'`, or the run's own error string, stored and rendered **verbatim**. Mobile's own sheet already calls that string *"the ONLY diagnostic this device has… anything that reduces it is a regression"*, and the desktop is the better place to read it — it has a keyboard, a window, and the Job queue next door. It is clamped to 500 characters, and the two counts are floored at zero — a negative backlog is not a smaller one, and `pending > 0` would have read it as an all-clear. Both guards live inside `record_sync_report`, not in the axum handler, since the HTTP layer here is deliberately untested and a rule written there is a rule with no test.

**Stored, not held in memory.** The common case is opening the laptop in the morning with the phone asleep in a pocket. An in-memory report would be empty exactly then — "unknown" at the moment the question is most likely to be asked.

### Presence is a parked request, and it is what "connected" means

`GET /devices/me/commands` blocks for up to 25 seconds and returns a possibly-empty command list. While it is parked, that device is connected; when it returns, times out, or its socket dies, it is not. `server::presence` holds the map, in memory on purpose — a connection that survived a restart would be a connection to nothing, the same reasoning `pairing_code` and `pending_pair` already carry.

This is a far better signal than `last_seen_at` and it costs nothing extra: the parked request goes through `auth_middleware` like everything else, so it refreshes `last_seen_at` on the way in.

Three properties are load-bearing:

- **Registration is RAII.** The guard's `Drop` frees the slot, so a handler that returns early or is cancelled cannot leave a ghost marked connected. A ghost is precisely the failure that makes "Sync now" lie — enabled against a phone that is gone. The slot carries a sequence number so a late `Drop` cannot evict the *replacement* registration of a phone that has already reconnected.
- **One parked request per device.** A second displaces the first, which then resolves with an error and returns an empty list. That bounds the resource without a rate limiter, and mirrors `pending_pair`'s "at most one at a time, refuse rather than queue".
- **Revoking drops the channel.** Same rule as every auth lookup filtering `revoked_at IS NULL`: a cut-off credential stops being reachable everywhere, not just at the door.

### A blocking GET, not SSE and not a WebSocket

This is the decision that has to survive v0.22.

ADR-0033 removes the cleartext listener and routes Vault traffic through a new native pinned-HTTPS module on the phone, because React Native's `fetch` exposes no hook for a certificate generated at runtime per Vault. A long-poll is an ordinary authenticated GET, so that module carries it unchanged — v0.22 re-routes this, it does not rebuild it.

The alternatives were both rejected on that ground first and their own merits second:

- **SSE.** React Native has no `EventSource`, so it would mean a streaming parser over `fetch` — and then the same parser again over the native module.
- **A WebSocket.** A second transport, with its own TLS handshake sitting outside v0.22 D8's module, needing a second pinning path built and tested separately. It buys a lower per-message cost on a channel that carries roughly one message a day.

The 25-second park is under a minute deliberately: many mobile networks and intermediaries drop an idle connection at 60s, and a timeout the *server* controls returns a clean empty list where a dropped socket returns an error the phone would have to classify.

### The channel is foreground-only, and the UI says so

Android suspends the JS thread on background, so a channel held there is not really held. `useCommandChannel` abandons it explicitly on background — the desktop then learns the phone is gone immediately, rather than waiting for a socket to rot.

The honest consequence is that **the desktop's "Sync now" works only while the phone's app is open.** That is a product limit, not a bug, and the entire mitigation is refusing to hide it: `request_device_sync` returns `device is not connected` when nothing is parked, and the button is disabled with "Open the app on the phone to reach it" beside it.

### Staleness overrides an all-clear, and never a failure

A report older than an hour from a phone that is not connected drops the colour to `warn` whatever it said. A stale all-clear is worse than no claim — it is a green pill describing this morning.

It applies to the untroubled states only. "It has been a while" is the less useful of the two sentences when the other one is "the phone told us it failed".

## Consequences

- **A phone paired before v0.27 reads as "never synced" until it next syncs**, on both the pill and the Settings row. The four columns are nullable with no backfill, and that is the decision: a backfill of `0 pending, status ok` would tell the user that every phone ever paired is synced, which is a claim nothing has made. NULL is a third state — *has told us nothing* — and is distinct from a reported failure everywhere it is rendered.
- **A desktop older than v0.27 answers 404 to both routes, and the phone does not care.** `reportSyncOutcome` swallows everything, and the command channel treats an error as "wait and retry". Mixed-version pairs keep syncing exactly as they did.
- **`last_seen_at` stops being evidence of anything and becomes trivia.** It is still written, still throttled, and now appears once — at the bottom of the pill's popover, as a relative age. `Settings.tsx`'s `lastSeenLabel`, which rendered it as "syncing now" under two minutes, is deleted: that was the desktop inferring a sync state from a timestamp that cannot carry one, which is the habit this ADR exists to end.
- **`--info` gains its first desktop consumer.** It was added in v0.19.3 for mobile's dot and `tokens.ts` said so; the comment is now wrong and has been corrected.
- **One vocabulary, finally.** Three descriptions of one fact existed: mobile's `formatAgo`, `Settings.tsx`'s `lastSeenLabel`, and the dead `formatSyncStatusLine`. `lib/device-link.ts` is now the desktop's only source of device-time strings, and it words them exactly as the phone does.
- **The suite settles the derivation and the guard, and can settle nothing else.** 28 new tests cover the precedence order, the staleness override, the multi-device aggregate, the presence guard's release and clear semantics, the status clamp and the pending-count floor. Every exit criterion of the phase is two devices talking to each other, which nothing in this repo can observe — `docs/records/user_test.md` § v0.27 and `docs/records/mobile_test.md` § v0.27 are what close it.
- **A new authenticated route is a new surface**, added after the 2026-08-21 assessment. `/devices/me/sync-report` carries its own 4KB body limit for the same reason `/pair` does, and the parked route is bounded by one-per-device against a `maxDevices` cap. Neither is rate-limited beyond that, on the same reasoning `pair_rate_limit` is kept off the authenticated router: a sync run is many requests per second by design.
- This is the same shape the repo keeps meeting. ADR-0028 found `modified_at` had been asked to mean something it never recorded; ADR-0039 found a URL had been assumed to come from the user. Here `last_seen_at` had been asked to mean "synced" when it only ever recorded "spoke". The check to run at design time is the same one: *what does this value actually witness?*
