import { describe, expect, test } from "bun:test";

import { forgetNoteWritesForTests, noteWritesInFlight, settleNoteWritesFully, trackNoteWrite } from "./noteWrites";
import { holdNoteWhile, isNoteHeld, isNoteHeldByRestore } from "./restoreBusy";

// v0.36 fix round 21 (review r20, P3-2): a left editor's write hold must not release while a
// tracked write of the note is still running, however many waves of new writes keep arriving
// (the bounded `settleNoteWrites` gave up after 50 waves and the hold released early).
describe("v0_36 write holds (fix round 21)", () => {
  test("v0_36 a write hold outlasts more than 50 waves of writes", async () => {
    forgetNoteWritesForTests();
    const id = "wave-note";
    let waves = 0;
    let lastDone = false;
    const spawn = (k: number): void => {
      void trackNoteWrite(
        id,
        new Promise<void>((r) => setTimeout(r, 1)).then(() => {
          waves = k;
          if (k < 60) spawn(k + 1); // the next write is tracked before this one settles
          else lastDone = true;
        }),
      );
    };
    spawn(1);
    holdNoteWhile(id, settleNoteWritesFully(id));
    expect(isNoteHeld(id)).toBe(true);
    expect(isNoteHeldByRestore(id)).toBe(false); // a write hold, not a restore's
    for (let i = 0; i < 400 && !lastDone; i++) {
      await new Promise((r) => setTimeout(r, 2));
      if (!lastDone) expect(isNoteHeld(id)).toBe(true); // never released with a write in flight
    }
    expect(waves).toBe(60);
    for (let i = 0; i < 50 && isNoteHeld(id); i++) await new Promise((r) => setTimeout(r, 2));
    expect(noteWritesInFlight(id)).toBe(0);
    expect(isNoteHeld(id)).toBe(false);
  });
});
