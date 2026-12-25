import { useEffect, useSyncExternalStore } from "react";
import type { MainView } from "./api";

/**
 * v0.43: the way from first run into the app. FirstRun unmounts once the Vault exists, so the
 * animation between them lives beside App (`main.tsx`) and is told about it here.
 *
 * - `fade`: first run is still on screen and fading. App keeps it there.
 * - `logo`: an opaque cover with the logo. The app loads behind it.
 * - `reveal`: the cover fades and the app is usable.
 */
export type EnteringPhase = "fade" | "logo" | "reveal";
export interface Entering {
  phase: EnteringPhase;
  /** The logo on first run's last page, in window pixels: its centre and height. */
  from: { x: number; y: number; h: number };
  /** The view behind it, whose empty ground the cube brings along. */
  view: MainView;
}

let state: Entering | null = null;
const listeners = new Set<() => void>();
const subscribe = (cb: () => void) => {
  listeners.add(cb);
  return () => void listeners.delete(cb);
};

export function setEntering(next: Entering | null): void {
  state = next;
  for (const l of listeners) l();
}
export const getEntering = () => state;
export const useEntering = () => useSyncExternalStore(subscribe, getEntering);

/** Runs `then` once the app is on screen and nothing covers it. */
let whenDone: (() => void)[] = [];
let onScreen = false;
export function afterEntering(then: () => void): void {
  whenDone.push(then);
  if (onScreen) flush();
}
function flush() {
  const due = whenDone;
  whenDone = [];
  for (const f of due) f();
}
/** App's main layout mounts this after its Toaster, which only hears toasts from then on. */
export function AppOnScreen(): null {
  const clear = useEntering() === null;
  useEffect(() => {
    if (!clear) return;
    onScreen = true;
    flush();
    return () => {
      onScreen = false;
    };
  }, [clear]);
  return null;
}

export const reducedMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
