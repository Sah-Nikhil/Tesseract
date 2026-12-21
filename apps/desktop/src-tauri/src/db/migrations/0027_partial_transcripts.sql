-- Migration 0027 — incomplete phone transcripts (v0.37, ADR-0058 2026-12-08 amendment).
-- user_version 26 -> 27.
--
-- A Phone-mode transcript the phone's engine cut short arrives marked
-- `transcript_by = 'mobile_partial'` (no column needed for the mark itself). Two nullable
-- INTEGER columns support it:
--
-- `objects.transcript_flagged_at` — when this desktop first saw the mark, on its own clock.
--   The auto-accept clock (`jobs::accept_stale_partials`, `partialAcceptAfter`) counts from
--   it. NULL whenever the memo is not marked.
--
-- `objects.phone_transcript_at` — the phone's `modifiedAt` of the last phone transcript the
--   upsert applied. A phone's transcript fields (content, owner, segments) are ordered by
--   this, not by the row's last-write-wins clock: a desktop rename made after the capture
--   must not make the phone's complete re-run (or its "Keep this text") disappear, and the
--   phone's push must not take back the title the user typed here. NULL until the first
--   phone transcript after this migration.
--
-- Plain ADD COLUMNs, no rebuild, no backfill.

ALTER TABLE objects ADD COLUMN transcript_flagged_at INTEGER;
ALTER TABLE objects ADD COLUMN phone_transcript_at INTEGER;
