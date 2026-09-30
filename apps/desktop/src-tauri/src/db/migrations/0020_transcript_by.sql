-- Migration 0020 — who made a voice memo's transcript (v0.31.10, ADR-0049).
-- user_version 19 -> 20.
--
-- v0.31.2 made the phone transcribe short memos on a shortened Whisper window, and those
-- transcripts can lose or invent words. ADR-0049 makes such a transcript a draft: the phone
-- marks it 'mobile_draft', the desktop re-transcribes the memo on the full window and writes
-- 'desktop', and a later draft push never overwrites that (`upsert_object_core`'s guard).
--
--   NULL           final: from before v0.31.10, the phone's full window, or no transcript
--   'mobile_draft' the phone's short-window transcript; the desktop will replace it
--   'desktop'      the desktop's full-window transcript
--   'user'         reserved for an edited transcript; nothing automatic may overwrite it
--
-- Plain ADD COLUMN: nullable, no CHECK (a new value later needs no table rebuild, and the
-- push is validated nowhere else either), no backfill (every existing memo is final, so no
-- phone re-downloads the Vault and nothing is re-transcribed). Mobile: its migration 12.

ALTER TABLE objects ADD COLUMN transcript_by TEXT;
