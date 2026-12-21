// v0.37.2 (ADR-0061) — the "Both" transcription mode is retired on the phone.
//
// The phone's real migrations run on bun's SQLite (as `migration-runner.test.ts` does): a phone
// at version 22 holding memos captured in each mode opens with migration 23, which rewrites the
// retired `'both'` recorded on queued memos to `'phone'` and nothing else; opening again changes
// nothing. A memo already transcribed as a draft keeps its `transcript_by = 'mobile_draft'`, so
// the desktop still finalises it. The queue read turns what is stored into the mode the
// transcribe step acts on with `parseTranscriptionMode`, checked here for each stored value.

import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";

import { MIGRATIONS } from "../../apps/mobile/src/db/migrations";
import { runMigrations, type MigrationDb } from "../../apps/mobile/src/db/migrationRunner";
import { parseTranscriptionMode } from "../../apps/mobile/src/lib/transcription-mode";

function adapter(db: Database): MigrationDb {
  const execute = async (sql: string, params: unknown[] = []) => {
    const st = db.prepare(sql);
    if (/^\s*(SELECT|PRAGMA)/i.test(sql) && !/=/.test(sql)) return { rows: st.all(...(params as never[])) as Record<string, unknown>[] };
    st.run(...(params as never[]));
    return { rows: [] };
  };
  const a: MigrationDb = {
    execute,
    transaction: async (fn) => {
      db.run("BEGIN");
      try {
        await fn(a);
        db.run("COMMIT");
      } catch (e) {
        db.run("ROLLBACK");
        throw e;
      }
    },
  };
  return a;
}

const version = (db: Database) => (db.query("PRAGMA user_version").get() as { user_version: number }).user_version;

function memo(db: Database, id: string, mode: string | null, over: { transcriptBy?: string | null; stage?: string | null } = {}) {
  db.run(
    "INSERT INTO objects (id, type, content, source, created_at, modified_at, needs_push, pending_pipeline, transcript_by, transcription_mode_at_capture) " +
      "VALUES (?, 'voice_memo', NULL, 'capture_stream', 1, 2, 0, ?, ?, ?)",
    [id, over.stage === undefined ? "transcribe" : over.stage, over.transcriptBy ?? null, mode],
  );
}

function modes(db: Database): Record<string, { mode: string | null; by: string | null; modified: number }> {
  const rows = db
    .query("SELECT id, transcription_mode_at_capture AS mode, transcript_by AS by, modified_at AS modified FROM objects ORDER BY id")
    .all() as { id: string; mode: string | null; by: string | null; modified: number }[];
  return Object.fromEntries(rows.map((r) => [r.id, { mode: r.mode, by: r.by, modified: r.modified }]));
}

async function phoneAt22(): Promise<Database> {
  const db = new Database(":memory:");
  await runMigrations(adapter(db), MIGRATIONS.filter((m) => m[0] <= 22));
  expect(version(db)).toBe(22);
  memo(db, "queued-both", "both");
  memo(db, "queued-phone", "phone");
  memo(db, "desktop", "desktop", { stage: null, transcriptBy: "desktop_pending" });
  memo(db, "pre-column", null);
  memo(db, "draft-in-flight", "both", { stage: "mold", transcriptBy: "mobile_draft" });
  return db;
}

describe("v0_37_2 migration 23 retires the Both mode on the phone", () => {
  test("v0_37_2 a queued Both-mode memo becomes a Phone-mode memo; nothing else changes", async () => {
    const db = await phoneAt22();
    await runMigrations(adapter(db), MIGRATIONS);
    expect(version(db)).toBe(MIGRATIONS[MIGRATIONS.length - 1][0]);
    expect(modes(db)).toEqual({
      "queued-both": { mode: "phone", by: null, modified: 2 },
      "queued-phone": { mode: "phone", by: null, modified: 2 },
      desktop: { mode: "desktop", by: "desktop_pending", modified: 2 },
      "pre-column": { mode: null, by: null, modified: 2 },
      // Already transcribed as a draft: the mode column is rewritten, the mark is not, and
      // nothing is re-pushed (the desktop has the draft, or gets it with the pending push).
      "draft-in-flight": { mode: "phone", by: "mobile_draft", modified: 2 },
    });
  });

  test("v0_37_2 is idempotent: running it again changes nothing", async () => {
    const db = await phoneAt22();
    await runMigrations(adapter(db), MIGRATIONS);
    const once = modes(db);
    const m23 = MIGRATIONS.find((m) => m[0] === 23)?.[1] ?? [];
    for (const sql of m23) expect(db.run(sql).changes).toBe(0);
    await runMigrations(adapter(db), MIGRATIONS);
    expect(modes(db)).toEqual(once);
  });

  test("v0_37_2 a phone that ran the pre-merge build's migration 19 finishes every migration", async () => {
    // Before the merge with v0.37.1, v0.37.2 numbered its Both rewrite 19. A phone that ran that
    // test APK sits at version 19 with the rewrite done and no `romanize_overrides` table (v0.37.1's
    // 19), so the merged runner skips 19; migration 21 creates the table before altering it.
    const db = new Database(":memory:");
    await runMigrations(adapter(db), MIGRATIONS.filter((m) => m[0] <= 18));
    memo(db, "queued-both", "both");
    db.run("UPDATE objects SET transcription_mode_at_capture = 'phone' WHERE transcription_mode_at_capture = 'both'");
    db.run("PRAGMA user_version = 19");
    await runMigrations(adapter(db), MIGRATIONS);
    expect(version(db)).toBe(MIGRATIONS[MIGRATIONS.length - 1][0]);
    const cols = (db.query("PRAGMA table_info(romanize_overrides)").all() as { name: string }[]).map((c) => c.name);
    expect(cols).toEqual(["word", "latin", "updated_at", "needs_push", "deleted"]);
    expect(modes(db)["queued-both"]).toEqual({ mode: "phone", by: null, modified: 2 });
  });

  test("v0_37_2 every stored value reads as a mode the phone still has", async () => {
    const db = await phoneAt22();
    await runMigrations(adapter(db), MIGRATIONS);
    const read = Object.fromEntries(Object.entries(modes(db)).map(([id, r]) => [id, parseTranscriptionMode(r.mode)]));
    expect(read).toEqual({
      "queued-both": "phone",
      "queued-phone": "phone",
      desktop: "desktop",
      "pre-column": "phone",
      "draft-in-flight": "phone",
    });
    // And a row that somehow escaped the migration (a restored backup) reads the same way.
    expect(parseTranscriptionMode("both")).toBe("phone");
  });
});
