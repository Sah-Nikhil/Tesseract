import { useEffect, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';

import { api } from './client';
import { runSync } from './sync';
import { createCommandLoop } from '@/lib/command-loop';
import { getPairingRevision, loadPairing, subscribePairing } from '@/lib/pairing-store';

/**
 * How long to wait before reconnecting after the channel errored.
 *
 * A parked request that returns normally is reconnected immediately — that is the
 * steady state, roughly one request every 25 seconds. A request that *failed* means
 * the desktop is unreachable, asleep, or not running the server, and reconnecting
 * straight into that spins a network loop for as long as the app is open.
 */
const RECONNECT_DELAY_MS = 15_000;

/**
 * v0.27 (ADR-0042) D3/D4: hold a channel open to the desktop while the app is on
 * screen, so a "Sync now" pressed on the laptop actually reaches this phone.
 *
 * Until now the traffic was one-directional — the phone polled, the desktop never
 * spoke first — so there was no way for the desktop to ask for anything, and its only
 * idea of this device was a `last_seen_at` written by its auth middleware and
 * throttled to a minute. The parked request fixes both at once: it *is* the exact
 * presence signal (the desktop knows precisely who is parked), and it is where a
 * command lands.
 *
 * **An ordinary authenticated GET that blocks, deliberately** (D4). Not SSE, which
 * React Native has no `EventSource` for; not a WebSocket, which would be a second
 * transport needing its own certificate pinning after v0.22 (ADR-0033 D8) rather
 * than riding the HTTP client that phase already has to build.
 *
 * **Foreground only**, exactly like `useSyncTrigger`'s interval. Android suspends the
 * JS thread on background, so a channel held there is a channel that is not really
 * held; abandoning it explicitly means the desktop learns this phone is gone rather
 * than waiting for a socket to rot. The honest consequence is that the desktop's
 * "Sync now" only works while the phone's app is open — which is why the desktop
 * disables that button and says so, instead of offering one that quietly does
 * nothing.
 *
 * **This hook is now only the wiring.** The ownership rule — which run may act, and
 * what happens to one that has been retired — lives in `lib/command-loop.ts`, because
 * this file imports the API client and can therefore never be reached from jest. That
 * rule had a real race in it before it was extracted and tested; see that module's
 * header, and `command-loop.test.ts`, which reports 9 concurrent runs against the
 * version that shipped first.
 */
export function useCommandChannel(enabled = true) {
  // Re-run when the stored pairing changes, the same signal `PairingGate` watches.
  // Without it an unpaired phone would sit on the pairing screen retrying a request
  // that cannot be built (`resolveBaseUrl` throws "not paired"), and a phone the
  // desktop had just revoked would keep doing it for the life of the app.
  const pairingRevision = useSyncExternalStore(
    subscribePairing,
    getPairingRevision,
    getPairingRevision,
  );

  useEffect(() => {
    if (!enabled) return;

    const loop = createCommandLoop(
      {
        isPaired: () => loadPairing().then((p) => p !== null),
        poll: (signal) => api.pollCommands(signal).then((r) => r.commands),
        // `runSync` has a module-level in-flight guard, so a command arriving during
        // the 60s interval's own run coalesces into it rather than racing a second
        // push loop over the same rows. Its failures are the sync layer's to report,
        // not this channel's — swallowing here keeps one bad run from stopping the
        // channel that would carry the next command.
        run: () => runSync().then(() => undefined).catch(() => undefined),
        delay: (ms, signal) =>
          new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, ms);
            signal.addEventListener('abort', () => {
              clearTimeout(timer);
              resolve();
            });
          }),
      },
      RECONNECT_DELAY_MS,
    );

    loop.restart();

    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') loop.restart();
      else loop.cancel();
    });

    return () => {
      loop.cancel();
      sub.remove();
    };
  }, [enabled, pairingRevision]);
}
