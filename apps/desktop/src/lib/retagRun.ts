import { useSyncExternalStore } from "react";

/**
 * v0.31.1: whether "Rebuild AI tags" is running, kept outside the Settings screen.
 *
 * It was component state: leave Settings mid-rebuild and come back, and the button
 * read "Rebuild" again while the rebuild went on, so a second click was answered by a
 * red "Re-tag failed: sync already running". The promise outlives the screen; this
 * flag now does too.
 */
let running = false;
const listeners = new Set<() => void>();

export const retagRun = {
  get: (): boolean => running,
  set: (value: boolean): void => {
    running = value;
    for (const l of listeners) l();
  },
  subscribe: (l: () => void): (() => void) => {
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  },
};

export function useRetagRunning(): boolean {
  return useSyncExternalStore(retagRun.subscribe, retagRun.get);
}

/** The backend refuses a rebuild while a Sync (or another rebuild) holds the lock. */
export function isAlreadyRunning(err: unknown): boolean {
  return /already running/i.test(String(err));
}
