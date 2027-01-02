import { afterEach, describe, expect, mock, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import type { TesseractObject } from "@tesseract/shared";

// The restore engine against a fake backend: one note body, and an op registry with the same
// rules as `src-tauri/src/note_ops.rs` (cancel records an unseen id as cancelled; a command
// arriving with a cancelled id writes nothing; running/done/failed are left alone). Every
// other export of `./api` is the real one.
type OpState = { state: "running" } | { state: "done"; result: unknown } | { state: "failed"; error: string } | { state: "cancelled" };
const registry = new Map<string, OpState>();
const db = { body: "OLD" };
const row = (content: string): TesseractObject => ({ id: "n", type: "note", content, contentFormat: "tiptap" }) as TesseractObject;
/** Run a write as Rust's `run_op` does. */
async function runOp<T>(opId: string, write: () => Promise<T>): Promise<T> {
  if (registry.has(opId)) throw new Error("note-op-cancelled");
  registry.set(opId, { state: "running" });
  try {
    const result = await write();
    registry.set(opId, { state: "done", result });
    return result;
  } catch (e) {
    registry.set(opId, { state: "failed", error: String(e) });
    throw e;
  }
}
const restoreWrite = () => {
  const replaced = db.body !== "OLD";
  db.body = "OLD";
  return Promise.resolve({ object: row("OLD"), replacedVersionId: replaced ? "kept" : null });
};

const calls = { restore: 0 };
/** How the next restore command behaves (the IPC side). */
let restoreImpl: (opId: string) => Promise<unknown> = (opId) => runOp(opId, restoreWrite);
/** How the next cancel call behaves (default: answers at once, as Rust does). */
let cancelImpl: (opId: string) => Promise<OpState> = (opId) => Promise.resolve(fakeCancel(opId));
function fakeCancel(opId: string): OpState {
  if (!registry.has(opId)) registry.set(opId, { state: "cancelled" });
  return registry.get(opId)!;
}
const realApi = await import("./api");
void mock.module("./api", () => ({
  ...realApi,
  restoreNoteVersion: (_id: string, _v: string, opId: string) => {
    calls.restore++;
    return restoreImpl(opId);
  },
  cancelNoteOp: (opId: string) => cancelImpl(opId),
  getObject: (id: string) => Promise.resolve({ ...row(db.body), id }),
}));
const { restoreNoteVersionAnywhere, RestoreNoteHeld, RestoreNotStarted, RestoreSaveFailed, RestoreSaveStillRunning, RestoreStillRunning } =
  await import("./noteRestore");
const { EditorLock } = await import("./editorLock");
const { registerOpenEditor, registerRestoreHost } = await import("./noteEditors");
const { trackNoteWrite, settleNoteWrites, NoteWritesStillRunning } = await import("./noteWrites");
const { holdNote, isNoteHeld, releaseHeldNote, restoreBusyNoteId } = await import("./restoreBusy");

const T = { saves: 60, writes: 60, command: 60, read: 60, poll: 5 };
const never = <T,>() => new Promise<T>(() => {});
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0)) c();
  calls.restore = 0;
  db.body = "OLD";
  restoreImpl = (opId) => runOp(opId, restoreWrite);
  cancelImpl = (opId) => Promise.resolve(fakeCancel(opId));
});

function host() {
  const log: string[] = [];
  cleanups.push(registerRestoreHost({ unmount: (id) => log.push(`unmount ${id}`), remount: (id) => log.push(`remount ${id}`) }));
  return log;
}

describe("v0_36 a restore can't hang the app (fix rounds 8-10, reviews r7 P2-1, r8, r9)", () => {
  test("v0_36 an editor save that never settles aborts before the restore, editor unlocked, typing kept", async () => {
    const id = "n-save";
    let editable = true;
    const lock = new EditorLock((e) => (editable = e));
    cleanups.push(registerOpenEditor({ noteId: id, lock, saveNow: () => never() }));
    const log = host();
    const err = await restoreNoteVersionAnywhere(new QueryClient(), id, "v", T).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RestoreSaveStillRunning);
    expect(calls.restore).toBe(0); // nothing old can be written over the save when it lands
    expect(restoreBusyNoteId()).toBeNull();
    expect(editable).toBe(true);
    expect(log).toEqual([]); // never taken away
    expect(isNoteHeld(id)).toBe(false);
  });

  // Fix round 10 (review r9, in scope: a slow but answered save): the note reopens on the saved
  // row, read once the save has answered — not on whatever the caches held.
  test("v0_36 an unmount save slower than the wait holds only that note, then it reopens on the saved row", async () => {
    const id = "n-write";
    let land: () => void = () => {};
    // A detached card's save: a Rust write that seeds no cache itself.
    void trackNoteWrite(
      id,
      new Promise<void>((r) => (land = r)).then(() => void (db.body = "SAVED LATE")),
      { command: true },
    );
    const log = host();
    const qc = new QueryClient();
    qc.setQueryData(["object", id], { ...row("STALE"), id });
    const err = await restoreNoteVersionAnywhere(qc, id, "v", T).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RestoreSaveStillRunning);
    expect(calls.restore).toBe(0); // nothing restored over it
    expect(restoreBusyNoteId()).toBeNull(); // the rest of the app is usable
    expect(isNoteHeld(id)).toBe(true);
    await tick();
    expect(isNoteHeld(id)).toBe(true); // still saving: still held
    land();
    await tick(30);
    expect(isNoteHeld(id)).toBe(false);
    expect(qc.getQueryData<TesseractObject>(["object", id])?.content).toBe("SAVED LATE");
    expect(log).toEqual([`unmount ${id}`, `remount ${id}`]);
  });

  test("a save the Note sent as it was left lands before the restore writes, so the restore keeps its text", async () => {
    const id = "n-left";
    db.body = "KEPT";
    void trackNoteWrite(id, tick(20).then(() => void (db.body = "TYPED WHILE LEAVING")), { command: true });
    host();
    let replaced = "";
    restoreImpl = (opId) => {
      replaced = db.body;
      return runOp(opId, restoreWrite);
    };
    expect((await restoreNoteVersionAnywhere(new QueryClient(), id, "v", T)).replacedKept).toBe(true);
    expect(replaced).toBe("TYPED WHILE LEAVING");
    expect(db.body).toBe("OLD");
  });

  // Fix round 10 (review r9, in scope: a disk error or conflict refusal): a save of the note that
  // fails while the restore waits refuses the restore; its editor keeps the text.
  test("v0_36 a save that fails while the restore waits refuses the restore", async () => {
    const id = "n-fail";
    let fail: () => void = () => {};
    const write = trackNoteWrite(id, new Promise<void>((_, reject) => (fail = () => reject(new Error("disk full")))), {
      command: true,
    });
    write.catch(() => undefined);
    setTimeout(() => fail(), 10);
    const log = host();
    const err = await restoreNoteVersionAnywhere(new QueryClient(), id, "v", T).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RestoreSaveFailed);
    expect(calls.restore).toBe(0);
    expect(restoreBusyNoteId()).toBeNull();
    expect(isNoteHeld(id)).toBe(false);
    expect(log).toEqual([`unmount ${id}`, `remount ${id}`]);
    // A wrapper (an editor's queue) failing is not a lost write: only Rust writes count.
    void trackNoteWrite("n-wrap", Promise.reject(new Error("superseded"))).catch(() => undefined);
    await tick(5);
    host();
    expect((await restoreNoteVersionAnywhere(new QueryClient(), "n-wrap", "v", T)).row.content).toBe("OLD");
  });

  // Review r8, P2-1: the row already held the version's text before the command ran.
  test("v0_36 a restore that timed out before it started is cancelled, and its late arrival writes nothing over new typing", async () => {
    const id = "n-predates";
    let arrive: () => void = () => {};
    let arrived: Promise<unknown> = Promise.resolve();
    restoreImpl = (opId) =>
      new Promise((resolve, reject) => {
        arrive = () => {
          arrived = runOp(opId, restoreWrite).then(resolve, reject);
        };
      });
    const log = host();
    const err = await restoreNoteVersionAnywhere(new QueryClient(), id, "v", T).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RestoreNotStarted);
    expect(restoreBusyNoteId()).toBeNull();
    expect(isNoteHeld(id)).toBe(false);
    expect(log).toEqual([`unmount ${id}`, `remount ${id}`]);
    // The user types and saves after the release; then the delayed command arrives.
    db.body = "NEW TYPING";
    arrive();
    await arrived.catch(() => undefined);
    expect(db.body).toBe("NEW TYPING");
  });

  test("v0_36 a restore whose answer is lost but which ran is adopted from Rust's record", async () => {
    db.body = "TYPED";
    restoreImpl = (opId) => {
      void runOp(opId, restoreWrite); // Rust runs it…
      return never(); // …the answer never arrives
    };
    host();
    const out = await restoreNoteVersionAnywhere(new QueryClient(), "n-lost", "v", T);
    expect(out.row.content).toBe("OLD");
    expect(out.replacedKept).toBe(true); // from the restore's own record
    expect(isNoteHeld("n-lost")).toBe(false);
  });

  test("v0_36 a restore still running when it times out holds the note until it finishes, then seeds and reopens", async () => {
    const id = "n-running";
    let finish: () => void = () => {};
    restoreImpl = (opId) =>
      runOp(
        opId,
        () =>
          new Promise<{ object: TesseractObject; replacedVersionId: string | null }>((r) => {
            finish = () => r({ object: { ...row("OLD"), id }, replacedVersionId: "kept" });
          }),
      ).then(() => never()); // and the answer is lost too
    const log = host();
    const qc = new QueryClient();
    const err = await restoreNoteVersionAnywhere(qc, id, "v", T).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RestoreStillRunning);
    expect(restoreBusyNoteId()).toBeNull();
    expect(isNoteHeld(id)).toBe(true);
    await tick();
    expect(isNoteHeld(id)).toBe(true);
    finish();
    await (err as InstanceType<typeof RestoreStillRunning>).late;
    await tick(10);
    expect(qc.getQueryData<TesseractObject>(["object", id])?.content).toBe("OLD"); // seeded before reopening
    expect(isNoteHeld(id)).toBe(false);
    expect(log).toEqual([`unmount ${id}`, `remount ${id}`]);
  });

  test("v0_36 a restore that fails late releases the note without seeding anything", async () => {
    const id = "n-fails";
    let fail: () => void = () => {};
    restoreImpl = (opId) => runOp(opId, () => new Promise((_, reject) => (fail = () => reject(new Error("disk full")))));
    const log = host();
    const qc = new QueryClient();
    const err = await restoreNoteVersionAnywhere(qc, id, "v", T).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RestoreStillRunning);
    fail();
    const late = await (err as InstanceType<typeof RestoreStillRunning>).late.catch((e: unknown) => e);
    expect(String(late)).toContain("disk full");
    await tick(10);
    expect(qc.getQueryData(["object", id])).toBeUndefined();
    expect(isNoteHeld(id)).toBe(false);
    expect(log).toEqual([`unmount ${id}`, `remount ${id}`]);
  });

  test("v0_36 when Rust doesn't answer the cancel, the note stays held until it does", async () => {
    const id = "n-silent";
    restoreImpl = () => never(); // never arrives
    let answer = false;
    cancelImpl = (opId) => (answer ? Promise.resolve(fakeCancel(opId)) : never());
    host();
    const err = await restoreNoteVersionAnywhere(new QueryClient(), id, "v", T).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RestoreStillRunning); // not released on a guess
    expect(isNoteHeld(id)).toBe(true);
    await tick(150);
    expect(isNoteHeld(id)).toBe(true);
    answer = true;
    const late = await (err as InstanceType<typeof RestoreStillRunning>).late.catch((e: unknown) => e);
    expect(late).toBeInstanceOf(RestoreNotStarted);
    await tick(10);
    expect(isNoteHeld(id)).toBe(false);
  });

  // Review r11 (P3-1): a restore that answered normally is acknowledged to Rust (a cancel on a
  // finished op marks it delivered), so the registry's cap may drop it.
  test("v0_36 a normally answered restore is acknowledged to the registry", async () => {
    host();
    const seen: string[] = [];
    cancelImpl = (opId) => (seen.push(opId), Promise.resolve(fakeCancel(opId)));
    await restoreNoteVersionAnywhere(new QueryClient(), "n-ack", "v", T);
    await tick(5);
    expect(seen.length).toBe(1);
    expect(registry.get(seen[0])?.state).toBe("done"); // left alone, not cancelled
  });

  // Review r7 (P3-1): the History claim comes from the restore's own answer.
  test("v0_36 the restore says whether it kept the replaced text", async () => {
    host();
    db.body = "TYPED";
    expect((await restoreNoteVersionAnywhere(new QueryClient(), "n-k1", "v", T)).replacedKept).toBe(true);
    expect((await restoreNoteVersionAnywhere(new QueryClient(), "n-k2", "v", T)).replacedKept).toBe(false);
  });

  test("v0_36 settling a note's writes rejects when they don't settle in time, or keep coming", async () => {
    void trackNoteWrite("n-slow", never());
    expect(await settleNoteWrites("n-slow", 30).catch((e: unknown) => e)).toBeInstanceOf(NoteWritesStillRunning);
    // A new write every round: rejects after the round limit instead of returning.
    let n = 0;
    const next = (): Promise<void> => new Promise((r) => setTimeout(() => (n++ < 10 && void trackNoteWrite("n-wave", next()), r()), 1));
    void trackNoteWrite("n-wave", next());
    expect(await settleNoteWrites("n-wave", Infinity, 3).catch((e: unknown) => e)).toBeInstanceOf(NoteWritesStillRunning);
  });
});

// Fix round 16 (full pass B, P2-2): a History restore timed out while Rust still runs it, then the
// Amendment 6 toast restores the same note. The second must not run, and nothing but the first's
// own end may reopen the note.
describe("v0_36 a held note can't be restored twice (fix round 16)", () => {
  test("v0_36 a second restore of a note a timed-out restore still holds is refused", async () => {
    const id = "n-twice";
    let finish: () => void = () => {};
    restoreImpl = (opId) =>
      runOp(
        opId,
        () =>
          new Promise<{ object: TesseractObject; replacedVersionId: string | null }>((r) => {
            finish = () => r({ object: { ...row("OLD"), id }, replacedVersionId: null });
          }),
      ).then(() => never());
    const log = host();
    const first = await restoreNoteVersionAnywhere(new QueryClient(), id, "v1", T).catch((e: unknown) => e);
    expect(first).toBeInstanceOf(RestoreStillRunning);
    expect(isNoteHeld(id)).toBe(true);
    const second = await restoreNoteVersionAnywhere(new QueryClient(), id, "v2", T).catch((e: unknown) => e);
    expect(second).toBeInstanceOf(RestoreNoteHeld);
    expect(String(second)).toContain("a restore of this note is still running");
    expect(calls.restore).toBe(1); // the second was never issued
    expect(isNoteHeld(id)).toBe(true);
    finish();
    await (first as InstanceType<typeof RestoreStillRunning>).late;
    await tick(10);
    expect(isNoteHeld(id)).toBe(false);
    expect(log).toEqual([`unmount ${id}`, `remount ${id}`]);
  });

  test("v0_36 holds are counted: one release can't free another's hold", () => {
    holdNote("n-count");
    holdNote("n-count");
    releaseHeldNote("n-count");
    expect(isNoteHeld("n-count")).toBe(true);
    releaseHeldNote("n-count");
    expect(isNoteHeld("n-count")).toBe(false);
    releaseHeldNote("n-count"); // an extra release does nothing
    expect(isNoteHeld("n-count")).toBe(false);
  });
});
