// v0.35 (ADR-0055 amendment 2): the note editor's autosave, one controller per mounted
// editor, as plain JS so jest drives the exact code the screen runs.
//
// - Every change bumps a change revision and asks the WebView for the body (one read in
//   flight; a change during it asks again after). The answer goes into `noteDrafts`, so
//   the newest text is in JS, not only in the WebView. 600 ms after the last change it
//   is written.
// - Round 8 (R6-1): every read carries the change revision it was asked at. An answer
//   older than one already taken is dropped, so a slow (timed-out) reply can never put
//   an older body back over a newer one. Once the editor has closed and made its final
//   save, a late answer is never saved: if its text is not what is stored, it is set
//   aside (`noteDrafts.offerLate`) and the next mount offers it.
// - Round 8 (R6-2): `flushNow` is the close handshake. Called while the editor is still
//   mounted (the note screen's `beforeRemove`, and before a restore claims the note), it
//   waits until the body of the latest change has been read and saved. Unmounting then
//   has nothing left to lose. `dispose` still saves whatever is held, as a last resort.
// - The controller lives for the whole mount (a `useState` initializer). tentap hands back
//   a new bridge object on every render, so the screen passes the current one in with
//   `setRead`; that must never reset the pending save (R5-2).
// - A read that never answers (its WebView gone) is given up after `readDeadlineMs`, so
//   nothing waits on it for ever.

import { withDeadline } from './deadline';
import type { NoteDrafts } from './note-drafts';

export interface NoteAutosaveOptions {
  noteId: string;
  drafts: NoteDrafts;
  debounceMs: number;
  /** Persist a body (`patchLocalObject`, which goes through the note write gate). */
  write: (content: string) => Promise<void>;
  /** A save failed; the text stays in `noteDrafts`. */
  onSaveError?: (error: unknown) => void;
  readDeadlineMs?: number;
}

export interface NoteAutosave {
  /** The current bridge's body reader (tentap's `getJSON`, serialized). Call every render. */
  setRead: (read: () => Promise<string>) => void;
  /** The body changed. */
  changed: () => void;
  /** The close handshake: read the latest change's body and save it, while the WebView is
   *  still there. Resolves true when everything typed is on disk. */
  flushNow: () => Promise<boolean>;
  /** The editor is unmounting: save what is held now. Starts the save synchronously. */
  dispose: () => Promise<void>;
  /** Save what `noteDrafts` holds for the note after the debounce (a draft a failed save
   *  left behind, found when the editor mounts). */
  saveSoon: () => void;
  /** Text the WebView has that is not on disk yet (read or save pending). */
  isDirty: () => boolean;
}

export const READ_DEADLINE_MS = 5_000;
/** How many read rounds a close handshake makes before it gives up on a busy WebView. */
const FLUSH_ROUNDS = 3;

export function createNoteAutosave(opts: NoteAutosaveOptions): NoteAutosave {
  const { noteId, drafts } = opts;
  let read: (() => Promise<string>) | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let reading: Promise<void> | null = null;
  let readAgain = false;
  /** Bumped on every change. */
  let changeRev = 0;
  /** The change revision of the newest body taken into `noteDrafts`. */
  let appliedRev = 0;
  let disposed = false;
  /** The final save after `dispose` has run: from here on nothing this editor reads is saved. */
  let closed = false;
  let chain: Promise<void> = Promise.resolve();

  function clearTimer(): void {
    if (timer) clearTimeout(timer);
    timer = null;
  }

  /** Write the newest draft, one save at a time and in order. Never rejects. */
  function saveLatest(): Promise<void> {
    chain = chain.then(async () => {
      const d = drafts.unsavedBody(noteId);
      if (!d) return;
      try {
        await opts.write(d.content);
        drafts.bodySaved(noteId, d.rev, d.content);
      } catch (e) {
        opts.onSaveError?.(e);
      }
    });
    return chain;
  }

  function schedule(): void {
    clearTimer();
    if (disposed) return;
    timer = setTimeout(() => {
      timer = null;
      void saveLatest();
    }, opts.debounceMs);
  }

  function onReply(askedRev: number, content: string): void {
    // An older read than one already taken (replies arrived out of order): drop it.
    if (askedRev <= appliedRev) return;
    if (closed) {
      // The editor is gone and its final save is done: never save this. Keep it to offer.
      drafts.offerLate(noteId, content);
      return;
    }
    appliedRev = askedRev;
    drafts.setBody(noteId, content);
    schedule();
  }

  function takeSnapshot(): void {
    if (reading) {
      readAgain = true;
      return;
    }
    if (!read || appliedRev >= changeRev) return;
    const askedRev = changeRev;
    const asked = read();
    asked.then(
      (content) => onReply(askedRev, content),
      () => {},
    );
    reading = withDeadline(asked, opts.readDeadlineMs ?? READ_DEADLINE_MS).then(
      () => {},
      () => {},
    );
    void reading.then(() => {
      reading = null;
      if (readAgain && !closed) {
        readAgain = false;
        takeSnapshot();
      }
    });
  }

  return {
    setRead: (r) => {
      read = r;
      if (!reading && !disposed && changeRev > appliedRev) takeSnapshot();
    },
    changed: () => {
      if (disposed) return;
      changeRev += 1;
      takeSnapshot();
    },
    flushNow: async () => {
      clearTimer();
      for (let round = 0; round < FLUSH_ROUNDS && changeRev > appliedRev; round++) {
        if (!reading) takeSnapshot();
        if (!reading) break;
        await reading;
      }
      await saveLatest();
      return changeRev <= appliedRev && drafts.unsavedBody(noteId) === null;
    },
    dispose: () => {
      disposed = true;
      clearTimer();
      return drafts.trackSave(
        noteId,
        (async () => {
          if (reading) await reading;
          // A change whose body the WebView never sent: what it held may be lost.
          if (changeRev > appliedRev) drafts.markUnreadable(noteId);
          await saveLatest();
          closed = true;
        })(),
      );
    },
    saveSoon: () => {
      if (drafts.unsavedBody(noteId)) schedule();
    },
    isDirty: () => changeRev > appliedRev || reading !== null || timer !== null || drafts.unsavedBody(noteId) !== null,
  };
}
