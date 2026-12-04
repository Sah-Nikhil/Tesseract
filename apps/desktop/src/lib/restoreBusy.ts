// v0.35 re-check (R2): while a version restore is between "save the editor" and "editor
// back on screen", nothing may replace the Note on screen. Selecting another Note,
// opening something from Ctrl+K or the rail, or leaving the screen would unmount the
// editor whose save the restore is waiting on — and a failed save would then have no
// editor left to keep its draft in.
//
// The Notes screen blocks its own entry points and draws a modal busy layer (which also
// silences every global shortcut: `use-shortcuts.ts`'s `modalOpen`). This flag is for
// the one thing outside that screen that can still change it: `App.tsx`'s route stack.

let busyNoteId: string | null = null;
// v0.36 fix round 5: observable, so an editor that ignored a phone row while a restore ran
// looks at it again when the restore ends without remounting it (a failed final save).
const listeners = new Set<() => void>();

/** The Note a restore is working on, or null. */
export function restoreBusyNoteId(): string | null {
  return busyNoteId;
}

export function setRestoreBusy(noteId: string | null): void {
  if (busyNoteId === noteId) return;
  busyNoteId = noteId;
  for (const l of listeners) l();
}

/** Called whenever the busy note changes; returns its unsubscribe. */
export function subscribeRestoreBusy(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

// v0.36 fix round 8 (review r7, P2-1): a note held closed after a restore gave up waiting —
// a save of it is still running (the editor was already taken away), or the restore command
// hasn't answered. The rest of the app is usable again; only this note stays closed (the
// Notes screen shows a placeholder, a Canvas card won't open) until that write settles, so
// nothing typed on the old text can race it.
// Fix round 16 (full pass B, P2-2): counted, one per hold, so one operation letting go of the
// note can never release another one that still holds it.
const held = new Map<string, number>();
let heldVersion = 0;

export function holdNote(noteId: string): void {
  held.set(noteId, (held.get(noteId) ?? 0) + 1);
  heldVersion++;
  for (const l of listeners) l();
}

/** Let go of one hold; the note reopens only when none is left. */
export function releaseHeldNote(noteId: string): void {
  const n = held.get(noteId);
  if (n === undefined) return;
  if (n > 1) held.set(noteId, n - 1);
  else held.delete(noteId);
  heldVersion++;
  for (const l of listeners) l();
}

/** Closed for any reason: a restore's hold or writes still in flight (fix round 20). */
export function isNoteHeld(noteId: string): boolean {
  return held.has(noteId) || writing.has(noteId);
}

/** Fix round 20: held by a restore (or a save a restore gave up waiting for) — not merely by
 *  writes a left editor still has in flight, which a new restore waits for itself. */
export function isNoteHeldByRestore(noteId: string): boolean {
  return held.has(noteId);
}

// Fix round 20 (review r19, P2): writes a left editor or closed card still has in flight (saves,
// keeps) keep its note closed ("Still saving this note…") until they settle, so no editor opens on
// a body one of them is about to replace. Counted separately from restore holds: a restore of
// the note is not refused for them (it waits for tracked writes itself).
const writing = new Map<string, number>();

export function holdNoteWhile(noteId: string, work: Promise<unknown>): void {
  writing.set(noteId, (writing.get(noteId) ?? 0) + 1);
  heldVersion++;
  for (const l of listeners) l();
  const release = () => {
    const n = writing.get(noteId) ?? 0;
    if (n > 1) writing.set(noteId, n - 1);
    else writing.delete(noteId);
    heldVersion++;
    for (const l of listeners) l();
  };
  void work.then(release, release);
}

/** Changes whenever the held set does (for `useSyncExternalStore`). */
export function heldNotesVersion(): number {
  return heldVersion;
}
