// v0.36 fix round 4: save what the editors hold before the window closes or the app quits.
//
// Rust holds every close (✕, ✕-to-tray, tray Quit, the updater's restart; `close.rs`) and emits
// `close-requested`. `App.tsx` runs every registered flusher here and then answers Rust.
//
// Fix round 6 (review r5, P2-2): the editors are read-only while a close runs, and this
// coordinator — not the flusher — owns that lock's lifetime, so a flusher that hangs or
// rejects can't leave an editor locked.
//
// Fix round 13 (the user's decision of 2026-11-22: closes run one at a time): Rust announces one
// close at a time and `App.tsx` handles them one after another, so runs here never overlap.
// - A hide (`runHideFlushes`) locks, flushes for at most `CLOSE_FLUSH_BUDGET_MS`, and unlocks
//   at its end — the editors stay on screen.
// - A close, quit or restart (`runQuitFlushes`, called by `lib/quitFlow.ts`) locks and keeps
//   the locks on afterwards: the app either goes, or the user picks "Don't quit" (or Rust says
//   the close is stale) and `releaseCloseLocks()` gives the editors back.

import type { Rescue } from "./unsaved";

/** Under Rust's 2.5 s fallback, so the frontend's own answer normally finishes the hide. */
export const CLOSE_FLUSH_BUDGET_MS = 1800;

/** What the close will do: a flusher may treat a hide (the editor stays) differently. */
export type CloseMode = "hide" | "close" | "quit" | "restart";

type Flusher = (mode: CloseMode) => unknown;

interface Entry {
  flush: Flusher;
  /** Make the editor read-only. */
  lock?: () => void;
  /** Make it editable again (and re-arm whatever is still unsaved). */
  unlock?: () => void;
  /** Fix round 11: the text this editor holds that isn't saved yet, for "Copy text and quit";
   *  null when everything is saved. */
  unsavedText?: () => Rescue | null;
}

/** How to lock an editor during a close, and what it still holds unsaved. */
export interface CloseFlushOptions {
  lock: () => void;
  unlock: () => void;
  unsavedText?: () => Rescue | null;
}

const entries = new Set<Entry>();
/** Entries locked by the close in progress, to unlock exactly those. */
const locked = new Set<Entry>();

/** A mounted editor's "save now", with how to lock and unlock it; returns its unregister. */
export function registerCloseFlush(flush: Flusher, lock?: CloseFlushOptions): () => void {
  const entry: Entry = { flush, lock: lock?.lock, unlock: lock?.unlock, unsavedText: lock?.unsavedText };
  entries.add(entry);
  return () => {
    entries.delete(entry);
    locked.delete(entry);
  };
}

/** Take every close lock off ("Don't quit", a stale close, a quit that couldn't finish). */
export function releaseCloseLocks(): void {
  for (const e of [...locked]) {
    locked.delete(e);
    try {
      e.unlock?.();
    } catch {
      // An editor that went away meanwhile.
    }
  }
}

/** What a run found. */
export interface FlushReport {
  /** `saved`: every flusher succeeded; `failed`: at least one rejected (its reason in
   *  `reasons`); `timeout`: still saving after the budget. */
  outcome: "saved" | "failed" | "timeout";
  reasons: string[];
}

/**
 * A hide: lock every editor, run every flusher, and resolve when all have settled or after
 * `budgetMs`, whichever is first; then unlock. Never rejects (a failed save is the editor's to
 * report; the app keeps running).
 */
export async function runHideFlushes(budgetMs = CLOSE_FLUSH_BUDGET_MS): Promise<"done" | "timeout"> {
  try {
    return (await runAll("hide", budgetMs)).settled ? "done" : "timeout";
  } finally {
    releaseCloseLocks();
  }
}

/**
 * Fix round 11 (review r10 P2-1): a Close, Quit or Restart's wait. Each flusher's failure is
 * reported (the editors' flushers reject when their text isn't stored), and the locks stay on
 * afterwards — the quit either happens, or `releaseCloseLocks()` gives the editors back.
 */
export async function runQuitFlushes(mode: Exclude<CloseMode, "hide">, budgetMs: number): Promise<FlushReport> {
  const { settled, failures } = await runAll(mode, budgetMs);
  if (failures.length > 0) return { outcome: "failed", reasons: failures };
  return { outcome: settled ? "saved" : "timeout", reasons: [] };
}

/** Fix round 11: every registered editor's unsaved text, for "Copy text and quit". */
export function unsavedTexts(): Rescue[] {
  return [...entries].flatMap((e) => {
    try {
      const t = e.unsavedText?.();
      return t && t.text ? [t] : [];
    } catch {
      return [];
    }
  });
}

/** Lock and flush every editor; `settled`: all answered within `budgetMs`. */
async function runAll(mode: CloseMode, budgetMs: number): Promise<{ settled: boolean; failures: string[] }> {
  const now = [...entries];
  for (const e of now) {
    try {
      e.lock?.();
      locked.add(e);
    } catch {
      // Not lockable now; it still flushes.
    }
  }
  const failures: string[] = [];
  const all = Promise.all(
    now.map((e) =>
      Promise.resolve()
        .then(() => e.flush(mode))
        .catch((err: unknown) => void failures.push(err instanceof Error ? err.message : String(err))),
    ),
  ).then(() => "done" as const);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), budgetMs);
  });
  try {
    const result = await Promise.race([all, timeout]);
    return { settled: result === "done", failures: [...failures] };
  } finally {
    clearTimeout(timer);
  }
}

/** For tests: how many flushers are registered. */
export function closeFlusherCount(): number {
  return entries.size;
}
