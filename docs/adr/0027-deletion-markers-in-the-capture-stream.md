# 0027 — A deleted capture leaves a Deletion Marker in the Capture Stream

**Status:** accepted (2026-08-01). Extends [ADR-0014](0014-trash-with-tombstones.md) (soft delete + tombstones), and is bounded by [ADR-0007](0007-capture-stream-is-a-view-not-a-model.md) (the Capture Stream is a rendering, not a data model). Uses the pull mechanics of [ADR-0009](0009-laptop-only-backend-for-v1.md)'s laptop-only backend.

**Ended 2026-12-29 by [ADR-0065](0065-three-sections-on-the-phone.md) (v0.45.1):** the Capture Stream is gone, and its markers with it. `stream_tombstones` is still written, for the clean-up of left-over audio.

## Context

ADR-0014 made deletion work correctly across devices. Trashing sets `deleted_at`, which rides the `GET /objects?since=` pull as an ordinary field update; purging (after 15 days) hard-deletes the row and writes an `object_tombstones` entry the phone pulls and applies locally. Both halves are right, and neither was ever questioned.

What was never decided is what the *phone* should show afterwards, because the answer fell out of an implementation detail rather than a choice: every mobile list query filters `deleted_at IS NULL`, and the tombstone step runs `DELETE FROM objects`. So a capture deleted on the desktop simply stops existing on the phone — the bubble is gone from the Capture Stream on the next pull, with no marker, no toast, and no gap.

For every other surface that is correct. Notes, Search, Browse and Timeline are surfaces you go to in order to *find* something; a row you cannot open, act on, or restore is noise in a list whose job is retrieval.

The Capture Stream is not that kind of surface. It is a permanent scrollback of things *you* captured, in the order you captured them, and it is read the way you read a chat history — for continuity, not for lookup. A silent hole in it is a different failure from a missing search hit:

- You remember recording a memo on the walk home. It is not in the stream. Did the recording fail? Did the sync drop it? Did the pipeline eat it? Every one of those has happened during this project's development, and the phone gives you no way to tell them apart from a deliberate desktop deletion.
- The phone is often the only place a capture was ever *seen*. A voice memo recorded on the phone, transcribed on the phone, and filed on the desktop lives its visible life in the stream. Deleting it on the laptop silently rewrites the phone's record of what you did that day.

The user's framing: *"just to know that okay there was a file over here that was deleted — not to try to retrieve it."*

That last clause is the load-bearing half. This is explicitly **not** a request for mobile Trash, mobile restore, or a deleted-item archive. Retrieval stays a desktop action, exactly as ADR-0014 left it.

## Decision

**A deleted capture leaves a Deletion Marker in the Capture Stream, in the position the capture occupied: its Object Type icon, and the words "Deleted on desktop". Nothing else.**

Two states, because the user can act on exactly one of them:

| | in Trash (soft-deleted) | purged (past the 15-day window) |
|---|---|---|
| Local state | `objects` row present, `deleted_at` set | `objects` row gone; a `stream_tombstones` stub |
| Marker reads | "Deleted on desktop" + "In Trash — restore on desktop" | "Deleted on desktop" |
| If it is restored | marker becomes a live bubble again on the next pull | cannot happen |

### D1 — The Capture Stream only, not every mobile surface

Timeline, Notes, Search and Browse keep filtering deleted Objects out entirely. The argument for the marker is the argument for a scrollback's continuity, and it does not transfer to a lookup surface: a Search hit you cannot open is worse than no hit, and a Browse count that includes deletions is simply wrong. This asymmetry is not an inconsistency — it follows from what each surface is *for*, which CONTEXT.md already distinguishes.

### D2 — A marker is a local render artifact, not a new synced entity

ADR-0007 rejected a "message" model for the stream: one Object graph, many renderings, no parallel storage and no parallel sync logic. A Deletion Marker does not reintroduce one:

- It has no server representation, no endpoint, and is never pushed. Nothing about it crosses the wire in either direction.
- It stores no content — it is not a copy of the Object, degraded or otherwise.
- For a trashed capture it is not stored at all: the `objects` row is still there, and the marker is a *view* of `deleted_at IS NOT NULL`, which is as pure a rendering of existing state as any live bubble.

Only the purged case needs local storage, and only because desktop's tombstone payload is `(objectId, purgedAt)` — enough to delete a row, not enough to draw a marker where it was. Mobile therefore keeps `stream_tombstones (object_id, type, created_at, purged_at)`, written in the tombstone sync step immediately *before* the row is deleted, by copying two fields out of the row that is about to disappear.

That table has no foreign key to `objects`, deliberately and permanently. `PRAGMA foreign_keys` is ON, so a cascade would delete the marker in the same statement as the row it exists to outlive, and a non-cascading reference would abort the hard delete and wedge the tombstone step of every later sync. It is orphaned by construction.

### D3 — A marker is not a preview, and not a recovery affordance

No title, no transcript, no thumbnail, no duration, no tap target. Two reasons, and the second is the stronger one:

1. *Because that is what was asked for* — "not to try to retrieve it". Anything richer invites the user to try to act on the phone, where they cannot.
2. **Because a purged Object's words must not survive on the phone.** Once the desktop purges, the Vault's copy is gone for good; a marker carrying the title would leave text from a permanently deleted Object sitting in the phone's database indefinitely, unreachable by any deletion the user can perform. Keeping the type and the timestamp says *something was here and it was a voice memo* without preserving anything of what it said.

This is enforced at the query, not in the component: `listTrashedStreamCaptures` and `listPurgedStreamCaptures` select `(id, type, created_at)` and nothing more, and `listCaptureStream` keeps its `deleted_at IS NULL` filter rather than widening to carry both states. The renderer cannot leak what it was never handed.

### D4 — Markers are permanent

A marker outlives the Trash window and is never garbage-collected. This is the same tradeoff ADR-0014 already accepted for `object_tombstones` ("tombstone rows accumulate indefinitely, but at personal-Vault scale this is negligible"), for the same reason, at the same scale — four small columns per ever-purged capture. Expiring markers would also defeat the point: the hole they prevent would simply appear later.

## Considered options

- **Keep the silent disappearance.** Rejected on the evidence above: it is indistinguishable from data loss on the one surface where the phone is often the only witness.
- **Show markers everywhere deleted Objects are filtered.** Rejected — D1. It makes retrieval surfaces worse to make one scrollback better.
- **Let the marker carry the title, so you can tell which capture it was.** Rejected — D3. The extra recall is real but small, and it is bought by keeping text from permanently deleted Objects on the phone forever.
- **Give the marker a tap target that explains the Trash / offers "restore on desktop".** Rejected for now: mobile has no Trash surface and no restore path (mobile has never originated a delete either — `pushPatch` exists and has no callers), so a tap could only ever produce a sentence. That sentence is already the marker's second line, and it costs nothing to read.
- **Drop the marker when the Object is purged, keeping it only while restorable.** Rejected: it makes the marker a *restore* affordance rather than a record, and reintroduces the silent hole on a 15-day delay — the exact failure being fixed.
- **Make the phone the one that decides, by not applying tombstones.** Rejected outright: that is ADR-0014's resurrection bug, deliberately.

## Consequences

- **Mobile gains a table the desktop has no twin for** (`stream_tombstones`, migration 9) — the first such case. IMPLEMENTATION_PLAN.md's schema stays canonical for the Vault; this is not Vault data, it is what one device remembers about data that no longer exists. Mobile-local *columns* (`needs_push`, `pending_pipeline`, `wav_path`, …) already set this precedent; this extends it to a table.
- **The tombstone sync step is now order-dependent.** `recordStreamTombstone` must run before `hardDeleteObject`, and the ordering is invisible if reversed — the marker silently never appears, tests still pass, and the feature looks like it does nothing.
- **A restore on the desktop is free and automatic.** `deleted_at = NULL` bumps `modified_at`, the row rides the next pull, the marker becomes a bubble again. No mobile code participates. (Standing caveat, pre-existing: `upsertFromServer` skips rows with local `needs_push = 1`, so a phone-dirty row won't take a remote trash or restore until its own push lands.)
- **Mobile now has one Object-Type icon map** (`lib/object-display.ts`), matching desktop's `TypeIcon.tsx` rule. The marker needed the same glyphs the rest of the app uses, which is exactly when a second hand-rolled copy would otherwise have appeared.
- **The stream can now consist entirely of markers** — a Vault where everything captured on the phone was later deleted. It reads as a history of deletions, which is accurate. The empty-state copy still only shows when there is genuinely nothing.
- **This does not tick ROADMAP v0.8.5's open mobile-tombstone box.** That box wants an end-to-end *verification* on real hardware, which this change does not provide and in fact adds to: the marker is now part of what that check must confirm.

## What this does not change

- Deletion still originates on the desktop. The phone neither deletes nor restores (ADR-0014).
- Purge is still permanent, still cascades, still removes attachment files and cached copies. A marker is not a retained copy of anything.
- The Capture Stream is still origin-filtered (`source = 'capture_stream'`, ADR-0007) — a desktop-authored Object that was never a bubble never becomes a marker, which the `INSERT ... SELECT` enforces in SQL.
