-- Migration 0002 — Search & Timeline (v0.9). content_text + search_canvas_members
-- already exist from 0001 (seeded ahead of need); this migration adds the FTS5
-- index (D2) and Search History (CONTEXT.md).

CREATE VIRTUAL TABLE fts_objects USING fts5(
  title, ai_title, ai_summary, content_text,
  content='objects', content_rowid='rowid',
  tokenize='unicode61 remove_diacritics 2'
);

-- External-content sync triggers (D2). The classic pitfall: an UPDATE must delete
-- the OLD indexed values before inserting the NEW ones, using fts5's special
-- ('delete', rowid, ...old values...) row form. Also fires on v0.8.5's hard-delete
-- purge for free, and on v0.8.5 D8's merge-loser soft-delete (an UPDATE, not a
-- DELETE, so the update trigger below correctly re-indexes the loser's unchanged
-- title/content — nothing to purge until it's actually hard-deleted).
CREATE TRIGGER trg_objects_fts_insert AFTER INSERT ON objects BEGIN
  INSERT INTO fts_objects(rowid, title, ai_title, ai_summary, content_text)
  VALUES (new.rowid, new.title, new.ai_title, new.ai_summary, new.content_text);
END;

CREATE TRIGGER trg_objects_fts_delete AFTER DELETE ON objects BEGIN
  INSERT INTO fts_objects(fts_objects, rowid, title, ai_title, ai_summary, content_text)
  VALUES ('delete', old.rowid, old.title, old.ai_title, old.ai_summary, old.content_text);
END;

CREATE TRIGGER trg_objects_fts_update AFTER UPDATE ON objects BEGIN
  INSERT INTO fts_objects(fts_objects, rowid, title, ai_title, ai_summary, content_text)
  VALUES ('delete', old.rowid, old.title, old.ai_title, old.ai_summary, old.content_text);
  INSERT INTO fts_objects(rowid, title, ai_title, ai_summary, content_text)
  VALUES (new.rowid, new.title, new.ai_title, new.ai_summary, new.content_text);
END;

-- CONTEXT.md "Search History" — past query strings only, independent of results/layout.
CREATE TABLE search_history (
  id         TEXT PRIMARY KEY,
  query      TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_search_history_created_at ON search_history(created_at DESC);
