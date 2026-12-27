-- Migration 0037: a second reading of each note, made for sorting (v0.45, ADR-0064).
-- user_version 36 -> 37.
--
-- `object_embeddings_text` holds the reading Search uses. Sync also reads the same text with the
-- small model's clustering prompt, and keeps the answer here so a note is read again only after
-- its words change. A cache: deleting every row costs one slower Sync and nothing else.
--   text_hash  SHA-256 of the text that was read
--   reading    768 little-endian f32
-- Desktop only: nothing the phone calls sends it. A new table: no rebuild, no backfill.

CREATE TABLE sort_readings (
  object_id TEXT PRIMARY KEY REFERENCES objects(id) ON DELETE CASCADE,
  text_hash TEXT NOT NULL,
  reading   BLOB NOT NULL
);
