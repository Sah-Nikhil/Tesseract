// v0.36 fix round 11 (review r10 P2-1; the user's decision of 2026-11-22, plan § "Decision
// added 2026-11-22": quitting waits for saves, with a way out).
//
// A Close (✕ with close-to-tray off), a tray Quit and the updater's restart don't give up on
// slow or failing saves. `quitWithSaves` locks the editors and waits for every Notes editor and
// Canvas card to save (`runQuitFlushes`), for every tracked write no editor owns, and for every
// text held in `lib/unsaved.ts`, while the window shows "Saving your notes before quitting…"
// (`components/QuitPrompt.tsx`), and finishes as soon as all are safe. If a save fails, or saving
// takes longer than `QUIT_WAIT_MS`, it asks:
// - **Try again** — wait again, the same bounded way (the editors save what they still hold; a
//   failed text tries History again — beside the wait, never blocking the question: fix round
//   13, review r12 P2-5);
// - **Copy text and quit** — every editor's unsaved text and every held text go to the
//   clipboard in ONE write, each under its note's name (fix round 13, review r12 P2-4); if the
//   clipboard refuses, the question stays up with the reason, and nothing quits;
// - **Don't quit** — the close is dropped (Rust's `cancel_close`), the editors are editable
//   again with their text.
// Rust doesn't force the close while this runs (`close_ack`, `close.rs`). Hiding to the tray is
// not this path: the app keeps running, so nothing is lost by it.
//
// Fix round 13 (the user's decision of 2026-11-22, plan § "closes run one at a time"): Rust runs
// one close at a time and `App.tsx` handles them one after another, so there is exactly one
// quit here at a time, with its own wait, question and answer. Nothing joins it (the round-12
// "join" and "strongest finisher" are gone). Rust answers `finish_close` with whether it carried
// the close out; `false` (stale) ends the quit here too, editors unlocked.

import { releaseCloseLocks, runQuitFlushes, unsavedTexts, type CloseMode } from "./closeFlush";
import { settleAllNoteWrites } from "./noteWrites";
import { heldCount, heldFailure, retryHeld, unsealRescues, writeRescue } from "./unsaved";

/** How long a quit waits for saves before it asks. */
export const QUIT_WAIT_MS = 10_000;

export type QuitState =
  | { phase: "idle" }
  | { phase: "saving" }
  /** `busy`: a button's work is running (the clipboard write, the finish); buttons are off.
   *  `canCopy` (v0.39): there is text to copy. A drawing that failed to save has none, so the
   *  prompt offers "Quit without saving" in place of "Copy text and quit" (same choice). */
  | { phase: "asking"; reason: string; copyError: string | null; busy: boolean; canCopy: boolean };
export type QuitChoice = "retry" | "copy" | "stay";
/** `stale`: Rust no longer had this close (nothing happened); the editors are unlocked. */
export type QuitOutcome = "quit" | "stayed" | "stale";

let state: QuitState = { phase: "idle" };
const listeners = new Set<() => void>();
let answer: ((c: QuitChoice) => void) | null = null;
let running = false;

function set(next: QuitState): void {
  state = next;
  for (const l of listeners) l();
}

export function subscribeQuit(l: () => void): () => void {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

export function quitState(): QuitState {
  return state;
}

/** The prompt's buttons. Ignored while a previous answer's work runs (`busy`). */
export function answerQuit(choice: QuitChoice): void {
  const a = answer;
  answer = null;
  a?.(choice);
}

export interface QuitDeps {
  /** Carry out the close (Rust's `finish_close`); resolves whether Rust carried it out. */
  finish: () => Promise<boolean>;
  /** "Don't quit": drop the running close (Rust's `cancel_close`). */
  cancel: () => Promise<unknown>;
  /** Put text on the clipboard; rejects when it can't. */
  copy: (text: string) => Promise<void>;
  /** Fix round 16 (full pass C, P2-1): bring a hidden window back (Rust's `reveal_for_close`) —
   *  called once saving has taken over `REVEAL_AFTER_MS`, and whenever the question shows. */
  reveal?: () => Promise<unknown>;
  waitMs?: number;
}

/** A quit still saving after this long shows the window (it may be hidden in the tray). */
export const REVEAL_AFTER_MS = 1000;

/** Resolves once the quit is over: carried out, "Don't quit", or stale. Never rejects. */
export async function quitWithSaves(mode: Exclude<CloseMode, "hide">, deps: QuitDeps): Promise<QuitOutcome> {
  if (running) throw new Error("a quit is already running"); // `App.tsx` runs closes one at a time
  running = true;
  try {
    const outcome = await run(mode, deps, deps.waitMs ?? QUIT_WAIT_MS);
    if (outcome !== "quit") unsealRescues(); // the app stays: the quit's copy no longer binds
    return outcome;
  } finally {
    running = false;
    answer = null;
    set({ phase: "idle" });
  }
}

function within<T>(p: Promise<T>, ms: number): Promise<T | "timeout"> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    p,
    new Promise<"timeout">((r) => {
      timer = setTimeout(() => r("timeout"), Math.max(0, ms));
    }),
  ]).finally(() => clearTimeout(timer));
}

/** One bounded wait for everything to be safe. */
async function attempt(mode: Exclude<CloseMode, "hide">, waitMs: number, retrying: Promise<void> | null) {
  const deadline = Date.now() + waitMs;
  const report = await runQuitFlushes(mode, waitMs);
  // Writes no open editor owns — a note left just before, the unsaved-typing draft a failed
  // save fell back to — must finish too before the process goes.
  if (report.outcome === "saved" && !(await settleAllNoteWrites(Math.max(0, deadline - Date.now())))) {
    report.outcome = "timeout";
  }
  // Try again's History retries run beside the wait, bounded by the same deadline.
  if (report.outcome === "saved" && retrying) await within(retrying, deadline - Date.now());
  // Fix round 12 (P2-2): text that left its editor and isn't safe yet keeps the app open.
  if (report.outcome === "saved" && heldCount() > 0) {
    const why = heldFailure();
    report.outcome = why ? "failed" : "timeout";
    if (why) report.reasons = [why];
  }
  return report;
}

async function finish(deps: QuitDeps): Promise<QuitOutcome> {
  let done: boolean;
  try {
    done = await deps.finish();
  } catch (e) {
    // The close couldn't be carried out: stay, cleanly.
    console.warn("[tesseract] finishing the close", e);
    releaseCloseLocks();
    await deps.cancel().catch(() => undefined);
    return "stayed";
  }
  if (done) return "quit"; // the app is going; the editors stay locked
  releaseCloseLocks();
  return "stale";
}

async function run(mode: Exclude<CloseMode, "hide">, deps: QuitDeps, waitMs: number): Promise<QuitOutcome> {
  let retrying: Promise<void> | null = null;
  const reveal = () => void deps.reveal?.().catch(() => undefined);
  for (;;) {
    set({ phase: "saving" });
    // Fix round 16 (full pass C, P2-1): a tray Quit while the window is hidden would otherwise
    // wait, and ask, inside a window nobody can see. A quick quit never shows it.
    const revealTimer = setTimeout(reveal, Math.min(REVEAL_AFTER_MS, waitMs));
    const report = await attempt(mode, waitMs, retrying).finally(() => clearTimeout(revealTimer));
    retrying = null;
    if (report.outcome === "saved") return finish(deps);
    const reason =
      report.outcome === "failed"
        ? `A save didn't go through: ${report.reasons[0] ?? "unknown error"}.`
        : `Saving is taking longer than ${Math.round(waitMs / 1000)} seconds.`;
    let copyError: string | null = null;
    reveal(); // the question needs its buttons seen
    for (;;) {
      const canCopy = unsavedTexts().length > 0 || heldCount() > 0;
      set({ phase: "asking", reason, copyError, busy: false, canCopy });
      const choice = await new Promise<QuitChoice>((r) => (answer = r));
      if (choice === "retry") {
        retrying = retryHeld(); // not awaited here: `attempt` bounds it
        break;
      }
      if (choice === "stay") {
        set({ phase: "asking", reason, copyError, busy: true, canCopy });
        releaseCloseLocks();
        await deps.cancel().catch(() => undefined);
        return "stayed";
      }
      // "Copy text and quit": the clipboard first, in one write, and only then the quit. Fix round
      // 14 (review r13, P2-1): the write waits behind every earlier rescue write and computes its
      // text when its turn comes; no rescue written after it can shrink it.
      set({ phase: "asking", reason, copyError, busy: true, canCopy });
      const copied = await writeRescue("quit", deps.copy, unsavedTexts);
      if (!copied.ok) {
        const e = copied.error;
        copyError = `Couldn't copy the text: ${e instanceof Error ? e.message : String(e)}. Nothing was closed.`;
        continue;
      }
      return finish(deps);
    }
  }
}
