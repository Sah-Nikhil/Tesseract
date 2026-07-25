// v0.11 D3: migrations as arrays of complete SQL statements (one `db.execute()`
// call per array entry), not `.sql` files — Metro doesn't bundle arbitrary file
// assets without extra config, and naively splitting a multi-statement script on
// `;` breaks `CREATE TRIGGER ... BEGIN ... END;` bodies, which contain their own
// internal semicolons. Each entry here is exactly one statement, even though a
// trigger's body has several `;`s inside it — that's still one statement.

// --- Migration 1: desktop's canonical schema (IMPLEMENTATION_PLAN.md), minus what
// mobile doesn't need, plus mobile-local sync-state columns (D3). Dropped vs.
// desktop: object_embeddings_text/image + tag_embeddings (vec0 — no sqlite-vec on
// mobile, IMPLEMENTATION_PLAN: all inference-adjacent state lives on the desktop),
// fts_objects + triggers (migration 2), sync_jobs (desktop's own job queue, not
// mobile's concern), canvases/search_canvas_members (no Canvas UI on mobile, and no
// `/canvases` API endpoint exists to populate one — `objects.canvas_id/x/y` are
// kept as plain, FK-less passthrough columns). Added vs. desktop: `needs_push` on
// objects/attachments, `local_path`/`downloaded` on attachments, `content_text` on
// objects (mobile's own local flatten — see flatten.ts's note on why the API
// doesn't provide this).
const MIGRATION_1: string[] = [
  `CREATE TABLE objects (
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
    canvas_id             TEXT,
    canvas_x              REAL,
    canvas_y              REAL,
    deleted_at            INTEGER,
    ai_enriched_by        TEXT CHECK (ai_enriched_by IN ('mobile_draft','desktop')),
    needs_push            INTEGER NOT NULL DEFAULT 0,
    content_text          TEXT
  )`,
  `CREATE INDEX idx_objects_type ON objects(type)`,
  `CREATE INDEX idx_objects_created_at ON objects(created_at)`,
  `CREATE INDEX idx_objects_modified_at ON objects(modified_at)`,
  `CREATE INDEX idx_objects_collection ON objects(primary_collection_id)`,
  `CREATE INDEX idx_objects_source ON objects(source)`,
  `CREATE INDEX idx_objects_needs_push ON objects(needs_push) WHERE needs_push = 1`,
  `CREATE TABLE object_ext_task (
    object_id  TEXT PRIMARY KEY REFERENCES objects(id) ON DELETE CASCADE,
    status     TEXT NOT NULL CHECK (status IN ('todo','in_progress','done')),
    due_date   INTEGER
  )`,
  `CREATE TABLE object_ext_contact (
    object_id  TEXT PRIMARY KEY REFERENCES objects(id) ON DELETE CASCADE,
    email      TEXT,
    phone      TEXT,
    handle     TEXT
  )`,
  `CREATE TABLE attachments (
    id             TEXT PRIMARY KEY,
    object_id      TEXT NOT NULL REFERENCES objects(id) ON DELETE CASCADE,
    file_path      TEXT NOT NULL,
    mime_type      TEXT,
    extracted_text TEXT,
    created_at     INTEGER NOT NULL,
    needs_push     INTEGER NOT NULL DEFAULT 0,
    local_path     TEXT,
    downloaded     INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE INDEX idx_attachments_object ON attachments(object_id)`,
  `CREATE TABLE tags (
    id   TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE
  )`,
  `CREATE TABLE object_tags (
    object_id TEXT NOT NULL REFERENCES objects(id) ON DELETE CASCADE,
    tag_id    TEXT NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
    PRIMARY KEY (object_id, tag_id)
  )`,
  `CREATE TABLE collections (
    id               TEXT PRIMARY KEY,
    name             TEXT NOT NULL,
    created_by       TEXT NOT NULL CHECK (created_by IN ('user','sync')),
    created_at       INTEGER NOT NULL,
    canvas_box_x     REAL,
    canvas_box_y     REAL,
    canvas_box_w     REAL,
    canvas_box_h     REAL
  )`,
  // v0.11 D11: read-only mirror, fetched per-object on demand (not bulk-synced
  // every cycle) — no local editing this phase, backlinks render read-only.
  `CREATE TABLE relationships (
    id             TEXT PRIMARY KEY,
    from_object_id TEXT NOT NULL,
    to_object_id   TEXT NOT NULL,
    type           TEXT NOT NULL,
    origin         TEXT NOT NULL,
    created_at     INTEGER NOT NULL
  )`,
  // v0.11 D4: small durable KV table for the sync cursor (the `serverTime` value
  // from the last successful pull) — simpler than pulling in AsyncStorage for one value.
  `CREATE TABLE sync_meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  )`,
];

// --- Migration 2: local keyword search (D10) — same shape as desktop's
// apps/desktop/src-tauri/src/db/migrations/0002_search.sql, minus the vector half
// (no embeddings on mobile).
const MIGRATION_2: string[] = [
  `CREATE VIRTUAL TABLE fts_objects USING fts5(
    title, ai_title, ai_summary, content_text,
    content='objects', content_rowid='rowid',
    tokenize='unicode61 remove_diacritics 2'
  )`,
  // External-content sync triggers — same "delete old, insert new" pattern as
  // desktop's 0002_search.sql (the classic external-content-FTS5 pitfall: an
  // UPDATE must delete the OLD indexed values before inserting the NEW ones).
  `CREATE TRIGGER trg_objects_fts_insert AFTER INSERT ON objects BEGIN
    INSERT INTO fts_objects(rowid, title, ai_title, ai_summary, content_text)
    VALUES (new.rowid, new.title, new.ai_title, new.ai_summary, new.content_text);
  END`,
  `CREATE TRIGGER trg_objects_fts_delete AFTER DELETE ON objects BEGIN
    INSERT INTO fts_objects(fts_objects, rowid, title, ai_title, ai_summary, content_text)
    VALUES ('delete', old.rowid, old.title, old.ai_title, old.ai_summary, old.content_text);
  END`,
  `CREATE TRIGGER trg_objects_fts_update AFTER UPDATE ON objects BEGIN
    INSERT INTO fts_objects(fts_objects, rowid, title, ai_title, ai_summary, content_text)
    VALUES ('delete', old.rowid, old.title, old.ai_title, old.ai_summary, old.content_text);
    INSERT INTO fts_objects(rowid, title, ai_title, ai_summary, content_text)
    VALUES (new.rowid, new.title, new.ai_title, new.ai_summary, new.content_text);
  END`,
];

// --- Migration 3 (v0.12 D3/D4/§6): local-only pipeline state, never pushed (the
// push payload in api/sync.ts is an explicit allowlist literal — these three
// columns are simply never added to it, same discipline as `needs_push` itself).
// `draft_tags` is a denormalized JSON-array column rather than local `object_tags`
// rows deliberately: at the time this was written, mobile's `tags`/`object_tags`
// tables were wholesale-replaced every sync cycle (v0.11 D11 — vocabulary-only,
// `replaceTags` did DELETE FROM tags + reinsert, which cascades and would wipe any
// locally-inserted object_tags row within the very same `runSync()` call that just
// pushed it). Storing the draft directly on the row sidesteps that cascade
// entirely, mirrors how `ai_title`/`ai_summary` already live as plain columns
// rather than a join table, and is pushed once via `IncomingObject.draftTags` for
// the desktop to apply into its own `object_tags` table. v0.15 Part A rewrote
// `replaceTags` to upsert + targeted-stale-delete (no more wholesale DELETE), and
// Part A2 now does write pulled tags into local `object_tags` — but `draft_tags`
// stays a separate column regardless: it's the phone's own ungrounded draft,
// replaced wholesale by the desktop's grounded tags on the next Sync (D5), a
// different lifecycle than a plain pulled tag mirror.
const MIGRATION_3: string[] = [
  `ALTER TABLE objects ADD COLUMN pending_pipeline TEXT`,
  `ALTER TABLE objects ADD COLUMN wav_path TEXT`,
  `ALTER TABLE objects ADD COLUMN draft_tags TEXT`,
  `CREATE INDEX idx_objects_pending_pipeline ON objects(pending_pipeline) WHERE pending_pipeline IS NOT NULL`,
];

// --- Migration 4 (v0.13, ADR-0016): mirrors desktop's 0003_markdown.sql column
// addition. Same default/CHECK as desktop's schema — a 'markdown' note (created on
// desktop or imported from Obsidian) pulled to the phone renders read-only with a
// banner (note/[id].tsx), same fallback mechanism as an unsupported-node tiptap doc.
const MIGRATION_4: string[] = [
  `ALTER TABLE objects ADD COLUMN content_format TEXT NOT NULL DEFAULT 'tiptap' CHECK (content_format IN ('tiptap','markdown'))`,
];

// --- Migration 5 (v0.16.1): drop the legacy "Voice memo (M:SS)" placeholder that pre-v0.16.1
// captures wrote into the user-owned `title`. `title` beats `ai_title` in every
// display fallback chain, so those rows permanently masked the title the v0.12 mold
// step had already generated. The GLOB is deliberately narrow — it matches only the
// exact shape `createCapture` used to emit, so a memo the user genuinely renamed
// "Voice memo (something)" is left alone. Mirrors desktop's 0005_voice_memo_title.sql.
const MIGRATION_5: string[] = [
  `UPDATE objects SET title = NULL
     WHERE type = 'voice_memo' AND title GLOB 'Voice memo ([0-9]*:[0-9][0-9])'`,
];

// --- Migration 6 (v0.16.1): the memo's recorded length in ms, from the recorder
// (`useMemoRecorder`'s `durationMs`). Mirrors desktop's 0006_duration.sql, and
// unlike MIGRATION_3's columns this one IS in the push allowlist — it's a real
// cross-platform field the desktop renders, not mobile-local pipeline state.
// Not backfilled: the audio-studio recording that knew the length is gone, and
// re-deriving it would mean decoding the stored AAC for a display-only value.
const MIGRATION_6: string[] = [`ALTER TABLE objects ADD COLUMN duration_ms INTEGER`];

export const MIGRATIONS: Array<[number, string[]]> = [
  [1, MIGRATION_1],
  [2, MIGRATION_2],
  [3, MIGRATION_3],
  [4, MIGRATION_4],
  [5, MIGRATION_5],
  [6, MIGRATION_6],
];
