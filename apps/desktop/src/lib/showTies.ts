import { useSyncExternalStore } from "react";

/** v0.44: "Show ties" on the Inbox. On unless switched off, and kept on this computer, like the
 *  canvas lock (`canvasLock.ts`). Off, a click on a card or a box picks nothing. */
const STORAGE_KEY = "tesseract-show-ties";

const listeners = new Set<() => void>();
let shown = localStorage.getItem(STORAGE_KEY) !== "0";

const isShown = () => shown;

export function setShowTies(on: boolean): void {
  shown = on;
  localStorage.setItem(STORAGE_KEY, on ? "1" : "0");
  listeners.forEach((fn) => fn());
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export const useShowTies = (): boolean => useSyncExternalStore(subscribe, isShown);
