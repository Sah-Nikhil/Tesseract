// v0.37 (review of 2026-12-09 round 5, N1 and N2) — the phone's real pull write and push read,
// executed on bun's SQLite with every phone migration.
//
// `apps/mobile/src/db/queries.ts` imports expo-file-system, expo-crypto, the op-sqlite opener and
// the timing log, none of which load outside the app; those four are replaced with stubs, and an adapter
// gives bun:sqlite op-sqlite's `execute` / `transaction` shape. Everything else — the INSERT …
// ON CONFLICT with its 25 bound parameters, the push read — is the shipping code, so a swapped
// parameter or a dropped column fails here instead of on a phone.

import type { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { connect, phoneDb as phone, stubNativeModules } from "./phone-db.testkit";

stubNativeModules();

const { MIGRATIONS } = await import("../../apps/mobile/src/db/migrations");
const q = await import("../../apps/mobile/src/db/queries");
const { pushedTranscriptVersion } = await import("../../apps/mobile/src/lib/transcription-mode");
const { refusedBy } = await import("../../apps/mobile/src/lib/push-one");

const adapter = (db: Database) => connect(db) as never;

const SEGMENTS = [{ startMs: 0, endMs: 900, text: "D" }];
const memo = (over: Record<string, unknown>) => ({
  id: "m",
  type: "voice_memo",
  title: null,
  aiTitle: null,
  aiSummary: null,
  content: '{"w":"D"}',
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
  transcriptBy: "user",
  ...over,
});

const read = (db: Database, cols: string) => db.query(`SELECT ${cols} FROM objects WHERE id = 'm'`).get() as Record<string, unknown>;

describe("v0_37 the phone's real pull and push read (review N2)", () => {
  test("v0_37 a served version lands in transcript_edited_at and the segments in theirs", async () => {
    const db = phone();
    await q.upsertFromServer(adapter(db), memo({ transcriptVersion: 3000, transcriptSegments: SEGMENTS }) as never, undefined, true);
    const r = read(db, "transcript_by, transcript_edited_at, transcript_segments, modified_at, needs_push");
    expect(r).toMatchObject({ transcript_by: "user", transcript_edited_at: 3000, modified_at: 3000, needs_push: 0 });
    expect(JSON.parse(r.transcript_segments as string)).toEqual(SEGMENTS);
  });

  test("v0_37 a row with no version served keeps the local one; an unpushed edit is never pulled over", async () => {
    const db = phone();
    const a = adapter(db);
    await q.upsertFromServer(a, memo({ transcriptVersion: 3000 }) as never, undefined, true);
    await q.upsertFromServer(a, memo({ modifiedAt: 3500, title: "T" }) as never, undefined, true);
    expect(read(db, "title, transcript_edited_at, modified_at")).toEqual({ title: "T", transcript_edited_at: 3000, modified_at: 3500 });
    db.run(`UPDATE objects SET needs_push = 1, content = '{"w":"P"}', transcript_edited_at = 4000 WHERE id = 'm'`);
    await q.upsertFromServer(a, memo({ modifiedAt: 5000, transcriptVersion: 5000 }) as never, undefined, true);
    expect(read(db, "content, transcript_edited_at, needs_push")).toEqual({ content: '{"w":"P"}', transcript_edited_at: 4000, needs_push: 1 });
  });

  test("v0_37 the Incomplete mark: cleared by a NULL only from a desktop that knows it (F1, real pull)", async () => {
    for (const [knows, expected] of [
      [false, "mobile_partial"],
      [true, null],
    ] as const) {
      const db = phone();
      db.run(
        "INSERT INTO objects (id, type, content, source, created_at, modified_at, needs_push, transcript_by) VALUES ('m', 'voice_memo', '{}', 'capture_stream', 100, 10, 0, 'mobile_partial')",
      );
      await q.upsertFromServer(adapter(db), memo({ transcriptBy: null, modifiedAt: 20 }) as never, undefined, knows);
      expect(read(db, "transcript_by").transcript_by).toBe(expected);
    }
  });
});

describe("the tag and Collection lists the pull needs first", () => {
  const filed = (id: string) => ({ primaryCollectionId: "box", tags: [{ id, name: "garden" }], transcriptBy: null });
  const box = { id: "box", name: "Box", createdBy: "user", createdAt: 1, canvasBox: null };
  const links = (db: Database) => db.query("SELECT object_id, tag_id FROM object_tags ORDER BY tag_id").all();

  // v0.20: the desktop deletes and re-creates a tag under a new id. The Object isn't served again, so its
  // link has to move with the name.
  test("a tag that comes back under a new id keeps its members; one the desktop dropped goes with its links", async () => {
    const db = phone();
    const a = adapter(db);
    await q.replaceTags(a, [{ id: "old", name: "garden" }, { id: "gone", name: "tools" }] as never);
    await q.upsertFromServer(a, memo({ ...filed("old"), primaryCollectionId: null }) as never, undefined, true);
    db.run("INSERT INTO object_tags VALUES ('m', 'gone')");
    await q.replaceTags(a, [{ id: "new", name: "garden" }] as never);
    expect(links(db)).toEqual([{ object_id: "m", tag_id: "new" }]);
    expect(db.query("SELECT id, name FROM tags").all()).toEqual([{ id: "new", name: "garden" }]);
  });

  test.each([
    ["its old name goes to a new tag", [{ id: "a", name: "renamed" }, { id: "b", name: "tools" }, { id: "c", name: "garden" }]],
    ["it swaps names with another tag", [{ id: "a", name: "tools" }, { id: "b", name: "garden" }]],
  ])("a renamed tag keeps its members when %s", async (_case, served) => {
    const db = phone();
    const a = adapter(db);
    await q.replaceTags(a, [{ id: "a", name: "garden" }, { id: "b", name: "tools" }] as never);
    await q.upsertFromServer(a, memo({ ...filed("a"), primaryCollectionId: null }) as never, undefined, true);
    await q.replaceTags(a, served as never);
    expect(links(db)).toEqual([{ object_id: "m", tag_id: "a" }]);
    expect(db.query("SELECT id, name FROM tags ORDER BY id").all()).toEqual(served);
  });

  test("a Collection the desktop dropped leaves its members on the phone, unfiled", async () => {
    const db = phone();
    const a = adapter(db);
    await q.replaceCollections(a, [box, { ...box, id: "other" }] as never);
    await q.upsertFromServer(a, memo(filed("t")) as never, new Set<string>(), true);
    expect(read(db, "primary_collection_id")).toEqual({ primary_collection_id: "box" });
    await q.replaceCollections(a, [{ ...box, id: "other", name: "Renamed" }] as never);
    expect(read(db, "primary_collection_id")).toEqual({ primary_collection_id: null });
    expect(db.query("SELECT id, name FROM collections").all()).toEqual([{ id: "other", name: "Renamed" }]);
  });
});

// The merge of `main` (2026-12-10): main's push loop reads a newer, different answer as a refusal
// and, for any type but a Note, takes the desktop's row through `takeRefusedRow` instead of the
// pull's `upsertFromServer`. A voice memo's transcript rules must hold on that path too.
describe("v0_37 a refused voice memo push takes the desktop's row under the memo rules (merge of main)", () => {
  const pendingPartial = (db: Database) =>
    db.run(
      `INSERT INTO objects (id, type, content, source, created_at, modified_at, needs_push, transcript_by) VALUES ('m', 'voice_memo', '{"w":"cut"}', 'capture_stream', 100, 10, 1, 'mobile_partial')`,
    );

  test("v0_37 the Incomplete mark: cleared by the take only from a desktop that knows it", async () => {
    // The desktop renamed the memo and auto-accepted the cut-short words: newer, other title.
    const desktop = memo({ content: '{"w":"cut"}', title: "Renamed on desktop", modifiedAt: 20, transcriptBy: null });
    expect(refusedBy({ id: "m", modifiedAt: 10, title: null, content: '{"w":"cut"}' }, desktop)).not.toBeNull();
    for (const [knows, expected] of [
      [false, "mobile_partial"],
      [true, null],
    ] as const) {
      const db = phone();
      pendingPartial(db);
      expect(await q.takeRefusedRow(adapter(db), desktop as never, 10, knows)).toBe(true);
      expect(read(db, "title, transcript_by, needs_push, modified_at")).toEqual({
        title: "Renamed on desktop",
        transcript_by: expected,
        needs_push: 0,
        modified_at: 20,
      });
    }
  });

  test("v0_37 a phone change made since the refused push is kept and pushed next run", async () => {
    const db = phone();
    pendingPartial(db);
    // "Keep this text" after the push went out: a new phone version (NEXT_PHONE_VERSION).
    db.run("UPDATE objects SET modified_at = 11, transcript_by = NULL WHERE id = 'm'");
    const desktop = memo({ content: '{"w":"cut"}', title: "Renamed on desktop", modifiedAt: 20, transcriptBy: "mobile_partial" });
    expect(await q.takeRefusedRow(adapter(db), desktop as never, 10, true)).toBe(false);
    expect(read(db, "title, transcript_by, needs_push, modified_at")).toEqual({
      title: null,
      transcript_by: null,
      needs_push: 1,
      modified_at: 11,
    });
  });

  test("v0_37 a taken 'user' memo carries the desktop's words version", async () => {
    const db = phone();
    db.run(
      `INSERT INTO objects (id, type, content, source, created_at, modified_at, needs_push, transcript_by, transcript_edited_at) VALUES ('m', 'voice_memo', '{"w":"P"}', 'capture_stream', 100, 2000, 1, 'user', 1500)`,
    );
    const desktop = memo({ title: "T", modifiedAt: 3500, transcriptVersion: 3000 });
    expect(await q.takeRefusedRow(adapter(db), desktop as never, 2000, true)).toBe(true);
    expect(read(db, "content, transcript_by, transcript_edited_at, needs_push")).toEqual({
      content: '{"w":"D"}',
      transcript_by: "user",
      transcript_edited_at: 3000,
      needs_push: 0,
    });
  });
});

describe("v0_37 memos edited here before MIGRATION_17 (review N1)", () => {
  test("v0_37 a pushed user edit takes its modified_at as the words' version; others stay NULL", async () => {
    const db = phone(16);
    const add = (id: string, by: string | null, needsPush: number, at: number) =>
      db.run(
        "INSERT INTO objects (id, type, content, source, created_at, modified_at, needs_push, transcript_by) VALUES (?, 'voice_memo', '{}', 'capture_stream', 100, ?, ?, ?)",
        [id, at, needsPush, by],
      );
    add("m", "user", 0, 2000); // edited here, pushed and acknowledged
    add("pending", "user", 1, 2500); // an unpushed change: its modified_at may be a rename's
    add("final", null, 0, 1500);
    add("desk", "desktop", 0, 1800);
    // MIGRATION_17, then the later ones (v0.37.1's 18 adds a column the push read selects).
    for (const [n, statements] of MIGRATIONS) if (n >= 17) for (const sql of statements) db.run(sql);
    const versions = Object.fromEntries(
      (db.query("SELECT id, transcript_edited_at FROM objects").all() as { id: string; transcript_edited_at: number | null }[]).map(
        (r) => [r.id, r.transcript_edited_at],
      ),
    );
    expect(versions).toEqual({ m: 2000, pending: null, final: null, desk: null });

    // The N-a case on such a memo: a later rename here sends the words' version, not the rename's.
    db.run("UPDATE objects SET title = 'Renamed', modified_at = 4000, needs_push = 1 WHERE id = 'm'");
    const pending = (await q.listPendingPush(adapter(db))).find((o: { id: string }) => o.id === "m")!;
    expect(pushedTranscriptVersion("voice_memo", pending.transcriptBy, pending.transcriptEditedAt)).toEqual({ transcriptVersion: 2000 });
  });
});
