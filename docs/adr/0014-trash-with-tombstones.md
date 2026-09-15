# 0014 — Deletes are soft (Trash, 15-day retention) with tombstones for cross-device hard-delete

**Status:** accepted (2026-07-13). Status line added 2026-09-15 by the plan/ADR audit; the date is this file's first commit. ADRs 0001–0017 predate the `Status` / `## Context` / `## Decision` / `## Consequences` shape the numbered ADRs from 0018 on all follow — their bodies are left as written.

Deleting an Object sets `deleted_at` rather than removing the row. This is a plain field update, so it rides the existing last-write-wins sync mechanism (`IMPLEMENTATION_PLAN.md`) for free — no special-casing needed for the soft-delete stage, and restore is just setting `deleted_at` back to null. After 15 days, an opportunistic purge job hard-deletes the row, cascades to its Tags/Relationships/embeddings/attachment files, and writes a row to a small `object_tombstones` table. The other device's next sync pulls tombstones alongside changed Objects and applies the hard delete locally — without this, a purged Object would silently reappear the next time the other device pulls "changes since X," since a normal diff-by-timestamp pull has no way to represent "this no longer exists."

## Considered Options

- Hard delete immediately, no Trash — rejected: no undo for accidental deletion, and doesn't match the explicit requirement for a 15-day Trash window.
- Tombstone from the moment of soft-delete (rather than only at hard-delete/purge time) — rejected: unnecessary, since the soft-delete stage is already just a field update on an existing row and syncs correctly without one. Tombstones are only needed once the row itself stops existing.

## Consequences

Tombstone rows accumulate indefinitely (one per ever-purged Object), but at personal-Vault scale this is negligible — not worth building tombstone garbage-collection for.
