# 0066 — The phone can move things to the Trash; restoring stays on the desktop

**Status:** accepted (2026-12-29, the user's decision). **Amends**
[ADR-0014](0014-trash-with-tombstones.md) (who may delete) and
[ADR-0027](0027-deletion-markers-in-the-capture-stream.md) (a marker now says "Deleted", not "Deleted on
desktop"). Built in v0.45.1. 0065 is kept for the phone's new layout.

## Context

The phone could not delete anything. A bad memo or a wrong photo stayed until the user was back at the
desktop. Deleting already travelled the other way: the desktop sets `deleted_at`, and the phone pulls it.

## Decision

- **A swipe to the right on a card in the Vault deletes it**, in Notes, the Timeline, a folder and a Tag.
  The Vault is the leftmost section, so that swipe has no other meaning there. A screen reader offers
  "Move to Trash" among the card's actions.
- **It goes to the desktop's Trash, not away.** It waits there 15 days like anything else. The phone has no
  Trash screen; it is restored on the desktop.
- **Undo for five seconds, on the phone only.** Until that time is over the desktop is not told, so Undo
  has nothing to take back there. The sync claims a delete just before it asks the desktop; Undo works only
  on an unclaimed one, so the two can't both win.
- **The delete is a promise kept in the phone's database** (`pending_trash`). It survives closing the app and
  having no desktop. Until the desktop has taken it, no row the desktop sends brings the Object back.
- **Sent only when the desktop has all of it.** The Object's row and every recording or photo of it go
  first; until they have arrived, the delete waits. Otherwise a failed upload and a purge 15 days later
  would erase the only copy. A file too big for the desktop can never arrive, so that delete is given up and
  the Object shows again, with the reason in the sync status.
- **A purge never erases what the desktop never got.** When the phone hears that an Object was purged and it
  still holds a Note's unsent text or a file that never went up, the Object stays, with its id, and is sent whole
  again; the desktop takes it and drops the tombstone. The phone remembers which purge it answered this way
  (`kept_purges`), because an older desktop lists the same one again. This holds for deletes made on the desktop too, and was
  missing before.
- **A Note changed on both sides keeps both texts.** The desktop's version goes to the Trash, and the
  phone's goes there as a Note of its own.
- **A delete wins over an edit made on the desktop meanwhile.** Nothing is lost by that: the edited Object is
  in the Trash.
- **A Custom Canvas can't be deleted from the phone.** Everything on it goes with it, and the phone can't
  show what that is. The desktop refuses it too, whoever asks.

## Consequences

- One new route, `POST /objects/:id/trash`. It answers `trashed: false` for an Object it doesn't have, because
  404 is what a desktop without the route says.
- **An older desktop** keeps working (no change of sync protocol: nothing can be lost). The Object stays
  hidden on the phone, the sync status asks to update the desktop, and the delete goes through after that.
- If the desktop took a delete but its answer was lost, the phone sends it again. An Object restored on the
  desktop in between goes back to the Trash. It can be restored again.
- A memo whose transcript finishes on the phone after its delete was sent is marked unsent again. If the desktop
  has purged it before the next sync, it comes back as a memo. Rare (15 days without a sync) and nothing is lost.
- A Markdown Note kept because of a conflict doesn't take its pictures along; they are with the desktop's version,
  in the same Trash.
- Pairing with another Vault keeps the promise only with the Objects that are kept.
