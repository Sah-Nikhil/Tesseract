import { useEffect } from 'react';
import { AppState } from 'react-native';

import { runPipelineQueue } from '../ai/pipeline';
import { drainShareInbox } from '../lib/share-drain';
import { getPairingSnapshot, subscribePairing } from '../lib/pairing-store';
import { justPaired } from '../lib/pairing-route';
import { onDesktopReachableAgain } from './client';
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
 *
 * `enabled` (v0.24.4) keeps the launch sync off the launch path. A sync round-trip is
 * network plus a transaction per page, and it used to fire the instant the root
 * mounted — in contention with font loading, the first screen's queries and the
 * splash's own timers. It has no deadline (that is the whole point of `needs_push`),
 * so `app/_layout.tsx` holds it until the splash is gone. Passing `false` defers the
 * interval and the AppState listener too, which is correct: neither can matter before
 * the app is on screen, and both are wired the moment it flips.
 */
export function useSyncTrigger(enabled = true) {
  useEffect(() => {
    if (!enabled) return;
    // v0.31 (ADR-0048): drain the share spool first, so a share saved while the app
    // was closed ("Wait until I open Tesseract", or a headless task Android killed)
    // goes out with this sync instead of the next one. Listing an empty spool is one
    // directory read. A failed drain never blocks the sync.
    //
    // A drained voice note is queued for `decode`, and the pipeline's own foreground
    // trigger may already have looked at an empty queue on this same resume, so a
    // drain that saved something kicks it once more (a no-op when it is running).
    const fire = () =>
      void drainShareInbox()
        .then((drained) => {
          if (drained.drained > 0) void runPipelineQueue();
        })
        .catch(() => {})
        .then(() => runSync())
        .catch(() => {});

    fire();
    let interval: ReturnType<typeof setInterval> | null = setInterval(fire, SYNC_INTERVAL_MS);

    // v0.31.1: a fresh pair or a re-pair syncs at once, instead of showing the previous
    // session's "Sync failed" until the next interval tick (`justPaired`).
    let wasPaired = getPairingSnapshot().paired;
    const unsubPairing = subscribePairing(() => {
      const paired = getPairingSnapshot().paired;
      if (justPaired(wasPaired, paired)) fire();
      wasPaired = paired;
    });

    // v0.31.8 (E): the desktop is back (usually the command channel's 15 s reconnect
    // found it), so sync now instead of waiting up to 60 s for the next tick. A run
    // already in flight absorbs it (`runSync`'s guard).
    const unsubReachable = onDesktopReachableAgain(fire);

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
      unsubReachable();
      unsubPairing();
      sub.remove();
      if (interval) clearInterval(interval);
    };
  }, [enabled]);
}
