import { MIGRATIONS } from './migrations';

// The DB layer is op-sqlite (JSI-native) and is deliberately NOT unit-tested
// (CLAUDE.md) — these assertions never execute a statement, they assert pure
// invariants over the exported SQL strings. That is exactly the coverage
// MIGRATION_7 needs: every way it can go wrong goes wrong *silently* (a dropped
// column, a reassigned rowid, a missing trigger), and the one thing that would fail
// loudly — the migration itself erroring — surfaces on first launch anyway.
// Behavioural verification lives in docs/records/mobile_test.md and in desktop's Rust suite,
// which runs the identical rebuild against a real SQLite file.

// No array destructuring and no spread anywhere in this file. `@babel/runtime` is
// not hoisted into apps/mobile/node_modules under bun's flattened layout, so any
// construct that makes babel emit a runtime helper (`_slicedToArray`,
// `_toConsumableArray`, …) fails the whole suite at import time with "Cannot find
// module '@babel/runtime/helpers/interopRequireDefault'". Plain index access
// compiles to ES5 with no helper. (Pre-existing environment gap, not v0.17's.)
const m7 = MIGRATIONS.find((m) => m[0] === 7)?.[1];
// One flat string is the right granularity for most of these: the statement array is
// an implementation detail of "one execute() per entry", not of what the migration
// does to the schema.
const sql7 = (m7 ?? []).join('\n');

// Ordinal order matters — the INSERT ... SELECT below pairs the two lists positionally.
const OBJECT_COLUMNS = [
  'id',
  'type',
  'title',
  'ai_title',
  'ai_summary',
  'content',
  'source',
  'created_at',
  'modified_at',
  'primary_collection_id',
  'pinned',
  'list_pinned',
  'canvas_id',
  'canvas_x',
  'canvas_y',
  'deleted_at',
  'ai_enriched_by',
  'needs_push',
  'content_text',
  'pending_pipeline',
  'wav_path',
  'draft_tags',
  'content_format',
  'duration_ms',
];

const INDEXES = [
  'idx_objects_type',
  'idx_objects_created_at',
  'idx_objects_modified_at',
  'idx_objects_collection',
  'idx_objects_source',
  'idx_objects_needs_push',
  'idx_objects_pending_pipeline',
];

const TRIGGERS = ['trg_objects_fts_insert', 'trg_objects_fts_delete', 'trg_objects_fts_update'];

describe('v0_17 MIGRATION_7 (objects rebuild without the type CHECK)', () => {
  it('v0_17 is registered at key 7, exactly once, in ascending order', () => {
    expect(m7).toBeDefined();
    const keys = MIGRATIONS.map((m) => m[0]);
    expect(keys).toEqual(keys.slice().sort((a, b) => a - b));
    // Slots 5 and 6 belong to v0.16.1 (voice-memo title + duration) — this catches a
    // future migration silently reusing 7. ("Is the highest" moved to the v0_18_2
    // test below, which now owns the top of the list.)
    expect(keys.filter((n) => n === 7)).toHaveLength(1);
  });

  it('v0_17 rebuilds objects with NO type CHECK', () => {
    const createTable = (m7 ?? []).find((s) => s.includes('CREATE TABLE objects_new'));
    expect(createTable).toBeDefined();
    // The whole point of the migration: enforcement moved to Rust, so no future
    // Object Type ever needs a mobile migration again.
    expect(createTable).not.toContain('CHECK (type IN');
    expect(createTable).toContain('type                  TEXT NOT NULL');
    // ...while every OTHER constraint survives verbatim.
    expect(createTable).toContain("CHECK (ai_enriched_by IN ('mobile_draft','desktop'))");
    expect(createTable).toContain("DEFAULT 'tiptap' CHECK (content_format IN ('tiptap','markdown'))");
    expect(createTable).toContain('REFERENCES collections(id)');
  });

  it('v0_17 new objects table declares all 24 columns', () => {
    const createTable = (m7 ?? []).find((s) => s.includes('CREATE TABLE objects_new')) ?? '';
    for (const col of OBJECT_COLUMNS) {
      expect(createTable).toContain(col);
    }
    expect(OBJECT_COLUMNS).toHaveLength(24);
  });

  it('v0_17 copies rowid explicitly and never uses SELECT *', () => {
    const insert = (m7 ?? []).find((s) => s.includes('INSERT INTO objects_new'));
    expect(insert).toBeDefined();
    // `fts_objects` is external-content keyed on `objects.rowid` and queries.ts's
    // searchObjects JOINs on it — a reassigned rowid silently returns the WRONG
    // object for a search.
    expect(insert).toContain('rowid');
    // Positional column drift is the bug class that broke desktop's image cards in v0.13.
    expect(sql7).not.toContain('SELECT *');
    for (const col of OBJECT_COLUMNS) {
      expect(insert).toContain(col);
    }
    expect(sql7).toContain('DROP TABLE objects');
    expect(sql7).toContain('ALTER TABLE objects_new RENAME TO objects');
  });

  it('v0_17 recreates all 7 indexes, partial WHERE clauses included', () => {
    for (const idx of INDEXES) {
      expect(sql7).toContain(`CREATE INDEX ${idx} ON objects(`);
    }
    expect(sql7).toContain('ON objects(needs_push) WHERE needs_push = 1');
    expect(sql7).toContain('ON objects(pending_pipeline) WHERE pending_pipeline IS NOT NULL');
  });

  it('v0_17 drops and recreates all 3 FTS triggers, recreating them after the row copy', () => {
    const statements = m7 ?? [];
    for (const trg of TRIGGERS) {
      expect(sql7).toContain(`DROP TRIGGER IF EXISTS ${trg}`);
      expect(sql7).toContain(`CREATE TRIGGER ${trg}`);
      const dropAt = statements.findIndex((s) => s.includes(`DROP TRIGGER IF EXISTS ${trg}`));
      const copyAt = statements.findIndex((s) => s.includes('INSERT INTO objects_new'));
      const createAt = statements.findIndex((s) => s.includes(`CREATE TRIGGER ${trg}`));
      // Recreating before the copy would fire the insert trigger once per copied row
      // and double-index the whole Vault.
      expect(dropAt).toBeLessThan(copyAt);
      expect(createAt).toBeGreaterThan(copyAt);
    }
  });

  it('v0_17 ends by rebuilding the FTS index', () => {
    const statements = m7 ?? [];
    expect(statements[statements.length - 1]).toContain(
      "INSERT INTO fts_objects(fts_objects) VALUES('rebuild')",
    );
  });
});

// Same no-destructuring/no-spread rule as above — see the header note.
const m8 = MIGRATIONS.find((m) => m[0] === 8)?.[1];

describe('v0_18_2 MIGRATION_8 (bookmark comments)', () => {
  it('v0_18_2 is registered at key 8, exactly once', () => {
    expect(m8).toBeDefined();
    const keys = MIGRATIONS.map((m) => m[0]);
    expect(keys.filter((n) => n === 8)).toHaveLength(1);
  });

  it('v0_18_2 only CREATEs a table — no rebuild, so none of MIGRATION_7 s landmines apply', () => {
    const statements = m8 ?? [];
    const sql8 = statements.join('\n');
    expect(sql8).toContain('CREATE TABLE IF NOT EXISTS object_ext_bookmark');
    // The whole reason a comment is an extension table rather than a column on
    // `objects`: adding one must never mean rebuilding that table again.
    expect(sql8).not.toContain('objects_new');
    expect(sql8).not.toContain('DROP TABLE');
    expect(sql8).not.toContain('DROP TRIGGER');
  });

  it('v0_18_2 matches the desktop shape: PK on object_id, cascade delete, comment column', () => {
    const sql8 = (m8 ?? []).join('\n');
    // Cascade is what makes Trash-purge clean the comment up with no new code.
    expect(sql8).toContain('object_id  TEXT PRIMARY KEY REFERENCES objects(id) ON DELETE CASCADE');
    expect(sql8).toContain('comment    TEXT');
  });
});

// Same no-destructuring/no-spread rule as above — see the header note.
const m9 = MIGRATIONS.find((m) => m[0] === 9)?.[1];

describe('v0_20_1 MIGRATION_9 (Capture Stream deletion markers)', () => {
  it('v0_20_1 is registered at key 9, exactly once', () => {
    expect(m9).toBeDefined();
    const keys = MIGRATIONS.map((m) => m[0]);
    expect(keys.filter((n) => n === 9)).toHaveLength(1);
    // "…and is now the highest" moved to the v0_26 block below, which owns the top
    // of the list. Exactly one describe may make that claim, or adding a migration
    // means editing two of them and being told about it twice.
  });

  it('v0_20_1 has NO foreign key to objects — the marker must outlive the row', () => {
    // The one assertion in this file that guards a real, silent, two-way failure.
    // `PRAGMA foreign_keys` is ON (db/index.ts), so with `ON DELETE CASCADE` the
    // tombstone step would delete the marker in the same breath as the row it exists
    // to commemorate; without a cascade, the hard delete would instead ABORT on the
    // constraint and wedge step 5 of every subsequent sync. Neither shows up as a
    // test failure anywhere else — the first looks like "the feature does nothing".
    const sql9 = (m9 ?? []).join('\n');
    expect(sql9).toContain('CREATE TABLE IF NOT EXISTS stream_tombstones');
    expect(sql9).not.toContain('REFERENCES');
    expect(sql9).not.toContain('CASCADE');
  });

  it('v0_20_1 stores exactly what a marker needs and nothing that could leak content', () => {
    const sql9 = (m9 ?? []).join('\n');
    expect(sql9).toContain('object_id   TEXT PRIMARY KEY');
    // Type drives the icon; created_at places the marker where the capture was.
    expect(sql9).toContain('type        TEXT NOT NULL');
    expect(sql9).toContain('created_at  INTEGER NOT NULL');
    expect(sql9).toContain('purged_at   INTEGER NOT NULL');
    // ADR-0027 D3: a marker is not a preview. A purged Object's words must not
    // survive on the phone, so these columns must never appear here.
    expect(sql9).not.toContain('title');
    expect(sql9).not.toContain('content');
  });

  it('v0_20_1 is a plain CREATE — none of MIGRATION_7 s rebuild landmines apply', () => {
    const sql9 = (m9 ?? []).join('\n');
    expect(sql9).not.toContain('objects_new');
    expect(sql9).not.toContain('DROP TABLE');
    expect(sql9).not.toContain('DROP TRIGGER');
    // The Stream re-reads this every 4s, ordered by created_at.
    expect(sql9).toContain('CREATE INDEX IF NOT EXISTS idx_stream_tombstones_created_at');
  });
});

// Same no-destructuring/no-spread rule as above — see the header note.
const m10 = MIGRATIONS.find((m) => m[0] === 10)?.[1];

// v0.26 (ADR-0041): the transcription queue's four local-only columns, in the order
// the migration adds them.
const PIPELINE_COLUMNS = ['pipeline_error', 'pipeline_next_at', 'pipeline_started_at', 'pipeline_priority'];

describe('v0_26 MIGRATION_10 (the transcription queue s bookkeeping columns)', () => {
  it('v0_26 is registered at key 10, exactly once', () => {
    expect(m10).toBeDefined();
    const keys = MIGRATIONS.map((m) => m[0]);
    expect(keys).toEqual(keys.slice().sort((a, b) => a - b));
    expect(keys.filter((n) => n === 10)).toHaveLength(1);
  });

  it('v0_26 adds exactly the four pipeline columns, each as its own statement', () => {
    const statements = m10 ?? [];
    // One `db.execute()` per entry is this array's contract (MIGRATION_1's header),
    // and SQLite's ALTER TABLE takes one ADD COLUMN at a time — four columns in one
    // string is a syntax error at first launch on a real phone and nowhere else.
    expect(statements).toHaveLength(4);
    for (let i = 0; i < PIPELINE_COLUMNS.length; i++) {
      const type = PIPELINE_COLUMNS[i] === 'pipeline_error' ? 'TEXT' : 'INTEGER';
      expect(statements[i]).toBe(`ALTER TABLE objects ADD COLUMN ${PIPELINE_COLUMNS[i]} ${type}`);
    }
  });

  it('v0_26 is additive only — no rebuild, no backfill, no NOT NULL', () => {
    const sql10 = (m10 ?? []).join('\n');
    // A rebuild here would drag MIGRATION_7's whole rowid/FTS/trigger problem back
    // for four nullable columns.
    expect(sql10).not.toContain('objects_new');
    expect(sql10).not.toContain('DROP TABLE');
    expect(sql10).not.toContain('DROP TRIGGER');
    expect(sql10).not.toContain('CREATE INDEX');
    // `ADD COLUMN ... NOT NULL` with no default is rejected outright by SQLite once
    // the table has rows, and every one of these is legitimately absent on an
    // existing row.
    expect(sql10).not.toContain('NOT NULL');
    // No UPDATE anywhere: an already-stuck row keeps the `pending_pipeline` it has
    // and gains a NULL error, which the queue screen renders as "reason not
    // recorded".
    expect(sql10).not.toContain('UPDATE ');
  });

  it('v0_26 s columns stay out of MIGRATION_7 s pinned column list', () => {
    // The two lists must not converge. MIGRATION_7 rebuilt `objects` long before
    // these columns existed, so a phone that has run 7 and then 10 has 28 columns
    // while 7's CREATE still declares 24 — adding them to OBJECT_COLUMNS would
    // assert a rebuild that never happened.
    for (const col of PIPELINE_COLUMNS) {
      expect(OBJECT_COLUMNS).not.toContain(col);
    }
    expect(OBJECT_COLUMNS).toHaveLength(24);
  });
});

// Same no-destructuring/no-spread rule as above — see the header note.
const m11 = MIGRATIONS.find((m) => m[0] === 11)?.[1];

describe('v0_31_1 MIGRATION_11 (one full re-pull)', () => {
  it('v0_31_1 is registered at key 11, exactly once', () => {
    expect(m11).toBeDefined();
    const keys = MIGRATIONS.map((m) => m[0]);
    expect(keys.filter((n) => n === 11)).toHaveLength(1);
    // "…and is now the highest" moved to the v0_31_10 block below.
  });

  it('v0_31_1 clears the pull cursor and nothing else', () => {
    // The key `api/sync.ts` reads as CURSOR_KEY. Any other key, or a wider DELETE,
    // would also wipe the last-sync status or the settings kept in sync_meta.
    expect(m11).toEqual([`DELETE FROM sync_meta WHERE key = 'tesseract.syncCursor'`]);
  });
});

// Same no-destructuring/no-spread rule as above — see the header note.
const m12 = MIGRATIONS.find((m) => m[0] === 12)?.[1];

describe('v0_31_10 MIGRATION_12 (who wrote the transcript)', () => {
  it('v0_31_10 is registered at key 12, exactly once', () => {
    expect(m12).toBeDefined();
    const keys = MIGRATIONS.map((m) => m[0]);
    expect(keys).toEqual(keys.slice().sort((a, b) => a - b));
    expect(keys.filter((n) => n === 12)).toHaveLength(1);
    // "…and is now the highest" moved to the v0_31_17 block below.
  });

  it('v0_31_10 only adds one nullable column: no rebuild, no CHECK, no backfill', () => {
    // A CHECK would make the reserved 'user' value, or any value a newer desktop
    // sends, abort a pull; a NOT NULL would be rejected on a table with rows.
    expect(m12).toEqual(['ALTER TABLE objects ADD COLUMN transcript_by TEXT']);
  });

  it('v0_31_10 stays out of MIGRATION_7 s pinned column list', () => {
    expect(OBJECT_COLUMNS).not.toContain('transcript_by');
  });
});

// Same no-destructuring/no-spread rule as above — see the header note. What the index
// finds is run against real SQLite in `scripts/lib/keyword-search-sql.test.ts`.
const m13 = MIGRATIONS.find((m) => m[0] === 13)?.[1];
const sql13 = (m13 ?? []).join('\n');

describe('v0_31_17 MIGRATION_13 (a bookmark comment is searchable)', () => {
  it('v0_31_17 is registered at key 13, exactly once', () => {
    expect(m13).toBeDefined();
    const keys = MIGRATIONS.map((m) => m[0]);
    expect(keys.filter((n) => n === 13)).toHaveLength(1);
    // "…and is now the highest" moved to the v0_31_20 block below.
  });

  it('v0_31_17 only adds an index and its triggers: objects is not touched', () => {
    expect(sql13).not.toMatch(/ALTER TABLE|DROP TABLE|CREATE TABLE/);
    expect(sql13).not.toMatch(/ON objects/);
    expect(sql13).toMatch(/AFTER INSERT ON object_ext_bookmark/);
    expect(sql13).toMatch(/AFTER UPDATE ON object_ext_bookmark/);
    expect(sql13).toMatch(/AFTER DELETE ON object_ext_bookmark/);
  });
});

// Same no-destructuring/no-spread rule as above — see the header note.
const m14 = MIGRATIONS.find((m) => m[0] === 14)?.[1];

describe('v0_31_20 MIGRATION_14 (the mode a memo was captured under)', () => {
  it('v0_31_20 is registered at key 14, exactly once, in order', () => {
    expect(m14).toBeDefined();
    const keys = MIGRATIONS.map((m) => m[0]);
    expect(keys).toEqual(keys.slice().sort((a, b) => a - b));
    expect(keys.filter((n) => n === 14)).toHaveLength(1);
    // v0.31.31: no longer the highest (MIGRATION_15 follows); that check moved there.
  });

  it('v0_31_20 only adds one nullable column: no rebuild, no CHECK, no backfill', () => {
    // A CHECK would abort on a value a newer build writes; a NOT NULL would be rejected
    // on a table with rows; a backfill would have to invent a mode for memos already
    // captured, and NULL already reads as `both` where it is used.
    expect(m14).toEqual(['ALTER TABLE objects ADD COLUMN transcription_mode_at_capture TEXT']);
  });

  it('v0_31_20 stays out of MIGRATION_7 s pinned column list', () => {
    // MIGRATION_7 rebuilds `objects` and names its columns; a column added after it must
    // not appear there, or a fresh database and an upgraded one disagree.
    const m7 = MIGRATIONS.find((m) => m[0] === 7)?.[1]?.join(' ') ?? '';
    expect(m7).not.toContain('transcription_mode_at_capture');
  });
});

const m15 = MIGRATIONS.find((m) => m[0] === 15)?.[1];

describe("v0_31_31 MIGRATION_15 (a memo's transcript timings, ADR-0054)", () => {
  it('v0_31_31 is registered at key 15, exactly once, in order', () => {
    expect(m15).toBeDefined();
    const keys = MIGRATIONS.map((m) => m[0]);
    expect(keys).toEqual(keys.slice().sort((a, b) => a - b));
    expect(keys.filter((n) => n === 15)).toHaveLength(1);
    // v0.37: no longer the highest (MIGRATION_16 follows); that check moved there.
  });

  it('v0_31_31 only adds one nullable column, named as on the desktop', () => {
    expect(m15).toEqual(['ALTER TABLE objects ADD COLUMN transcript_segments TEXT']);
    const m7 = MIGRATIONS.find((m) => m[0] === 7)?.[1]?.join(' ') ?? '';
    expect(m7).not.toContain('transcript_segments');
  });
});

const m16 = MIGRATIONS.find((m) => m[0] === 16)?.[1];

describe("v0_37 MIGRATION_16 (a memo's speech languages, ADR-0060)", () => {
  it('v0_37 is registered at key 16, exactly once, in order', () => {
    expect(m16).toBeDefined();
    const keys = MIGRATIONS.map((m) => m[0]);
    expect(keys).toEqual(keys.slice().sort((a, b) => a - b));
    expect(keys.filter((n) => n === 16)).toHaveLength(1);
    // v0.37 (N-a): no longer the highest (MIGRATION_17 follows); that check moved there.
  });

  it('v0_37 only adds one nullable column, named as on the desktop', () => {
    // NULL must stay legal: every memo captured before this column reads as English.
    expect(m16).toEqual(['ALTER TABLE objects ADD COLUMN speech_languages TEXT']);
    const m7 = MIGRATIONS.find((m) => m[0] === 7)?.[1]?.join(' ') ?? '';
    expect(m7).not.toContain('speech_languages');
  });
});

const m17 = MIGRATIONS.find((m) => m[0] === 17)?.[1];

describe("v0_37 MIGRATION_17 (when a memo's words were last edited, review N-a)", () => {
  it('v0_37 is registered at key 17, exactly once, and is now the highest', () => {
    expect(m17).toBeDefined();
    const keys = MIGRATIONS.map((m) => m[0]);
    expect(keys).toEqual(keys.slice().sort((a, b) => a - b));
    expect(keys.filter((n) => n === 17)).toHaveLength(1);
    // v0.37.1: no longer the highest (MIGRATION_18 follows); that check moved there.
  });

  it('v0_37 adds one nullable integer column and backfills only pushed user edits', () => {
    // NULL must stay legal: a memo never edited here sends no version (the old rule). The
    // backfill (review N1) touches only 'user' rows with nothing left to push; it runs on real
    // SQLite in scripts/lib/upsert-from-server.test.ts.
    expect(m17).toEqual([
      'ALTER TABLE objects ADD COLUMN transcript_edited_at INTEGER',
      "UPDATE objects SET transcript_edited_at = modified_at WHERE transcript_by = 'user' AND needs_push = 0",
    ]);
    const earlier = MIGRATIONS.filter((m) => m[0] < 17).flatMap((m) => m[1]).join(' ');
    expect(earlier).not.toContain('transcript_edited_at');
  });
});

const m18 = MIGRATIONS.find((m) => m[0] === 18)?.[1];

describe('v0_37_1 MIGRATION_18 (a memo keeps what the recognizer wrote, ADR-0060)', () => {
  it('v0_37_1 is registered at key 18, exactly once', () => {
    expect(m18).toBeDefined();
    const keys = MIGRATIONS.map((m) => m[0]);
    expect(keys).toEqual(keys.slice().sort((a, b) => a - b));
    expect(keys.filter((n) => n === 18)).toHaveLength(1);
    // Round 3: no longer the highest (MIGRATION_19 follows).
  });

  it('v0_37_1 adds one nullable column named as on the desktop, and backfills nothing', () => {
    expect(m18).toEqual(['ALTER TABLE objects ADD COLUMN transcript_original TEXT']);
    const earlier = MIGRATIONS.filter((m) => m[0] < 18).flatMap((m) => m[1]).join(' ');
    expect(earlier).not.toContain('transcript_original');
  });
});

const m19 = MIGRATIONS.find((m) => m[0] === 19)?.[1];

describe('v0_37_1 MIGRATION_19 (personal romanizations, round 3)', () => {
  it('v0_37_1 is registered at key 19, exactly once, and is now the highest', () => {
    expect(m19).toBeDefined();
    const keys = MIGRATIONS.map((m) => m[0]);
    expect(keys.filter((n) => n === 19)).toHaveLength(1);
    // Round 4: no longer the highest (MIGRATION_20 follows).
  });

  it('v0_37_1 only creates the romanize_overrides table', () => {
    expect(m19).toHaveLength(1);
    expect((m19 ?? [])[0]).toContain('CREATE TABLE romanize_overrides');
  });
});

const m20 = MIGRATIONS.find((m) => m[0] === 20)?.[1];

describe("v0_37_1 MIGRATION_20 (the user's edit kept beside the original, round 4)", () => {
  it('v0_37_1 is registered at key 20, exactly once', () => {
    const keys = MIGRATIONS.map((m) => m[0]);
    expect(keys.filter((n) => n === 20)).toHaveLength(1);
    // Round 6: no longer the highest (MIGRATION_21 follows).
  });

  it('v0_37_1 adds two nullable columns named as on the desktop', () => {
    expect(m20).toEqual([
      'ALTER TABLE objects ADD COLUMN transcript_user_edit TEXT',
      'ALTER TABLE objects ADD COLUMN transcript_view TEXT',
    ]);
  });
});

const m21 = MIGRATIONS.find((m) => m[0] === 21)?.[1];

describe('v0_37_1 MIGRATION_21 (deleting a learned spelling, round 6)', () => {
  it('v0_37_1 is registered at key 21, exactly once', () => {
    const keys = MIGRATIONS.map((m) => m[0]);
    expect(keys.filter((n) => n === 21)).toHaveLength(1);
  });

  it('v0_37_1 adds the tombstone flag named as on the desktop (0031), not deleted by default', () => {
    expect(m21).toHaveLength(2);
    expect((m21 ?? [])[1]).toBe('ALTER TABLE romanize_overrides ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0');
  });

  it('v0_37_2 first creates the table if a pre-merge v0.37.2 build skipped 19, with the same columns', () => {
    const create = (m21 ?? [])[0] ?? '';
    expect(create.startsWith('CREATE TABLE IF NOT EXISTS romanize_overrides (')).toBe(true);
    expect(create.replace('CREATE TABLE IF NOT EXISTS ', '')).toBe((m19 ?? [])[0]?.replace('CREATE TABLE ', ''));
  });
});

const m22 = MIGRATIONS.find((m) => m[0] === 22)?.[1];

describe('v0_37_1 MIGRATION_22 (a stale original, round 8)', () => {
  it('v0_37_1 is registered at key 22, exactly once', () => {
    const keys = MIGRATIONS.map((m) => m[0]);
    expect(keys.filter((n) => n === 22)).toHaveLength(1);
    // v0.37.2: no longer the highest (MIGRATION_23 follows).
  });

  it('v0_37_1 adds the stale mark named as on the desktop (0032), not stale by default', () => {
    expect(m22).toEqual(['ALTER TABLE objects ADD COLUMN transcript_original_stale INTEGER NOT NULL DEFAULT 0']);
  });
});

const m23 = MIGRATIONS.find((m) => m[0] === 23)?.[1];

describe('v0_37_2 MIGRATION_23 (queued Both-mode memos become Phone-mode memos, ADR-0061)', () => {
  it('v0_37_2 is registered at key 23, exactly once', () => {
    expect(m23).toBeDefined();
    const keys = MIGRATIONS.map((m) => m[0]);
    expect(keys).toEqual(keys.slice().sort((a, b) => a - b));
    expect(keys.filter((n) => n === 23)).toHaveLength(1);
  });

  it('v0_37_2 rewrites only the retired value, with no rebuild', () => {
    // What it does to real rows runs on bun's SQLite in scripts/lib/retire-both-mode.test.ts.
    expect(m23).toEqual([
      "UPDATE objects SET transcription_mode_at_capture = 'phone' WHERE transcription_mode_at_capture = 'both'",
    ]);
  });
});

const m24 = MIGRATIONS.find((m) => m[0] === 24)?.[1];

describe('v0_37_2 MIGRATION_24 (the desktop says why it could not transcribe a memo)', () => {
  it('v0_37_2 is registered at key 24, exactly once', () => {
    expect(m24).toBeDefined();
    const keys = MIGRATIONS.map((m) => m[0]);
    expect(keys.filter((n) => n === 24)).toHaveLength(1);
  });

  it('v0_37_2 only adds the column: no rebuild, no backfill, no pull rewind', () => {
    // What it does to real rows runs on bun's SQLite in scripts/lib/desktop-transcribe-error.test.ts.
    expect(m24).toEqual(['ALTER TABLE objects ADD COLUMN desktop_transcribe_error TEXT']);
  });
});

const m25 = MIGRATIONS.find((m) => m[0] === 25)?.[1];

describe('v0_45_1 MIGRATION_25 (deletes waiting to be sent, ADR-0066)', () => {
  it('v0_45_1 is registered at key 25, exactly once, and is now the highest', () => {
    const keys = MIGRATIONS.map((m) => m[0]);
    expect(keys.filter((n) => n === 25)).toHaveLength(1);
    expect(keys.reduce((a, b) => (b > a ? b : a), 0)).toBe(25);
  });

  it('v0_45_1 only adds a table: no row of the phone is touched', () => {
    // What it does to real rows runs on bun's SQLite in scripts/lib/trash-sql.test.ts.
    expect(m25).toHaveLength(1);
    expect(m25?.[0]).toMatch(/^CREATE TABLE pending_trash/);
  });
});
