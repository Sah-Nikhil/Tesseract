import { describe, expect, test } from "bun:test";

import { EditorLock } from "./editorLock";
import { noteWritesInFlight, settleNoteWrites, trackNoteWrite } from "./noteWrites";

describe("v0_36 editor locks and note writes (fix round 7)", () => {
  // Review r6 (P1-2): a close's unlock must not give back an editor a restore still holds.
  test("v0_36 an editor stays read-only until every owner has released it", () => {
    const seen: boolean[] = [];
    const lock = new EditorLock((editable) => seen.push(editable));
    const close = Symbol("close");
    const restore = Symbol("restore");
    lock.acquire(restore);
    lock.acquire(close);
    lock.release(close);
    expect(lock.locked).toBe(true);
    expect(seen).toEqual([false]);
    lock.release(close); // twice: still nothing
    lock.release(restore);
    expect(lock.locked).toBe(false);
    expect(seen).toEqual([false, true]);
  });

  // Review r6 (P1-1): a restore waits for every body write in flight, including one that
  // starts while it waits (a save queued behind another).
  test("v0_36 settling a note's writes waits for late and failing writes, and only that note's", async () => {
    const log: string[] = [];
    let finishA: () => void = () => {};
    const a = trackNoteWrite("n1", new Promise<void>((r) => (finishA = r)).then(() => void log.push("a")));
    const b = trackNoteWrite("n1", Promise.reject(new Error("disk full")));
    b.catch(() => {});
    let other: () => void = () => {};
    void trackNoteWrite("n2", new Promise<void>((r) => (other = r)));
    const settled = settleNoteWrites("n1").then(() => log.push("settled"));
    // A queued save reaches the note while the restore waits:
    setTimeout(() => {
      void trackNoteWrite("n1", new Promise<void>((r) => setTimeout(r, 30)).then(() => void log.push("late")));
      finishA();
    }, 10);
    await settled;
    expect(log).toEqual(["a", "late", "settled"]);
    expect(noteWritesInFlight("n1")).toBe(0);
    expect(noteWritesInFlight("n2")).toBe(1);
    other();
    await a;
  });
});
