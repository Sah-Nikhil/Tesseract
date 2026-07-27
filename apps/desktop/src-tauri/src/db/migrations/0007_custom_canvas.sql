-- Migration 0007 — Custom Canvas (v0.17, ADR-0020).
--
-- Four changes. Two are table rebuilds, because SQLite cannot ALTER a CHECK
-- constraint (`0003_markdown.sql` documents the same dance for `insights`, where
-- it was trivial — nothing referenced that table).
--
--   1. `objects.type`      — CHECK REMOVED entirely (see "Why the type CHECK is
--                            gone" below), making room for 'custom_canvas'.
--   2. `canvases.kind`     — CHECK widened to ('inbox','custom').
--   3. `object_ext_canvas` — new 1:1 host-Object <-> Canvas mapping (D1/D4).
--   4. `sync_jobs.job_type`— 'fetch_link_preview' pre-declared now so sub-phase
--                            v0.17.2 (link previews) needs no second rebuild.
--
-- ============================================================================
-- Why the type CHECK is gone (v0.17 decision, amends ADR-0004)
-- ============================================================================
-- The CHECK listed the 14 Object Types, so adding a 15th forced a full rebuild
-- of a 22-column table with 8 FK dependants, 4 indexes, and 3 triggers feeding a
-- rowid-keyed external-content FTS index — on desktop AND on mobile, in the same
-- release, or the phone's next pull hits a constraint failure and wedges the sync
-- loop forever (it throws before the cursor advances, so every retry re-pulls the
-- same page). That is a lot of risk to re-run for what ADR-0004 already calls a
-- code-defined enum.
--
-- So enforcement moves to the layer that owns it: `commands::objects::OBJECT_TYPES`
-- + `validate_object_type`, called by `insert_object` and `upsert_object_core` —
-- the two funnels EVERY write passes through, including the phone's `POST /objects`.
-- That path previously had no runtime guard at all except this CHECK (Rust types
-- `type` as a bare String; the shared TS `ObjectType` union is compile-time only
-- and does not constrain JSON arriving over HTTP). Net effect: strictly more
-- coverage than before, a readable error instead of "CHECK constraint failed:
-- objects", and no future Object Type ever needs a migration on either app.
--
-- `canvases.kind` KEEPS its CHECK — genuinely closed at two values, both of which
-- drive behaviour (`ensure_inbox` selects on kind='inbox'), and it is rebuilt here
-- regardless since removing a CHECK costs exactly as much as widening one.
--
-- ============================================================================
-- The three landmines in the `objects` rebuild — all mandatory
-- ============================================================================
-- (a) FK enforcement must be OFF, and `defer_foreign_keys` is NOT enough.
--
--     With `foreign_keys = ON`, `DROP TABLE objects` performs an implicit
--     `DELETE FROM objects`, and that DELETE FIRES EVERY `ON DELETE CASCADE`
--     pointing at the table — silently emptying object_tags, attachments,
--     relationships, object_ext_task and sync_jobs before the drop even
--     completes. `PRAGMA defer_foreign_keys` does not save you: it defers
--     constraint *checking*, not referential *actions*. (Measured, not assumed:
--     a probe with defer_foreign_keys ON took object_tags and attachments 1 -> 0
--     rows and then still failed with "FOREIGN KEY constraint failed".)
--
--     A plain `PRAGMA foreign_keys` is a documented no-op inside a transaction,
--     so it cannot be set from this file at all. `db/mod.rs::run_migrations_to`
--     therefore disables enforcement AROUND the transaction and runs
--     `pragma_foreign_key_check` before commit — SQLite's own documented
--     procedure for this kind of schema change. 8 tables reference `objects`:
--     object_ext_task, object_ext_contact, attachments, object_tags,
--     search_canvas_members, relationships (x2), sync_jobs.
--
-- (b) NEVER `INSERT INTO objects_new SELECT * FROM objects`. Both 22-column lists
--     are spelled out below. `COLS` (commands/objects.rs) names only 19 of them —
--     `embedded_hash`, `embedded_hash_image` and `content_text` are DB-internal
--     and never cross IPC, so a COLS-derived copy would silently drop them:
--     losing the two hashes forces a full re-embed of every Object, and losing
--     content_text empties the FTS index. Positional column drift is exactly the
--     bug class that broke every image card in v0.13.
--
-- (c) `fts_objects` is an external-content FTS5 index keyed on `objects.rowid`
--     (0002_search.sql), and `search/mod.rs` JOINs `objects.rowid = fts_objects.rowid`
--     directly. So rowids are copied EXPLICITLY below — a rebuild would otherwise
--     reassign them and that join would silently return the wrong rows. The three
--     triggers drop with the table and are recreated verbatim, and the index is
--     rebuilt afterwards as belt-and-braces.
--
-- BACK UP A REAL VAULT BEFORE RUNNING THIS AGAINST ONE.

-- (No pragma here — see landmine (a). FK enforcement is disabled by the runner,
-- outside this file's transaction, because a PRAGMA here would be a silent no-op.)

-- --------------------------------------------------------------------------
-- 1. objects — rebuild without the `type` CHECK
-- --------------------------------------------------------------------------

-- Triggers reference `objects` and would be dropped with it anyway; dropping them
-- explicitly first also stops the row copy below from firing 1 insert-trigger per
-- row into an index we are about to rebuild wholesale.
DROP TRIGGER IF EXISTS trg_objects_fts_insert;
DROP TRIGGER IF EXISTS trg_objects_fts_delete;
DROP TRIGGER IF EXISTS trg_objects_fts_update;

CREATE TABLE objects_new (
  id                    TEXT PRIMARY KEY,
  -- No CHECK: ADR-0004's fixed enum is enforced in Rust (see the header above).
  type                  TEXT NOT NULL,
  title                 TEXT,
  ai_title              TEXT,
  ai_summary            TEXT,
  content               TEXT,
  source                TEXT NOT NULL,
  created_at            INTEGER NOT NULL,
  modified_at           INTEGER NOT NULL,
  primary_collection_id TEXT REFERENCES collections(id),
  pinned                INTEGER NOT NULL DEFAULT 0,
  list_pinned           INTEGER NOT NULL DEFAULT 0,
  canvas_id             TEXT REFERENCES canvases(id),
  canvas_x              REAL,
  canvas_y              REAL,
  deleted_at            INTEGER,
  embedded_hash         TEXT,
  embedded_hash_image   TEXT,
  content_text          TEXT,
  ai_enriched_by        TEXT CHECK (ai_enriched_by IN ('mobile_draft','desktop')),
  content_format        TEXT NOT NULL DEFAULT 'tiptap' CHECK (content_format IN ('tiptap','markdown')),
  duration_ms           INTEGER
);

-- Explicit rowid + all 22 columns, both lists in the same order. See (b) and (c).
INSERT INTO objects_new (
  rowid,
  id, type, title, ai_title, ai_summary, content, source, created_at, modified_at,
  primary_collection_id, pinned, list_pinned, canvas_id, canvas_x, canvas_y,
  deleted_at, embedded_hash, embedded_hash_image, content_text, ai_enriched_by,
  content_format, duration_ms
)
SELECT
  rowid,
  id, type, title, ai_title, ai_summary, content, source, created_at, modified_at,
  primary_collection_id, pinned, list_pinned, canvas_id, canvas_x, canvas_y,
  deleted_at, embedded_hash, embedded_hash_image, content_text, ai_enriched_by,
  content_format, duration_ms
FROM objects;

DROP TABLE objects;
ALTER TABLE objects_new RENAME TO objects;

-- Indexes drop with the old table (0001_init.sql) — recreate all four verbatim.
CREATE INDEX idx_objects_type ON objects(type);
CREATE INDEX idx_objects_created_at ON objects(created_at);
CREATE INDEX idx_objects_modified_at ON objects(modified_at);
CREATE INDEX idx_objects_collection ON objects(primary_collection_id);

-- Recreated verbatim from 0002_search.sql. The classic external-content pitfall:
-- an UPDATE must delete the OLD indexed values (via the ('delete', rowid, ...old)
-- row form) before inserting the NEW ones.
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

-- Rowids were preserved above, so the index should already be consistent — this
-- makes it certain rather than merely likely. Not optional.
INSERT INTO fts_objects(fts_objects) VALUES('rebuild');

-- --------------------------------------------------------------------------
-- 2. canvases — widen `kind` to ('inbox','custom')
-- --------------------------------------------------------------------------
-- Two tables reference canvases(id): objects.canvas_id (plain REFERENCES, no
-- ON DELETE action) and search_canvas_members.canvas_id (ON DELETE CASCADE).
-- The implicit DELETE inside DROP TABLE fires that cascade — harmless, because
-- search_canvas_members has been documented-empty dead schema since 0001 (v0.9
-- D7: the search results board persists nothing). The objects.canvas_id check is
-- deferred to COMMIT by the pragma above, by which time the rows are back.

CREATE TABLE canvases_new (
  id         TEXT PRIMARY KEY,
  -- v0.17: 'custom' is a named, user-created freeform surface that is itself an
  -- Object (ADR-0020). 'inbox' remains the one Sync-managed Canvas (ADR-0003).
  -- Unlike objects.type this stays a CHECK: two values, closed, and both drive
  -- behaviour (ensure_inbox selects on kind='inbox').
  kind       TEXT NOT NULL CHECK (kind IN ('inbox','custom')),
  name       TEXT,
  scene_json TEXT,
  created_at INTEGER NOT NULL
);

INSERT INTO canvases_new (rowid, id, kind, name, scene_json, created_at)
SELECT rowid, id, kind, name, scene_json, created_at FROM canvases;

DROP TABLE canvases;
ALTER TABLE canvases_new RENAME TO canvases;

-- --------------------------------------------------------------------------
-- 3. object_ext_canvas — the 1:1 host Object <-> Canvas mapping (D1)
-- --------------------------------------------------------------------------
-- Follows the existing object_ext_task / object_ext_contact pattern (ADR-0004)
-- rather than smuggling the canvas id into `content`. Children are ordinary
-- `objects` rows with canvas_id = this canvas, which is why a real `canvases` row
-- has to exist: objects.canvas_id is an FK to it.
--
-- canvas_id is UNIQUE (D4) so one Canvas has exactly one host Object — an orphan
-- canvas becomes a constraint violation rather than silent state. SQLite backs a
-- UNIQUE constraint with an implicit index, so no separate index on canvas_id is
-- created here; the lookups the plan wanted one for are already covered.
--
-- depth: 1 = hosted on the Inbox, 2 = hosted on another Custom Canvas. Capped at
-- 2 in Rust (D13) — unbounded nesting makes breadcrumbs unbounded and back-nav
-- ambiguous. Cheap to relax later, expensive to retrofit.
CREATE TABLE object_ext_canvas (
  object_id TEXT PRIMARY KEY REFERENCES objects(id) ON DELETE CASCADE,
  canvas_id TEXT NOT NULL UNIQUE REFERENCES canvases(id) ON DELETE CASCADE,
  depth     INTEGER NOT NULL DEFAULT 1
);

-- --------------------------------------------------------------------------
-- 4. sync_jobs — pre-declare 'fetch_link_preview' (v0.17.2)
-- --------------------------------------------------------------------------
-- Cheap rebuild: nothing references sync_jobs (its own object_id FK points
-- outward, at objects). Declaring the value now means sub-phase (c) ships without
-- a second migration. This CHECK is kept — job types never cross a network
-- boundary, so it carries none of the wedge risk that removed the type CHECK, and
-- it still catches a typo'd enqueue at development time.

CREATE TABLE sync_jobs_new (
  id         TEXT PRIMARY KEY,
  object_id  TEXT REFERENCES objects(id) ON DELETE CASCADE,
  job_type   TEXT NOT NULL CHECK (job_type IN ('embed_text','embed_image','classify','caption','title_summary','suggest_tags','extract_text','insight_scan','mold_transcript','name_cluster','purge_trash','fetch_link_preview')),
  status     TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','running','done','failed')),
  attempts   INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

INSERT INTO sync_jobs_new (rowid, id, object_id, job_type, status, attempts, created_at)
SELECT rowid, id, object_id, job_type, status, attempts, created_at FROM sync_jobs;

DROP TABLE sync_jobs;
ALTER TABLE sync_jobs_new RENAME TO sync_jobs;

CREATE UNIQUE INDEX idx_sync_jobs_dedup ON sync_jobs(object_id, job_type) WHERE status = 'pending';
