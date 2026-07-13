-- Migration 0001 — full canonical schema from IMPLEMENTATION_PLAN.md §Core schema.
-- Later phases add behavior on top of this, never contradicting tables. IDs are UUIDv7.
-- Tables unused until later phases are created now so no future migration has to add them.

-- One row per Object, regardless of Object Type (ADR-0004)
CREATE TABLE objects (
  id                    TEXT PRIMARY KEY,
  type                  TEXT NOT NULL CHECK (type IN (
                          'note','voice_memo','pdf','image','video','bookmark',
                          'website','canvas_drawing','task','project','contact',
                          'idea','code_snippet','research_paper'
                        )),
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
  ai_enriched_by        TEXT CHECK (ai_enriched_by IN ('mobile_draft','desktop'))
);

CREATE INDEX idx_objects_type ON objects(type);
CREATE INDEX idx_objects_created_at ON objects(created_at);
CREATE INDEX idx_objects_modified_at ON objects(modified_at);
CREATE INDEX idx_objects_collection ON objects(primary_collection_id);

-- Per-type schema extensions (ADR-0004)
CREATE TABLE object_ext_task (
  object_id  TEXT PRIMARY KEY REFERENCES objects(id) ON DELETE CASCADE,
  status     TEXT NOT NULL CHECK (status IN ('todo','in_progress','done')),
  due_date   INTEGER
);

CREATE TABLE object_ext_contact (
  object_id  TEXT PRIMARY KEY REFERENCES objects(id) ON DELETE CASCADE,
  email      TEXT,
  phone      TEXT,
  handle     TEXT
);

CREATE TABLE attachments (
  id             TEXT PRIMARY KEY,
  object_id      TEXT NOT NULL REFERENCES objects(id) ON DELETE CASCADE,
  file_path      TEXT NOT NULL,
  mime_type      TEXT,
  extracted_text TEXT,
  created_at     INTEGER NOT NULL
);

CREATE TABLE tags (
  id   TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE
);

CREATE TABLE object_tags (
  object_id TEXT NOT NULL REFERENCES objects(id) ON DELETE CASCADE,
  tag_id    TEXT NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  PRIMARY KEY (object_id, tag_id)
);

-- A Collection is the one concept behind "categories"/"folders"/"canvas boxes" (CONTEXT.md)
CREATE TABLE collections (
  id               TEXT PRIMARY KEY,
  name             TEXT NOT NULL,
  created_by       TEXT NOT NULL CHECK (created_by IN ('user','sync')),
  created_at       INTEGER NOT NULL,
  canvas_box_x     REAL,
  canvas_box_y     REAL,
  canvas_box_w     REAL,
  canvas_box_h     REAL
);

-- v0.9 D8 revision: 'search_results' is rendered entirely client-side (no row is
-- ever created for it — see search_canvas_members below); 'saved_search' never
-- existed as a real feature (saving a search files its results into a real
-- Collection instead, CONTEXT.md "File as Collection"). Only 'inbox' is ever
-- written; the CHECK stays narrow rather than carrying two dead values forward.
CREATE TABLE canvases (
  id         TEXT PRIMARY KEY,
  kind       TEXT NOT NULL CHECK (kind IN ('inbox')),
  name       TEXT,
  scene_json TEXT,
  created_at INTEGER NOT NULL
);

-- v0.9 D7 revision: shipped but genuinely unused — the ephemeral search results
-- board turned out to need no persisted positions at all (client-only, gone the
-- moment you navigate away; see docs/plans/v0.9-search-timeline.md D7). Left in
-- place rather than removed; harmless, documented dead schema (project convention).
CREATE TABLE search_canvas_members (
  canvas_id  TEXT NOT NULL REFERENCES canvases(id) ON DELETE CASCADE,
  object_id  TEXT NOT NULL REFERENCES objects(id) ON DELETE CASCADE,
  canvas_x   REAL,
  canvas_y   REAL,
  PRIMARY KEY (canvas_id, object_id)
);

-- Typed edges (ADR-0005)
CREATE TABLE relationships (
  id             TEXT PRIMARY KEY,
  from_object_id TEXT NOT NULL REFERENCES objects(id) ON DELETE CASCADE,
  to_object_id   TEXT NOT NULL REFERENCES objects(id) ON DELETE CASCADE,
  type           TEXT NOT NULL CHECK (type IN ('relatedTo','partOf','blocks','duplicateOf','mentions')),
  origin         TEXT NOT NULL CHECK (origin IN ('manual_wikilink','manual_canvas_arrow','manual_picker','ai_insight')),
  created_at     INTEGER NOT NULL
);

CREATE INDEX idx_relationships_from ON relationships(from_object_id);
CREATE INDEX idx_relationships_to ON relationships(to_object_id);
CREATE UNIQUE INDEX idx_relationships_unique ON relationships(from_object_id, to_object_id, type);

-- Insights never mutate Objects directly (ADR-0003)
CREATE TABLE insights (
  id         TEXT PRIMARY KEY,
  kind       TEXT NOT NULL CHECK (kind IN ('duplicate','relationship_suggestion','collection_suggestion','tag_duplicate')),
  payload    TEXT NOT NULL,
  dedupe_key TEXT NOT NULL UNIQUE,
  status     TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','dismissed')),
  created_at INTEGER NOT NULL
);

-- Embeddings via sqlite-vec (ADR-0008, ADR-0012). Text and image live in separate vector spaces.
CREATE VIRTUAL TABLE object_embeddings_text USING vec0(
  object_id TEXT PRIMARY KEY,
  embedding FLOAT[768]
);

CREATE VIRTUAL TABLE object_embeddings_image USING vec0(
  object_id TEXT PRIMARY KEY,
  embedding FLOAT[768]
);

-- Opportunistic job queue (v0.10, ADR-0009)
CREATE TABLE sync_jobs (
  id         TEXT PRIMARY KEY,
  object_id  TEXT REFERENCES objects(id) ON DELETE CASCADE,
  job_type   TEXT NOT NULL CHECK (job_type IN ('embed_text','embed_image','classify','caption','title_summary','suggest_tags','extract_text','insight_scan','mold_transcript','name_cluster','purge_trash')),
  status     TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','running','done','failed')),
  attempts   INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE UNIQUE INDEX idx_sync_jobs_dedup ON sync_jobs(object_id, job_type) WHERE status = 'pending';

-- v0.5: tag-vocabulary embeddings (text space) for retrieval-grounded tag suggestion
CREATE VIRTUAL TABLE tag_embeddings USING vec0(
  tag_id    TEXT PRIMARY KEY,
  embedding FLOAT[768]
);

-- Written only when an Object is hard-deleted (Trash purge, ADR-0014)
CREATE TABLE object_tombstones (
  object_id  TEXT PRIMARY KEY,
  purged_at  INTEGER NOT NULL
);
