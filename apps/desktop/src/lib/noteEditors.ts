// v0.36 fix round 7 (review r6, P1-1; the user's decision of 2026-11-21, "one restore
// engine, two buttons"): every open editor of a note — the Notes editor and Canvas text
// cards — registers here, by note id, so a restore of that note can lock, save and take
// away all of them, not just the one the Notes screen shows.

import type { EditorLock } from "./editorLock";

export interface OpenEditor {
  noteId: string;
  lock: EditorLock;
  /** Save everything typed so far; rejects (typing kept on screen) when that fails. */
  saveNow(): Promise<void>;
  /** Take the editor away (a Canvas card closes). The Notes editor is taken away by its
   *  screen instead (`RestoreHost`). */
  detach?(): void;
}

/** A screen that renders a note's editor and can take it off screen and put it back. */
export interface RestoreHost {
  /** Unmount the editor of `noteId`, synchronously (its unmount save is sent by return). */
  unmount(noteId: string): void;
  /** Put a fresh editor of `noteId` back, reading the caches. */
  remount(noteId: string): void;
}

const editors = new Set<OpenEditor>();
const hosts = new Set<RestoreHost>();
/** The restore in progress: an editor of its note that opens meanwhile is locked at once. */
let active: { noteId: string; token: symbol; locked: Set<OpenEditor> } | null = null;

export function registerOpenEditor(e: OpenEditor): () => void {
  editors.add(e);
  if (active && active.noteId === e.noteId) {
    e.lock.acquire(active.token);
    active.locked.add(e);
  }
  return () => {
    editors.delete(e);
  };
}

export function registerRestoreHost(h: RestoreHost): () => void {
  hosts.add(h);
  return () => {
    hosts.delete(h);
  };
}

export function openEditorsFor(noteId: string): OpenEditor[] {
  return [...editors].filter((e) => e.noteId === noteId);
}

/** Lock every editor of `noteId` (and any that opens before `endRestoreLock`) for `token`. */
export function beginRestoreLock(noteId: string, token: symbol): OpenEditor[] {
  const held = openEditorsFor(noteId);
  active = { noteId, token, locked: new Set(held) };
  for (const e of held) e.lock.acquire(token);
  return held;
}

/** Release `token` from every editor it locked. */
export function endRestoreLock(token: symbol): void {
  if (!active || active.token !== token) return;
  const { locked } = active;
  active = null;
  for (const e of locked) {
    try {
      e.lock.release(token);
    } catch {
      // An editor destroyed meanwhile.
    }
  }
}

/** Take every editor of `noteId` away: hosts unmount theirs, cards close. */
export function detachEditorsOf(noteId: string): void {
  for (const h of hosts) h.unmount(noteId);
  for (const e of openEditorsFor(noteId)) e.detach?.();
}

export function remountEditorsOf(noteId: string): void {
  for (const h of hosts) h.remount(noteId);
}
