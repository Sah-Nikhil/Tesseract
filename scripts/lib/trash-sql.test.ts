// v0.45.1 (ADR-0066): a delete made on the phone, through the app's own functions (`db/queries.ts`) on a
// real SQLite engine. What must hold: it hides the Object at once; Undo and the sync can't both win; nothing
// the desktop sends in between brings it back by itself; and nothing goes to the Trash without its text and
// files. That a sync sends deletes after the files and the put-off answers is in `sync-run.test.ts`.
import { afterEach, describe, expect, setSystemTime, test } from "bun:test";

import { RESCUE_OWNER_SQL } from "../../apps/mobile/src/db/phoneCopySql";
import { openPhone, stubNativeModules, type Phone } from "./phone-db.testkit";

stubNativeModules();
const q = await import("../../apps/mobile/src/db/queries");

afterEach(() => void setSystemTime());

const add = (p: Phone, id: string, needsPush = 0) =>
  p.sqlite.run(
    "INSERT INTO objects (id, type, title, content, source, created_at, modified_at, needs_push) " +
      "VALUES (?, 'note', 'T', 'x', 'capture_stream', 1, 1, ?)",
    [id, needsPush],
  );
const file = (p: Phone, objectId: string, needsPush: 0 | 1) =>
  p.sqlite.run(
    "INSERT INTO attachments (id, object_id, file_path, mime_type, created_at, local_path, needs_push) " +
      "VALUES (?, ?, 'f', 'audio/m4a', 1, 'file:///f', ?)",
    [`file-${objectId}`, objectId, needsPush],
  );
const trash = (p: Phone, id: string, now: number, wait = 6) => {
  setSystemTime(new Date(now));
  return q.trashObjectHere(p.db, id, wait);
};
const undo = (p: Phone, id: string) => q.untrashObjectHere(p.db, id);
const claim = (p: Phone, id: string, sendAfter: number, unsent = false) =>
  q.claimTrash(p.db, { id, sendAfter, unsent, files: false });
/** Whether there was such a promise to forget. */
const forget = async (p: Phone, id: string, sendAfter: number) => {
  const promises = () => p.all("SELECT 1 FROM pending_trash").length;
  const before = promises();
  await q.forgetTrash(p.db, { id, sendAfter, unsent: false, files: false });
  return promises() < before;
};
const pull = (p: Phone, id: string, deletedAt: number | null) =>
  q.upsertFromServer(p.db, {
    id,
    type: "note",
    title: null,
    aiTitle: null,
    aiSummary: null,
    content: null,
    source: "capture_stream",
    createdAt: 1,
    modifiedAt: 2,
    primaryCollectionId: null,
    pinned: false,
    listPinned: false,
    canvasId: null,
    canvasX: null,
    canvasY: null,
    deletedAt,
    aiEnrichedBy: null,
    contentFormat: "tiptap",
  } as never);
const deletedAt = (p: Phone, id: string) => p.one("SELECT deleted_at FROM objects WHERE id = ?", id)?.deleted_at;
const due = (p: Phone, now: number) => q.listDueTrash(p.db, now);

describe("v0_45_1 deleting on the phone", () => {
  test("v0_45_1 it is hidden at once and sent only when the time for Undo is over", async () => {
    const p = await openPhone();
    add(p, "a");
    add(p, "b", 1);
    expect(await trash(p, "a", 100)).toBe(true);
    expect(await trash(p, "b", 101)).toBe(true);
    expect(deletedAt(p, "a")).toBe(100);
    expect(await due(p, 105)).toEqual([]);
    expect(await due(p, 107)).toEqual([
      { id: "a", sendAfter: 106, unsent: false, files: false },
      { id: "b", sendAfter: 107, unsent: true, files: false },
    ]);
  });

  test("v0_45_1 a second delete, or one of something already in the Trash, promises nothing new", async () => {
    const p = await openPhone();
    add(p, "a");
    await trash(p, "a", 100);
    expect(await trash(p, "a", 200)).toBe(false);
    expect([deletedAt(p, "a"), (await due(p, 106)).length]).toEqual([100, 1]);
    expect(await trash(p, "gone", 1)).toBe(false);
  });

  test("v0_45_1 a recording that is still only here is seen, until it has gone up", async () => {
    const p = await openPhone();
    add(p, "a");
    file(p, "a", 1);
    await trash(p, "a", 100);
    expect((await due(p, 106))[0].files).toBe(true);
    p.sqlite.run("UPDATE attachments SET needs_push = 0");
    expect((await due(p, 106))[0].files).toBe(false);
  });

  test("v0_45_1 Undo brings it back whole", async () => {
    const p = await openPhone();
    add(p, "a", 1);
    await trash(p, "a", 100);
    expect(await undo(p, "a")).toBe(true);
    expect(p.one("SELECT deleted_at, needs_push, modified_at FROM objects")).toEqual({
      deleted_at: null,
      needs_push: 1,
      modified_at: 1,
    });
    expect(await due(p, 999)).toEqual([]);
  });

  test("v0_45_1 Undo and the sync can't both win: whichever is first settles it", async () => {
    const p = await openPhone();
    add(p, "a");
    await trash(p, "a", 100);
    const [seen] = await due(p, 106);
    expect(await undo(p, "a")).toBe(true);
    expect(await claim(p, "a", seen.sendAfter)).toBe(false);

    await trash(p, "a", 200);
    expect(await claim(p, "a", 206)).toBe(true);
    expect(await undo(p, "a")).toBe(false);
    expect(deletedAt(p, "a")).toBe(200);
    // Claimed and never answered (the app was closed): the next sync asks again.
    expect((await due(p, 0)).map((d) => d.id)).toEqual(["a"]);
  });

  test("v0_45_1 a row that got something new to send since it was read is not claimed", async () => {
    const p = await openPhone();
    add(p, "a");
    await trash(p, "a", 100);
    p.sqlite.run("UPDATE objects SET needs_push = 1"); // a transcript just finished
    expect(await claim(p, "a", 106)).toBe(false);
  });

  test("v0_45_1 a late answer about one delete doesn't settle the next one of the same card", async () => {
    const p = await openPhone();
    add(p, "a");
    await trash(p, "a", 100);
    await undo(p, "a");
    await trash(p, "a", 200);
    expect(await claim(p, "a", 106)).toBe(false);
    expect(await forget(p, "a", 106)).toBe(false);
    expect(await due(p, 206)).toHaveLength(1);
  });

  test("v0_45_1 Undo leaves a delete the desktop made in the meantime alone", async () => {
    const p = await openPhone();
    add(p, "a");
    await trash(p, "a", 100);
    await pull(p, "a", 150);
    expect(await undo(p, "a")).toBe(false);
    expect(deletedAt(p, "a")).toBe(150);
  });

  test("v0_45_1 giving up one delete touches neither a later one nor the desktop's own", async () => {
    const p = await openPhone();
    const giveBack = (id: string, sendAfter: number) => q.giveBackTrash(p.db, { id, sendAfter, unsent: false, files: false });
    add(p, "a");
    await trash(p, "a", 100);
    await undo(p, "a");
    await trash(p, "a", 200);
    expect(await giveBack("a", 106)).toBe(false);
    await pull(p, "a", 250);
    expect(await giveBack("a", 206)).toBe(false);

    // A promise from before step 26 has no `hidden_at`, and must not be stuck for that.
    add(p, "old");
    await trash(p, "old", 100);
    p.sqlite.run("UPDATE pending_trash SET hidden_at = NULL WHERE object_id = 'old'");
    expect(await giveBack("old", 106)).toBe(true);
  });

  test("v0_45_1 a row from a desktop that doesn't know yet doesn't bring it back; a restore made there does", async () => {
    const p = await openPhone();
    add(p, "a");
    await trash(p, "a", 100);
    await pull(p, "a", null);
    expect(deletedAt(p, "a")).toBe(100);
    await claim(p, "a", 106);
    await pull(p, "a", null);
    expect(deletedAt(p, "a")).toBe(100);
    expect(await forget(p, "a", 106)).toBe(true);
    await pull(p, "a", 150);
    expect(deletedAt(p, "a")).toBe(150);
    await pull(p, "a", null); // restored on the desktop
    expect(deletedAt(p, "a")).toBeNull();
    await pull(p, "new", 5);
    expect(deletedAt(p, "new")).toBe(5);
  });

  test("v0_45_1 a Note changed on both sides: the phone's text goes to the Trash as its own Note", async () => {
    const p = await openPhone();
    add(p, "a", 1);
    await trash(p, "a", 100);
    expect(await claim(p, "a", 106, true)).toBe(true);
    await q.keepRefusedText(p.db, "a", "copy");
    const row = (id: string) => p.one("SELECT title, content, deleted_at, needs_push FROM objects WHERE id = ?", id);
    expect(row("copy")).toEqual({ title: "T", content: "x", deleted_at: 100, needs_push: 1 });
    expect(row("a")).toEqual({ title: "T", content: "x", deleted_at: 100, needs_push: 0 });
    // Neither shows, and the copy waits for its own push before its delete goes.
    expect(
      (await due(p, 0))
        .map((d) => [d.id, d.unsent])
        .sort(),
    ).toEqual([
      ["a", false],
      ["copy", true],
    ]);
  });

  test("v0_45_1 the promise goes with its Object", async () => {
    const p = await openPhone();
    add(p, "a");
    await trash(p, "a", 100);
    p.sqlite.run("DELETE FROM objects WHERE id = 'a'");
    expect(p.one("SELECT COUNT(*) AS n FROM pending_trash")).toEqual({ n: 0 });
  });

  test("v0_45_1 a waiting delete is counted once, as itself or as the row or file it waits with", async () => {
    const p = await openPhone();
    for (const [id, unsent] of [["a", 0], ["b", 1], ["c", 0]] as const) {
      add(p, id, unsent);
      await trash(p, id, 100);
    }
    file(p, "c", 1);
    expect((await q.countPendingBreakdown(p.db)).deletes).toBe(1);
  });

  test("v0_45_1 a phone copy stays with a Note that Undo can still bring back", async () => {
    const p = await openPhone();
    add(p, "a");
    const trashed = () => p.one(RESCUE_OWNER_SQL, "a")?.trashed;
    await trash(p, "a", 100);
    expect(trashed()).toBe(0);
    await forget(p, "a", 106);
    expect(trashed()).toBe(1);
  });

  test("hiding an Object and promising to send its delete happen together or not at all", async () => {
    const p = await openPhone();
    add(p, "a");
    p.hooks.before = (sql) => {
      if (sql.includes("INTO pending_trash")) throw new Error("disk full");
    };
    await expect(trash(p, "a", 100)).rejects.toThrow("disk full");
    expect(deletedAt(p, "a")).toBeNull();
    expect(p.sqlite.inTransaction).toBe(false);
  });
});
