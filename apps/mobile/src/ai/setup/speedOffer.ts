import { currentHindiScript } from '@/lib/hindi-script-store';

import { getTimings, hydrateTimings } from '../timingLog';
import { checkDevice } from './deviceCheck';
import { applySetup } from './setup';
import { acceptOffer, keepOffer, type AcceptOutcome } from './offerActions';
import { evaluateOffer, type SetupOffer } from './modelOffer';
import { setupStore } from './setupStore';

// One-tap AI setup, plan step 6: binds the pure `speedTuning.ts` and `modelOffer.ts` (v0.40) to the timing log, the device
// check and the setup store. Run when a screen showing setup status opens, never at launch and
// never on its own timer: an offer only matters to someone looking at setup.

let refreshing: Promise<void> | null = null;

/** Re-derive the suggestion, a switch for speed or a better model. Never throws. */
export function refreshSpeedOffer(): Promise<void> {
  refreshing ??= (async () => {
    try {
      await setupStore.hydrated();
      await hydrateTimings();
      const { profile } = await checkDevice();
      const devanagari = (await currentHindiScript()) === 'devanagari';
      const result = evaluateOffer({ state: setupStore.get(), timings: getTimings(), profile, devanagari });
      setupStore.patchRuntime({ speedOffer: result.kind === 'offer' ? result.offer : null });
    } catch {
      // A suggestion is never worth an error: without one, setup simply offers nothing.
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

export type { AcceptOutcome };

/** "Switch to X" on the card drawn from `rendered` (`offerActions.acceptOffer`). */
export function acceptSpeedOffer(rendered: SetupOffer): Promise<AcceptOutcome> {
  return acceptOffer(rendered, {
    store: setupStore,
    apply: (target) => applySetup(target.preference, target.languages, { accept: target }),
    refresh: refreshSpeedOffer,
  });
}

/** "Keep …" on the card drawn from `rendered`; a stale card is ignored (`offerActions.keepOffer`). */
export function declineSpeedOffer(rendered: SetupOffer): void {
  keepOffer(rendered, setupStore, Date.now());
}
