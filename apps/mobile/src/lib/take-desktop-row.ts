// v0.35 round 10: "Take the desktop's version" after a 409 when opening History.
//
// The phone's pending edit lost the race to a newer desktop edit. Nothing was overwritten
// when that was found (`loadHistoryAfterPush` returns `conflict`); this is the step the
// user chooses. It writes the desktop's row over the phone's and keeps the phone's body
// aside, so the note opens on the desktop's text with "Use earlier text / Discard"
// offering the phone's (round 7's strip). Nothing is lost without a tap.
//
// It runs through the same pipeline as a restore (`runPhoneRestore`), because the same
// rules apply to replacing a body under an open editor: save the editor's latest text
// first (close handshake), close it, hold the note against other writers and pulls, write,
// read back, seed the cache or reset it. The "restore" step here is simply the desktop's
// row the 409 already carried; no request is sent and nothing is pushed.

import type { TesseractObject } from '@tesseract/shared';

import type { ClosedState } from './note-drafts';
import type { NoteWriteGate } from './note-session';
import { runPhoneRestore, type PhoneRestoreResult } from './phone-restore';

export interface TakeDesktopRowDeps {
  flushOpen: () => Promise<boolean>;
  whenClosed: () => Promise<ClosedState>;
  /** Write `current` over the pending phone row; returns the phone's body as it was. */
  applyOverPending: (
    current: TesseractObject,
  ) => Promise<{ written: boolean; local: TesseractObject | null; phoneContent: string | null }>;
  /** Keep the phone's body aside, offered on the next mount. */
  keepAside: (content: string) => void;
  seed: (local: TesseractObject) => void;
  forget: () => void;
}

export function takeDesktopRow(
  gate: NoteWriteGate,
  noteId: string,
  current: TesseractObject,
  deps: TakeDesktopRowDeps,
): Promise<PhoneRestoreResult> {
  return runPhoneRestore(gate, noteId, `desktop-row:${current.modifiedAt}`, {
    flushOpen: deps.flushOpen,
    whenClosed: deps.whenClosed,
    // Nothing to push: the phone's edit is what is being set aside.
    loadNote: () => Promise.resolve({ modifiedAt: current.modifiedAt, needsPush: false }),
    pushPending: () => Promise.resolve(),
    restore: () => Promise.resolve({ kind: 'ok', object: current }),
    writeLocal: async (object) => {
      const r = await deps.applyOverPending(object);
      if (r.phoneContent !== null && r.phoneContent !== object.content) deps.keepAside(r.phoneContent);
      return { written: r.written, local: r.local };
    },
    seed: deps.seed,
    forget: deps.forget,
  });
}
