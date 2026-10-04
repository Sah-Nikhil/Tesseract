import { describe, expect, test } from "bun:test";

import {
  cancelledMessage,
  finishedMessage,
  markCancelled,
  previewLine,
  retagLabel,
  retagPercent,
  runEnded,
  startFailedMessage,
  startedMessage,
} from "./retagRun";

const run = (over: Partial<{ startedAt: number; total: number; done: number; failed: number; active: boolean }>) => ({
  startedAt: 1,
  total: 212,
  done: 0,
  failed: 0,
  active: true,
  ...over,
});

describe("retagRun", () => {
  test("v0_31_23 the bar fills by finished jobs, failed ones included", () => {
    expect(retagPercent(run({ done: 85 }))).toBe(40);
    expect(retagLabel(run({ done: 80, failed: 5 }))).toBe("Re-tagging · 40%");
    expect(retagPercent(run({ done: 212 }))).toBe(100);
    expect(retagPercent(run({ total: 0 }))).toBe(0);
    expect(retagPercent(run({ done: 211 }))).toBe(99); // never 100% while one is left
  });

  test("v0_31_23 the estimate before you start", () => {
    expect(previewLine(212, 3.6)).toBe("212 Objects · about 13 min"); // the plan's example
    expect(previewLine(1, 3.6)).toBe("1 Object · under a minute");
    expect(previewLine(1000, 3.6)).toBe("1000 Objects · about 1 h");
    expect(previewLine(1100, 3.6)).toBe("1100 Objects · about 1 h 6 min");
    expect(previewLine(0, 3.6)).toBe("Nothing to re-tag");
  });

  test("v0_31_23 the toasts say how many", () => {
    expect(finishedMessage({ done: 212, failed: 0 })).toBe("Re-tagged 212 Objects.");
    expect(finishedMessage({ done: 1, failed: 2 })).toBe(
      "Re-tagged 1 Object. 2 failed; Insights → Background work has the reason.",
    );
    expect(startedMessage({ objects: 10, skipped: 2 })).toMatch(/^Re-tagging 10 Objects in the background\. 2 Objects left alone/);
    expect(startedMessage({ objects: 0, skipped: 1 })).toMatch(/^Nothing to re-tag: pinned/);
    expect(cancelledMessage({ done: 40, removed: 172 })).toBe(
      "Stopped. 40 Objects re-tagged; the other 172 keep their tags.",
    );
    expect(startFailedMessage("generative model not installed")).toMatch(/Titles & tags model/);
  });

  test("v0_31_23 a run ends once, on its own, and never after Cancel", () => {
    const going = run({ startedAt: 7, done: 211 });
    const ended = run({ startedAt: 7, done: 212, active: false });
    expect(runEnded(going, ended)).toEqual(ended);
    expect(runEnded(ended, ended)).toBeNull(); // the next poll doesn't toast again
    expect(runEnded(undefined, ended)).toBeNull(); // opening the app after a run
    expect(runEnded(going, run({ startedAt: 8 }))).toBeNull(); // a new run, not an end
    expect(runEnded(going, going)).toBeNull();
    markCancelled(7);
    expect(runEnded(going, ended)).toBeNull();
  });
});
