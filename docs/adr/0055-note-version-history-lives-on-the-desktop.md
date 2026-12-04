# 0055 — Note version history lives on the desktop

**Status:** accepted (2026-11-17, the user's decisions for v0.35: snapshots every 5 minutes of
editing plus on close; retention chosen by the user in Settings; viewable on the phone too).
Plan: `docs/plans/v0.35-note-version-history.md`.

## Context

A Note's `content` is overwritten by every autosave (600 ms debounce on the desktop, and by
every Sync push from the phone). There is no way back to what a Note said an hour ago. The user
asked for version history for every Note, with Obsidian as the reference, and wants the length
of history to be a user setting so a longer history can later be a paid tier.

## Decision

**Versions are rows in a new desktop table, written by the Rust core, read by both apps.**

- **What gets versions.** Every `note` Object, whichever surface edits it: the Notes editor, a
  Canvas text card, and phone edits arriving through Sync. Other Object types do not.
- **Where.** Table `object_versions` in the desktop database (migration 0025). The phone stores
  none and has no schema change; it reads versions over HTTP while paired and online.
- **When.** The Rust write path that changes a Note's `content` records a version when the
  Note's newest version is 5 minutes old or older (or there is none) and the content differs
  from it. A `checkpoint_note_version` command, called when the user leaves a Note, records
  one more if the content changed since the last version. Autosave frequency is unchanged.
- **Source.** Each version says where the edit came from: `desktop`, `phone` (written by the
  Sync handler) or `restore` (the content that a restore replaced).
- **Retention is a setting.** `config.json` `versionHistoryDays`: 7, 30, 90, 365 or null
  (forever); default 30. A prune runs at startup and once a day: versions older than the
  window go; within it, older versions are thinned (all from the last 24 hours, one per hour
  for the last 7 days, one per day before that). The newest version of a Note is never pruned.
  The setting is a plain number so a future plan gate can cap it without a schema change.
- **Restore** writes the current content as a `restore` version first, then sets the Note's
  content through the normal update path, so the phone gets it by Sync like any edit.
- **The phone views, does not restore** (this phase). `GET /objects/:id/versions` and
  `GET /objects/:id/versions/:versionId`; contract in `packages/shared/src/api.ts`.
- **Deletion.** A Note purged from the Trash takes its versions with it (`ON DELETE CASCADE`).
  Moving a Note to the Trash keeps them.

## Consequences

- The database grows with editing; the retention setting and thinning bound it.
- History covers edits from now on; nothing before v0.35 can be recovered.
- A phone offline from the desktop cannot see history; it says so instead of showing nothing.
- Migration 0025 is also taken by the unmerged `v0.32-iroh-prototype` branch
  (`0025_device_keys.sql`). Whichever merges second renumbers its migration to the next free
  number before merging.

## Amendment (2026-11-17, the user's decisions after the v0.35 reviews)

- **The phone restores too.** `POST /objects/:id/versions/:versionId/restore` with the
  phone's last-seen `modifiedAt` runs the same restore on the desktop (the replaced body is
  kept as a `restore` version; the restored body's writer is recorded as the phone) and
  returns the restored Object, which the phone writes into its own database. A phone with
  unsynced edits to that note pushes them first; a stale `modifiedAt` gets the usual 409.
  This replaces "The phone views, does not restore" above.
- **History follows the search rule on the cleartext link.** All three history routes
  answer 403 `lan-fallback-is-cleartext` while `allowLanFallback` is on, as `/search` does
  (ADR-0037), and the phone refuses before asking. Until v0.22 encrypts the fallback, a
  phone on that link sees "History needs Tailscale" instead of the list.
- Known limit, unchanged by this amendment: a desktop editor that has the note open does
  not reload when the phone changes it, so typing there afterwards overwrites a phone
  restore, as it already overwrites a phone edit. *(Lifted by v0.36, 2026-11-19: the desktop now hears every phone write; an open note reloads
  when clean, shows "Changed on your phone" when you have unsaved typing, and a desktop save over
  a phone change is refused. See `docs/plans/v0.36-desktop-hears-phone-edits.md`.)*

## Amendment 2 (2026-11-17, the user's decision after the round-5 re-check)

**A phone restore runs only with the note's editor closed.** Restoring while the note
screen stayed open meant locking a live WebView editor, flushing its debounced saves and
fencing late ones; three review rounds kept finding races in that (a stalled WebView read
wedging every later save, `setEditable` manufacturing edits, sync pulls and list renames
writing around the lock). The phone now restores from History only after the note screen
for that note is closed and its last save has finished; while the restore runs, every local
writer of that note and every sync pull of it waits or skips, and a pulled row older than the
stored one is never written over it. The open editor is never locked.

## Amendment 3 (2026-11-18, the user's decisions after the device run)

- **Links after a phone restore of a markdown note can't stay wrong.** The phone-restore
  transaction records the note in a pending list ("its wikilinks need reconciling"). The desktop
  app drains that list with the editor's own markdown parser on startup, on the
  `note-versions-changed` event, every minute, whenever the user presses Sync on the desktop and
  whenever a phone sync reports in, and removes a note from the list only after a reconcile that
  matched the note's current body (the stale-body check from round 6). Nothing depends on one
  event being seen; no second copy of the markdown grammar is written in Rust.
- **History of a note that hasn't reached the desktop yet:** the phone syncs that note first,
  then loads its history, so the phone's own edits appear as versions. If the sync can't get
  through, it says "This note hasn't reached your desktop yet. History starts once it syncs."
  instead of the old "update the desktop app" message.

## Amendment 4 (2026-11-19, the user's decision in v0.36)

**A version can hold desktop typing that was refused.** When a Canvas text card's save is refused
because the phone changed the note (v0.36's base check), the card's typed text is recorded as a
version labelled Desktop before the "Keep mine" toast appears, so closing the toast loses nothing.
Such a version was never the note's stored body. The note keeps the phone's text; the user can
restore their typing from History at any time.

## Amendment 5 (2026-11-19, the user's decisions after the v0.36 round-2 re-check)

- **Leaving the Notes editor with "Changed on your phone" still up keeps your desktop typing.**
  The latest edit wins, and in that situation it is the typing done on this screen after the
  phone's change arrived. The phone's text is checkpointed to History (labelled Phone) before the
  typing is saved over it. (Timestamps from two devices are never compared to decide this.) The
  Canvas text card keeps Amendment 4's rule: the phone's text stays and the card's typing goes to
  History.
- **Draft versions are marked.** `object_versions` gains a marker for "refused desktop typing"
  (still migration 0025, unreleased). Duplicate checks skip drafts, so History doesn't record the
  phone's text twice around a draft, and History labels a draft as unsaved typing.

## Amendment 6 (2026-11-19, the user's decision on hiding to the tray)

**Hiding the window with "Changed on your phone" up saves both, in time order, and offers the
other choice later.** ✕ with close-to-tray on does what leaving the note does (Amendment 5a): the
phone's text is checkpointed to History, then the desktop typing becomes the note. Phone edits
that arrive while the window is hidden keep updating the note normally. When the window is shown
again, a toast says the desktop typing was kept and offers **Use phone's version instead**, which
restores the phone's text from History in one click (itself recorded as a version, so nothing is
lost either way).

## Amendment 7 (2026-11-22, the user's decision on v0.36 round 20; refines Amendment 5a)

When the editor is left, closed or hidden with the strip up, the typing wins over the phone's change
*the strip showed*: the phone's text is checkpointed and the typing saved over it, but only if that
body is still the stored one (or the editor's base, or the body of an earlier keep it follows). If
anything else was written meanwhile (a second phone edit the user never saw, another desktop
editor), nothing is replaced: the typing is kept as unsaved typing in History. While a left
editor's writes are still running, the note stays closed ("Still saving this note…").


## Amendment 8 (2026-12-01, the user's decision after the 2026-11-23 phone run)

**A title on its own counts.** A Note with a title and an empty body is not empty: it gets
versions like any Note (a new phone note named but not yet written showed "No earlier versions
yet"). Only a Note with neither a title nor a body is skipped. A rename on its own is a change:
the duplicate check compares the title as well as the body, and a title-only edit (desktop
`PATCH`, or a phone push that changes only the title) records a version under the same 5-minute
rule, with leaving the Note (`checkpoint_note_version`) recording it at once. A title-only Note
with no stored body is kept with an empty body. Restoring a version that differs only in its
title restores the title.
