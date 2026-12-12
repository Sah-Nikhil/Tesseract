import { describe, expect, test } from "bun:test";

import { tidyReading, watchReading, type ReadingState } from "./drawingReading";

describe("v0_39 a drawing's reading, tidied for display", () => {
  test("v0_39 the labelled reply becomes its words and its description, without the labels", () => {
    expect(tidyReading("Words:\ncell\nnucleus membrane\nShows: A labelled diagram of a cell.")).toEqual({
      kind: "parts",
      words: ["cell", "nucleus membrane"],
      shows: "A labelled diagram of a cell.",
    });
  });

  test("v0_39 bullets, bold labels, blank lines and a wrapped description are tidied", () => {
    const raw = "**Words:**\n- house\n* front door\n1. garden\n\n**Shows:**\nA house with a garden\nand a path.\n";
    expect(tidyReading(raw)).toEqual({
      kind: "parts",
      words: ["house", "front door", "garden"],
      shows: "A house with a garden and a path.",
    });
  });

  test("v0_39 words on the label's own line are split on commas", () => {
    expect(tidyReading("Words: sync, version counter\nShows: Two boxes.")).toEqual({
      kind: "parts",
      words: ["sync", "version counter"],
      shows: "Two boxes.",
    });
  });

  test("v0_39 'none' words are left out; the description stays", () => {
    for (const none of ["none", "None.", "(none)", "\"none\"", "N/A"]) {
      expect(tidyReading(`Words: ${none}\nShows: A sketch of a mountain.`)).toEqual({
        kind: "parts",
        words: [],
        shows: "A sketch of a mountain.",
      });
      expect(tidyReading(`Words:\n${none}\nShows: A sketch of a mountain.`)).toEqual({
        kind: "parts",
        words: [],
        shows: "A sketch of a mountain.",
      });
    }
  });

  test("v0_39 labels in any case, and a reply with only one part", () => {
    expect(tidyReading("WORDS:\nhello")).toEqual({ kind: "parts", words: ["hello"], shows: null });
    expect(tidyReading("shows: A circle.")).toEqual({ kind: "parts", words: [], shows: "A circle." });
  });

  test("v0_39 a reply without the labels is shown as it came", () => {
    expect(tidyReading("  A drawing of a cat.\nIt has whiskers.  ")).toEqual({
      kind: "raw",
      text: "A drawing of a cat.\nIt has whiskers.",
    });
  });

  test("v0_39 nothing to show: null, empty, or only 'none' words and no description", () => {
    expect(tidyReading(null)).toBeNull();
    expect(tidyReading(undefined)).toBeNull();
    expect(tidyReading("   \n ")).toBeNull();
    expect(tidyReading("Words: none\nShows:")).toBeNull();
  });

  test("v0_39 Windows line endings read the same", () => {
    expect(tidyReading("Words:\r\ncell\r\nShows: A cell.\r\n")).toEqual({ kind: "parts", words: ["cell"], shows: "A cell." });
  });
});

// Fix round 1 (review P3-1): an open drawing's reading arrives without reopening it.
describe("v0_39 an open drawing's reading is asked for until it arrives", () => {
  const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const READ = "Words: cell\nShows: A cell.";

  test("v0_39 polls while pending, reports the reading, then stops", async () => {
    const answers: ReadingState[] = [
      { reading: null, pending: true },
      { reading: READ, pending: false },
    ];
    let asked = 0;
    const seen: ReadingState[] = [];
    const stop = watchReading(
      () => Promise.resolve(answers[Math.min(asked++, answers.length - 1)]),
      { reading: null, pending: true },
      (r) => seen.push(r),
      10,
    );
    await tick(80);
    stop();
    expect(seen).toEqual([{ reading: READ, pending: false }]);
    expect(asked).toBe(2); // stopped asking once it arrived
  });

  test("v0_39 a failed ask waits for the next; nothing is asked when not pending; stop stops", async () => {
    let asked = 0;
    const stopIdle = watchReading(() => (asked++, Promise.resolve({ reading: null, pending: false })), { reading: "x", pending: false }, () => undefined, 5);
    await tick(30);
    stopIdle();
    expect(asked).toBe(0);
    let calls = 0;
    const seen: ReadingState[] = [];
    const stop = watchReading(
      () => (++calls === 1 ? Promise.reject(new Error("busy")) : Promise.resolve({ reading: "Shows: A.", pending: false })),
      { reading: null, pending: true },
      (r) => seen.push(r),
      5,
    );
    await tick(60);
    stop();
    expect(seen).toEqual([{ reading: "Shows: A.", pending: false }]);
  });

  // Fix round 2 (review R15): a reading that failed for good stops the asking — even if an
  // answer also says pending (failed wins).
  test("v0_39 a failed reading stops the polling; a failed one at the start is never polled", async () => {
    let asked = 0;
    const seen: ReadingState[] = [];
    const stop = watchReading(
      () => (asked++, Promise.resolve({ reading: null, pending: true, failed: true })),
      { reading: null, pending: true },
      (r) => seen.push(r),
      5,
    );
    await tick(60);
    stop();
    expect(asked).toBe(1);
    expect(seen).toEqual([{ reading: null, pending: true, failed: true }]);
    let asked2 = 0;
    const stop2 = watchReading(() => (asked2++, Promise.resolve({ reading: null, pending: true })), { reading: null, pending: true, failed: true }, () => undefined, 5);
    await tick(30);
    stop2();
    expect(asked2).toBe(0);
  });

  test("v0_39 an answer that arrives after stop is ignored", async () => {
    let answer: (r: ReadingState) => void = () => {};
    const seen: ReadingState[] = [];
    const stop = watchReading(
      () => new Promise<ReadingState>((r) => (answer = r)),
      { reading: null, pending: true },
      (r) => seen.push(r),
      5,
    );
    await tick(20); // the first ask is out
    stop();
    answer({ reading: "Shows: late.", pending: false });
    await tick(20);
    expect(seen).toEqual([]);
  });

  // Fix round 3 (review r2 F9): right after a new picture (or Rust's signal) the watch asks at
  // once; a failed ask doesn't end it even though the strip last said "read" (not pending).
  test("v0_39 an immediate re-check survives a failed first ask", async () => {
    let calls = 0;
    const seen: ReadingState[] = [];
    const stop = watchReading(
      () => (++calls === 1 ? Promise.reject(new Error("busy")) : Promise.resolve({ reading: "Shows: new.", pending: false })),
      { reading: "Shows: old.", pending: false },
      (r) => seen.push(r),
      5,
      { immediate: true },
    );
    await tick(60);
    stop();
    expect(seen).toEqual([{ reading: "Shows: new.", pending: false }]);
    expect(calls).toBe(2);
  });

  // Fix round 3 (review r2 F16): failed → retried → read, for the same picture. Nothing polls
  // while it has failed; Rust's signal (a re-check) wakes it, and it follows the retry through.
  test("v0_39 failed, then retried, then read: no polling while failed", async () => {
    const answers: ReadingState[] = [
      { reading: null, pending: true }, // queued again
      { reading: null, pending: true },
      { reading: "Shows: A cell.", pending: false },
    ];
    let asked = 0;
    const seen: ReadingState[] = [];
    const failed: ReadingState = { reading: null, pending: false, failed: true };
    const get = () => Promise.resolve(answers[Math.min(asked++, answers.length - 1)]);
    const idle = watchReading(get, failed, (r) => seen.push(r), 5);
    await tick(40);
    expect(asked).toBe(0); // terminal: nobody asks
    idle();
    const woken = watchReading(get, failed, (r) => seen.push(r), 5, { immediate: true }); // the signal
    await tick(80);
    woken();
    expect(seen).toEqual([{ reading: null, pending: true }, { reading: "Shows: A cell.", pending: false }]);
    expect(asked).toBe(3);
  });
});

