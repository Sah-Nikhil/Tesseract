import { useSyncExternalStore } from "react";

/**
 * The lock beside the zoom controls: while it is on, dragging a card or a box moves the view
 * instead of the thing under the pointer. One switch for the Inbox and every canvas, kept on this
 * computer. It only guards against a slip of the hand: Sync, menus and "Locking" a box
 * (`layoutLocked`) don't read it.
 */
const STORAGE_KEY = "tesseract-canvas-locked";

const listeners = new Set<() => void>();
let locked = localStorage.getItem(STORAGE_KEY) === "1";

export function isCanvasLocked(): boolean {
  return locked;
}

export function toggleCanvasLock(): void {
  locked = !locked;
  localStorage.setItem(STORAGE_KEY, locked ? "1" : "0");
  listeners.forEach((fn) => fn());
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function useCanvasLock(): boolean {
  return useSyncExternalStore(subscribe, isCanvasLocked);
}
