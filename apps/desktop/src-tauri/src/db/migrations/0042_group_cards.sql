-- Migration 0042: what the user said about whole groups of notes (v0.49, ADR-0068).
-- user_version 41 -> 42.
--
-- The organiser shows a group of notes on a card and the user says yes or no. The cards are
-- worked out when they are asked for and never stored; these are the answers, and the one thing a
-- card can't be worked out from: which boxes a sort made that nobody has looked at yet.
--   unchecked_boxes  a box a sort made, until the user answers its card, files a note into it or
--                    pins one there. Boxes made before this migration are not in it, so they are
--                    never asked about.
--   kept_out         a note the user unticked: never put in or offered that box again, until its
--                    words change or the user files it there. text_hash: SHA-256 of the text the
--                    answer was given for, as in left_loose.
--   refused_groups   the notes of each group the user said no to, one row per note.
-- A migration that rebuilds `objects` has to make the two triggers on it again.
-- Desktop only: nothing the phone calls sends any of it. New tables: no rebuild, no backfill.

CREATE TABLE unchecked_boxes (
  collection_id TEXT PRIMARY KEY REFERENCES collections(id) ON DELETE CASCADE
);

CREATE TABLE kept_out (
  object_id     TEXT NOT NULL REFERENCES objects(id) ON DELETE CASCADE,
  collection_id TEXT NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
  text_hash     TEXT NOT NULL,
  PRIMARY KEY (object_id, collection_id)
);
CREATE INDEX idx_kept_out_box ON kept_out(collection_id);

CREATE TABLE refused_groups (
  group_id  TEXT NOT NULL,
  object_id TEXT NOT NULL REFERENCES objects(id) ON DELETE CASCADE,
  PRIMARY KEY (group_id, object_id)
);
CREATE INDEX idx_refused_groups_note ON refused_groups(object_id);

-- Sync never writes filed_by_user or pinned, so this is the user putting a note in a box, or
-- holding one there. A box inside another counts for the whole one.
CREATE TRIGGER trg_box_checked AFTER UPDATE OF filed_by_user, pinned, primary_collection_id ON objects
WHEN NEW.primary_collection_id IS NOT NULL AND (NEW.filed_by_user = 1 OR NEW.pinned = 1)
BEGIN
  DELETE FROM unchecked_boxes WHERE collection_id = NEW.primary_collection_id
    OR collection_id = (SELECT part_of FROM collections WHERE id = NEW.primary_collection_id);
END;
CREATE TRIGGER trg_kept_out_filed AFTER UPDATE OF filed_by_user, primary_collection_id ON objects
WHEN NEW.primary_collection_id IS NOT NULL AND NEW.filed_by_user = 1
BEGIN
  DELETE FROM kept_out WHERE object_id = NEW.id AND (collection_id = NEW.primary_collection_id
    OR collection_id = (SELECT part_of FROM collections WHERE id = NEW.primary_collection_id));
END;

-- Every other answer files a note or removes a box, which the triggers of 0040 see already.
CREATE TRIGGER trg_event_group_refused AFTER INSERT ON refused_groups BEGIN
  INSERT INTO organiser_events (kind, what, at) VALUES ('group_refused', NEW.group_id, unixepoch() * 1000);
END;
CREATE TRIGGER trg_event_group_allowed AFTER DELETE ON refused_groups BEGIN
  INSERT INTO organiser_events (kind, what, at) VALUES ('group_refused', OLD.group_id, unixepoch() * 1000);
END;
