/**
 * v0.40 (the user's decision of 2026-12-24): a memo the phone transcribed at Accurate, finished by
 * the desktop's AI model, on its way back. The phone's real writes on bun's SQLite with every phone migration; the
 * desktop's half of the same memo is `memo_cleanup.rs`, on the same file (`phone-memo-refined.json`).
 */
import { Database } from "bun:sqlite";
import { describe, expect, mock, test } from "bun:test";
import { join } from "node:path";

import cases from "../../packages/shared/romanize/phone-memo-refined.json";

const MOBILE = join(import.meta.dir, "..", "..", "apps", "mobile", "src");
mock.module("expo-file-system", () => ({ File: class {}, Paths: {}, Directory: class {} }));
mock.module("expo-crypto", () => ({ getRandomBytes: (n: number) => crypto.getRandomValues(new Uint8Array(n)) }));
mock.module(join(MOBILE, "db", "index.ts"), () => ({ nowMs: () => Date.now(), getDb: () => null }));
mock.module(join(MOBILE, "ai", "timingLog.ts"), () => ({ recordTiming: () => {} }));

const { MIGRATIONS } = await import("../../apps/mobile/src/db/migrations");
const q = await import("../../apps/mobile/src/db/queries");
const { heardTranscript, parseOriginalColumn, phoneCleanVersion, recognizerTranscript } = await import("../../packages/shared/src");
const { wrapPlainText } = await import("../../apps/mobile/src/lib/tiptap");
const { pushedTranscriptOriginal } = await import("../../apps/mobile/src/lib/hindi-transcript");

/** bun:sqlite behind op-sqlite's `execute` / `transaction`. */
function adapter(db: Database) {
  const execute = async (sql: string, params: unknown[] = []) => {
    const st = db.prepare(sql);
    if (/^\s*(SELECT|WITH|PRAGMA)/i.test(sql) || /\bRETURNING\b/i.test(sql)) {
      return { rows: st.all(...(params as never[])) as Record<string, unknown>[], rowsAffected: 0 };
    }
    return { rows: [], rowsAffected: st.run(...(params as never[])).changes };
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

type Case = (typeof cases)["hindi"];
type Row = { content_text: string; transcript_segments: string; transcript_original: string; transcript_by: string | null; needs_push: number; modified_at: number };
const row = (db: Database) =>
  db.query("SELECT content_text, transcript_segments, transcript_original, transcript_by, needs_push, modified_at FROM objects WHERE id = 'm'").get() as Row;

/** The phone's own transcribe step on what the engine heard. */
async function transcribed(c: Case): Promise<Database> {
  const db = new Database(":memory:");
  for (const [, statements] of MIGRATIONS) for (const sql of statements) db.run(sql);
  db.run(
    "INSERT INTO objects (id, type, content, source, created_at, modified_at, needs_push, pending_pipeline, wav_path) " +
      "VALUES ('m', 'voice_memo', NULL, 'capture_stream', 100, 10, 0, 'transcribe', '/memos/m.wav')",
  );
  const clean = phoneCleanVersion(c.text, c.segments, { languages: ["en", "hi"], complete: true, level: "accurate", unpunctuated: true });
  const shown = recognizerTranscript(c.text, c.segments, "latin", undefined, clean);
  expect(await q.applyTranscript(adapter(db), "m", wrapPlainText(shown.text), null, shown.segments, shown.original)).toBe(true);
  return db;
}

/** The desktop's answer to a pull after its model went over the memo; its script may differ from the phone's. */
const served = (c: Case, over: Record<string, unknown> = {}) =>
  ({
    id: "m",
    type: "voice_memo",
    title: null,
    aiTitle: null,
    aiSummary: null,
    content: wrapPlainText(c.latin),
    source: "capture_stream",
    createdAt: 100,
    modifiedAt: 11,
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
    transcriptBy: null,
    transcriptSegments: null,
    transcriptOriginal: { text: c.text, segments: c.segments, clean: { words: c.refined } },
    ...over,
  }) as never;

const sent = (db: Database) => db.run("UPDATE objects SET needs_push = 0 WHERE id = 'm'");
const cleanOf = (r: Row) => parseOriginalColumn(r.transcript_original)!.clean!.words;

for (const which of ["hindi", "english"] as const) {
  const c = cases[which] as Case;
  describe(`v0_40 a phone memo refined on the desktop comes back (${which})`, () => {
    test("v0_40 the phone pushes its own version, and the refined one replaces it", async () => {
      const db = await transcribed(c);
      const [pending] = await q.listPendingPush(adapter(db));
      expect(pushedTranscriptOriginal(pending.type, pending.transcriptOriginal)).toEqual({
        transcriptOriginal: { text: c.text, segments: c.segments, clean: { words: c.pushed, pending: 0 } },
      });
      sent(db);
      await q.upsertFromServer(adapter(db), served(c));
      await q.rederiveTranscripts(adapter(db), "latin");
      const r = row(db);
      expect(r.content_text).toBe(c.latin);
      expect([r.transcript_by, r.needs_push]).toEqual([null, 0]);
      const lines = JSON.parse(r.transcript_segments) as { startMs: number; text: string }[];
      expect(lines.map((l) => l.startMs)).toEqual(c.segments.map((s) => s.startMs));
      expect(lines.map((l) => l.text).join(" ")).toBe(c.latin);
      // "As heard" is every word, without a mark.
      expect(heardTranscript(parseOriginalColumn(r.transcript_original), "devanagari", null)?.toLowerCase()).toBe(c.text.toLowerCase());
    });

    test("v0_40 the script switch keeps the refined version", async () => {
      const db = await transcribed(c);
      sent(db);
      await q.upsertFromServer(adapter(db), served(c));
      await q.rederiveTranscripts(adapter(db), "devanagari");
      expect(row(db).content_text.replace(/^\p{L}/u, (l) => l.toLowerCase())).toBe(c.refined.filter(Boolean).join(" ").replace(/^\p{L}/u, (l) => l.toLowerCase()));
      await q.rederiveTranscripts(adapter(db), "latin");
      expect(row(db).content_text).toBe(c.latin);
    });

    test("v0_40 the next push carries the refined version, never the phone's older one", async () => {
      const db = await transcribed(c);
      sent(db);
      await q.upsertFromServer(adapter(db), served(c));
      db.run("UPDATE objects SET title = 'Plan', needs_push = 1, modified_at = modified_at + 1 WHERE id = 'm'");
      const [pending] = await q.listPendingPush(adapter(db));
      expect(pending.transcriptOriginal?.clean?.words).toEqual(c.refined);
    });

    test("v0_40 a change not sent yet, and an edit, are not overwritten by it", async () => {
      const db = await transcribed(c);
      await q.upsertFromServer(adapter(db), served(c));
      expect(cleanOf(row(db))).toEqual(c.pushed);
      sent(db);
      await q.setMemoTranscript(adapter(db), "m", ["My own words"]);
      await q.upsertFromServer(adapter(db), served(c));
      await q.rederiveTranscripts(adapter(db), "latin");
      expect([row(db).content_text, row(db).transcript_by]).toEqual(["My own words", "user"]);
    });

    test("v0_40 a desktop that knows nothing of it leaves the phone's version", async () => {
      const db = await transcribed(c);
      sent(db);
      const own = row(db).content_text;
      for (const transcriptOriginal of [null, { text: c.text, segments: c.segments }]) {
        await q.upsertFromServer(adapter(db), served(c, { content: wrapPlainText(own), transcriptOriginal, transcriptSegments: undefined }));
        await q.rederiveTranscripts(adapter(db), "latin");
        expect(cleanOf(row(db))).toEqual(c.pushed);
        expect([row(db).content_text, row(db).needs_push]).toEqual([own, 0]);
      }
    });
  });
}
