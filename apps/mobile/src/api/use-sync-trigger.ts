import { useEffect } from 'react';
import { AppState } from 'react-native';

import { runSync } from './sync';

const SYNC_INTERVAL_MS = 60_000;

/**
 * The sync engine's automatic triggers (mirrors `_layout.tsx`'s
 * `usePipelineForegroundTrigger` for the AI pipeline): on mount (app launch),
 * on every background→active transition, and a 60s interval while the app is
 * foregrounded. The third trigger — right after each capture — stays wired in
 * the Capture Stream screen itself. Failures are swallowed here: `needs_push`
 * rows simply wait for the next tick, and the Stream header's status line is
 * the surface that reports them.
 */
export function useSyncTrigger() {
  useEffect(() => {
    const fire = () => void runSync().catch(() => {});

    fire();
    let interval: ReturnType<typeof setInterval> | null = setInterval(fire, SYNC_INTERVAL_MS);

    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        fire();
        interval ??= setInterval(fire, SYNC_INTERVAL_MS);
      } else if (interval) {
        // Backgrounded: stop the timer — iOS/Android suspend JS anyway, but a
        // cleared timer can't pile up missed ticks to fire all at once on resume.
        clearInterval(interval);
        interval = null;
      }
    });

    return () => {
      sub.remove();
      if (interval) clearInterval(interval);
    };
  }, []);
}
