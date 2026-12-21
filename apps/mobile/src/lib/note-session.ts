// v0.35 (ADR-0055 amendment 2, 2026-11-17): the per-note write gate for a phone restore.
//
// A phone restore runs only with the note's editor closed (amendment 2). Round 5 locked
// and fenced a live editor instead; that machinery is gone. What is left is one owner
// per note, outside every screen, that every writer of the note's row goes through:
//
//   - `claimRestore`: one restore per note. A second call for the same version joins the
//     first (a reopened screen); another version is refused. While a restore is claimed
//     the note screen shows "Restoring…" instead of its editor, which is what closes it.
//   - `hold`: from the restore's needs_push check to its local write. Taken only after the
//     editor is closed and its last save finished. It waits for writes already running,
//     then refuses new ones until released (always, in a `finally`).
//   - `localWrite`: every local writer of a note row (`patchLocalObject`,
//     `setBookmarkComment`) runs inside it. Refused with `NoteRestoringError` while held.
//   - `pulledWrite`: a sync pull's write of a row. Skipped while held, and skipped when
//     the page was requested before a restore changed the note (`pullStamp`), so a page
//     already on its way when the restore started can't write the pre-restore row over
//     the restored one. A skipped row asks the pull to fetch that page again next run.
//
// No timeouts live here: nothing in this file can be left waiting on a native call.
// Pure JS, so jest drives it directly.

export class NoteRestoringError extends Error {
  constructor() {
    super('this note is being restored');
  }
}

/** `hold` gave up waiting for a write that was already running (round 8, R6-5). */
export class NoteWriteStuckError extends Error {
  constructor() {
    super('a save of this note is still running');
  }
}

export class NoteBusyError extends Error {
  constructor() {
    super('another version of this note is being restored');
  }
}

interface NoteState {
  /** The restore that owns the note, from the user's confirm to its last step. */
  restore: { versionId: string; promise: Promise<unknown> } | null;
  /** Writes refused (between the restore's needs_push check and its local write). */
  held: boolean;
  /** Local and pulled writes running now; `hold` waits for them. */
  inflight: number;
  /** `seq` when a restore last changed the note locally; pages requested before it are stale. */
  changedAt: number;
}

export function createNoteWriteGate() {
  const notes = new Map<string, NoteState>();
  const listeners = new Set<() => void>();
  /** Waiters for a note's in-flight writes to reach zero. */
  const drained = new Map<string, (() => void)[]>();
  let seq = 0;

  /** Read paths never create an entry (review N5). */
  function peek(noteId: string): NoteState | undefined {
    return notes.get(noteId);
  }

  /**
   * Delete an entry with nothing in it (review N5): no restore, not held, no write
   * running, and never changed by a restore. An entry a restore changed stays, because
   * its `changedAt` keeps older pull pages out; there is one per restored note.
   */
  function prune(noteId: string): void {
    const s = notes.get(noteId);
    if (!s || s.restore || s.held || s.inflight > 0 || s.changedAt >= 0) return;
    notes.delete(noteId);
  }

  function state(noteId: string): NoteState {
    let s = notes.get(noteId);
    if (!s) {
      s = { restore: null, held: false, inflight: 0, changedAt: -1 };
      notes.set(noteId, s);
    }
    return s;
  }

  function notify(): void {
    listeners.forEach((listener) => {
      listener();
    });
  }

  function writeDone(noteId: string, s: NoteState): void {
    s.inflight -= 1;
    if (s.inflight === 0) {
      const waiters = drained.get(noteId) ?? [];
      drained.delete(noteId);
      waiters.forEach((resolve) => {
        resolve();
      });
      prune(noteId);
    }
  }

  async function run<T>(noteId: string, s: NoteState, write: () => Promise<T>): Promise<T> {
    s.inflight += 1;
    try {
      return await write();
    } finally {
      writeDone(noteId, s);
    }
  }

  return {
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    /** The restore that owns this note, or null. Screens read it to stay closed. */
    restoreOwner(noteId: string): { versionId: string; promise: Promise<unknown> } | null {
      return peek(noteId)?.restore ?? null;
    },

    isHeld(noteId: string): boolean {
      return peek(noteId)?.held ?? false;
    },

    /** Run `work` as the note's one restore (see the header). */
    claimRestore<T>(noteId: string, versionId: string, work: () => Promise<T>): Promise<T> {
      const s = state(noteId);
      if (s.restore) {
        if (s.restore.versionId === versionId) return s.restore.promise as Promise<T>;
        return Promise.reject(new NoteBusyError());
      }
      const promise = (async () => work())().finally(() => {
        s.restore = null;
        prune(noteId);
        notify();
      });
      s.restore = { versionId, promise };
      notify();
      return promise;
    },

    /**
     * Refuse new writes of the note, wait for the ones already running, run `work`, and
     * release in a `finally` whatever `work` does.
     *
     * Round 8 (R6-5): the wait for running writes is bounded by `drainDeadlineMs`. If one
     * is still running then, the hold is given up before `work` starts (nothing has been
     * checked, pushed or sent) and `NoteWriteStuckError` is thrown; the stuck write keeps
     * counting, so the next hold waits for it again. Once `work` starts there is no
     * deadline: it ends with its own bounded steps (the request time limit, the sync
     * watchdog), and a database call that never returns keeps the note held, because
     * releasing it then could let that call land on top of a later edit.
     */
    async hold<T>(noteId: string, work: () => Promise<T>, drainDeadlineMs?: number): Promise<T> {
      const s = state(noteId);
      if (s.held) throw new NoteBusyError();
      s.held = true;
      notify();
      try {
        if (s.inflight > 0) {
          let waiter: (() => void) | null = null;
          const drainedNow = new Promise<boolean>((resolve) => {
            waiter = () => resolve(true);
            const waiters = drained.get(noteId) ?? [];
            waiters.push(waiter);
            drained.set(noteId, waiters);
          });
          let timer: ReturnType<typeof setTimeout> | null = null;
          const ok =
            drainDeadlineMs === undefined
              ? await drainedNow
              : await Promise.race([
                  drainedNow,
                  new Promise<boolean>((resolve) => {
                    timer = setTimeout(() => resolve(false), drainDeadlineMs);
                  }),
                ]);
          if (timer) clearTimeout(timer);
          if (!ok) {
            const list = drained.get(noteId)?.filter((w) => w !== waiter) ?? [];
            if (list.length) drained.set(noteId, list);
            else drained.delete(noteId);
            throw new NoteWriteStuckError();
          }
        }
        return await work();
      } finally {
        s.held = false;
        prune(noteId);
        notify();
      }
    },

    /** The restore changed the note locally: pages requested before now are stale for it. */
    markChanged(noteId: string): void {
      seq += 1;
      state(noteId).changedAt = seq;
    },

    /** Entries held (tests: N5). */
    size(): number {
      return notes.size;
    },

    /** Taken when a pull page is requested; handed back to `pulledWrite`. */
    pullStamp(): number {
      return seq;
    },

    /** A local writer of a note row. `NoteRestoringError` while a restore holds it. */
    localWrite<T>(noteId: string, write: () => Promise<T>): Promise<T> {
      if (peek(noteId)?.held) return Promise.reject(new NoteRestoringError());
      return run(noteId, state(noteId), write);
    },

    /**
     * A sync push's own write of a row (the take-the-server-row after a 409). While a
     * restore holds the note, the push running is the restore's own (it runs it inside the
     * hold), so the write goes through; otherwise it counts as a running write.
     */
    syncWrite<T>(noteId: string, write: () => Promise<T>): Promise<T> {
      if (peek(noteId)?.held) return write();
      return run(noteId, state(noteId), write);
    },

    /**
     * A pull's write of a row. `{ applied: false }` (write not run) while a restore holds
     * the note, or when the page was requested before a restore changed it.
     */
    async pulledWrite<T>(
      noteId: string,
      stamp: number,
      write: () => Promise<T>,
    ): Promise<{ applied: true; value: T } | { applied: false }> {
      const s = peek(noteId);
      if (s && (s.held || s.changedAt > stamp)) return { applied: false };
      return { applied: true, value: await run(noteId, state(noteId), write) };
    },
  };
}

export type NoteWriteGate = ReturnType<typeof createNoteWriteGate>;

/**
 * One pulled row, as the sync pull stores it: through the gate, and asking for its page
 * again next run when it was skipped (the cursor moves past this page at the end of the
 * run, so a skipped row would otherwise never come back). `upsert` returns
 * `upsertFromServer`'s own "fetch this page again" flag (a Collection it lacked).
 */
export async function storePulledRow(
  gate: NoteWriteGate,
  stamp: number,
  noteId: string,
  upsert: () => Promise<boolean>,
): Promise<{ repull: boolean }> {
  const r = await gate.pulledWrite(noteId, stamp, upsert);
  return { repull: r.applied ? r.value : true };
}

/** Send a pending snapshot only while no restore has superseded it. */
export async function sendPendingSnapshot<T>(
  gate: NoteWriteGate,
  stamp: number,
  noteId: string,
  send: () => Promise<T>,
): Promise<T> {
  const result = await gate.pulledWrite(noteId, stamp, send);
  if (!result.applied) throw new Error('note changed during restore; retry sync');
  return result.value;
}

/** The app's one gate. Tests make their own with `createNoteWriteGate`. */
export const noteWriteGate = createNoteWriteGate();
