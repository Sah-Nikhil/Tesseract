// v0.37.1 round 11 (review of round 10, finding 1): a sync reply never erases a hand edit made
// while it was being applied.
//
// The pull read `needs_push` with one statement and wrote the desktop's row in a later
// transaction; the push cleared `needs_push` on delivery and applied the desktop's kept
// transcript only later in the run. A transcript edit (`setMemoTranscript`) landing between
// those steps was overwritten and its flag reset to 0, so it was lost on both devices. Now the
// row write itself names the state it may replace (`needs_push = 0` for a pull, the sent
// revision for a push answer), and a kept-transcript answer is applied and acknowledged in one
// transaction. Real phone SQL on bun's SQLite with every migration, native imports stubbed as in
// `hindi-transcript-sync.test.ts`.

import { Database } from "bun:sqlite";
import { describe, expect, mock, test } from "bun:test";
import { join } from "node:path";

const MOBILE = join(import.meta.dir, "..", "..", "apps", "mobile", "src");
mock.module("expo-file-system", () => ({ File: class {}, Paths: {}, Directory: class {} }));
mock.module("expo-crypto", () => ({
  getRandomBytes: (n: number) => crypto.getRandomValues(new Uint8Array(n)),
}));
mock.module(join(MOBILE, "db", "index.ts"), () => ({ nowMs: () => Date.now(), getDb: () => null }));
mock.module(join(MOBILE, "ai", "timingLog.ts"), () => ({ recordTiming: () => {} }));

const { MIGRATIONS } = await import("../../apps/mobile/src/db/migrations");
const q = await import("../../apps/mobile/src/db/queries");
const { wrapPlainText } = await import("../../apps/mobile/src/lib/tiptap");

type Exec = { rows: Record<string, unknown>[]; rowsAffected: number };
type Adapter = {
  execute: (sql: string, params?: unknown[]) => Promise<Exec>;
  transaction: (fn: (tx: Adapter) => Promise<void>) => Promise<void>;
};

/**
 * bun:sqlite behind op-sqlite's `execute` / `transaction`. `beforeWrite` runs once, just before
 * the first statement matching it, through the same connection — as an op-sqlite `execute` from
 * the UI does while a sync transaction is open (op-sqlite queues only transactions).
 */
function adapter(db: Database, beforeWrite?: { match: RegExp; run: (raw: Adapter) => Promise<void> }): Adapter {
  let fired = false;
  const raw: Adapter = {
    execute: async (sql, params = []) => {
      const st = db.prepare(sql);
      if (/^\s*(SELECT|WITH|PRAGMA)/i.test(sql) || /\bRETURNING\b/i.test(sql)) {
        return { rows: st.all(...(params as never[])) as Record<string, unknown>[], rowsAffected: 0 };
      }
      const r = st.run(...(params as never[]));
      return { rows: [], rowsAffected: r.changes };
    },
    // A transaction opened while another is (the injected edit) nests as a savepoint here; on
    // the phone op-sqlite would queue it instead, which only narrows the race to before the
    // sync's transaction began.
    transaction: async (fn) => {
      const nested = db.inTransaction;
      db.run(nested ? "SAVEPOINT inner" : "BEGIN");
      try {
        await fn(nested ? raw : watched);
        db.run(nested ? "RELEASE inner" : "COMMIT");
      } catch (e) {
        db.run(nested ? "ROLLBACK TO inner" : "ROLLBACK");
        throw e;
      }
    },
  };
  const watched: Adapter = {
    execute: async (sql, params) => {
      if (beforeWrite && !fired && beforeWrite.match.test(sql)) {
        fired = true;
        await beforeWrite.run(raw);
      }
      return raw.execute(sql, params);
    },
    transaction: raw.transaction,
  };
  return watched;
}

function phone(): Database {
  const db = new Database(":memory:");
  for (const [, statements] of MIGRATIONS) for (const sql of statements) db.run(sql);
  return db;
}

const read = (db: Database, cols: string) => db.query(`SELECT ${cols} FROM objects WHERE id = 'm'`).get() as Record<string, unknown>;

const served = (over: Record<string, unknown>) => ({
  id: "m",
  type: "voice_memo",
  title: null,
  aiTitle: null,
  aiSummary: null,
  content: wrapPlainText("Desktop words"),
  source: "capture_stream",
  createdAt: 100,
  modifiedAt: 3000,
  primaryCollectionId: null,
  pinned: false,
  listPinned: false,
  canvasId: null,
  canvasX: null,
  canvasY: null,
  deletedAt: null,
  aiEnrichedBy: null,
  contentFormat: "tiptap",
  durationMs: 5000,
  transcriptBy: "desktop",
  ...over,
});

/** The row write every server reply ends in. */
const ROW_WRITE = /^\s*INSERT INTO objects \(/;

describe("v0_37_1 round 11: a sync reply never erases a concurrent hand edit (review finding 1)", () => {
  test("v0_37_1 a pull whose row write meets a hand edit leaves the edit, its kept edit and its flag", async () => {
    const db = phone();
    const plain = adapter(db);
    await q.upsertFromServer(plain as never, served({ content: wrapPlainText("Phone words"), modifiedAt: 1000 }) as never, undefined, true);
    expect(read(db, "needs_push").needs_push).toBe(0);

    // The pull has read `needs_push = 0`; the user saves an edit before its row write runs.
    const racing = adapter(db, {
      match: ROW_WRITE,
      run: async (raw) => {
        expect(await q.setMemoTranscript(raw as never, "m", ["My hand edit"])).toBe(true);
      },
    });
    await q.upsertFromServer(racing as never, served({ content: wrapPlainText("Desktop words"), modifiedAt: 2000 }) as never, undefined, true);

    expect(read(db, "content_text, transcript_user_edit, transcript_by, needs_push")).toEqual({
      content_text: "My hand edit",
      transcript_user_edit: "My hand edit",
      transcript_by: "user",
      needs_push: 1,
    });
  });

  test("v0_37_1 a pull with no edit in the way still writes the desktop's row", async () => {
    const db = phone();
    const a = adapter(db);
    await q.upsertFromServer(a as never, served({ content: wrapPlainText("Phone words"), modifiedAt: 1000 }) as never, undefined, true);
    await q.upsertFromServer(a as never, served({ content: wrapPlainText("Desktop words"), modifiedAt: 2000 }) as never, undefined, true);
    expect(read(db, "content_text, needs_push, modified_at")).toEqual({ content_text: "Desktop words", needs_push: 0, modified_at: 2000 });
  });

  test("v0_37_1 the desktop's kept transcript and the acknowledgement are one write, for the revision sent", async () => {
    const db = phone();
    const a = adapter(db);
    // A pending draft, as a push sends it.
    db.run(
      "INSERT INTO objects (id, type, content, content_text, source, created_at, modified_at, needs_push, transcript_by) " +
        "VALUES ('m', 'voice_memo', ?, 'Phone draft', 'capture_stream', 100, 500, 1, 'mobile_draft')",
      [wrapPlainText("Phone draft")],
    );
    // Delivered, and the desktop answered with its own transcript: nothing is acknowledged until
    // the answer is applied, so an interrupted run sends the row again.
    expect(read(db, "needs_push").needs_push).toBe(1);
    expect(await q.applyKeptTranscript(a as never, served({ modifiedAt: 600 }) as never, 500, true)).toBe(true);
    expect(read(db, "content_text, needs_push, modified_at")).toEqual({ content_text: "Desktop words", needs_push: 0, modified_at: 600 });
  });

  test("v0_37_1 a hand edit made before the kept transcript is applied stays, pending", async () => {
    const db = phone();
    db.run(
      "INSERT INTO objects (id, type, content, content_text, source, created_at, modified_at, needs_push, transcript_by) " +
        "VALUES ('m', 'voice_memo', ?, 'Phone draft', 'capture_stream', 100, 500, 1, 'mobile_draft')",
      [wrapPlainText("Phone draft")],
    );
    // Revision 500 went up; the user edits the memo, then the run applies the desktop's answer.
    expect(await q.setMemoTranscript(adapter(db) as never, "m", ["My hand edit"])).toBe(true);
    expect(await q.applyKeptTranscript(adapter(db) as never, served({ modifiedAt: 600 }) as never, 500, true)).toBe(false);
    expect(read(db, "content_text, transcript_user_edit, needs_push")).toEqual({
      content_text: "My hand edit",
      transcript_user_edit: "My hand edit",
      needs_push: 1,
    });
  });

  test("v0_37_1 a hand edit landing inside the kept transcript's write stays, pending", async () => {
    const db = phone();
    db.run(
      "INSERT INTO objects (id, type, content, content_text, source, created_at, modified_at, needs_push, transcript_by) " +
        "VALUES ('m', 'voice_memo', ?, 'Phone draft', 'capture_stream', 100, 500, 1, 'mobile_draft')",
      [wrapPlainText("Phone draft")],
    );
    const racing = adapter(db, {
      match: ROW_WRITE,
      run: async (raw) => {
        expect(await q.setMemoTranscript(raw as never, "m", ["My hand edit"])).toBe(true);
      },
    });
    expect(await q.applyKeptTranscript(racing as never, served({ modifiedAt: 600 }) as never, 500, true)).toBe(false);
    expect(read(db, "content_text, needs_push").content_text).toBe("My hand edit");
    expect(read(db, "needs_push").needs_push).toBe(1);
  });

  // Round 12 (review of round 11, finding 5, the phone's half): a memo edited by hand here became a
  // note on the desktop and came back as a memo with new words and no owner. The note's leftover
  // `'user'` is no owner of those words; kept, the phone would push them back as its own hand edit.
  test("v0_37_1 round 12 a memo returning from a note takes the desktop's owner, not the note's leftover", async () => {
    const db = phone();
    const a = adapter(db);
    await q.upsertFromServer(a as never, served({ content: wrapPlainText("Desktop words"), modifiedAt: 1000 }) as never, undefined, true);
    expect(await q.setMemoTranscript(a as never, "m", ["My hand edit"])).toBe(true);
    db.run("UPDATE objects SET needs_push = 0 WHERE id = 'm'");
    await q.upsertFromServer(a as never, served({ type: "note", content: wrapPlainText("A note body"), transcriptBy: null, modifiedAt: 5000 }) as never, undefined, true);
    expect(read(db, "type, transcript_by")).toEqual({ type: "note", transcript_by: "user" });
    await q.upsertFromServer(a as never, served({ content: wrapPlainText("Buy new pots"), transcriptBy: null, modifiedAt: 6000 }) as never, undefined, true);
    expect(read(db, "type, content_text, transcript_by")).toEqual({ type: "voice_memo", content_text: "Buy new pots", transcript_by: null });
  });

  test("v0_37_1 a refused row taken from the desktop never replaces an edit that lands in its write", async () => {
    const db = phone();
    db.run(
      "INSERT INTO objects (id, type, content, content_text, source, created_at, modified_at, needs_push, transcript_by) " +
        "VALUES ('m', 'voice_memo', ?, 'Phone draft', 'capture_stream', 100, 500, 1, 'mobile_draft')",
      [wrapPlainText("Phone draft")],
    );
    const racing = adapter(db, {
      match: ROW_WRITE,
      run: async (raw) => {
        expect(await q.setMemoTranscript(raw as never, "m", ["My hand edit"])).toBe(true);
      },
    });
    expect(await q.takeRefusedRow(racing as never, served({ modifiedAt: 600 }) as never, 500, true)).toBe(false);
    expect(read(db, "content_text, needs_push")).toEqual({ content_text: "My hand edit", needs_push: 1 });
  });
});
