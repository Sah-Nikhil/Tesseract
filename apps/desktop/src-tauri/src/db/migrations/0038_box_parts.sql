-- Migration 0038: projects, and the boxes inside their box (v0.46, ADR-0065).
-- user_version 37 -> 38.
--
-- collections.part_of   the box this one sits inside; NULL for an ordinary box. One level only.
-- collections.part      which part of the project it holds ("Marketing"), kept apart from `name`
--                       because the user may rename the box.
-- projects              names that keep coming up in the notes, each asked about once. `name` is NULL
--                       when it is not something the user is building or running. `collection_id`
--                       turns NULL when the user deletes the box, and the row stays, so Sync does
--                       not make the box again.
-- note_parts            the generative model's first and second choice of part for a note, kept
--                       until the note's words change, so it is asked about each note once.
-- Desktop only, and new columns are nullable: no rebuild, no backfill.

ALTER TABLE collections ADD COLUMN part_of TEXT REFERENCES collections(id) ON DELETE SET NULL;
ALTER TABLE collections ADD COLUMN part TEXT;

CREATE TABLE projects (
  word          TEXT PRIMARY KEY,
  name          TEXT,
  collection_id TEXT REFERENCES collections(id) ON DELETE SET NULL
);

CREATE TABLE note_parts (
  object_id TEXT PRIMARY KEY REFERENCES objects(id) ON DELETE CASCADE,
  text_hash TEXT NOT NULL,
  first     TEXT NOT NULL,
  second    TEXT NOT NULL
);
