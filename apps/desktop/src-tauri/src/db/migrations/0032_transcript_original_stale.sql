-- Migration 0032 — a stale original (v0.37.1 round 8, ADR-0060 2026-12-13 amendment).
-- user_version 31 -> 32.
--
-- `transcript_original_stale = 1`: the memo's stored original no longer matches its words — a
-- peer that knows nothing of originals (or of this memo's) sent other words, or the same words
-- with other timings. The original is never deleted because of what a peer sent or didn't
-- send; it is kept and marked, and nothing is derived from it while marked: the memo shows its
-- words as they came, and the script setting, "Show the original" and the timing pass leave it
-- alone. Only an original a peer explicitly carries (or this desktop's own new transcript)
-- replaces it and clears the mark. Served and accepted as `transcriptOriginalStale: true` with a
-- `null` original. The phone has the same column (mobile MIGRATION_22).

ALTER TABLE objects ADD COLUMN transcript_original_stale INTEGER NOT NULL DEFAULT 0;
