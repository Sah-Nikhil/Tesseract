-- Migration 0030 — the user's edit kept beside the original (v0.37.1 round 4, ADR-0060
-- 2026-12-12 amendment). user_version 29 -> 30.
--
-- `objects.transcript_user_edit`: nullable TEXT — the words of the user's hand edit of a voice
-- memo's transcript (paragraphs joined by "\n"), set by every hand edit on either device. With
-- `transcript_original` it lets an edited memo show either one without losing the other.
-- `objects.transcript_view`: nullable TEXT — NULL (the edit) or 'original': which of the two the
-- memo shows while the Hindi script is Devanagari (in Latin it always shows the edit). A user
-- choice ("Show the original Devanagari" / "Back to my edit"), synced; changing it is a write
-- that moves `modified_at`. `content` stays the words shown (`ai::romanize::rederive_one`).
-- NULL on every existing row: an older edit has no stored copy until the user first shows the
-- original, which copies the words it showed. No backfill.

ALTER TABLE objects ADD COLUMN transcript_user_edit TEXT;
ALTER TABLE objects ADD COLUMN transcript_view TEXT;
