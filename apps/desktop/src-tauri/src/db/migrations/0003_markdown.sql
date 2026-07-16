-- v0.13: markdown as a stored content format (ADR-0016) + import-review insight kind.

ALTER TABLE objects ADD COLUMN content_format TEXT NOT NULL DEFAULT 'tiptap'
  CHECK (content_format IN ('tiptap','markdown'));

-- SQLite cannot ALTER a CHECK constraint: rebuild `insights` with 'import_placement'
-- added to the kind list. No FK references insights and no trigger touches it, so a
-- plain copy/drop/rename is safe.
CREATE TABLE insights_new (
  id         TEXT PRIMARY KEY,
  kind       TEXT NOT NULL CHECK (kind IN ('duplicate','relationship_suggestion',
               'collection_suggestion','tag_duplicate','import_placement')),
  payload    TEXT NOT NULL,
  dedupe_key TEXT NOT NULL UNIQUE,
  status     TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','dismissed')),
  created_at INTEGER NOT NULL
);
INSERT INTO insights_new SELECT id, kind, payload, dedupe_key, status, created_at FROM insights;
DROP TABLE insights;
ALTER TABLE insights_new RENAME TO insights;
