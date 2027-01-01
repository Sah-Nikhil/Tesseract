import { useSyncExternalStore } from 'react';
import { router } from 'expo-router';

// v0.46: the way from the first run into the app. The animation is drawn over the navigator
// (`components/onboarding/entering.tsx`, mounted in the root layout), because the page that starts it
// is replaced halfway through. This store is how that page starts it.

/**
 * From the first run into the app, leaving nothing behind it. A phone that reconnects can have its old
 * tabs still open under this page, and two sets of tabs would mean two recorders (only one may be mounted).
 */
export function enterApp(): void {
  if (router.canDismiss()) router.dismissAll();
  router.replace('/(tabs)');
}

/** Where the logo is on the page, in window coordinates: its middle, and its height. */
export interface EnteringFrom {
  x: number;
  y: number;
  height: number;
}

let from: EnteringFrom | null = null;
const listeners = new Set<() => void>();

function set(next: EnteringFrom | null): void {
  from = next;
  for (const l of listeners) l();
}

export const startEntering = (at: EnteringFrom): void => set(at);
export const endEntering = (): void => set(null);

export function useEntering(): EnteringFrom | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    () => from,
    () => from,
  );
}
