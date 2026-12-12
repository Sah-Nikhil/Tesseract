import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { registerCloseFlush } from "./closeFlush";
import { DrawingSaver, drawingCloseFlusher } from "./drawingSave";
import { forgetNoteWritesForTests, trackNoteWrite } from "./noteWrites";
import { answerQuit, quitState, quitWithSaves, type QuitChoice, type QuitDeps } from "./quitFlow";
import { clipboardClaim, failedRescues, forgetHeldForTests, heldCount, holdUnsaved, rescueText, writeRescue } from "./unsaved";

const cleanups: (() => void)[] = [];
beforeEach(() => {
  forgetNoteWritesForTests(); // another file's never-settling writes
  forgetHeldForTests();
});
afterEach(() => {
  for (const c of cleanups.splice(0)) c();
});
const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms));
/** The question last answered: `pick` waits for a new one. */
let answered: unknown = null;
/** Wait for the prompt (a new one, with its buttons on), then pick. */
async function pick(choice: QuitChoice) {
  const ready = () => {
    const s = quitState();
    return s !== answered && s.phase === "asking" && !s.busy;
  };
  for (let i = 0; i < 400 && !ready(); i++) await tick(5);
  expect(ready()).toBe(true);
  answered = quitState();
  answerQuit(choice);
}
/** Wait for a new question and return it, unanswered. */
async function asked() {
  for (let i = 0; i < 400; i++) {
    const s = quitState();
    if (s !== answered && s.phase === "asking") return s;
    await tick(5);
  }
  throw new Error("never asked");
}
function deps(over: Partial<QuitDeps> = {}) {
  const log: string[] = [];
  const d: QuitDeps = {
    finish: () => (log.push("finish"), Promise.resolve(true)),
    cancel: () => (log.push("cancel"), Promise.resolve()),
    copy: (text: string) => (log.push(`copy:${text}`), Promise.resolve()),
    waitMs: 80,
    ...over,
  };
  return { log, deps: d };
}
const rescue = (noteId: string, title: string | null, text: string) => ({ noteId, title, text });

describe("v0_36 quitting waits for saves, with a way out (fix round 11, review r10 P2-1)", () => {
  test("v0_36 a slow save that lands quits once it has, without asking", async () => {
    let done: () => void = () => {};
    cleanups.push(registerCloseFlush(() => new Promise<void>((r) => (done = r))));
    const { log, deps: d } = deps({ waitMs: 1000 });
    const quitting = quitWithSaves("quit", d);
    await tick(50);
    expect(quitState().phase).toBe("saving");
    expect(log).toEqual([]);
    done();
    expect(await quitting).toBe("quit");
    expect(log).toEqual(["finish"]);
    expect(quitState().phase).toBe("idle");
  });

  test("v0_36 a failing save asks; Try again saves and quits", async () => {
    let fail = true;
    cleanups.push(registerCloseFlush(() => (fail ? Promise.reject(new Error("disk full")) : Promise.resolve())));
    const { log, deps: d } = deps();
    const quitting = quitWithSaves("close", d);
    await pick("retry");
    await tick(30); // asked again (still failing); then the disk recovers
    fail = false;
    await pick("retry");
    expect(await quitting).toBe("quit");
    expect(log).toEqual(["finish"]);
  });

  test("v0_36 Copy text and quit copies first; a failed copy keeps the question up and quits nothing", async () => {
    let locked = false;
    cleanups.push(
      registerCloseFlush(() => Promise.reject(new Error("disk full")), {
        lock: () => (locked = true),
        unlock: () => (locked = false),
        unsavedText: () => rescue("n1", "Groceries", "MY TYPING"),
      }),
    );
    let copyWorks = false;
    const { log, deps: d } = deps({
      copy: (text) => (copyWorks ? (log.push(`copy:${text}`), Promise.resolve()) : Promise.reject(new Error("clipboard busy"))),
    });
    const quitting = quitWithSaves("quit", d);
    await pick("copy");
    await tick(20);
    const s = quitState();
    expect(s.phase === "asking" && s.copyError).toContain("clipboard busy");
    expect(log).toEqual([]); // nothing quit
    expect(locked).toBe(true);
    copyWorks = true;
    await pick("copy");
    expect(await quitting).toBe("quit");
    expect(log).toEqual(["copy:=== Groceries ===\n\nMY TYPING", "finish"]);
  });

  test("v0_36 Don't quit drops the close and gives the editors back", async () => {
    let locked = false;
    cleanups.push(
      registerCloseFlush(() => new Promise(() => {}), { lock: () => (locked = true), unlock: () => (locked = false) }),
    );
    const { log, deps: d } = deps();
    const quitting = quitWithSaves("quit", d); // a save that never finishes → asks after waitMs
    await pick("stay");
    expect(await quitting).toBe("stayed");
    expect(log).toEqual(["cancel"]);
    expect(locked).toBe(false);
  });

  test("v0_36 a quit also waits for writes no open editor owns (a left note's save or its draft)", async () => {
    let land: () => void = () => {};
    void trackNoteWrite("left-note", new Promise<void>((r) => (land = r)));
    const { log, deps: d } = deps({ waitMs: 1000 });
    const quitting = quitWithSaves("quit", d);
    await tick(50);
    expect(log).toEqual([]);
    land();
    expect(await quitting).toBe("quit");
    expect(log).toEqual(["finish"]);
  });

  // Review r11 (P2-1): a card's save still running when the quit asks — its text is held.
  test("v0_36 Copy text and quit copies a save still in flight", async () => {
    const h = holdUnsaved("card", "CARD IN FLIGHT", "Field notes");
    cleanups.push(() => h.done());
    const { log, deps: d } = deps({ waitMs: 60 });
    const quitting = quitWithSaves("quit", d);
    await pick("copy");
    expect(await quitting).toBe("quit");
    expect(log).toEqual(["copy:=== Field notes ===\n\nCARD IN FLIGHT", "finish"]);
  });

  // Review r11 (P2-2): a left note whose save and draft failed keeps the app open; Try again
  // re-attempts History.
  test("v0_36 a text nothing could keep stops the quit; Try again re-attempts it", async () => {
    const h = holdUnsaved("left", "LEFT NOTE");
    let draftWorks = false;
    h.fail("disk full", () => Promise.resolve(draftWorks));
    const { log, deps: d } = deps();
    const quitting = quitWithSaves("quit", d);
    await pick("retry"); // still failing
    await tick(30);
    const s1 = quitState();
    expect(s1.phase === "asking" && s1.reason).toContain("disk full");
    expect(log).toEqual([]);
    draftWorks = true;
    await pick("retry");
    expect(await quitting).toBe("quit");
    expect(log).toEqual(["finish"]);
    expect(heldCount()).toBe(0);
  });
});

describe("v0_36 one quit at a time, rescues in one copy (fix round 13, review r12)", () => {
  // The user's decision of 2026-11-22: nothing joins a running quit. Rust queues the second
  // close and `App.tsx` handles them one after another; a second call here is a bug.
  test("v0_36 a second quit while one runs is refused, and the first still has its own answer", async () => {
    cleanups.push(registerCloseFlush(() => Promise.reject(new Error("disk full"))));
    const { log, deps: d } = deps();
    const first = quitWithSaves("quit", d);
    const refused = await quitWithSaves("restart", deps().deps).then(
      () => "ran",
      (e: unknown) => String(e),
    );
    expect(refused).toContain("a quit is already running");
    await pick("stay");
    expect(await first).toBe("stayed");
    expect(log).toEqual(["cancel"]);
    // Then a fresh one: its own wait and question.
    const second = deps();
    const next = quitWithSaves("restart", second.deps);
    await pick("copy");
    expect(await next).toBe("quit");
    expect(second.log).toEqual(["finish"]);
  });

  test("v0_36 a stale finish (Rust no longer has the close) ends the quit and unlocks the editors", async () => {
    let locked = false;
    cleanups.push(registerCloseFlush(() => undefined, { lock: () => (locked = true), unlock: () => (locked = false) }));
    const { log, deps: d } = deps({ finish: () => (log.push("finish"), Promise.resolve(false)) });
    expect(await quitWithSaves("quit", d)).toBe("stale");
    expect(log).toEqual(["finish"]);
    expect(locked).toBe(false);
    expect(quitState().phase).toBe("idle");
  });

  test("v0_36 a finish that fails cancels the close and stays", async () => {
    let locked = false;
    cleanups.push(registerCloseFlush(() => undefined, { lock: () => (locked = true), unlock: () => (locked = false) }));
    const { log, deps: d } = deps({ finish: () => (log.push("finish"), Promise.reject(new Error("install failed"))) });
    expect(await quitWithSaves("restart", d)).toBe("stayed");
    expect(log).toEqual(["finish", "cancel"]);
    expect(locked).toBe(false);
  });

  // Review r12 (P2-5): Try again while a History retry is slow. The question comes back after the
  // same bounded wait ("taking longer"), and both other buttons work before the retry answers.
  for (const then of ["stay", "copy"] as const) {
    test(`v0_36 Try again with a slow retry comes back to the question, and ${then === "stay" ? "Don't quit" : "Copy text and quit"} works`, async () => {
      const h = holdUnsaved("left", "SLOW RETRY", "Left note");
      let retries = 0;
      h.fail("disk full", () => (retries++, new Promise<boolean>(() => {}))); // never answers
      const { log, deps: d } = deps();
      const quitting = quitWithSaves("quit", d);
      await pick("retry");
      await tick(1);
      expect(quitState().phase).toBe("saving");
      await pick(then); // back within the wait, buttons on
      const outcome = await quitting;
      expect(retries).toBe(1);
      if (then === "stay") {
        expect(outcome).toBe("stayed");
        expect(log).toEqual(["cancel"]);
      } else {
        expect(outcome).toBe("quit");
        expect(log).toEqual(["copy:=== Left note ===\n\nSLOW RETRY", "finish"]);
      }
    });
  }

  test("v0_36 a retry still running counts as taking longer, and isn't started twice", async () => {
    const h = holdUnsaved("left", "T");
    let retries = 0;
    h.fail("disk full", () => (retries++, new Promise<boolean>(() => {})));
    const { deps: d } = deps();
    const quitting = quitWithSaves("quit", d);
    await pick("retry");
    await pick("retry");
    const s = await asked();
    expect(s.reason).toContain("taking longer");
    expect(retries).toBe(1);
    await pick("stay");
    await quitting;
  });

  // Review r12 (P2-4): every text that needs rescuing goes to the clipboard in one write, each
  // under its note's name — editors' unsaved text, saves in flight, failed rescues.
  test("v0_36 Copy text and quit writes every rescued text once, labelled per note", async () => {
    cleanups.push(
      registerCloseFlush(() => Promise.reject(new Error("disk full")), {
        lock: () => {},
        unlock: () => {},
        unsavedText: () => rescue("open", "Open note", "OPEN TYPING"),
      }),
    );
    holdUnsaved("a", "FIRST LOST", "First").fail("disk full", () => Promise.resolve(false));
    holdUnsaved("b", "SECOND LOST", "Second").fail("disk full", () => Promise.resolve(false));
    holdUnsaved("c", "IN FLIGHT", null);
    const copies: string[] = [];
    const { log, deps: d } = deps({ copy: (t) => (copies.push(t), Promise.resolve()) });
    const quitting = quitWithSaves("close", d);
    await pick("copy");
    expect(await quitting).toBe("quit");
    expect(copies).toHaveLength(1);
    expect(copies[0]).toBe(
      [
        "Unsaved text from 4 notes (Tesseract)",
        "=== Open note ===\n\nOPEN TYPING",
        "=== First ===\n\nFIRST LOST",
        "=== Second ===\n\nSECOND LOST",
        "=== New note ===\n\nIN FLIGHT",
      ].join("\n\n"),
    );
    expect(log).toEqual(["finish"]);
  });

  test("v0_36 the buttons are off while Copy text and quit's clipboard write runs", async () => {
    cleanups.push(registerCloseFlush(() => Promise.reject(new Error("disk full")), { lock: () => {}, unlock: () => {}, unsavedText: () => rescue("n", "N", "X") }));
    let release: () => void = () => {};
    const { log, deps: d } = deps({ copy: () => new Promise<void>((r) => (release = r)) });
    const quitting = quitWithSaves("quit", d);
    await pick("copy");
    await tick(10); // the copy has its turn (fix round 14: writes queue behind each other)
    const s = quitState();
    expect(s.phase === "asking" && s.busy).toBe(true);
    answerQuit("stay"); // ignored while busy
    release();
    expect(await quitting).toBe("quit");
    expect(log).toEqual(["finish"]);
  });
});

describe("v0_36 rescued texts (fix round 13, review r12 P2-3 / P2-4)", () => {
  test("v0_36 a clipboard rescue holds every failed text, not only the newest", () => {
    holdUnsaved("a", "ONE", "First").fail("disk full", () => Promise.resolve(false));
    holdUnsaved("x", "STILL SAVING", "Other"); // in flight: not a clipboard rescue
    const second = holdUnsaved("b", "TWO", "Second");
    second.fail("disk full", () => Promise.resolve(false));
    expect(rescueText(failedRescues())).toBe(
      ["Unsaved text from 2 notes (Tesseract)", "=== First ===\n\nONE", "=== Second ===\n\nTWO"].join("\n\n"),
    );
    expect(heldCount()).toBe(3); // the clipboard isn't safe: both stay held
  });

  test("v0_36 a hold replaced with newer text rescues the newer text", () => {
    const h = holdUnsaved("card", "OLDER QUEUED", "Card");
    h.replace("NEWER TYPED");
    h.fail("disk full", () => Promise.resolve(false));
    expect(rescueText(failedRescues())).toBe("=== Card ===\n\nNEWER TYPED");
  });

  test("v0_36 one text is labelled but not headed; blanks and exact repeats are dropped", () => {
    expect(rescueText([rescue("a", "A", "x"), rescue("a", "A", "x"), rescue("b", "B", "  ")])).toBe("=== A ===\n\nx");
    expect(rescueText([])).toBe("");
  });
});

// Fix round 14 (review r13, P2-1): clipboard commands can finish in any order. A fake clipboard
// whose writes land when released; `settleAdversely` releases the newest pending write first.
function slowClipboard() {
  let clip = "";
  const pending: { text: string; land: () => void }[] = [];
  const calls: string[] = [];
  const write = (text: string) =>
    new Promise<void>((resolve) => {
      calls.push(text);
      pending.push({ text, land: () => ((clip = text), resolve()) });
    });
  const settleAdversely = async () => {
    for (let i = 0; i < 50; i++) {
      await tick(5);
      const last = pending.pop();
      if (!last) {
        await tick(5);
        if (pending.length === 0) return;
        continue;
      }
      last.land();
    }
  };
  return { write, calls, pending, settleAdversely, clip: () => clip };
}

describe("v0_36 one clipboard-rescue coordinator (fix round 14, review r13 P2-1)", () => {
  test("v0_36 a deferred rescue, a second failure and Copy text and quit leave every text on the clipboard", async () => {
    const cb = slowClipboard();
    cleanups.push(
      registerCloseFlush(() => Promise.reject(new Error("disk full")), {
        lock: () => {},
        unlock: () => {},
        unsavedText: () => rescue("open", "Open note", "OPEN TYPING"),
      }),
    );
    holdUnsaved("a", "FIRST LOST", "First").fail("disk full", () => Promise.resolve(false));
    const first = writeRescue("detached", cb.write); // its clipboard command is slow
    await tick(5);
    holdUnsaved("b", "SECOND LOST", "Second").fail("disk full", () => Promise.resolve(false));
    const second = writeRescue("detached", cb.write);
    const { log, deps: d } = deps({ copy: cb.write });
    const quitting = quitWithSaves("quit", d);
    await pick("copy");
    await tick(10);
    expect(cb.pending).toHaveLength(1); // one clipboard write at a time
    await cb.settleAdversely();
    expect(await quitting).toBe("quit");
    expect(log).toEqual(["finish"]);
    for (const t of ["FIRST LOST", "SECOND LOST", "OPEN TYPING"]) expect(cb.clip()).toContain(t);
    // Each write's text was computed when it ran: the second already carried the second text.
    const a = await first;
    const b = await second;
    expect(a.ok && a.items.map((r) => r.text)).toEqual(["FIRST LOST"]);
    expect(b.ok && b.items.map((r) => r.text)).toEqual(["FIRST LOST", "SECOND LOST"]);
    expect(cb.calls.at(-1)).toContain("OPEN TYPING");
  });

  test("v0_36 a rescue written after the quit's copy keeps that copy's texts", async () => {
    const cb = slowClipboard();
    cleanups.push(
      registerCloseFlush(() => Promise.reject(new Error("disk full")), {
        lock: () => {},
        unlock: () => {},
        unsavedText: () => rescue("open", "Open note", "OPEN TYPING"),
      }),
    );
    let finishNow: (v: boolean) => void = () => {};
    const { deps: d } = deps({ copy: cb.write, finish: () => new Promise<boolean>((r) => (finishNow = r)) });
    const quitting = quitWithSaves("quit", d);
    await pick("copy");
    await cb.settleAdversely();
    expect(cb.clip()).toContain("OPEN TYPING");
    // A left note's save fails while the app is exiting: its rescue mustn't shrink the clipboard.
    holdUnsaved("late", "LATE LOST", "Late").fail("disk full", () => Promise.resolve(false));
    const late = writeRescue("detached", cb.write);
    await cb.settleAdversely();
    const res = await late;
    expect(res.ok).toBe(true);
    expect(cb.clip()).toContain("OPEN TYPING");
    expect(cb.clip()).toContain("LATE LOST");
    finishNow(true);
    expect(await quitting).toBe("quit");
  });

  test("v0_36 after Don't quit, a rescue no longer carries the abandoned quit's copy", async () => {
    const cb = slowClipboard();
    cleanups.push(registerCloseFlush(() => Promise.reject(new Error("disk full")), { lock: () => {}, unlock: () => {}, unsavedText: () => rescue("open", "Open", "OPEN") }));
    const { deps: d } = deps({ copy: cb.write, finish: () => Promise.resolve(false) }); // stale
    const quitting = quitWithSaves("quit", d);
    await pick("copy");
    await cb.settleAdversely();
    expect(await quitting).toBe("stale");
    holdUnsaved("x", "LOST", "X").fail("disk full", () => Promise.resolve(false));
    const res = await Promise.all([writeRescue("detached", cb.write), cb.settleAdversely()]).then(([r]) => r);
    expect(res.ok && res.items.map((r) => r.text)).toEqual(["LOST"]);
  });

  test("v0_36 a rescue toast claims only what its write contained", () => {
    expect(clipboardClaim([rescue("a", "A", "x")])).toBe("It's on the clipboard.");
    expect(clipboardClaim([rescue("a", "A", "x"), rescue("a", "A", "y")])).toBe("It's on the clipboard.");
    expect(clipboardClaim([rescue("a", "A", "x"), rescue("b", "B", "y")])).toBe("It's on the clipboard, with the text of 1 other note.");
    expect(clipboardClaim([rescue("a", "A", "x"), rescue("b", "B", "y"), rescue("c", "C", "z")])).toBe(
      "It's on the clipboard, with the text of 2 other notes.",
    );
  });
});

// Fix round 16 (full pass C, P2-1): a quit whose window may be hidden shows it for a slow wait
// or the question, never for a quick quit.
describe("v0_36 a quit that needs the user shows the window (fix round 16)", () => {
  test("v0_36 the question reveals; a quick quit doesn't", async () => {
    const reveals: string[] = [];
    const quick = deps({ reveal: () => (reveals.push("quick"), Promise.resolve()) });
    expect(await quitWithSaves("quit", quick.deps)).toBe("quit");
    cleanups.push(registerCloseFlush(() => Promise.reject(new Error("disk full"))));
    const asks = deps({ waitMs: 5000, reveal: () => (reveals.push("asks"), Promise.resolve()) });
    const quitting = quitWithSaves("quit", asks.deps);
    await pick("stay");
    expect(await quitting).toBe("stayed");
    expect(reveals).toEqual(["asks"]);
  });

  test("v0_36 a slow wait reveals after about a second, before it asks", async () => {
    let land: () => void = () => {};
    cleanups.push(registerCloseFlush(() => new Promise<void>((r) => (land = r))));
    const reveals: number[] = [];
    const started = Date.now();
    const { deps: d } = deps({ waitMs: 5000, reveal: () => (reveals.push(Date.now() - started), Promise.resolve()) });
    const quitting = quitWithSaves("close", d);
    await tick(600);
    expect(reveals).toEqual([]);
    await tick(600);
    expect(reveals).toHaveLength(1);
    land();
    expect(await quitting).toBe("quit");
    expect(reveals).toHaveLength(1);
  });
});

// v0.39 Part 4: the Drawing editor joins the close flush. A drawing has no text to copy, so the
// question says which drawing wasn't saved and still offers Try again and Don't quit; its third
// button is "Quit without saving" (`canCopy` false), the same choice as "Copy text and quit".
describe("v0_39 a drawing that didn't save stops the quit", () => {
  test("v0_39 the question names the drawing, has nothing to copy, and Try again then saves", async () => {
    let fail = true;
    const saver = new DrawingSaver({
      saveContent: () => (fail ? Promise.reject(new Error("disk full")) : Promise.resolve()),
      saveFile: () => Promise.resolve(),
    });
    cleanups.push(registerCloseFlush(drawingCloseFlusher(() => saver, () => "Cell")));
    cleanups.push(() => saver.dispose());
    saver.change([{ id: "s", type: "freedraw" }], {});
    const { log, deps: d } = deps({ waitMs: 2000 });
    const quitting = quitWithSaves("quit", d);
    const s = await asked();
    expect(s.phase === "asking" && s.reason).toContain('the drawing "Cell" wasn\'t saved (disk full)');
    expect(s.phase === "asking" && s.canCopy).toBe(false);
    fail = false;
    await pick("retry");
    expect(await quitting).toBe("quit");
    expect(log).toEqual(["finish"]);
  });

  test("v0_39 Don't quit keeps the app open with the drawing unsaved", async () => {
    const saver = new DrawingSaver({
      saveContent: () => Promise.reject(new Error("disk full")),
      saveFile: () => Promise.resolve(),
    });
    cleanups.push(registerCloseFlush(drawingCloseFlusher(() => saver, () => "Cell")));
    cleanups.push(() => saver.dispose());
    saver.change([{ id: "s", type: "freedraw" }], {});
    const { log, deps: d } = deps({ waitMs: 2000 });
    const quitting = quitWithSaves("quit", d);
    await pick("stay");
    expect(await quitting).toBe("stayed");
    expect(log).toEqual(["cancel"]);
    expect(saver.hasUnsaved()).toBe(true);
  });
});
