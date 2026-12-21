import { getTimings, hydrateTimings } from '../timingLog';
import { checkDevice } from './deviceCheck';
import { applySetup } from './setup';
import { acceptOffer, keepOffer, type AcceptOutcome } from './offerActions';
import { setupStore } from './setupStore';
import { evaluateSpeedOffer, type SpeedOffer } from './speedTuning';

// One-tap AI setup, plan step 6: binds the pure `speedTuning.ts` to the timing log, the device
// check and the setup store. Run when a screen showing setup status opens, never at launch and
// never on its own timer: an offer only matters to someone looking at setup.

let refreshing: Promise<void> | null = null;

/** Re-derive the suggestion from the memos recorded so far. Never throws. */
export function refreshSpeedOffer(): Promise<void> {
  refreshing ??= (async () => {
    try {
      await setupStore.hydrated();
      await hydrateTimings();
      const { profile } = await checkDevice();
      const result = evaluateSpeedOffer({ state: setupStore.get(), timings: getTimings(), profile });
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
export function acceptSpeedOffer(rendered: SpeedOffer): Promise<AcceptOutcome> {
  return acceptOffer(rendered, {
    store: setupStore,
    apply: (target) => applySetup(target.preference, target.languages, { accept: target }),
    refresh: refreshSpeedOffer,
  });
}

/** "Keep …" on the card drawn from `rendered`; a stale card is ignored (`offerActions.keepOffer`). */
export function declineSpeedOffer(rendered: SpeedOffer): void {
  keepOffer(rendered, setupStore, Date.now());
}
