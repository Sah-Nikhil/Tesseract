// One-tap AI setup, plan step 6: what the suggestion card's two buttons do, over an injected
// store and apply, so jest drives them. `speedOffer.ts` binds them to the real ones.
//
// Both act on `rendered`, the offer the tapped card was drawn from, never on the store's slot:
// a refresh may have replaced the suggestion between the render and the tap.

import type { ApplyOutcome } from './applyPlan';
import { declineSpeedOffer } from './setupState';
import type { SetupStore } from './setupStore';
import { declineFor, offerTarget, sameOffer, type SpeedOffer, type SpeedOfferTarget } from './speedTuning';

export type AcceptOutcome = 'applied' | 'changed' | 'gone' | 'failed' | 'busy';

export interface AcceptDeps {
  store: Pick<SetupStore, 'runtime' | 'patchRuntime'>;
  apply: (target: SpeedOfferTarget) => Promise<ApplyOutcome>;
  /** Re-derive the suggestion (the device check and memos as they are now). */
  refresh: () => Promise<void>;
}

/**
 * "Switch to X". The card is hidden only if the store still holds this very suggestion; the
 * apply re-checks it at its commit and applies X or nothing. `changed` / `gone`: the card now
 * shows the new suggestion or none. `failed` (the device check or a write threw): the suggestion
 * is worked out again, so the card comes back if it still holds and the user can retry.
 */
export async function acceptOffer(rendered: SpeedOffer, deps: AcceptDeps): Promise<AcceptOutcome> {
  const target = offerTarget(rendered);
  if (sameOffer(deps.store.runtime().speedOffer, rendered)) deps.store.patchRuntime({ speedOffer: null });
  const outcome = await deps.apply(target);
  if (outcome === 'offer-changed') return deps.store.runtime().speedOffer ? 'changed' : 'gone';
  if (outcome === 'failed') {
    await deps.refresh();
    return 'failed';
  }
  // v0.37 (ADR-0058, 2026-12-10): memos still transcribing; nothing changed. The card comes
  // back so the user can switch once the queue is empty.
  if (outcome === 'queue-busy') {
    await deps.refresh();
    return 'busy';
  }
  return 'applied';
}

/**
 * "Keep …". A card that is no longer the current suggestion is ignored before anything is
 * written: one decline is stored at a time and it gates every suggestion until new memos
 * arrive, so recording a stale card would hide the newer one. Returns whether it was recorded.
 */
export function keepOffer(
  rendered: SpeedOffer,
  store: Pick<SetupStore, 'runtime' | 'patchRuntime' | 'update'>,
  now: number,
): boolean {
  if (!sameOffer(store.runtime().speedOffer, rendered)) return false;
  store.patchRuntime({ speedOffer: null });
  store.update((s) => declineSpeedOffer(s, declineFor(rendered, now)));
  return true;
}

/** The toast after a Switch tap, or null when the screen itself shows the result. */
export function acceptToast(outcome: AcceptOutcome): string | null {
  switch (outcome) {
    case 'changed':
      return 'Your latest memos changed the suggestion. Check it and tap again.';
    case 'gone':
      return 'Your latest memos no longer suggest a change.';
    case 'failed':
      return 'The switch could not start. The suggestion is checked again; tap it to retry.';
    case 'busy':
      return 'Memos are still transcribing — you can switch when they’re done.';
    default:
      return null;
  }
}
