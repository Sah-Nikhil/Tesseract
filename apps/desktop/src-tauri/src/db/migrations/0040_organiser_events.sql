-- Migration 0040: what has happened since the organiser last sorted (v0.47, ADR-0066).
-- user_version 39 -> 40.
--
-- Triggers write it, so no path that files, tags, reads or deletes a note can forget to: the
-- desktop's commands, the phone's requests, an import and a version restore all count. One row
-- per thing and kind, moved to the end when it happens again, so it stays small while the
-- organiser is off. A row is only a reason to sort again: deleting them all loses nothing.
--   kind  note_read | note_filed | note_gone | note_back | tags | box_formed | box_gone | box_renamed
--   what  the note or box
-- A migration that rebuilds one of these tables has to make its triggers again.
-- Desktop only: nothing the phone calls sends it.

CREATE TABLE organiser_events (
  seq  INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  what TEXT NOT NULL,
  at   INTEGER NOT NULL
);
CREATE INDEX idx_organiser_events ON organiser_events(kind, what);

-- Not a UNIQUE constraint: inside a trigger the outer statement's conflict rule wins, so a
-- repeated event would fail the write that caused it.
CREATE TRIGGER trg_event_once AFTER INSERT ON organiser_events BEGIN
  DELETE FROM organiser_events WHERE kind = NEW.kind AND what = NEW.what AND seq < NEW.seq;
END;

CREATE TRIGGER trg_event_note_read AFTER INSERT ON note_minds BEGIN
  INSERT INTO organiser_events (kind, what, at) VALUES ('note_read', NEW.object_id, unixepoch() * 1000);
END;
CREATE TRIGGER trg_event_note_read_again AFTER UPDATE OF text_hash ON note_minds BEGIN
  INSERT INTO organiser_events (kind, what, at) VALUES ('note_read', NEW.object_id, unixepoch() * 1000);
END;

-- Without the generative model a note is ready once Search has read it.
CREATE TRIGGER trg_event_note_embedded AFTER UPDATE OF status ON sync_jobs
WHEN NEW.job_type = 'embed_text' AND NEW.status = 'done' AND OLD.status <> 'done' AND NEW.object_id IS NOT NULL
BEGIN
  INSERT INTO organiser_events (kind, what, at) VALUES ('note_read', NEW.object_id, unixepoch() * 1000);
END;

-- Sync never writes filed_by_user or pinned, so only the user's own filing counts.
CREATE TRIGGER trg_event_note_filed AFTER UPDATE OF filed_by_user, pinned, primary_collection_id ON objects
WHEN OLD.filed_by_user IS NOT NEW.filed_by_user OR OLD.pinned IS NOT NEW.pinned
  OR (NEW.filed_by_user = 1 AND OLD.primary_collection_id IS NOT NEW.primary_collection_id)
BEGIN
  INSERT INTO organiser_events (kind, what, at) VALUES ('note_filed', NEW.id, unixepoch() * 1000);
END;
CREATE TRIGGER trg_event_note_gone AFTER UPDATE OF deleted_at ON objects
WHEN (OLD.deleted_at IS NULL) IS NOT (NEW.deleted_at IS NULL)
BEGIN
  INSERT INTO organiser_events (kind, what, at)
  VALUES (CASE WHEN NEW.deleted_at IS NULL THEN 'note_back' ELSE 'note_gone' END, NEW.id, unixepoch() * 1000);
END;

-- A tag the user wrote can name a box. Tags the AI suggested never file anything.
CREATE TRIGGER trg_event_tag_on AFTER INSERT ON object_tags WHEN NEW.source <> 'ai' BEGIN
  INSERT INTO organiser_events (kind, what, at) VALUES ('tags', NEW.object_id, unixepoch() * 1000);
END;
CREATE TRIGGER trg_event_tag_off AFTER DELETE ON object_tags WHEN OLD.source <> 'ai' BEGIN
  INSERT INTO organiser_events (kind, what, at) VALUES ('tags', OLD.object_id, unixepoch() * 1000);
END;

CREATE TRIGGER trg_event_box_formed AFTER INSERT ON collections BEGIN
  INSERT INTO organiser_events (kind, what, at) VALUES ('box_formed', NEW.id, unixepoch() * 1000);
END;
CREATE TRIGGER trg_event_box_gone AFTER DELETE ON collections BEGIN
  INSERT INTO organiser_events (kind, what, at) VALUES ('box_gone', OLD.id, unixepoch() * 1000);
END;
CREATE TRIGGER trg_event_box_renamed AFTER UPDATE OF name ON collections
WHEN OLD.name IS NOT NEW.name AND NEW.created_by = 'user'
BEGIN
  INSERT INTO organiser_events (kind, what, at) VALUES ('box_renamed', NEW.id, unixepoch() * 1000);
END;
