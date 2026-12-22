// v0.37.2 — the phone learns that the desktop gave up on a memo it left to it.
//
// Device run 2026-12-21 ("Server failure"): a Desktop-mode memo whose transcribe job failed for
// good on the desktop kept saying "Waiting for the desktop to transcribe" on the phone, because
// nothing the phone pulled said otherwise. The desktop now serves `desktopTranscribeError`
// (its migration 0035); this runs the phone's half on bun's SQLite with the real migrations and
// the real pull write (`upsertFromServer`, as `upsert-from-server.test.ts` does): migration 24's
// column and repair point, the pull taking, clearing and keeping the field, and the push
// allowlist never sending it.

import { Database } from "bun:sqlite";
import { describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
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
const { desktopFailureFor, missingTranscriptLabel, WAITING_FOR_DESKTOP_LABEL } = await import("../../apps/mobile/src/lib/memo-bubble");
const { onRunEnd } = await import("../../apps/mobile/src/lib/local-refresh");
const { answerDesktopError } = await import("../../apps/mobile/src/db/pushSql");

type Exec = { rows: Record<string, unknown>[]; rowsAffected: number };

/** bun:sqlite behind op-sqlite's `execute` / `transaction`. */
function adapter(db: Database) {
  const execute = async (sql: string, params: unknown[] = []): Promise<Exec> => {
    const st = db.prepare(sql);
    if (/^\s*(SELECT|WITH|PRAGMA)/i.test(sql)) return { rows: st.all(...(params as never[])) as Record<string, unknown>[], rowsAffected: 0 };
    const r = st.run(...(params as never[]));
    return { rows: [], rowsAffected: r.changes };
  };
  type Adapter = { execute: typeof execute; transaction: (fn: (tx: Adapter) => Promise<void>) => Promise<void> };
  const a: Adapter = {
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
  return a as never;
}

function phone(upTo = Number.MAX_SAFE_INTEGER): Database {
  const db = new Database(":memory:");
  for (const [n, statements] of MIGRATIONS) if (n <= upTo) for (const sql of statements) db.run(sql);
  return db;
}

function migrate(db: Database, from: number) {
  for (const [n, statements] of MIGRATIONS) if (n > from) for (const sql of statements) db.run(sql);
}

function memoRow(
  db: Database,
  id: string,
  createdAt: number,
  over: { by?: string | null; content?: string | null; text?: string | null; deleted?: number | null } = {},
) {
  db.run(
    "INSERT INTO objects (id, type, content, content_text, source, created_at, modified_at, needs_push, transcript_by, deleted_at) " +
      "VALUES (?, 'voice_memo', ?, ?, 'capture_stream', ?, ?, 0, ?, ?)",
    [
      id,
      over.content ?? null,
      over.text ?? null,
      createdAt,
      createdAt + 5,
      over.by === undefined ? "desktop_pending" : over.by,
      over.deleted ?? null,
    ],
  );
}

const repullFrom = (db: Database) =>
  (db.query("SELECT value FROM sync_meta WHERE key = 'tesseract.repullFrom'").get() as { value: string } | null)?.value ?? null;

const memo = (over: Record<string, unknown>) => ({
  id: "m",
  type: "voice_memo",
  title: null,
  aiTitle: null,
  aiSummary: null,
  content: null,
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
  transcriptBy: "desktop_pending",
  ...over,
});

const stored = (db: Database) =>
  (db.query("SELECT desktop_transcribe_error AS e FROM objects WHERE id = 'm'").get() as { e: string | null }).e;
const read = (db: Database) => db.query("SELECT desktop_transcribe_error AS e, needs_push FROM objects WHERE id = 'm'").get();

describe("v0_37_2 phone migration 24", () => {
  test("v0_37_2 adds the column, fills nothing, and leaves the pull where it was (no rewind)", () => {
    const db = phone(23);
    expect(() => db.query("SELECT desktop_transcribe_error FROM objects").all()).toThrow();
    memoRow(db, "waiting", 7000);
    memoRow(db, "empty-doc", 6000, { content: '{"type":"doc","content":[]}', text: "" });
    db.run("INSERT INTO sync_meta (key, value) VALUES ('tesseract.syncCursor', '9000')");

    migrate(db, 23);

    const cols = (db.query("PRAGMA table_info(objects)").all() as { name: string }[]).map((c) => c.name);
    expect(cols).toContain("desktop_transcribe_error");
    expect((db.query("SELECT COUNT(*) AS n FROM objects WHERE desktop_transcribe_error IS NOT NULL").get() as { n: number }).n).toBe(0);
    // The repair is the desktop's launch re-stamp (Q2 → c): no repair point, the cursor untouched.
    expect(repullFrom(db)).toBeNull();
    expect(db.query("SELECT value FROM sync_meta WHERE key = 'tesseract.syncCursor'").get()).toEqual({ value: "9000" });
  });
});

describe("v0_37_2 the pull carries the desktop's reason (real upsertFromServer)", () => {
  test("v0_37_2 taken when served, cleared by a served null, kept when an older desktop sends none", async () => {
    const db = phone();
    const a = adapter(db);
    await q.upsertFromServer(a, memo({ desktopTranscribeError: "Couldn't transcribe this memo in Hindi." }) as never, undefined, true);
    expect(stored(db)).toBe("Couldn't transcribe this memo in Hindi.");

    // An older desktop: no key at all. The phone keeps what it knows.
    await q.upsertFromServer(a, memo({ modifiedAt: 3100 }) as never, undefined, true);
    expect(stored(db)).toBe("Couldn't transcribe this memo in Hindi.");

    // The desktop tried again (or succeeded): null clears.
    await q.upsertFromServer(a, memo({ modifiedAt: 3200, desktopTranscribeError: null }) as never, undefined, true);
    expect(stored(db)).toBeNull();
  });

  test("v0_37_2 the memo reads back with it, for the bubble and the memo screen", async () => {
    const db = phone();
    await q.upsertFromServer(adapter(db), memo({ desktopTranscribeError: "no speech found in the recording" }) as never, undefined, true);
    const read = await q.getObject(adapter(db), "m");
    expect(read?.desktopTranscribeError).toBe("no speech found in the recording");
    expect(read?.transcriptBy).toBe("desktop_pending");
  });

  test("v0_37_2 a row with an unpushed change here is not written over", async () => {
    const db = phone();
    memoRow(db, "m", 100);
    db.run("UPDATE objects SET needs_push = 1 WHERE id = 'm'");
    await q.upsertFromServer(adapter(db), memo({ desktopTranscribeError: "invalid audio" }) as never, undefined, true);
    expect(stored(db)).toBeNull();
  });
});

describe("v0_37_2 the phone never sends the desktop's reason", () => {
  test("v0_37_2 the push allowlist (`incomingFor`) does not carry it", () => {
    const sync = readFileSync(join(MOBILE, "api", "sync.ts"), "utf8");
    const start = sync.indexOf("async function incomingFor(");
    expect(start).toBeGreaterThan(-1);
    const end = sync.indexOf("\n}\n", start);
    const body = sync.slice(start, end);
    expect(body).toContain("transcriptBy");
    expect(body).not.toMatch(/desktopTranscribeError|desktop_transcribe_error/);
  });
});

// Review round 2 (B2): a pull skips a row with something to push, so a reason recorded while the
// phone's rename was pending arrives only in the push's answer; the ordinary ack must take it.
describe("v0_37_2 the ordinary push answer carries the desktop's reason (B2)", () => {
  function pendingRename(db: Database) {
    memoRow(db, "m", 100);
    db.run("UPDATE objects SET title = 'Renamed here', modified_at = 3000, needs_push = 1 WHERE id = 'm'");
  }

  test("v0_37_2 a skipped pull, then the ack of that revision, stores the reason", async () => {
    const db = phone();
    const a = adapter(db);
    pendingRename(db);
    // The pull meets the pending row and leaves it alone.
    await q.upsertFromServer(a, memo({ modifiedAt: 3000, desktopTranscribeError: "invalid audio" }) as never, undefined, true);
    expect(stored(db)).toBeNull();
    // The desktop accepts the same revision and answers with the reason.
    await q.clearNeedsPush(a, "m", 3000, { desktopTranscribeError: "invalid audio" });
    expect(read(db)).toEqual({ e: "invalid audio", needs_push: 0 });
  });

  test("v0_37_2 an absent field keeps the stored reason; an explicit null clears it", async () => {
    const db = phone();
    const a = adapter(db);
    pendingRename(db);
    db.run("UPDATE objects SET desktop_transcribe_error = 'invalid audio' WHERE id = 'm'");
    await q.clearNeedsPush(a, "m", 3000, {});
    expect(read(db)).toEqual({ e: "invalid audio", needs_push: 0 });
    db.run("UPDATE objects SET needs_push = 1 WHERE id = 'm'");
    await q.clearNeedsPush(a, "m", 3000, { desktopTranscribeError: null });
    expect(read(db)).toEqual({ e: null, needs_push: 0 });
  });

  test("v0_37_2 an edit saved during the push is neither acknowledged nor given the answer's reason", async () => {
    const db = phone();
    pendingRename(db);
    db.run("UPDATE objects SET title = 'Edited again', modified_at = 3001 WHERE id = 'm'");
    await q.clearNeedsPush(adapter(db), "m", 3000, { desktopTranscribeError: "invalid audio" });
    expect(read(db)).toEqual({ e: null, needs_push: 1 });
  });

  test("v0_37_2 the sync loop hands the answer's reason to the ack", () => {
    const sync = readFileSync(join(MOBILE, "api", "sync.ts"), "utf8");
    expect(sync).toContain("clearNeedsPush(db, row.id, row.modifiedAt, answerDesktopError(answer))");
    expect(answerDesktopError({ id: "m", desktopTranscribeError: "invalid audio" })).toEqual({ desktopTranscribeError: "invalid audio" });
    expect(answerDesktopError({ id: "m", desktopTranscribeError: null })).toEqual({ desktopTranscribeError: null });
    expect(answerDesktopError({ id: "m" })).toEqual({});
    expect(answerDesktopError({ desktopTranscribeError: 3 })).toEqual({});
    expect(answerDesktopError(undefined)).toEqual({});
  });
});

// Review round 2 (S7, S8): the memo screen, left open, is read again when a run ends, and says
// what the bubble says.
describe("v0_37_2 an open memo screen follows the pull (S7, S8)", () => {
  test("v0_37_2 waiting, then the failure, then the clear, each after a run ends", async () => {
    const db = phone();
    const a = adapter(db);
    let busy = false;
    let shown = "";
    const show = async () => {
      const m = await q.getObject(a, "m");
      shown = missingTranscriptLabel(
        m?.transcriptBy,
        "No transcript yet",
        desktopFailureFor({
          transcriptBy: m?.transcriptBy,
          hasTranscript: false,
          stage: m?.pendingPipeline,
          desktopTranscribeError: m?.desktopTranscribeError,
        }),
      );
    };
    const ends: Promise<void>[] = [];
    const listener = onRunEnd(() => busy, () => void ends.push(show()));
    const run = async (row: Record<string, unknown>) => {
      busy = true;
      listener();
      await q.upsertFromServer(a, memo(row) as never, undefined, true);
      busy = false;
      listener();
      await Promise.all(ends);
    };

    await run({ desktopTranscribeError: null });
    expect(shown).toBe(WAITING_FOR_DESKTOP_LABEL);
    await run({ modifiedAt: 3001, desktopTranscribeError: "invalid audio" });
    expect(shown).toBe(
      "The desktop couldn't transcribe this memo. Invalid audio. Retry it on the desktop: Insights → Background work → Retry failed jobs.",
    );
    await run({ modifiedAt: 3002, desktopTranscribeError: null });
    expect(shown).toBe(WAITING_FOR_DESKTOP_LABEL);
  });

  test("v0_37_2 the memo screen re-reads on run end and shares the bubble's rule", () => {
    const screen = readFileSync(join(MOBILE, "app", "memo", "[id].tsx"), "utf8");
    expect(screen).toMatch(/subscribeSyncActivity\(onRunEnd\(isSyncing, \(\) => void qc\.invalidateQueries\(\{ queryKey: \['note', id\] \}\)\)\)/);
    expect(screen).toContain("desktopFailureFor({");
  });
});
