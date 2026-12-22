# 0059. Phone and desktop sync only on the same sync protocol

**Status:** Accepted, 2026-12-14 (v0.37.1 round 10). The user approved requiring compatible
versions for sync before the public release.

## Context

Every phase until now kept each new phone working with older desktops, and each new desktop
working with older phones, by reading a missing field as "an older peer" and guessing what that
peer meant. The v0.37.1 review (rounds 3–9) kept finding ways a guess could lose data: an older
phone's push replacing a newer transcript original, an older peer's timing lines disabling timed
playback, a retained original hiding a new incomplete transcript. Each fix added another rule for
another kind of older peer. With a public release coming, the number of version pairs in the wild
only grows.

The deployed builds constrain the answer:

- No released phone or desktop sends or reads a protocol number. A released desktop serves
  `version` (the release number) on `/health`; nothing compares it.
- Every released phone (the push, pull and error paths read at releases 0.9.0, 0.12.0, 0.14.1,
  0.15.0, 0.16.1 and 0.17.0) reads any HTTP status other than
  401, 409 and the restart 503 as a plain error: the push loop records it and keeps `needs_push`,
  the pull throws before the cursor moves, and the pairing is kept. A 401 deletes the phone's only
  credential, a 409 makes it take the desktop's row over its own edit, and a 503 with
  `x-tesseract-restarted` is sent again once.

## Decision

1. **One number for the wire.** `SYNC_PROTOCOL` (`packages/shared/src/sync-protocol.ts`, mirrored
   by `apps/desktop/src-tauri/src/server/compat.rs`; a parity test keeps them equal) starts at 1.
   It is not the release number and not the phase number. Raise it, in both places, whenever a
   change to the wire would let an older peer lose or corrupt data.
2. **The phone names its protocol on every request** (`x-tesseract-sync-protocol`, built only by
   `authHeaders` in `apps/mobile/src/lib/sync-compat.ts`) and reads `syncProtocol` from `/health`.
3. **The desktop refuses an incompatible phone** after authentication: a missing, lower or
   unparseable header (an older phone) or a higher one (a newer phone) gets `426 Upgrade
   Required` with `{ error: "sync-protocol-mismatch", update: "phone" | "desktop",
   desktopProtocol, phoneProtocol, message }` from every route except four that never touch Vault
   data: `GET /health`, `POST /devices/me/sync-report`, `GET /devices/me/commands` and
   `DELETE /devices/me`. A bad or revoked token is still a 401. `POST /pair` is outside the gate.
4. **The phone pauses on an incompatible desktop.** A `/health` answer with no `syncProtocol`
   (every released desktop), another number, or a body that does not parse pauses sync: the run
   pushes and pulls nothing, settings are neither adopted nor sent, every request that reads or
   writes the Vault throws `SyncPausedError` before it is sent, and a 426 received mid-run ends
   the run the same way. The answer the phone believes is bound to the route it came from (the
   address and the token) and to when it was sent: a `/health` answer from a route no longer in
   use, or one sent before a 426 that arrived after it, is ignored and never reopens the gate. With
   no answer for the route in use, the phone stays paused (fails closed).
5. **Paused means nothing is lost.** Unsent rows and files keep `needs_push`; the pull cursor does
   not move; pending settings stay pending; the pairing is kept. Sync resumes on its own at the
   first run after both sides match.
6. **Both sides say which device to update.** The phone's sync status is the sentence
   `Sync paused: update Tesseract on <desktop>…` or `…on this phone…`; the Stream header shows
   "update needed" with the pending count and the dot is amber, not red. The desktop records its own
   sentence on the device's row (`devices.last_sync_status`), both when it refuses a request and
   when an incompatible phone reports, so Settings → Phone sync names an older phone that can only
   say "API error 426". The desktop shows such a phone as paused (amber, "sync paused, update
   needed"), not as failed, and Settings → Phone sync and the Inbox pill show the whole sentence.
   The release page says to update the desktop and every paired phone together
   (`release.yml`; a test keeps its protocol number equal to `SYNC_PROTOCOL`).
7. **Compatibility code stays until the gate is proven.** The rules that handle older peers'
   pushes (omitted fields, stale originals, the transcript-only fallback) are not removed in this
   round. They can go once the gate has been checked on the test desktop and a test phone, in both
   directions, and a release carrying it has been out long enough that no older peer is expected.
8. **An unversioned hand edit that competes with a stored one is kept as a separate Note.** A
   phone updated from 0.17.0 or earlier runs its migration 17, which leaves the words' version
   (`transcript_edited_at`) empty on a hand edit still waiting to be pushed, because that row's
   `modified_at` may be a later rename's. The updated phone speaks protocol 1, so the gate lets the
   push through with no `transcriptVersion`. Under the old whole-row rule it won by the rename's
   clock and replaced a newer hand edit made on the desktop. Neither side can tell which edit is
   newer, so neither is dropped: when a `'user'` voice memo push without a version meets a stored
   `'user'` memo whose words differ (spacing ignored), the memo keeps the desktop's words (other
   fields, such as a rename, still apply) and the desktop creates a Note titled "Phone edit not
   applied: <memo title>", whose first paragraph says what happened, followed by the phone's
   words. The Note syncs to the phone like any other, once per memo and words. The user approved
   preventing the loss; keeping the phone's words as a Note is the implementation's choice because
   it is reversible (copy the words back, delete the Note) and overwrites nothing.

## Consequences

- **Every deployed pair stops syncing until both apps are updated.** A user who updates only the
  desktop sees "update Tesseract on this phone" in Settings → Phone sync; one who updates only the
  phone sees "update Tesseract on <desktop>" on the phone. The release page of the first build
  carrying protocol 1 says that both apps have to be updated (decision 6). The phone has no OTA
  update (v0.32.2), so the phone update is a new APK. Once both are updated, everything that waited
  syncs; a hand edit that waited across the update may arrive as a Note beside the memo
  (decision 8) instead of replacing the desktop's words.
- An older phone's own status reads "API error 426" in its sync sheet; only the desktop can explain
  it. That is the one place the explanation depends on the newer side.
- Same-protocol peers still use last-write-wins and the stale-write guards; the protocol does not
  replace them (round 10 also fixed an obsolete same-protocol push replacing a saved original).
- A future protocol bump needs no new mechanism: raise the number on both sides in one release.
- Not covered: a phone and desktop on the same protocol number built from different commits (test
  builds). The number only protects released pairs if every wire change that matters raises it.

## Amendment 1 (2026-12-14, v0.37.1 round 11)

After the review of round 10, which reproduced a lost phone edit, a request sent to the previous
Vault after re-pairing, and a refused edit that still moved the transcript's clock.

1. **Answers belong to the pairing that asked.** The phone numbers its pairing credential
   (`getCredentialGeneration`, `lib/pairing-store.ts`; it moves on a re-pair or an unpairing,
   never when the walk stores a newer address, Vault id or desktop name). A route is installed,
   a probe's Vault id and desktop name are stored, settings are adopted, a LAN address is saved
   and a 401 unpairs only while the pairing that started the walk or request is still the stored
   one; a cached route of a previous pairing is never used. Settings are sent only to the route
   in use. A late answer from the previous pairing ends its request with nothing more sent
   (`PairingChangedError`, read like an unreachable desktop: unsent rows keep `needs_push`).
2. **A sync reply never erases a concurrent edit on the phone.** The row write that applies a
   desktop row names the state it may replace: a pull only a row with nothing to push, a push
   answer only the revision that was sent. When the desktop answers a push with the transcript it
   kept, the phone writes that row and clears `needs_push` in one transaction, for the sent
   revision only; until then the row stays pending, so an interrupted run sends it again and an
   edit made meanwhile is neither replaced nor marked sent. A hand edit's write is a transaction
   of its own, so it never runs inside (and is never rolled back with) a sync's.
3. **The Note of decision 8 is made once, by receipt.** A receipt (`unapplied_edit_receipts`,
   desktop migration 0033) keyed by the memo and the refused words is written in the same
   savepoint as the Note. A retried push adds nothing, even after the user renamed, edited or
   deleted the Note; two memos with the same title and words each keep their own Note.
4. **A refused edit changes nothing else of the memo's words.** When the desktop keeps a stored
   hand edit (or refuses an unversioned one), the stored words' version (`phone_transcript_at`)
   does not move, so a genuine edit made meanwhile is not refused as older; a refused unversioned
   edit also leaves the memo's view as it was. An unversioned push of the very edit the desktop
   keeps (a memo showing its original displays other words) is no conflict.
5. **The release notice is the same on every publish path and says what each device shows.**
   `scripts/release-sync-notice.md` is the paragraph `release.yml` puts on the release page and
   `scripts/local-release.ps1` writes as `release-notes.md` for `gh release create --notes-file`.
   It says that an updated phone and an updated desktop name the device to update, and that a
   phone on 0.17.0 or earlier only shows "API error 426".

## Amendment 2 (2026-12-14, v0.37.1 round 12)

After the review of round 11, which reproduced phone saves undone by a failed sync, a sync run
writing one Vault's data into another, and a write reaching a desktop rolled back to a build from
before this ADR.

1. **A save the phone reported is never undone by a sync.** The phone has one SQLite connection;
   op-sqlite queues transactions but runs a plain statement at once, inside whatever transaction
   is open. Every write made outside a transaction now goes through one of its own
   (`db/queuedWrites.ts`, applied in `getDb`), so it waits for an open sync transaction instead of
   joining it. A change that writes several statements (the values and the `needs_push` /
   `modified_at` revision that sends them: a rename, a note body, a bookmark comment) commits them
   in one transaction, so a pull can no longer land between them.
2. **A sync run belongs to the pairing it started under.** The run captures the pairing
   credential (`getCredentialGeneration`) and Vault. Every request it sends is bound to that
   credential (`apiForPairing`; a request found under another one is refused before it is sent),
   and every write it makes checks, inside its own transaction, that the phone's notes still
   belong to that Vault (`sync_meta`'s data-Vault key, which a Vault switch changes in its
   transaction) and that the credential is unchanged (`db/pairingBound.ts`). An answer that
   arrives after a re-pair is not read or handed on, and a restart refusal is resent only under
   the pairing of the first send. A run whose pairing has gone ends with `PairingChangedError`
   and records no status in the new Vault's database. Changes to the stored pairing take turns
   (`lib/pairing-store.ts`), so a metadata update that read the previous pairing can no longer
   write its token back over a new one.
3. **An answer to a push replaces only the row it answers.** Applying the desktop's kept
   transcript (or taking a refused row) first requires the row to exist, still pending, at the
   revision sent; a row removed since (Start fresh, a delete) is never re-created.
4. **A write reads the desktop's protocol again first.** A desktop rolled back to 0.17.0 or
   earlier at the same address and token accepts a write with the token alone. So `POST`, `PUT`,
   `PATCH` and `DELETE` on a data route, and every upload, first read `/health` again unless a
   write read it within one second (`WRITE_COMPAT_FRESH_MS`); no answer drops the route and sends
   nothing, and an answer naming another protocol (or none) pauses sync. A synced setting (the
   transcription mode, the incomplete-transcript threshold, the Hindi script) is sent only after
   the same re-read; a failed one stays pending. Only an answer the gate believed counts as that
   second's check. Reads keep the route's last answer. The residual window is that one second; replacing the desktop with another build
   takes far longer.
5. **Every local publish path carries the notice.** `bun run release --local` writes
   `release-notes.md` from `scripts/release-sync-notice.md` (`writeReleaseNotes`) and prints the
   same `gh release create … --notes-file … --generate-notes` as `local-release.ps1`;
   `docs/ops/releases-master.md` mode A lists it.

The desktop half of the round (a repeated unversioned edit keeps the words' version; transcript
ownership only from memo to memo) is ADR-0060's amendment of the same date.

## Amendment 3 (2026-12-21, v0.37.2 review round 3)

A sync run's writes are bound to **the run** as well as to its pairing. The stall watch
(`watchForStall`) abandons a run that stops making progress and lets the next trigger start
another, but the abandoned run's awaits still finish, and its row writes were guarded only by
`needs_push = 0`. A page it had already fetched could land after a newer run stored newer rows,
for every pulled column, and nothing re-pulled them. `PairingBinding` gains `isRunCurrent`, and
`pairingForRun(generation, () => isCurrentRun(gen))` passes it. `assertBound` checks it inside
every serialized write, after any note-gate wait, and refuses with `SyncRunSupersededError` (a
`PairingChangedError`, so the run ends quietly and says nothing about itself). The run also stops
before its next push or upload. History's one-note push belongs to no run and is unchanged.

Round 4 (the re-review, same day): the run also owns what it starts outside the database. Its
requests and native uploads are checked at dispatch, after the route walk, the protocol re-read
and the gate (`request` / `uploadAttachment`'s `owner`, from `apiForPairing(generation, owner)`),
and before a restart resend. Its `/health` probes adopt the desktop's settings, name, Vault id and
LAN address only while the run is current (checked again after each store's hydration and in the
pairing store's turn); a walk it started still installs the route for other callers. Its
Last-error writes are checked inside their queued transaction, and the watch's own status write is
skipped once a later run starts. The user's setting changes, pairing and History belong to no run
and are unchanged.

Round 5 (the third review, same day): late answers of a superseded run have no side effects. An
answer to a run's request, upload or download that arrives after the run was replaced is not acted
on: no unpairing on a 401 (checked again inside the pairing store's turn before the credential is
deleted, `clearPairing`'s predicate), no route dropped, no restart resend, no 426 recorded (checked again after the response body is read, the last wait before one is recorded; round 6); its
`refreshCompat` neither drops the route nor publishes protocol or write-window evidence. A shared
walk's effects belong to the caller that started it: when that run was replaced, its 401 is not
acted on and a current caller that joined gets a walk of its own; the walk still installs the route
for everyone, but with the Vault id this phone has stored, so a remint the walk saw is adopted by
the next current check (`adoptIdentity` → `commitVaultIdChange`), never left half-settled. A
setting send started by a probe (mode, threshold, Hindi script) runs only while one of the callers
sharing that credential's send loop is current, checked before the protocol re-read, before
dispatch and before the reply is adopted; a user who joined such a loop sends their own pending
change when it stops. The route's Incomplete-mark capability is kept with the route it was read
for. Requests already on the wire are not recalled; the user's own requests and setting changes,
pairing and History belong to no run.
Round 6 (the fourth review, same day): a run replaced while the pairing is read starts no walk, and
a current caller keeps walking afresh for as long as the walks it joins were started by replaced
runs. A known limitation, older than this work and widened slightly by round 5: until the next
current check adopts a remint that only a replaced run's walk saw (at most about one run
interval), a 401 carrying the reminted `X-Vault-Id` reads as "another Vault answered" rather than
as a revocation, as it already did for a phone that never saw the remint (`updateVaultId`'s v0.30.2
note). `KNOWN_ISSUES.md` 2026-12-21 records it.
