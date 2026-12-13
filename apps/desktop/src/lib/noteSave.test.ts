import { describe, expect, test } from "bun:test";

import { SaveTracker } from "./noteSave";

const ok = () => Promise.resolve();
const fail = () => Promise.reject(new Error("refused"));
/** A save starts a few microtasks after `run` (it queues behind any save in flight). */
const tick = () => new Promise((r) => setTimeout(r, 0));

describe("SaveTracker", () => {
  test("v0_35 only a successful save clears the unsaved mark", async () => {
    const t = new SaveTracker();
    expect(t.dirty).toBe(false);
    t.edited();
    expect(t.dirty).toBe(true);
    await t.run(fail).catch(() => undefined);
    expect(t.dirty).toBe(true);
    await t.run(ok);
    expect(t.dirty).toBe(false);
  });

  test("v0_35 an edit made during a save stays unsaved after it", async () => {
    const t = new SaveTracker();
    t.edited();
    let finish: () => void = () => {};
    const p = t.run(() => new Promise<void>((r) => (finish = r)));
    await tick();
    t.edited();
    finish();
    await p;
    expect(t.dirty).toBe(true);
  });

  test("v0_35 confirm re-saves after a failed autosave and rejects if that fails too", async () => {
    const t = new SaveTracker();
    t.edited();
    await t.run(fail).catch(() => undefined);
    let calls = 0;
    const failed = await t
      .confirm(() => {
        calls += 1;
        return t.run(fail);
      })
      .then(
        () => null,
        (e: unknown) => e,
      );
    expect(String(failed)).toContain("refused");
    expect(calls).toBe(1);
    await t.confirm(() => t.run(ok));
    expect(t.dirty).toBe(false);
  });

  test("v0_35 confirm waits for the save in flight and saves nothing more when it covered everything", async () => {
    const t = new SaveTracker();
    t.edited();
    let finish: () => void = () => {};
    void t.run(() => new Promise<void>((r) => (finish = r)));
    let extra = 0;
    const confirmed = t.confirm(() => {
      extra += 1;
      return t.run(ok);
    });
    await tick();
    finish();
    await confirmed;
    expect(extra).toBe(0);
  });

  test("v0_35 saves run one after another", async () => {
    const t = new SaveTracker();
    const order: string[] = [];
    let finishFirst: () => void = () => {};
    const first = t.run(
      () =>
        new Promise<void>((r) => {
          order.push("first start");
          finishFirst = () => {
            order.push("first end");
            r();
          };
        }),
    );
    const second = t.run(() => {
      order.push("second start");
      return Promise.resolve();
    });
    await tick();
    expect(order).toEqual(["first start"]);
    finishFirst();
    await Promise.all([first, second]);
    expect(order).toEqual(["first start", "first end", "second start"]);
  });
});

describe("SaveTracker (v0.36)", () => {
  test("v0_36 loading the stored text over unsaved typing leaves nothing unsaved", () => {
    const t = new SaveTracker();
    t.edited();
    expect(t.dirty).toBe(true);
    t.markClean();
    expect(t.dirty).toBe(false);
    t.edited();
    expect(t.dirty).toBe(true);
  });

  test("v0_36 settle waits for the save in flight, a failed one included", async () => {
    const t = new SaveTracker();
    let release!: () => void;
    t.edited();
    void t.run(() => new Promise<void>((_, reject) => (release = () => reject(new Error("refused"))))).catch(() => {});
    let settled = false;
    const s = t.settle().then(() => (settled = true));
    await tick();
    expect(settled).toBe(false);
    release();
    await s;
    expect(settled).toBe(true);
  });
});

describe("SaveTracker (v0.36 fix round 5)", () => {
  test("v0_36 a keep marks only the snapshot it saved; typing after it stays unsaved", () => {
    const t = new SaveTracker();
    t.edited();
    t.edited();
    const snapshot = t.revision;
    t.edited(); // typed while the keep was on its way
    t.markSavedThrough(snapshot);
    expect(t.dirty).toBe(true);
    t.markSavedThrough(t.revision);
    expect(t.dirty).toBe(false);
  });

  test("v0_36 invalidating bumps the generation a queued save compares against", () => {
    const t = new SaveTracker();
    const before = t.currentGeneration;
    t.invalidateQueued();
    expect(t.currentGeneration).not.toBe(before);
  });
});
