// v0.36 fix round 12 (review r11, P2-1 and P2-2): text that has left its editor but isn't
// stored anywhere yet — a save in flight, or one that failed together with its fallbacks.
//
// Every note body save holds a readable copy of its text here from the moment it is queued
// until the text is known to be safe: the save landed, or its fallback (unsaved typing in
// History) did. A save whose editor still shows the text lets go at once (the editor's own
// `unsavedText` covers it). If the save and History both failed, the entry stays, marked failed,
// with a way to try History again. A quit reads this: it never reports success while an entry
// is left, and "Copy text and quit" copies every entry's text (`lib/quitFlow.ts`).
//
// Fix round 13 (review r12):
// - P2-4: the clipboard is not a safe place — the next copy replaces it. A text that went only
//   to the clipboard stays held (failed), and every clipboard rescue writes ALL such texts at
//   once, each under its note's name (`rescueText`), so a second rescue never overwrites the
//   first. "Copy text and quit" writes every held text and every editor's unsaved text in one
//   write.
// - P2-3: `replace` swaps a hold's text for a newer copy (a Canvas card whose refused save was
//   older than what the card held when it closed).
// - P2-5: `retryHeld` doesn't block the quit's question: retries run beside the quit's bounded
//   wait, and a retry still running counts as "taking longer", not as failed.

import { UNTITLED_LABEL } from "@tesseract/shared";

/** One text to rescue, with the note it belongs to. */
export interface Rescue {
  noteId: string;
  /** The note's title when known (the clipboard labels each text with it). */
  title: string | null;
  /** Readable text (markdown). */
  text: string;
}

interface Held extends Rescue {
  /** Set when the save and History both failed (the text may be on the clipboard). */
  failed: string | null;
  retry: (() => Promise<boolean>) | null;
  /** A "Try again" in progress. */
  retrying: Promise<void> | null;
}

const held = new Set<Held>();

export interface UnsavedHold {
  /** Safe now (saved, kept in History, or the editor still shows it). */
  done(): void;
  /** A newer copy of the same text (fix round 13, review r12 P2-3). */
  replace(text: string): void;
  /** The save and History both failed: kept here, with a retry (History again). */
  fail(why: string, retry: () => Promise<boolean>): void;
}

export function holdUnsaved(noteId: string, text: string, title: string | null = null): UnsavedHold {
  const h: Held = { noteId, title, text, failed: null, retry: null, retrying: null };
  held.add(h);
  return {
    done: () => void held.delete(h),
    replace: (next) => {
      h.text = next;
    },
    fail: (why, retry) => {
      h.failed = why || "it couldn't be kept anywhere";
      h.retry = retry;
    },
  };
}

/** Every held text (in flight or failed), for "Copy text and quit". */
export function heldRescues(): Rescue[] {
  return [...held].map(({ noteId, title, text }) => ({ noteId, title, text }));
}

/** Only the texts nothing could keep: what a clipboard rescue writes. */
export function failedRescues(): Rescue[] {
  return [...held].filter((h) => h.failed).map(({ noteId, title, text }) => ({ noteId, title, text }));
}

/** How many texts are held (in flight or failed). */
export function heldCount(): number {
  return held.size;
}

/** Why the first failed one failed (one being retried right now doesn't count), or null. */
export function heldFailure(): string | null {
  for (const h of held) if (h.failed && !h.retrying) return h.failed;
  return null;
}

/**
 * "Try again": re-attempt each failed text's retry (once at a time per text); the ones that work
 * are let go. Resolves when every retry started here has answered — the caller bounds that wait.
 */
export function retryHeld(): Promise<void> {
  const runs: Promise<void>[] = [];
  for (const h of held) {
    if (!h.failed || !h.retry) continue;
    if (!h.retrying) {
      const retry = h.retry;
      h.retrying = retry()
        .catch(() => false)
        .then((ok) => {
          h.retrying = null;
          if (ok) held.delete(h);
        });
    }
    runs.push(h.retrying);
  }
  return Promise.all(runs).then(() => undefined);
}

/**
 * One clipboard text for several rescued notes: each under its note's name, none dropped.
 * Exact repeats (the same note and text from two places) appear once.
 */
export function rescueText(items: Rescue[]): string {
  const seen = new Set<string>();
  const parts: string[] = [];
  for (const r of items) {
    if (r.text.trim() === "") continue;
    const key = `${r.noteId}\u0000${r.text}`;
    if (seen.has(key)) continue;
    seen.add(key);
    parts.push(`=== ${r.title?.trim() || UNTITLED_LABEL.note} ===\n\n${r.text}`);
  }
  if (parts.length <= 1) return parts.join("");
  return [`Unsaved text from ${parts.length} notes (Tesseract)`, ...parts].join("\n\n");
}

// Fix round 14 (review r13, P2-1): every rescue clipboard write goes through one coordinator.
// Clipboard commands can finish in any order, so two overlapping writes could leave the older,
// smaller text on the clipboard after the newer, combined one — even after the quit's copy. Now
// the writes run one after another, each computes its text when its turn comes (never when it
// was asked for), and once the quit's copy has been written, every later rescue keeps that copy's
// texts too, so nothing written after it can shrink it.

/** What a rescue clipboard write did: the texts it put there, or why it couldn't. */
export type RescueWrite = { ok: true; items: Rescue[] } | { ok: false; error: unknown; items: Rescue[] };

let rescueChain: Promise<unknown> = Promise.resolve();
/** The quit's copy, once written: kept in every later rescue until the quit ends without exiting. */
let sealed: Rescue[] | null = null;

/**
 * Queue one rescue clipboard write. `detached`: every text nothing could keep (`failedRescues`).
 * `quit` ("Copy text and quit"): `extra()` (the editors' unsaved text) and every held text. Both
 * include the quit's copy once it was written. An empty text writes nothing.
 */
export function writeRescue(
  kind: "detached" | "quit",
  write: (text: string) => Promise<void>,
  extra: () => Rescue[] = () => [],
): Promise<RescueWrite> {
  const run = async (): Promise<RescueWrite> => {
    let items = kind === "quit" ? [...extra(), ...heldRescues()] : failedRescues();
    if (sealed) items = [...sealed, ...items];
    const text = rescueText(items);
    if (text === "") return { ok: true, items: [] };
    try {
      await write(text);
    } catch (error) {
      return { ok: false, error, items };
    }
    if (kind === "quit") sealed = items;
    return { ok: true, items };
  };
  const turn = rescueChain.then(run, run);
  rescueChain = turn.catch(() => undefined);
  return turn;
}

/** The quit ended without exiting ("Don't quit", stale, a failed finish): its copy no longer binds. */
export function unsealRescues(): void {
  sealed = null;
}

/** A rescue toast's claim: only what that write put on the clipboard. */
export function clipboardClaim(items: Rescue[]): string {
  const notes = new Set(items.filter((r) => r.text.trim() !== "").map((r) => r.noteId)).size;
  if (notes <= 1) return "It's on the clipboard.";
  return `It's on the clipboard, with the text of ${notes - 1} other ${notes === 2 ? "note" : "notes"}.`;
}

/** For tests only (another file's leftovers). */
export function forgetHeldForTests(): void {
  if (typeof process === "undefined" || process.env.NODE_ENV !== "test") throw new Error("tests only");
  held.clear();
  sealed = null;
  rescueChain = Promise.resolve();
}
