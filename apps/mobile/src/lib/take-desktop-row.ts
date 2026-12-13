// v0.35 round 10: "Take the desktop's version" after a conflict when opening History.
//
// The phone's pending edit lost the race to a newer desktop edit. Nothing was overwritten
// when that was found (`loadHistoryAfterPush` returns `conflict`); this is the step the
// user chooses. It writes the desktop's row over the phone's and keeps the phone's version,
// so the note opens on the desktop's text and offers the phone's. Nothing is lost without a
// tap.
//
// It runs through the same pipeline as a restore (`runPhoneRestore`), because the same
// rules apply to replacing a body under an open editor: save the editor's latest text
// first (close handshake), close it, hold the note against other writers and pulls, write,
// read back, seed the cache or reset it.
//
// Round 11 (review):
//   - The phone's version is kept in the database, in the same transaction as the write
//     that replaces it (`applyOverPending`, a `lib/phone-copy.ts` copy), title and body,
//     never only in memory. A process death can't lose it, and the note screen offers it
//     whether or not the phone can edit the desktop's version (a table, a wikilink, a
//     markdown body make the note read-only on the phone).
//   - The desktop's row is fetched again inside the hold (`fetchLatest`: the pending row is
//     pushed once more and the desktop answers with the row it keeps), never taken from
//     the conflict History found earlier. While the user was choosing, a background pull
//     could fetch a newer desktop edit, skip it (the phone's row was still pending) and
//     move its cursor past it; writing the older row would then have stuck the phone on it
//     for good. Inside the hold, every pull page requested before the fetch is either
//     older than its answer or skipped and fetched again (`markChanged`), so the row
//     written is the newest the phone could have.
//   - If that push is taken after all (the desktop's copy is no longer newer), the
//     phone's edit is on the desktop and nothing is replaced (`sent`). If nothing is
//     pending any more (a sync sent it meanwhile), nothing is replaced either
//     (`not-pending`). An unreachable desktop changes nothing.

import type { TesseractObject } from '@tesseract/shared';

import type { ClosedState } from './note-drafts';
import type { NoteWriteGate } from './note-session';
import { runPhoneRestore, type PhoneRestoreResult } from './phone-restore';
import type { PushOneResult } from './push-one';

export interface TakeDesktopRowDeps {
  flushOpen: () => Promise<boolean>;
  whenClosed: () => Promise<ClosedState>;
  /** Push this note's pending row once more (`pushOneNoteNow`); on a refusal the answer
   *  is the desktop's row as it is now. */
  fetchLatest: () => Promise<PushOneResult>;
  /** Write `current` over the phone's row, keeping the phone's differing title and body
   *  as a copy in the same transaction. Throws when nothing was committed. */
  applyOverPending: (current: TesseractObject) => Promise<{ local: TesseractObject | null; copied: boolean }>;
  seed: (local: TesseractObject) => void;
  forget: () => void;
}

export type TakeDesktopResult =
  /** The desktop's row is on the phone. `copied`: the phone's version was kept. */
  | { kind: 'taken'; verified: boolean; copied: boolean }
  /** The push went through after all: the phone's edit is on the desktop now. */
  | { kind: 'sent' }
  /** Nothing was pending any more; nothing was replaced. */
  | { kind: 'not-pending' }
  /** The desktop could not be reached; nothing changed. */
  | { kind: 'unreachable' }
  /** The desktop answered with an error; nothing changed. */
  | { kind: 'fetch-failed' }
  | { kind: 'save-failed' }
  | { kind: 'still-open' }
  | { kind: 'busy' }
  | { kind: 'writer-busy' };

/** The claim's id: a second tap joins the take already running; a restore is refused. */
const TAKE_CLAIM = 'take-desktop-version';

export async function takeDesktopRow(
  gate: NoteWriteGate,
  noteId: string,
  deps: TakeDesktopRowDeps,
): Promise<TakeDesktopResult> {
  let fetched: PushOneResult | null = null;
  let copied = false;
  const result: PhoneRestoreResult = await runPhoneRestore(gate, noteId, TAKE_CLAIM, {
    flushOpen: deps.flushOpen,
    whenClosed: deps.whenClosed,
    // The pending edit is what is being set aside, so the restore's own push is skipped;
    // the push below is a fetch of the desktop's newest row.
    loadNote: () => Promise.resolve({ modifiedAt: 0, needsPush: false }),
    pushPending: () => Promise.resolve(),
    restore: async () => {
      fetched = await deps.fetchLatest().catch((error: unknown): PushOneResult => ({ kind: 'failed', error }));
      if (fetched.kind === 'conflict') return { kind: 'ok', object: fetched.current };
      // Not a row to write: the reason is read from `fetched` below.
      return { kind: 'failed', reason: 'failed' };
    },
    writeLocal: async (object) => {
      const r = await deps.applyOverPending(object);
      copied = r.copied;
      // The transaction committed (it throws otherwise), so the row was written; `local`
      // is what the database holds now, read back.
      return { written: true, local: r.local };
    },
    seed: deps.seed,
    forget: deps.forget,
  });
  return takeResult(result, fetched, copied);
}

function takeResult(result: PhoneRestoreResult, fetched: PushOneResult | null, copied: boolean): TakeDesktopResult {
  switch (result.kind) {
    case 'restored':
      return { kind: 'taken', verified: result.verified, copied };
    case 'save-failed':
    case 'still-open':
    case 'busy':
    case 'writer-busy':
      return { kind: result.kind };
    default:
      break;
  }
  switch (fetched?.kind) {
    case 'pushed':
      return { kind: 'sent' };
    case 'nothing':
      return { kind: 'not-pending' };
    case 'unreachable':
      return { kind: 'unreachable' };
    default:
      // A failed fetch, or an ending the take can't produce (nothing to push first, a row
      // always written): nothing the user can rely on changed.
      return { kind: 'fetch-failed' };
  }
}

/** Whether History can load now (the conflict is over), after a take. */
export function takeEndsConflict(result: TakeDesktopResult): boolean {
  return result.kind === 'taken' || result.kind === 'sent' || result.kind === 'not-pending';
}

/** The toast after "Take the desktop's version". */
export function takeDesktopMessage(result: TakeDesktopResult): string {
  switch (result.kind) {
    case 'taken':
      return result.copied
        ? "Took the desktop's version. Your phone's version is kept on the note until you use or discard it."
        : "Took the desktop's version. It matched your phone's, so nothing needed keeping.";
    case 'sent':
      return "Your phone's edit reached your desktop after all, so nothing was replaced.";
    case 'not-pending':
      return 'This note was sent by a sync while you were choosing, so nothing was replaced. Check its History.';
    case 'unreachable':
      return "Couldn't reach your desktop to get its latest version. Nothing was changed.";
    case 'fetch-failed':
      return "Couldn't get your desktop's latest version. Nothing was changed. Try again in a moment.";
    case 'save-failed':
      return 'Your latest edits to this note couldn’t be saved on this phone, so nothing was replaced. Open the note: your text is still there.';
    case 'still-open':
      return 'The note couldn’t be closed, so nothing was replaced. Go back to the note list and try again.';
    case 'busy':
      return 'A version of this note is being restored. Wait for it to finish.';
    case 'writer-busy':
      return 'A save of this note is still running on this phone, so nothing was replaced. Try again in a moment.';
  }
}
