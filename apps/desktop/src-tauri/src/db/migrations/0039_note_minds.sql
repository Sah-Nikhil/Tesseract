-- Migration 0039: what the generative model made of each note (v0.47, ADR-0066).
-- user_version 38 -> 39.
--
-- The generative model is shown a note and stopped just before it would name a folder for it; its
-- state at that point is one more clue to which notes belong together. Reading takes a fraction
-- of a second, once per note text. A cache: deleting every row costs one slower Sync.
--   text_hash  SHA-256 of the text that was read
--   scale      the state's largest number; each stored number is a share of it
--   state      little-endian i16, one per dimension of the model
-- Desktop only: nothing the phone calls sends it. A new table: no rebuild, no backfill.

CREATE TABLE note_minds (
  object_id TEXT PRIMARY KEY REFERENCES objects(id) ON DELETE CASCADE,
  text_hash TEXT NOT NULL,
  scale     REAL NOT NULL,
  state     BLOB NOT NULL
);

-- The boxes inside a box are no longer picked from a fixed list. The generative model looks at a
-- box's notes twice, proposes its own parts each time, and a part both looks agree on is made.
-- note_parts     what the last look at `box_id` said about a note: its part, or NULL for none.
-- collections.part = NULL on a box inside another: named from the old list, so the next look
--                that finds the same notes together may name it.
DROP TABLE note_parts;
CREATE TABLE note_parts (
  object_id TEXT PRIMARY KEY REFERENCES objects(id) ON DELETE CASCADE,
  box_id    TEXT NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
  text_hash TEXT NOT NULL,
  part      TEXT
);
UPDATE collections SET part = NULL WHERE part_of IS NOT NULL;
