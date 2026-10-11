import { describe, expect, test } from "bun:test";
import {
  fmtSeconds,
  timingsCancelledMessage,
  timingsFinishedMessage,
  timingsLabel,
  timingsPercent,
  timingsPreviewLine,
} from "./memoTimingsRun";

describe("memo timings run", () => {
  test("v0_31_31 the dialog says how many memos, how much audio and about how long", () => {
    expect(timingsPreviewLine({ memos: 12, audioSeconds: 2460, estimatedSeconds: 270 })).toBe(
      "12 memos · 41 min of audio · about 5 min",
    );
    expect(timingsPreviewLine({ memos: 1, audioSeconds: 8, estimatedSeconds: 3 })).toBe(
      "1 memo · 1 min of audio · under a minute",
    );
    expect(timingsPreviewLine({ memos: 0, audioSeconds: 0, estimatedSeconds: 0 })).toMatch(/has them/);
    expect(fmtSeconds(3 * 3600 + 25 * 60)).toBe("about 3 h 25 min");
  });

  test("v0_31_31 the bar counts timed, skipped and failed as finished", () => {
    const p = { total: 10, timed: 3, skipped: 1, failed: 0 };
    expect(timingsPercent(p)).toBe(40);
    expect(timingsLabel(p)).toBe("Finding timings · 40%");
    expect(timingsPercent({ total: 0, timed: 0, skipped: 0, failed: 0 })).toBe(0);
  });

  test("v0_31_31 the end says what was skipped and what failed", () => {
    expect(timingsFinishedMessage({ timed: 5, skipped: 0, failed: 0 })).toBe("Timings found for 5 memos.");
    expect(timingsFinishedMessage({ timed: 1, skipped: 2, failed: 1 })).toBe(
      "Timings found for 1 memo. 2 memos left without: the words didn't match closely enough. 1 failed; Insights → Background work has the reason.",
    );
    expect(timingsCancelledMessage({ timed: 2, removed: 7 })).toBe("Stopped. 2 memos got timings; 7 not reached.");
  });
});
