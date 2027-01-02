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

// --- Migration 7 (v0.17, ADR-0020): rebuild `objects` WITHOUT the `type` CHECK.
// Mirrors desktop's 0007_custom_canvas.sql — read that file's header for the full
// rationale; the short version:
//
// The CHECK above listed the 14 Object Types, so adding a 15th (`custom_canvas`)
// forced a full rebuild of a 24-column table with 4 FK dependants, 7 indexes and 3
// triggers feeding a rowid-keyed external-content FTS index — on desktop AND here,
// in the SAME release, or the next pull containing such a row hits "CHECK constraint
// failed: objects" inside `upsertFromServer`, which escapes `runSyncInner` and
// rethrows before `setCursor` — the cursor never advances and the phone re-pulls the
// same page forever. So enforcement moves to the layer that owns it (desktop's
// `commands::objects::validate_object_type`, on both write funnels), and no future
// Object Type ever needs a mobile migration again. That is the whole point of doing
// this once: mobile only mirrors the schema, it never defines the enum.
//
// The three landmines in this rebuild — all mandatory:
//
// (a) FK enforcement must be OFF, and it cannot be set from here. `db/index.ts`
//     wraps every migration in `db.transaction(...)`, and a plain `PRAGMA
//     foreign_keys` is a documented no-op inside a transaction. Worse, with
//     enforcement ON, `DROP TABLE objects` performs an implicit `DELETE FROM
//     objects` that FIRES EVERY `ON DELETE CASCADE` pointing at it — silently
//     emptying object_ext_task, object_ext_contact, attachments and object_tags
//     before the drop even completes. `PRAGMA defer_foreign_keys` does NOT save
//     you: it defers constraint *checking*, not referential *actions* (measured on
//     the desktop side while writing 0007, not assumed). `runMigrations` therefore
//     disables enforcement AROUND the transaction and runs `PRAGMA
//     foreign_key_check` before commit — SQLite's own documented procedure.
//
// (b) NEVER `INSERT INTO objects_new SELECT * FROM objects`. Both 24-column lists
//     are spelled out below. Positional column drift is exactly the bug class that
//     broke every image card on desktop in v0.13.
//
// (c) `fts_objects` (MIGRATION_2) is an external-content FTS5 index keyed on
//     `objects.rowid`, and `queries.ts`'s `searchObjects` JOINs
//     `objects.rowid = fts_objects.rowid` directly. So rowids are copied EXPLICITLY
//     below — a rebuild would otherwise reassign them and that join would silently
//     return the WRONG object for a search. The three triggers drop with the table
//     and are recreated verbatim AFTER the row copy (recreating them first would
//     fire the insert trigger once per copied row and double-index everything), and
//     the index is rebuilt afterwards as belt-and-braces.
const MIGRATION_7: string[] = [
  // Dropped explicitly first — see (c). They'd go with the table anyway.
  `DROP TRIGGER IF EXISTS trg_objects_fts_insert`,
  `DROP TRIGGER IF EXISTS trg_objects_fts_delete`,
  `DROP TRIGGER IF EXISTS trg_objects_fts_update`,
  // All 24 columns in their current ordinal order: 19 from MIGRATION_1, then
  // pending_pipeline/wav_path/draft_tags (M3), content_format (M4), duration_ms (M6).
  // Every constraint kept verbatim EXCEPT the `type` CHECK. As in MIGRATION_1,
  // `canvas_id` stays a plain FK-less passthrough column (mobile has no `canvases`
  // table), and there is no `embedded_hash`/`embedded_hash_image` here (desktop-only,
  // inference-adjacent state).
  `CREATE TABLE objects_new (
    id                    TEXT PRIMARY KEY,
    -- No CHECK: ADR-0004's fixed enum is enforced on the desktop, which is the only
    -- writer of new Object Types (see the header above).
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
    canvas_id             TEXT,
    canvas_x              REAL,
    canvas_y              REAL,
    deleted_at            INTEGER,
    ai_enriched_by        TEXT CHECK (ai_enriched_by IN ('mobile_draft','desktop')),
    needs_push            INTEGER NOT NULL DEFAULT 0,
    content_text          TEXT,
    pending_pipeline      TEXT,
    wav_path              TEXT,
    draft_tags            TEXT,
    content_format        TEXT NOT NULL DEFAULT 'tiptap' CHECK (content_format IN ('tiptap','markdown')),
    duration_ms           INTEGER
  )`,
  // Explicit rowid + all 24 columns, both lists in the same order. See (b) and (c).
  `INSERT INTO objects_new (
    rowid,
    id, type, title, ai_title, ai_summary, content, source, created_at, modified_at,
    primary_collection_id, pinned, list_pinned, canvas_id, canvas_x, canvas_y,
    deleted_at, ai_enriched_by, needs_push, content_text, pending_pipeline, wav_path,
    draft_tags, content_format, duration_ms
  )
  SELECT
    rowid,
    id, type, title, ai_title, ai_summary, content, source, created_at, modified_at,
    primary_collection_id, pinned, list_pinned, canvas_id, canvas_x, canvas_y,
    deleted_at, ai_enriched_by, needs_push, content_text, pending_pipeline, wav_path,
    draft_tags, content_format, duration_ms
  FROM objects`,
  `DROP TABLE objects`,
  `ALTER TABLE objects_new RENAME TO objects`,
  // All 7 indexes die with the old table — 6 from MIGRATION_1, 1 from MIGRATION_3.
  // Recreated verbatim, partial `WHERE` clauses included.
  `CREATE INDEX idx_objects_type ON objects(type)`,
  `CREATE INDEX idx_objects_created_at ON objects(created_at)`,
  `CREATE INDEX idx_objects_modified_at ON objects(modified_at)`,
  `CREATE INDEX idx_objects_collection ON objects(primary_collection_id)`,
  `CREATE INDEX idx_objects_source ON objects(source)`,
  `CREATE INDEX idx_objects_needs_push ON objects(needs_push) WHERE needs_push = 1`,
  `CREATE INDEX idx_objects_pending_pipeline ON objects(pending_pipeline) WHERE pending_pipeline IS NOT NULL`,
  // Recreated verbatim from MIGRATION_2, and only now that the copy is done — see (c).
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
  // Rowids were preserved above, so the index should already be consistent — this
  // makes it certain rather than merely likely. Not optional.
  `INSERT INTO fts_objects(fts_objects) VALUES('rebuild')`,
];

// v0.18.2: the desktop twin of migration `0008_bookmark_comment.sql`. A Bookmark's
// comment is the user's own remark about the link — separate from its title and
// from the fetched og:title, and displayed alongside both.
//
// Cheap, unlike MIGRATION_7: this only CREATEs a table. No rebuild, so none of that
// migration's rowid/FTS/trigger landmines apply, and there is no `type` CHECK to
// widen. Mirrors desktop's shape exactly (`object_ext_task`/`_contact` pattern) —
// the pull writes it from `TesseractObject.extBookmark`, the push sends it as
// `IncomingObject.comment`.
const MIGRATION_8: string[] = [
  `CREATE TABLE IF NOT EXISTS object_ext_bookmark (
    object_id  TEXT PRIMARY KEY REFERENCES objects(id) ON DELETE CASCADE,
    comment    TEXT
  )`,
];

// v0.20.1 (ADR-0027): the Capture Stream's Deletion Markers. Mobile-only — the
// desktop has no twin for this table and never will, because it is not a record of
// anything in the Vault: it is what the *phone* remembers about a capture whose
// Object no longer exists anywhere. Desktop's `object_tombstones` carries only
// `(object_id, purged_at)`, which is enough to delete a row but not enough to draw
// a marker where it was, so the type and the capture time are copied out of the
// local `objects` row in the same sync step, immediately before it is deleted.
//
// **No `REFERENCES objects(id)`, deliberately.** An FK here would be exactly wrong:
// `PRAGMA foreign_keys` is ON (db/index.ts), so the row this table exists to outlive
// would take the marker with it on `ON DELETE CASCADE`, and without a cascade the
// hard delete would abort on the constraint instead — wedging the tombstone step of
// every later sync (the same failure shape as docs/records/KNOWN_ISSUES.md's re-created tag id).
// This table is intentionally orphaned from birth.
//
// Cheap like MIGRATION_8: one CREATE, no rebuild, so none of MIGRATION_7's
// rowid/FTS/trigger landmines apply.
const MIGRATION_9: string[] = [
  `CREATE TABLE IF NOT EXISTS stream_tombstones (
    object_id   TEXT PRIMARY KEY,
    -- Copied from objects.type before the delete: the marker's icon (ADR-0027 D3).
    type        TEXT NOT NULL,
    -- The ORIGINAL capture time, not the purge time — the marker has to sort into
    -- the stream where the capture was, not at the top.
    created_at  INTEGER NOT NULL,
    purged_at   INTEGER NOT NULL
  )`,
  // The Stream reads this ORDER BY created_at DESC on every 4s refetch.
  `CREATE INDEX IF NOT EXISTS idx_stream_tombstones_created_at ON stream_tombstones(created_at)`,
];

// v0.26 (ADR-0041): what the phone remembers about its own transcription work.
//
// Four nullable columns, no backfill, no index, no rebuild — MIGRATION_7's
// landmines (rowid, FTS, triggers) are all about rebuilding `objects`, and this
// does not. An existing stuck row keeps its `pending_pipeline` string and gains a
// NULL `pipeline_error`, which `/transcription-queue` renders as "reason not
// recorded" — the same fallback ADR-0030 wrote for pre-v0.20.5 desktop rows.
//
// **Local-only, and they must never enter the push allowlist.** `api/sync.ts`'s
// `IncomingObject` literal IS that allowlist (it is spelled out, not spread), and
// `wav_path`/`pending_pipeline`/`draft_tags` already sit outside it by the rule at
// IMPLEMENTATION_PLAN.md § mobile-local columns. These four describe the phone's own
// CPU, not the Object, so under ADR-0028's test ("a new mobile-visible write must
// decide which clock it moves") they move neither: not `modified_at`, not the pull
// cursor. There is no desktop twin and there must not be one, exactly as with
// `stream_tombstones`.
//
// One-way, like every migration here: a build carrying 10 puts the phone's DB at 10
// and an older APK will not take it back. The columns are additive and every read
// in `queries.ts` spells its columns out, so an older build ignores them rather than
// breaking — but it also ignores a pinned priority and works the queue in its own
// order.
const MIGRATION_10: string[] = [
  // Why the last failure happened, in words, cleared by success and ONLY by
  // success (ADR-0030 Part 2) — it has to survive the reset "Retry all failed"
  // performs, or the screen goes blank at the moment the user is trying to find
  // out what went wrong.
  `ALTER TABLE objects ADD COLUMN pipeline_error TEXT`,
  // Earliest time this row may be attempted again. `listPendingPipeline` skips a
  // backed-off row rather than spinning on it, which is what stops three attempts
  // being spent inside one second.
  `ALTER TABLE objects ADD COLUMN pipeline_next_at INTEGER`,
  // When the current attempt began. Written at the top of a stage and cleared when
  // it ends, so the queue screen can say "working on this one" without a second
  // source of truth.
  `ALTER TABLE objects ADD COLUMN pipeline_started_at INTEGER`,
  // D3: NULL for everything by default, which sorts exactly as today's
  // `created_at ASC`. A dragged row pins a number that survives a relaunch — the
  // order becomes visible and movable instead of the 28-minute memo silently
  // starving three short ones behind it.
  `ALTER TABLE objects ADD COLUMN pipeline_priority INTEGER`,
];

// v0.31.1: one full re-pull, to repair what the pull already lost.
//
// Before v0.31.1 a pulled Object whose Collection (or a tag) wasn't on the phone yet
// was stored without that link, and nothing ever sent it again unless the desktop
// touched it. On the test phone, every folder held only what had changed since the
// pairing. `lib/pull-cursor.ts` stops that from happening again; this makes the next
// sync start from zero once, so rows already stored without their links are sent
// again now that the phone has the Collections. Tombstones are replayed too, which
// deletes nothing the phone still has. No schema change.
const MIGRATION_11: string[] = [`DELETE FROM sync_meta WHERE key = 'tesseract.syncCursor'`];

// v0.31.10 (ADR-0049): who wrote a voice memo's transcript. 'mobile_draft' is this
// phone's short-window draft, 'desktop' the desktop's full-window one that replaces
// it, 'user' reserved for an edited transcript. NULL (every existing row) is final.
//
// Unlike MIGRATION_10's columns this one is synced, both ways: the push sends
// 'mobile_draft' (`api/sync.ts`), the pull stores what the desktop has. Nullable, no
// CHECK, no backfill, no rebuild — the same cheap shape as 8 and 10, so none of
// MIGRATION_7's rowid/FTS/trigger landmines apply.
const MIGRATION_12: string[] = [`ALTER TABLE objects ADD COLUMN transcript_by TEXT`];

// v0.31.17: a Bookmark's comment is keyword-searchable, as on the desktop. The desktop
// puts the comment into its `content_text` (`jobs::embed_input_for`, v0.31.3), so
// `fts_objects` finds it; here `content_text` is the phone's own flatten of `content`,
// and the comment lives only in `object_ext_bookmark`, so "chk1002" found the notes and
// not the bookmark whose comment held it (2026-10-02 phone run).
//
// A second external-content FTS5 index, over `object_ext_bookmark`, with the same
// "delete old, insert new" triggers as MIGRATION_2. Its own table rather than a column
// in `fts_objects`: an external-content index reads its columns from one table, and
// folding the comment into `objects.content_text` would need every writer of a comment
// (the capture, the edit, the pull, the 409 row) to recompute it. The triggers follow
// every writer, the `ON DELETE CASCADE` from `objects` included. The search reads both
// indexes (`keywordSearchSql`, `db/searchQuery.ts`). Keyed on `object_ext_bookmark`'s
// rowid, which every upsert here keeps (`ON CONFLICT DO UPDATE`); nothing on the phone
// VACUUMs. A NULL comment (v0.31.17's unsent-clear row) indexes nothing.
//
// Creates and fills an index; no rebuild of a real table, so MIGRATION_7's landmines
// don't apply. Mobile-local, like `content_text`: no desktop twin, no API change.
const MIGRATION_13: string[] = [
  `CREATE VIRTUAL TABLE fts_bookmark_comments USING fts5(
    comment,
    content='object_ext_bookmark', content_rowid='rowid',
    tokenize='unicode61 remove_diacritics 2'
  )`,
  `CREATE TRIGGER trg_bookmark_comment_fts_insert AFTER INSERT ON object_ext_bookmark BEGIN
    INSERT INTO fts_bookmark_comments(rowid, comment) VALUES (new.rowid, new.comment);
  END`,
  `CREATE TRIGGER trg_bookmark_comment_fts_delete AFTER DELETE ON object_ext_bookmark BEGIN
    INSERT INTO fts_bookmark_comments(fts_bookmark_comments, rowid, comment) VALUES ('delete', old.rowid, old.comment);
  END`,
  `CREATE TRIGGER trg_bookmark_comment_fts_update AFTER UPDATE ON object_ext_bookmark BEGIN
    INSERT INTO fts_bookmark_comments(fts_bookmark_comments, rowid, comment) VALUES ('delete', old.rowid, old.comment);
    INSERT INTO fts_bookmark_comments(rowid, comment) VALUES (new.rowid, new.comment);
  END`,
  // The comments already on the phone.
  `INSERT INTO fts_bookmark_comments(fts_bookmark_comments) VALUES('rebuild')`,
];

// v0.31.20 (ADR-0050): the transcription mode in force when this memo was captured.
//
// The mode used to be read twice — at capture for `desktop`, and again when the transcribe
// step wrote its result for `both` vs `phone`. So switching to `phone` while memos sat in
// the queue made all of them final phone text, and the desktop never corrected them: the
// WAV is deleted after the step and the mark says final. ADR-0050 says the memo carries the
// decision, and this is what it carries it in.
//
// Mobile-local, like `wav_path` and `pending_pipeline`: never added to `api/sync.ts`'s push
// allowlist, so the desktop neither sees nor needs it. Nullable, no CHECK, no backfill, no
// rebuild — the same cheap shape as 8, 10 and 12. NULL reads as `both`
// (`parseTranscriptionMode`), the safe direction: an unnecessary desktop re-transcribe
// costs the laptop some work, where reading it as `phone` would permanently accept
// degraded text.
// v0.37.2 (ADR-0061): Both is retired. NULL and `'both'` now read as `phone`, and MIGRATION_23
// rewrites the stored `'both'`.
const MIGRATION_14: string[] = [`ALTER TABLE objects ADD COLUMN transcription_mode_at_capture TEXT`];

// v0.31.31 (ADR-0054): a voice memo's Whisper segments, `[{startMs, endMs, text}]` as JSON —
// the desktop's `objects.transcript_segments` (its migration 0023). Synced, unlike the column
// above: written with the phone's own transcript and pushed with it, pulled with the desktop's,
// cleared by an edit. Nullable, no CHECK, no backfill (an older memo's timings come from the
// desktop's timing run, by the pull).
const MIGRATION_15: string[] = [`ALTER TABLE objects ADD COLUMN transcript_segments TEXT`];

// v0.37 (ADR-0060): the languages the user had chosen when this voice memo was captured, as a
// JSON array of codes (`["en","hi"]`, `db/speechLanguages.ts`). Fixed at capture for the same
// reason as 14: a language change must not alter memos already waiting in the queue. Synced,
// unlike 14: the push sends it so the desktop finalises the memo in the same languages
// (the desktop's migration 0034). Nullable, no CHECK, no backfill: NULL reads as English,
// which is what every older memo was transcribed in.
const MIGRATION_16: string[] = [`ALTER TABLE objects ADD COLUMN speech_languages TEXT`];

// v0.37 (review of 2026-12-09, N-a): when the words of a 'user' transcript were last edited
// (epoch ms): set by this phone's edit (`EDIT_TRANSCRIPT_SQL`) and by a pull to the desktop's
// `transcriptVersion` (`PULL_TRANSCRIPT_EDITED_AT_SQL`). Pushed as `transcriptVersion` with a
// 'user' transcript, so the desktop keeps its own later edit of the words when a later rename
// or pin here carries older words. Nullable. NULL sends nothing, which is the old whole-row rule.
//
// Backfill (review of 2026-12-09 round 5, N1): a memo already edited here before this column,
// with nothing left to push, takes its `modified_at` as the words' version. For such a row that
// value is one both devices already share (the last pull, or an acknowledged push), and any later
// desktop edit is stamped above it, so the desktop keeps that newer edit. A row with an unpushed
// change stays NULL (its `modified_at` may be a later rename's) and keeps the old rule.
const MIGRATION_17: string[] = [
  `ALTER TABLE objects ADD COLUMN transcript_edited_at INTEGER`,
  `UPDATE objects SET transcript_edited_at = modified_at WHERE transcript_by = 'user' AND needs_push = 0`,
];

// v0.37.1 (ADR-0060, 2026-12-10): what the recognizer wrote, in its own script, for a voice memo
// whose transcript held Devanagari — JSON `{"text", "segments"}`, the desktop's
// `objects.transcript_original` (its migration 0028). `content` and `transcript_segments` then
// show it in the Vault's Hindi script (`lib/hindi-script-store.ts`), and `rederiveTranscripts`
// keeps them in line. Synced: pushed with the memo's transcript, pulled with the desktop's.
// Nullable, no CHECK, no backfill (memos from before stay as they are).
const MIGRATION_18: string[] = [`ALTER TABLE objects ADD COLUMN transcript_original TEXT`];

// v0.37.1 round 3 (ADR-0060, 2026-12-12): personal romanizations — a Devanagari word and the
// Latin spelling the user corrected it to, learned from a hand edit here or pulled from the
// desktop (its migration 0029, `GET`/`PUT /romanize-overrides`). `needs_push` marks one learned
// here and not yet sent. Applied by every derivation (`lib/hindi-transcript.ts`).
const ROMANIZE_OVERRIDES_COLUMNS = `romanize_overrides (
    word TEXT PRIMARY KEY,
    latin TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    needs_push INTEGER NOT NULL DEFAULT 0
  )`;
const MIGRATION_19: string[] = [`CREATE TABLE ${ROMANIZE_OVERRIDES_COLUMNS}`];

// v0.37.1 round 4 (ADR-0060, 2026-12-12): the user's edit kept beside the original
// (`transcript_user_edit`, set by every hand edit) and which of the two the memo shows
// (`transcript_view`: NULL = the edit, 'original'; a synced user choice). The desktop's migration
// 0030. Nullable, no backfill: an older edit is copied the first time its original is shown.
const MIGRATION_20: string[] = [
  `ALTER TABLE objects ADD COLUMN transcript_user_edit TEXT`,
  `ALTER TABLE objects ADD COLUMN transcript_view TEXT`,
];

// v0.37.1 round 6 (ADR-0060, 2026-12-13): a learned spelling can be deleted, and the delete
// syncs: `deleted = 1` is a tombstone that wins newest-first per word like a spelling (the
// desktop's migration 0031). Read only when 0.
// v0.37.2 merge (2026-12-20): the table is created first if it is missing. A test APK built from
// v0.37.2 before it took in v0.37.1 numbered its Both-mode rewrite 19, so a phone that ran it sits
// at version 19 with no `romanize_overrides`; without this, 21 fails there (and stops at 20).
const MIGRATION_21: string[] = [
  `CREATE TABLE IF NOT EXISTS ${ROMANIZE_OVERRIDES_COLUMNS}`,
  `ALTER TABLE romanize_overrides ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0`,
];

// v0.37.1 round 8 (ADR-0060, 2026-12-13): an original that no longer matches the memo's words is
// kept and marked stale (never deleted because of what a peer sent); nothing derives from it
// while marked. The desktop's migration 0032. Not stale by default.
const MIGRATION_22: string[] = [`ALTER TABLE objects ADD COLUMN transcript_original_stale INTEGER NOT NULL DEFAULT 0`];

// v0.37.2 (ADR-0061, the user's decision of 2026-12-11): the "Both" transcription mode is retired
// and everyone on it moves to Phone (numbered 23 at the merge with v0.37.1, which took 19–22). A
// memo captured in Both mode that still waits in the queue becomes a Phone-mode memo: its transcript will be final, as `transcription_mode_at_capture`
// now says. Only `'both'` changes (`'phone'`, `'desktop'` and NULL, which reads as `phone`, stay
// as they are); running it again changes nothing. A memo already transcribed as a draft keeps
// `transcript_by = 'mobile_draft'` and is finalised by the desktop as before. No rebuild.
const MIGRATION_23: string[] = [
  `UPDATE objects SET transcription_mode_at_capture = 'phone' WHERE transcription_mode_at_capture = 'both'`,
];

// v0.37.2: why the desktop could not transcribe a memo this phone left to it — the desktop's
// `objects.desktop_transcribe_error` (its migration 0035), served as `desktopTranscribeError` on
// the pull and the push answer, never pushed from here. Nullable, no CHECK, no backfill, and no
// repair here: a phone that pulled a memo's failure on an older build (and dropped the field) gets
// it again after the desktop's next launch, which re-stamps every memo it still gave up on
// (`jobs::restamp_failed_waiting_memos`; the user's decision of 2026-12-21, review round 2 Q2 (c),
// which replaced a pull-cursor rewind here).
const MIGRATION_24: string[] = [`ALTER TABLE objects ADD COLUMN desktop_transcribe_error TEXT`];

// v0.45.1 (ADR-0066): deletes made on this phone that the desktop hasn't been told about. The row itself
// already has its `deleted_at`, which is what hides it everywhere; this is the promise to send it, kept
// apart so no pull or push can lose it. Never synced. Gone with its Object, whatever removes that.
const MIGRATION_25: string[] = [
  `CREATE TABLE pending_trash (
    object_id  TEXT PRIMARY KEY REFERENCES objects(id) ON DELETE CASCADE,
    send_after INTEGER NOT NULL
  )`,
];

// v0.45.1 (review of ADR-0066): `hidden_at` is the `deleted_at` this phone wrote, so Undo can tell its own
// delete from one the desktop made meanwhile; `claimed` is set by the sync just before it asks the desktop,
// after which there is nothing left to undo here. A step of its own because test phones have step 25.
const MIGRATION_26: string[] = [
  `ALTER TABLE pending_trash ADD COLUMN hidden_at INTEGER`,
  `ALTER TABLE pending_trash ADD COLUMN claimed INTEGER NOT NULL DEFAULT 0`,
];

// v0.45.1 (fourth review of ADR-0066): the purge this phone answered by keeping the Object
// (`tombstoneSql.ts`). A desktop from before that ADR goes on listing the purge after it took the Object
// back, and the second time nothing on the phone is unsent any more. Never synced.
const MIGRATION_27: string[] = [
  `CREATE TABLE kept_purges (
    object_id TEXT PRIMARY KEY REFERENCES objects(id) ON DELETE CASCADE,
    purged_at INTEGER NOT NULL
  )`,
];

// One full re-pull, to put notes back under their own tags. Until 2027-01-03 a tag the desktop had
// renamed lost its notes here when its old name went to another tag (`replaceTags`, `db/queries.ts`),
// and the desktop doesn't send a note again just because its tag was renamed. Every pulled row brings
// its tags, so the next sync repairs them all. Through the repair point and not the cursor, as
// MIGRATION_11 did: the cursor is also where the Deletion Markers are read from, and old ones need no
// second look. A phone that never synced has nothing to repair.
const MIGRATION_28: string[] = [
  `INSERT OR REPLACE INTO sync_meta (key, value)
   SELECT 'tesseract.repullFrom', '0' FROM sync_meta WHERE key = 'tesseract.syncCursor'`,
];

export const MIGRATIONS: Array<[number, string[]]> = [
  [1, MIGRATION_1],
  [2, MIGRATION_2],
  [3, MIGRATION_3],
  [4, MIGRATION_4],
  [5, MIGRATION_5],
  [6, MIGRATION_6],
  [7, MIGRATION_7],
  [8, MIGRATION_8],
  [9, MIGRATION_9],
  [10, MIGRATION_10],
  [11, MIGRATION_11],
  [12, MIGRATION_12],
  [13, MIGRATION_13],
  [14, MIGRATION_14],
  [15, MIGRATION_15],
  [16, MIGRATION_16],
  [17, MIGRATION_17],
  [18, MIGRATION_18],
  [19, MIGRATION_19],
  [20, MIGRATION_20],
  [21, MIGRATION_21],
  [22, MIGRATION_22],
  [23, MIGRATION_23],
  [24, MIGRATION_24],
  [25, MIGRATION_25],
  [26, MIGRATION_26],
  [27, MIGRATION_27],
  [28, MIGRATION_28],
];
