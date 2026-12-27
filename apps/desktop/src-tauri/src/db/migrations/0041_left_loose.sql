-- Migration 0041: the notes the user wants in no box (v0.48, ADR-0067).
-- user_version 40 -> 41.
--
-- A loose note is offered the boxes it could go into. "Leave loose" is an answer too: such a note
-- is not asked about again, and the organiser does not file it, until its words change or the
-- user files it.
--   text_hash  SHA-256 of the text the answer was given for
-- What the user chose is not kept anywhere else: a filed note counts as part of its box from
-- then on, and that is how the next choices get better.
-- Desktop only: nothing the phone calls sends it. A new table: no rebuild, no backfill.

CREATE TABLE left_loose (
  object_id TEXT PRIMARY KEY REFERENCES objects(id) ON DELETE CASCADE,
  text_hash TEXT NOT NULL
);
CREATE TRIGGER trg_left_loose_filed AFTER UPDATE OF primary_collection_id ON objects
WHEN NEW.primary_collection_id IS NOT NULL
BEGIN
  DELETE FROM left_loose WHERE object_id = NEW.id;
END;
