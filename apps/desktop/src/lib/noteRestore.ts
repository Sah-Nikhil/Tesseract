// v0.36 fix round 7 (review r6, P1-1 and P1-2; the user's decision of 2026-11-21, "one
// restore engine, two buttons"): the only way to restore a version. The History panel and
// ADR-0055 Amendment 6's "Use phone's version instead" toast both call
// `restoreNoteVersionAnywhere`, wherever the note is open — in the Notes editor, in Canvas
// text cards, in several at once, or nowhere. For the note being restored it:
//
// 1. marks the restore busy (`lib/restoreBusy.ts`): the Notes screen can't select the
//    note, the route stack can't change, and a Canvas card of it won't open;
// 2. locks every open editor of the note with its own lock token (`lib/editorLock.ts`), so
//    a close finishing meanwhile can't make one editable again; an editor that opens
//    during the restore is locked too (`lib/noteEditors.ts`);
// 3. saves what every one of them holds, while they still hold it — a failed save refuses
//    the restore, typing still on screen;
// 4. takes them away (the Notes editor unmounts, cards close), then waits for every body
//    write still in flight, an unmounting editor's last save included (`lib/noteWrites.ts`),
//    and for every mutation;
// 5. restores, seeds the caches with the restored row, and only then ends the busy state,
//    releases its locks and remounts. A markdown body's wikilinks drain afterwards.
//
// Fix round 8 (review r7, P2-1): every wait is bounded, so a hung save or command can't
// leave the app locked.
// - A save that doesn't finish in time (step 3, or a tracked write in step 4) aborts the
//   restore before it is issued: nothing is restored, so nothing old is written over that
//   save when it lands. Busy and locks are released at once. If the editors were already
//   taken away, that one note stays closed (`holdNote`) until that save can no longer write,
//   then reopens on what it wrote.
// - A restore command that doesn't answer in time isn't taken as failed (it may still land).
//
// Fix round 9 (review r8): what happened to a command the engine stopped waiting for is
// asked of Rust, never guessed from a re-read of the row (the row may already hold the
// version's text before the command runs — then a "landed" guess let the user type, and the
// late command wrote the old text over it). Every restore and every tracked body write
// carries an op id (`src-tauri/src/note_ops.rs`):
// - a restore that times out is cancelled (`cancel_note_op`): **cancelled** means it never
//   ran and never will (safe to release; nothing restored), **done** carries its answer
//   (adopted), **failed** means it wrote nothing; **running**, or no answer from Rust, keeps
//   the note held (the app released) while the engine asks again, backing off, until it knows;
// - a tracked save that times out is never cancelled (it carries typing).
//
// Fix round 10 (review r9, scoped by the plan's § Failure model: answers always arrive, a lost
// WebView↔Rust message or a WebView reload mid-restore is out of scope): saves don't use op
// ids any more. A save that outlives the wait holds its note closed until it has answered;
// then the note is re-read and the caches seeded from that real row before it reopens (a
// Canvas card's save seeds nothing itself). A tracked Rust write of the note that fails while
// the restore waits (a disk error, a conflict refusal) refuses the restore before it is
// issued — its editor keeps that text (as unsaved typing in History, on the clipboard, or
// over the phone's text with the strip's rules).
//
// The v0.35 order this follows (and its tested steps) is `runRestore` in
// `lib/noteHistory.ts`.

import type { TesseractObject } from "@tesseract/shared";
import type { QueryClient } from "@tanstack/react-query";
import { cancelNoteOp, getObject, newOpId, restoreNoteVersion, type NoteOpState, type RestoredNote } from "./api";
import { afterNoteWrite, markdownWikilinkTargets, runRestore, waitForMutationsIdle } from "./noteHistory";
import { beginRestoreLock, detachEditorsOf, endRestoreLock, remountEditorsOf } from "./noteEditors";
import { NoteWritesStillRunning, noteWriteFailures, settleNoteWrites } from "./noteWrites";
import { invalidateObjectViews } from "./queries";
import { holdNote, isNoteHeldByRestore, releaseHeldNote, restoreBusyNoteId, setRestoreBusy } from "./restoreBusy";
import { requestLinkDrain } from "./linkDrain";

export interface RestoreOutcome {
  row: TesseractObject;
  /** Whether the restore kept the text it replaced in History ("Before restore"), as the
   *  restore's own transaction reported it (fix round 8, review r7 P3-1). False when nothing
   *  was replaced. */
  replacedKept: boolean;
}

/** How long each wait may take (ms). Exported for tests. */
export interface RestoreTimeouts {
  /** Every open editor saving what it holds. */
  saves: number;
  /** Body writes still in flight (an unmounting editor's last save), then mutations. */
  writes: number;
  /** The restore command itself, before its fate is asked of Rust. */
  command: number;
  /** Each `cancel_note_op` / `note_op_status` call. */
  read: number;
  /** The first pause between those questions; doubled each time, up to `POLL_CAP_MS`. */
  poll: number;
}
export const RESTORE_TIMEOUTS: RestoreTimeouts = { saves: 5000, writes: 5000, command: 15000, read: 3000, poll: 100 };
const POLL_CAP_MS = 5000;

/** The restore was not issued: a save of the note is still running. Nothing changed. */
export class RestoreSaveStillRunning extends Error {
  constructor() {
    super("a save of this note is still running, so nothing was restored. Try again in a moment");
    this.name = "RestoreSaveStillRunning";
  }
}

/** A save of the note failed while the restore waited; the restore was not issued. */
export class RestoreSaveFailed extends Error {
  constructor() {
    super("a save of this note didn't go through, so nothing was restored (the other message says where its text went)");
    this.name = "RestoreSaveFailed";
  }
}

/** The restore command timed out and Rust cancelled it before it ran. Nothing changed. */
/** Fix round 16: the note is still held by an earlier restore (or save) that has not settled. */
export class RestoreNoteHeld extends Error {
  constructor() {
    super("a restore of this note is still running, so nothing was restored. Try again once the note opens again");
    this.name = "RestoreNoteHeld";
  }
}

export class RestoreNotStarted extends Error {
  constructor() {
    super("the restore didn't start in time, so nothing was restored. Try again");
    this.name = "RestoreNotStarted";
  }
}

/** The restore was issued but hasn't answered. The app is usable; the note stays closed
 *  until `late` settles (resolved with the restored row, or rejected). */
export class RestoreStillRunning extends Error {
  constructor(readonly late: Promise<RestoredNote>) {
    super("the restore hasn't finished yet. The note stays closed until it does");
    this.name = "RestoreStillRunning";
  }
}

/** `p`, or `onTimeout()`'s error after `ms`. */
function bounded<T>(p: Promise<T>, ms: number, onTimeout: () => Error): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(onTimeout()), ms);
  });
  return Promise.race([p, late]).finally(() => clearTimeout(timer));
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** One question to Rust about an op, bounded; null when it didn't answer in time. */
function ask(call: Promise<NoteOpState>, t: RestoreTimeouts): Promise<NoteOpState | null> {
  return bounded(call, t.read, () => new Error("no answer")).catch(() => null);
}

/** What a timed-out restore became: its answer, or why it wrote nothing. A cancel is also the
 *  question (it returns the state of an op that already started), so asking again never lets a
 *  command that hasn't arrived run later. Asks until it knows. */
async function settleRestoreOp(opId: string, t: RestoreTimeouts): Promise<RestoredNote> {
  for (let delay = t.poll; ; delay = Math.min(delay * 2, POLL_CAP_MS)) {
    const s = await ask(cancelNoteOp(opId), t);
    if (s?.state === "done") return s.result as RestoredNote;
    if (s?.state === "cancelled") throw new RestoreNotStarted();
    if (s?.state === "failed") throw new Error(s.error);
    await sleep(delay); // running, or no answer: ask again
  }
}

/** Once every tracked write of `noteId` has answered (they always do; a queued newer save is
 *  a new tracked write, waited for too): put the stored row into the caches, so the editor
 *  that reopens shows what was saved — a Canvas card's save seeds nothing itself. */
async function seedAfterWrites(qc: QueryClient, noteId: string): Promise<void> {
  await settleNoteWrites(noteId).catch(() => undefined);
  try {
    afterNoteWrite(qc, await getObject(noteId));
  } catch {
    // The read failed: the views refetch instead.
  }
  invalidateObjectViews(qc);
}

/** Restore `versionId` of `noteId` through every editor that holds the note. */
export async function restoreNoteVersionAnywhere(
  qc: QueryClient,
  noteId: string,
  versionId: string,
  timeouts: RestoreTimeouts = RESTORE_TIMEOUTS,
): Promise<RestoreOutcome> {
  if (restoreBusyNoteId() !== null) throw new Error("another restore is running");
  // Fix round 16 (full pass B, P2-2): a restore or save of this note that gave up waiting still
  // holds it (a timed-out restore Rust may still be running); a second restore would race it.
  if (isNoteHeldByRestore(noteId)) throw new RestoreNoteHeld();
  const token = Symbol("restore");
  setRestoreBusy(noteId);
  const held = beginRestoreLock(noteId, token);
  const failuresBefore = noteWriteFailures(noteId);
  let detached = false;
  // What keeps the note closed after the app is released (a hung write or command).
  let holdUntil: Promise<unknown> | null = null;
  let replacedKept = false;
  try {
    const row = await runRestore({
      lockEditor: () => {},
      saveEditor: async () => {
        const results = await bounded(
          Promise.allSettled(held.map((e) => e.saveNow())),
          timeouts.saves,
          () => new RestoreSaveStillRunning(),
        );
        const failed = results.find((r): r is PromiseRejectedResult => r.status === "rejected");
        if (failed) throw failed.reason;
        if (noteWriteFailures(noteId) !== failuresBefore) throw new RestoreSaveFailed();
      },
      unlockEditor: () => {},
      unmountEditor: () => {
        detached = true;
        detachEditorsOf(noteId);
      },
      waitForSaves: async () => {
        try {
          await settleNoteWrites(noteId, timeouts.writes);
        } catch (e) {
          if (!(e instanceof NoteWritesStillRunning)) throw e;
          // Reopen only once that save has answered, on what is stored then.
          holdUntil = seedAfterWrites(qc, noteId);
          throw new RestoreSaveStillRunning();
        }
        // Fix round 10: a write that failed while we waited never landed; its text is kept
        // by its editor, and nothing is restored over it.
        if (noteWriteFailures(noteId) !== failuresBefore) throw new RestoreSaveFailed();
        await waitForMutationsIdle(qc, timeouts.writes);
      },
      restore: async () => {
        const opId = newOpId();
        const command = restoreNoteVersion(noteId, versionId, opId);
        let timedOut = false;
        const answer = await bounded(command, timeouts.command, () => {
          timedOut = true;
          return new Error("restore timed out");
        }).catch((e: unknown) => {
          if (!timedOut) throw e;
          return null;
        });
        if (answer) {
          // Fix round 12 (review r11, P3-1): tell Rust the answer arrived, so the registry may
          // drop it under its cap (a cancel on a finished op only marks it delivered).
          void cancelNoteOp(opId).catch(() => undefined);
          replacedKept = answer.replacedVersionId !== null;
          return answer.object;
        }
        // No answer in time: ask Rust, cancelling it if it hasn't started.
        const first = await ask(cancelNoteOp(opId), timeouts);
        if (first?.state === "done") {
          const r = first.result as RestoredNote;
          replacedKept = r.replacedVersionId !== null;
          return r.object;
        }
        if (first?.state === "cancelled") throw new RestoreNotStarted();
        if (first?.state === "failed") throw new Error(first.error);
        // Running, or Rust didn't answer: the note stays held until its fate is known.
        const late = settleRestoreOp(opId, timeouts).then((r) => {
          afterNoteWrite(qc, r.object);
          invalidateObjectViews(qc);
          void qc.invalidateQueries({ queryKey: ["relationships"] });
          if (markdownWikilinkTargets(r.object)) void requestLinkDrain().catch(() => undefined);
          return r;
        });
        holdUntil = late.catch(() => undefined);
        throw new RestoreStillRunning(late);
      },
      applyRestored: (restored) => {
        // The returned Object, not a refetch: a failed refetch would leave the old body in
        // the cache for the next editor to start from.
        afterNoteWrite(qc, restored);
        invalidateObjectViews(qc);
        void qc.invalidateQueries({ queryKey: ["relationships"] });
        // A Tiptap body's wikilinks were reconciled in Rust, inside the restore. A markdown
        // body was queued there (Amendment 3) and is drained with the editor's own parser —
        // not awaited (fix round 8): the restore is done once the caches hold it; a failed
        // or slow drain stays queued for the next one.
        if (markdownWikilinkTargets(restored)) void requestLinkDrain().catch(() => undefined);
      },
      remountEditor: () => {},
    });
    return { row, replacedKept };
  } finally {
    endRestoreLock(token);
    setRestoreBusy(null);
    if (detached) {
      const waitFor = holdUntil as Promise<unknown> | null;
      if (waitFor) {
        holdNote(noteId);
        void waitFor.finally(() => {
          releaseHeldNote(noteId);
          remountEditorsOf(noteId);
        });
      } else remountEditorsOf(noteId);
    }
  }
}

/** For callers' messages: the restore wasn't issued, or hasn't answered yet. */
export function isRestoreStillRunning(e: unknown): e is RestoreStillRunning {
  return e instanceof RestoreStillRunning;
}
