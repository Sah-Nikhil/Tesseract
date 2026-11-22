// v0.35 (ADR-0055 amendment 2): a note's unsaved text, kept outside the screen until it
// is on disk.
//
// The note editor used to drop its pending 600 ms debounce when it unmounted, so text
// typed just before leaving was lost (a known gap since v0.11), and a save that failed
// left the text only in a WebView that was about to disappear. Now:
//   - The editor puts every body snapshot here as it takes it, and the title field puts
//     its draft here as the user types. Both stay until a save of that exact revision
//     succeeds.
//   - An editor that unmounts saves what is here at once (`trackSave`), instead of
//     dropping it. A save that fails leaves the draft here for the next mount.
//   - Round 7 (review N4): a kept body remembers the stored body it was typed over
//     (`base`). When the note opens again and the stored body is no longer that one (a
//     sync brought a newer edit meanwhile), the draft is not applied or saved over it: it
//     is set aside (`openBody`) and the screen offers it to the user.
//   - `whenClosed` is what a phone restore waits for: no editor of the note mounted, no
//     save of it still running, and nothing unsaved.
//   - Round 7 (review N5): an entry with nothing in it is deleted, so the map holds only
//     notes that are open or have unsaved text.
//
// Pure JS, so jest drives it directly.

import { titleToWrite } from './note-title-draft';

interface Draft {
  /** Unsaved body (serialized editor JSON), its revision, and the stored body it was
   *  typed over (null when that was not known). */
  body: { content: string; rev: number; base: string | null } | null;
  /** A kept body that no longer applies to the stored note; offered, never auto-saved. */
  setAside: string | null;
  /** The stored body as the open editor last knew it (at mount, then after each save). */
  persisted: string | null;
  /** Unsaved title text, '' meaning "no title". */
  title: { value: string; rev: number } | null;
  /** The stored title as the open screen last knew it (at mount, then after each save). */
  persistedTitle: string | null;
  /** Title writes, one at a time (round 8, R6-4). */
  titleChain: Promise<void>;
  /** The open editors' close handshakes (round 8, R6-2). */
  flushers: Set<Flusher>;
  mounted: number;
  saving: number;
  /** An editor closed while its WebView never answered for the body, so text may have
   *  been lost; `whenClosed` says "unsaved" until the note is opened again. */
  unreadable: boolean;
}

export type ClosedState = 'clean' | 'unsaved';

/** What an open editor registers so others can ask it to save before it closes. */
export interface Flusher {
  isDirty: () => boolean;
  flush: () => Promise<boolean>;
}

export function createNoteDrafts() {
  const notes = new Map<string, Draft>();
  const waiters = new Map<string, ((state: ClosedState) => void)[]>();
  let rev = 0;

  function draft(noteId: string): Draft {
    let d = notes.get(noteId);
    if (!d) {
      d = {
        body: null,
        setAside: null,
        persisted: null,
        title: null,
        persistedTitle: null,
        titleChain: Promise.resolve(),
        flushers: new Set(),
        mounted: 0,
        saving: 0,
        unreadable: false,
      };
      notes.set(noteId, d);
    }
    return d;
  }

  function closedState(d: Draft | undefined): ClosedState {
    return d && (d.body || d.title || d.unreadable) ? 'unsaved' : 'clean';
  }

  /** Delete an entry that holds nothing (N5). */
  function prune(noteId: string): void {
    const d = notes.get(noteId);
    if (!d || waiters.has(noteId)) return;
    if (d.mounted || d.saving || d.body || d.setAside || d.title || d.unreadable || d.flushers.size) return;
    notes.delete(noteId);
  }

  function settle(noteId: string): void {
    const d = notes.get(noteId);
    if (d && (d.mounted > 0 || d.saving > 0)) return;
    const list = waiters.get(noteId);
    if (list) {
      waiters.delete(noteId);
      const state = closedState(d);
      list.forEach((resolve) => {
        resolve(state);
      });
    }
    prune(noteId);
  }

  async function trackSave<T>(noteId: string, save: Promise<T>): Promise<T> {
    draft(noteId).saving += 1;
    try {
      return await save;
    } finally {
      draft(noteId).saving -= 1;
      settle(noteId);
    }
  }

  return {
    /** An editor of the note mounted. Returns its unmount. */
    mount(noteId: string): () => void {
      const d = draft(noteId);
      d.mounted += 1;
      // Opened again: whatever the dead WebView held is gone; this editor starts over.
      d.unreadable = false;
      let done = false;
      return () => {
        if (done) return;
        done = true;
        draft(noteId).mounted -= 1;
        settle(noteId);
      };
    },

    /**
     * The editor is opening on `stored` (the body in the database). Returns the body to
     * start from: a kept draft typed over this same stored body, else `stored`. A kept
     * draft typed over a different body is set aside (`setAsideBody`) instead of being
     * applied, so it can never silently replace a newer edit.
     */
    openBody(noteId: string, stored: string | null): string | null {
      const d = draft(noteId);
      d.persisted = stored;
      const kept = d.body;
      if (!kept) return stored;
      if (kept.base === stored) return kept.content;
      d.setAside = kept.content;
      d.body = null;
      return stored;
    },

    setBody(noteId: string, content: string): number {
      rev += 1;
      const d = draft(noteId);
      d.body = { content, rev, base: d.persisted };
      return rev;
    },

    /**
     * Round 8 (R6-1): a body the editor read after it closed and made its final save. Never
     * saved; set aside to offer on the next mount when it differs from the stored body.
     */
    offerLate(noteId: string, content: string): void {
      const d = draft(noteId);
      if (content !== d.persisted) d.setAside = content;
    },

    /** An open editor's close handshake (round 8, R6-2). Returns its unregister. */
    registerFlush(noteId: string, flusher: Flusher): () => void {
      draft(noteId).flushers.add(flusher);
      return () => {
        notes.get(noteId)?.flushers.delete(flusher);
        prune(noteId);
      };
    },

    /** Whether an open editor of the note has text that is not on disk yet. */
    hasOpenWork(noteId: string): boolean {
      const d = notes.get(noteId);
      if (!d) return false;
      for (const f of d.flushers) if (f.isDirty()) return true;
      return false;
    },

    /** Ask every open editor of the note to read and save its latest text now, while it
     *  is still mounted. Resolves true when all of them got everything onto disk. */
    async flushOpen(noteId: string): Promise<boolean> {
      const d = notes.get(noteId);
      if (!d || d.flushers.size === 0) return true;
      const results = await Promise.all([...d.flushers].map((f) => f.flush().catch(() => false)));
      return results.every(Boolean);
    },

    /** The title field opened on `stored`. */
    openTitle(noteId: string, stored: string | null): void {
      draft(noteId).persistedTitle = stored;
    },

    /**
     * Save the newest title draft (round 8, R6-4). Title writes run one at a time per note,
     * and each reads the newest draft when its turn comes, so an older title can never land
     * after a newer one. Counted by `whenClosed`. Resolves false when the write failed (the
     * draft stays for the next try).
     */
    saveTitle(noteId: string, write: (title: string | null) => Promise<void>): Promise<boolean> {
      const d = draft(noteId);
      let ok = true;
      const turn = d.titleChain.then(async () => {
        const t = notes.get(noteId)?.title;
        if (!t) return;
        const current = draft(noteId);
        const next = titleToWrite(t.value, current.persistedTitle);
        if (!next.write) {
          if (current.title?.rev === t.rev) current.title = null;
          return;
        }
        try {
          await write(next.title);
          const after = draft(noteId);
          after.persistedTitle = next.title;
          if (after.title?.rev === t.rev) after.title = null;
        } catch {
          ok = false;
        }
      });
      d.titleChain = turn;
      return trackSave(noteId, turn).then(() => ok);
    },

    setTitle(noteId: string, value: string): number {
      rev += 1;
      draft(noteId).title = { value, rev };
      return rev;
    },

    unsavedBody(noteId: string): { content: string; rev: number } | null {
      return notes.get(noteId)?.body ?? null;
    },

    unsavedTitle(noteId: string): { value: string; rev: number } | null {
      return notes.get(noteId)?.title ?? null;
    },

    /**
     * Round 10: keep the phone's own body aside after the desktop's row replaced it (a 409
     * the user resolved with "Take the desktop's version"). The next mount offers it with
     * "Use earlier text / Discard".
     */
    keepAside(noteId: string, content: string): void {
      draft(noteId).setAside = content;
    },

    /** A kept body set aside because the note changed since (see `openBody`). */
    setAsideBody(noteId: string): string | null {
      return notes.get(noteId)?.setAside ?? null;
    },

    /** The user chose what to do with the set-aside body (used it, or discarded it). */
    clearSetAside(noteId: string): void {
      const d = notes.get(noteId);
      if (d) d.setAside = null;
      prune(noteId);
    },

    /** A save of `rev` (body `content`) succeeded: that is now the stored body; drop the
     *  draft unless something newer arrived since. */
    bodySaved(noteId: string, savedRev: number, content: string): void {
      const d = draft(noteId);
      d.persisted = content;
      if (d.body?.rev === savedRev) d.body = null;
      prune(noteId);
    },

    titleSaved(noteId: string, savedRev: number): void {
      const d = notes.get(noteId);
      if (d?.title?.rev === savedRev) d.title = null;
      prune(noteId);
    },

    /** The closing editor's last read of its body never answered. */
    markUnreadable(noteId: string): void {
      draft(noteId).unreadable = true;
    },

    /** Count a save as running until `save` settles, so `whenClosed` waits for it. */
    trackSave,

    /** Resolves once no editor of the note is mounted and no save of it runs. */
    whenClosed(noteId: string): Promise<ClosedState> {
      const d = notes.get(noteId);
      if (!d || (d.mounted === 0 && d.saving === 0)) return Promise.resolve(closedState(d));
      return new Promise((resolve) => {
        const list = waiters.get(noteId) ?? [];
        list.push(resolve);
        waiters.set(noteId, list);
      });
    },

    /** Entries held (tests: N5). */
    size(): number {
      return notes.size;
    },
  };
}

export type NoteDrafts = ReturnType<typeof createNoteDrafts>;

/** The app's one store. Tests make their own with `createNoteDrafts`. */
export const noteDrafts = createNoteDrafts();
