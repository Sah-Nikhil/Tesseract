// v0.36 fix round 7 (review r6, P1-1): the desktop writes of a note's body still in flight,
// so a version restore can wait for every one of them — a save an editor sent while it
// was being unmounted, a save still queued behind another, a Canvas card's last save —
// before it writes. A save that landed after the restore would overwrite it, and Rust can't
// tell it from an edit (`v0_35_a_save_after_a_restore_overwrites_it_so_the_order_matters`).

const inFlight = new Map<string, Set<Promise<unknown>>>();
/** Fix round 10 (review r9, in-scope part of P2-1): how many Rust body writes of each note
 *  have failed (a disk error, a conflict refusal). A restore that saw one fail while it waited
 *  is refused: that write's text never landed, and is kept elsewhere by its editor. */
const failures = new Map<string, number>();

/** Track `write` (a body write of `noteId`) until it settles; returns it unchanged.
 *  `command`: it is a Rust write itself (`update_object`, `keep_desktop_typing`), not a queue
 *  wrapping one, so its rejection counts as a failed write. */
export function trackNoteWrite<T>(noteId: string, write: Promise<T>, opts: { command?: boolean } = {}): Promise<T> {
  let set = inFlight.get(noteId);
  if (!set) {
    set = new Set();
    inFlight.set(noteId, set);
  }
  set.add(write);
  const done = () => {
    const s = inFlight.get(noteId);
    s?.delete(write);
    if (s && s.size === 0) inFlight.delete(noteId);
  };
  write.then(done, () => {
    if (opts.command) failures.set(noteId, (failures.get(noteId) ?? 0) + 1);
    done();
  });
  return write;
}

/** Resolves once no tracked write of `noteId` is in flight (whatever their outcome),
 *  including writes started while it waits. Fix round 8 (review r7, P2-1): rejects
 *  (`NoteWritesStillRunning`) when they haven't all settled within `timeoutMs`, or after
 *  `maxRounds` waves of new writes — never returns as if they had. */
export async function settleNoteWrites(noteId: string, timeoutMs = Infinity, maxRounds = 50): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (let round = 0; round < maxRounds; round++) {
    const set = inFlight.get(noteId);
    if (!set || set.size === 0) return;
    const wave = Promise.allSettled([...set]).then(() => "settled" as const);
    const left = deadline - Date.now();
    if (left <= 0) throw new NoteWritesStillRunning();
    if (left === Infinity) {
      await wave;
      continue;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<"late">((r) => (timer = setTimeout(() => r("late"), left)));
    const outcome = await Promise.race([wave, late]);
    clearTimeout(timer);
    if (outcome === "late") throw new NoteWritesStillRunning();
  }
  if ((inFlight.get(noteId)?.size ?? 0) > 0) throw new NoteWritesStillRunning();
}

/** Fix round 21 (review r20, P3-2): resolves only once no tracked write of the note is in flight,
 *  however many waves of new writes keep arriving (no round limit, no timeout) — for a hold that
 *  must not release with a write still running. */
export async function settleNoteWritesFully(noteId: string): Promise<void> {
  for (;;) {
    const set = inFlight.get(noteId);
    if (!set || set.size === 0) return;
    await Promise.allSettled([...set]);
  }
}

/** A save of the note hasn't finished in time. */
export class NoteWritesStillRunning extends Error {
  constructor() {
    super("a save of this note is still running");
    this.name = "NoteWritesStillRunning";
  }
}

/** Fix round 11 (review r10, P2-1): resolves true once no tracked write of any note is in
 *  flight — a left editor's last save, the unsaved-typing draft a failed one fell back to —
 *  or false after `timeoutMs`. A quit waits for this, so nothing is cut off by the exit. */
export async function settleAllNoteWrites(timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  for (let round = 0; round < 50; round++) {
    const all = [...inFlight.values()].flatMap((s) => [...s]);
    if (all.length === 0) return true;
    const left = deadline - Date.now();
    if (left <= 0) return false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const settled = await Promise.race([
      Promise.allSettled(all).then(() => true),
      new Promise<boolean>((r) => (timer = setTimeout(() => r(false), left))),
    ]);
    clearTimeout(timer);
    if (!settled) return false;
  }
  return [...inFlight.values()].every((s) => s.size === 0);
}

/** How many Rust body writes of `noteId` have failed so far (compare two readings). */
export function noteWriteFailures(noteId: string): number {
  return failures.get(noteId) ?? 0;
}

/** For tests: forget every tracked write (another test file's never-settling ones). */
export function forgetNoteWritesForTests(): void {
  // Fix round 12 (review r11): refuses outside tests, so no app path can clear the tracker.
  if (typeof process === "undefined" || process.env.NODE_ENV !== "test") throw new Error("tests only");
  inFlight.clear();
  failures.clear();
}

/** For tests: writes of `noteId` in flight. */
export function noteWritesInFlight(noteId: string): number {
  return inFlight.get(noteId)?.size ?? 0;
}
