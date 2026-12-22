// v0.35 (ADR-0055 amendment 2, 2026-11-17): a phone restore from start to finish.
//
//   1. Claim the note (`noteWriteGate.claimRestore`): one restore per note, whatever
//      screens open or close meanwhile. While it is claimed the note screen shows
//      "Restoring…" instead of its body, which unmounts the editor and the title field.
//   2. Wait until the note is closed (`noteDrafts.whenClosed`): no editor mounted and its
//      final save finished. A final save that failed ends the restore here, with the
//      text kept in `noteDrafts` for the next time the note opens. An editor that does
//      not close within `closeDeadlineMs` (the screen never re-rendered) ends it too;
//      nothing has been held or sent yet, so nothing is left waiting.
//   3. Hold the note (`hold`, released in a `finally`): local writers are refused and
//      pulls skip it from the needs_push check through the local write.
//   4. `restoreVersion`: push, POST, write locally (one transaction plus a read-back).
//   5. On a local change, mark it (`markChanged`) so a pull page requested earlier can't
//      write the older row over it, and seed the note's query cache with the verified row.
//   6. Every other ending (failure, refusal, no verified row) resets the note's cache
//      (`forget`), so the note screen's body mounts again only from a database read.
//      (TanStack swallows a failed refetch, so a refetch alone proves nothing.)
//
// Every effect is injected, so jest drives the whole sequence.

import type { TesseractObject } from '@tesseract/shared';

import { withDeadline } from './deadline';
import type { ClosedState } from './note-drafts';
import { NoteBusyError, NoteWriteStuckError, type NoteWriteGate } from './note-session';
import { restoreVersion, type RestoreDeps, type RestoreOutcome } from './note-restore';

/** How long the note screen gets to close its editor and finish its last save. */
export const CLOSE_DEADLINE_MS = 15_000;
/** How long the hold waits for a write of the note that was already running (R6-5). */
export const DRAIN_DEADLINE_MS = 10_000;

export interface PhoneRestoreDeps extends RestoreDeps {
  /** Round 8 (R6-2): the close handshake. Ask the note's open editor to read and save its
   *  latest text while it is still mounted, before the claim unmounts it. */
  flushOpen: () => Promise<boolean>;
  /** No editor of the note mounted and no save of it running; 'unsaved' if one failed. */
  whenClosed: () => Promise<ClosedState>;
  /** Put a verified local row into the note's query cache. */
  seed: (local: TesseractObject) => void;
  /** Reset the note's cached row so it is read from the database again (no verified
   *  row to put there). The app uses `resetQueries`: the open note screen's observer then
   *  shows "Loading…" until that read lands, instead of the old body. */
  forget: () => void;
}

export type PhoneRestoreResult =
  | Exclude<RestoreOutcome, { kind: 'restored' }>
  /** `verified`: the restored row was read back and is in the cache. */
  | { kind: 'restored'; object: TesseractObject; verified: boolean }
  /** The closing editor's last save failed; nothing was sent, the text is kept. */
  | { kind: 'save-failed' }
  /** The note's editor did not close; nothing was sent. */
  | { kind: 'still-open' }
  /** Another version of this note is being restored. */
  | { kind: 'busy' }
  /** A save of the note that was already running did not finish; nothing was sent. */
  | { kind: 'writer-busy' };

export async function runPhoneRestore(
  gate: NoteWriteGate,
  noteId: string,
  versionId: string,
  deps: PhoneRestoreDeps,
  closeDeadlineMs = CLOSE_DEADLINE_MS,
  drainDeadlineMs = DRAIN_DEADLINE_MS,
): Promise<PhoneRestoreResult> {
  // Round 8 (R6-2): save the open editor's latest text while its WebView is still there,
  // before claiming the note unmounts it. Skipped when joining a restore already running.
  // Its result is not trusted on its own: `whenClosed` after the unmount decides.
  if (!gate.restoreOwner(noteId)) await deps.flushOpen().catch(() => false);
  try {
    return await gate.claimRestore(noteId, versionId, () =>
      restoreClosed(gate, noteId, deps, closeDeadlineMs, drainDeadlineMs),
    );
  } catch (e) {
    if (e instanceof NoteBusyError) return { kind: 'busy' };
    throw e;
  }
}

async function restoreClosed(
  gate: NoteWriteGate,
  noteId: string,
  deps: PhoneRestoreDeps,
  closeDeadlineMs: number,
  drainDeadlineMs: number,
): Promise<PhoneRestoreResult> {
  // Round 7 (review N1): the note screen mounts its body again when the claim ends, and
  // its query observer stayed mounted the whole time, so nothing refetches. Unless the
  // cache was just seeded with a verified row, reset it, so the body mounts only from a
  // fresh database read and never from a body cached before the closing editor's last
  // save. Runs before the claim is released, so the remount already sees it.
  let seeded = false;
  const deps2: PhoneRestoreDeps = {
    ...deps,
    seed: (local) => {
      seeded = true;
      deps.seed(local);
    },
  };
  try {
    return await restoreClosedSteps(gate, noteId, deps2, closeDeadlineMs, drainDeadlineMs);
  } catch (e) {
    if (e instanceof NoteWriteStuckError) return { kind: 'writer-busy' };
    throw e;
  } finally {
    if (!seeded) deps.forget();
  }
}

async function restoreClosedSteps(
  gate: NoteWriteGate,
  noteId: string,
  deps: PhoneRestoreDeps,
  closeDeadlineMs: number,
  drainDeadlineMs: number,
): Promise<PhoneRestoreResult> {
  const closed = await withDeadline(deps.whenClosed(), closeDeadlineMs);
  if (!closed.done) return { kind: 'still-open' };
  if (closed.value === 'unsaved') return { kind: 'save-failed' };

  return gate.hold(noteId, async (): Promise<PhoneRestoreResult> => {
    // Even an interrupted restore may have changed the desktop before the reply failed.
    // Invalidate push and pull snapshots taken before this attempt.
    gate.markChanged(noteId);
    const outcome = await restoreVersion(deps);
    const applied = (local: TesseractObject | null) => {
      gate.markChanged(noteId);
      // No verified row: the `finally` above resets the cache.
      if (local) deps.seed(local);
    };
    switch (outcome.kind) {
      case 'restored':
        applied(outcome.local);
        return { kind: 'restored', object: outcome.object, verified: outcome.local !== null };
      case 'conflict':
        if (outcome.pulled) applied(outcome.local);
        return outcome;
      default:
        return outcome;
    }
  }, drainDeadlineMs);
}

/** The sentence for each result the restore sheet shows (not a plain success). */
export function phoneRestoreMessage(
  result: Exclude<PhoneRestoreResult, { kind: 'restored'; verified: true }>,
  outcomeMessage: (o: Exclude<RestoreOutcome, { kind: 'restored' }>) => string,
): string {
  switch (result.kind) {
    case 'restored':
      return 'Restored on your desktop. The note will show the restored text when it opens.';
    case 'save-failed':
      return 'Your latest edits to this note couldn’t be saved on this phone, so nothing was restored. Open the note: your text is still there.';
    case 'still-open':
      return 'The note couldn’t be closed for the restore, so nothing was restored. Go back to the note list and try again.';
    case 'busy':
      return 'Another version of this note is being restored. Wait for it to finish.';
    case 'writer-busy':
      return 'A save of this note is still running on this phone, so nothing was restored. Try again in a moment.';
    default:
      return outcomeMessage(result);
  }
}
