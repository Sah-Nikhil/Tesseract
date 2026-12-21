-- Migration 0028 — a memo keeps what the recognizer wrote (v0.37.1, ADR-0060 2026-12-10 amendment).
-- user_version 27 -> 28.
--
-- `objects.transcript_original`: nullable TEXT, JSON `{"text": "...", "segments": [...] | null}`
-- — the speech model's transcript in its own script (Hindi in Devanagari), set only when that
-- text holds Devanagari. `content` and `transcript_segments` then hold the transcript as shown,
-- in the Vault's `hindiScript` (Latin by default), derived from it by `ai::romanize`; a hand edit
-- (`transcript_by = 'user'`) freezes `content` and keeps this column. NULL — every existing row,
-- every English memo — means the transcript is shown as it is stored, exactly as before.
--
-- `vault_meta`: small key/value facts about the Vault that the database's own writers need.
-- First key: `hindi_script`, a mirror of `config.json`'s `hindiScript` (config stays the source;
-- `vault::open_vault` and every change write the mirror), so `write_desktop_transcript`, the
-- phone-push upsert and the timing pass, which hold only a connection, show new transcripts in
-- the right script.
--
-- A plain ADD COLUMN and a new table: no rebuild, no backfill (ADR-0060 amendment: memos
-- transcribed before this phase stay as they are).

ALTER TABLE objects ADD COLUMN transcript_original TEXT;

CREATE TABLE vault_meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
