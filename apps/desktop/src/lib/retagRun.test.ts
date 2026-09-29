import { describe, expect, test } from "bun:test";

import { isAlreadyRunning, retagRun } from "./retagRun";

describe("retagRun", () => {
  test("v0_31_1 the running flag outlives a subscriber and tells the next one", () => {
    const seen: boolean[] = [];
    const unsubscribe = retagRun.subscribe(() => seen.push(retagRun.get()));
    retagRun.set(true);
    unsubscribe(); // the Settings screen unmounts mid-rebuild
    expect(retagRun.get()).toBe(true); // …and a remount reads it back
    retagRun.set(false);
    expect(seen).toEqual([true]);
    expect(retagRun.get()).toBe(false);
  });

  test("v0_31_1 a refusal because something is already running is recognised", () => {
    expect(isAlreadyRunning("sync already running")).toBe(true);
    expect(isAlreadyRunning(new Error("Sync is already running."))).toBe(true);
    expect(isAlreadyRunning("model not installed")).toBe(false);
  });
});
