// v0.40 (user decision, 2026-12-24): tell a phone that is already set up when a better speech model
// exists for the user's languages. Without this only a phone whose memos ran more than 25 % off the
// lab's speed heard of one (`speedTuning.trustedPick`), so most would never have learned of
// SraVaani 1.5. It only suggests: nothing downloads until the user taps Switch.
//
// Pure, no native imports. `speedOffer.ts` binds it where the speed suggestion already runs: when a
// screen showing setup status opens, never at launch. Both kinds share one card, one slot in the
// store and one way to be accepted (`applyPlan.commitApply`).

import { rankSpeechModels, speechCandidate, speechModelError, type SpeechPick, type SpeechPreference } from '@tesseract/shared';

import type { PipelineTiming } from '../pipelineTimings';
import type { ModelOfferDecline, SetupState } from './setupState';
import {
  evaluateSpeedOffer,
  memoCorrectedPick,
  type MemoTunedPick,
  type NoSpeedOfferReason,
  type OfferBase,
  type RankContext,
  type SpeedOffer,
} from './speedTuning';

/** A better model for the user's languages. Needs no memos of its own. */
export interface ModelOffer extends OfferBase {
  kind: 'model';
  /** Why it is offered. `fewer-errors`: what it gets fewer words wrong in, and anything it gets more
   *  wrong in although it is ahead over all of it, as error keys (`hi`, `en-IN`); only recordings both
   *  models were measured on are named. `newer-version`: it replaces the model in use and nothing is
   *  claimed about accuracy. */
  why: { kind: 'fewer-errors'; better: string[]; worse: string[] } | { kind: 'newer-version' };
}

export type SetupOffer = SpeedOffer | ModelOffer;

export type NoModelOfferReason =
  /** Setup was never applied, or no model is in use yet. */
  | 'no-setup'
  /** The desktop transcribes: this phone would download a model it does not use. */
  | 'desktop-transcribes'
  /** A speech model is downloading or on trial. */
  | 'setup-busy'
  /** Setup's own choice for this slider and these languages is the model in use. */
  | 'same-model'
  /** Setup already chose it and the user cancelled the download: Apply brings it back. */
  | 'already-chosen'
  /** Nothing measured to go by: setup falls back to its default model, or a model has no error. */
  | 'nothing-to-compare'
  | 'failed-before'
  | 'declined'
  /** Another model, but no better in these languages on recordings both were measured on. */
  | 'not-better'
  /** Hindi is shown in Devanagari, and Hindi word error is counted in Latin letters: the order can turn
   *  round (SraVaani 1.5 and Nemotron do), so nothing is suggested. */
  | 'devanagari';

export type SetupOfferResult =
  | { kind: 'offer'; offer: SetupOffer }
  | { kind: 'none'; reason: NoSpeedOfferReason | NoModelOfferReason };

export type OfferInput = RankContext & {
  state: SetupState;
  timings: readonly PipelineTiming[];
  /** The user reads Hindi transcripts in Devanagari. */
  devanagari?: boolean;
};

/**
 * What Apply chooses for a slider and languages: the memo-corrected pick when the rules trust it,
 * else the lab ranking. Apply and the better-model card both ask here, so they cannot disagree.
 */
export function setupPick(
  input: OfferInput & { preference?: SpeechPreference; languages?: readonly string[] },
): { pick: SpeechPick; tuned: MemoTunedPick | null } {
  const { state, profile, candidates, measurements, policy } = input;
  const tuned = memoCorrectedPick(input);
  const pick =
    tuned?.pick ??
    rankSpeechModels({
      preference: input.preference ?? state.preference,
      languages: input.languages ?? state.languages,
      profile,
      candidates,
      measurements,
      policy,
    });
  return { pick, tuned };
}

/** Whether "Keep …" was tapped on this model since setup was last applied, on either card. */
function keptAgainst(candidateId: string, declines: readonly Pick<ModelOfferDecline, 'candidateId' | 'appliedAt'>[], state: SetupState): boolean {
  return declines.some((d) => d.candidateId === candidateId && d.appliedAt === (state.selection?.appliedAt ?? null));
}

/**
 * Whether to suggest a better model now. Setup's own choice for the stored slider and languages
 * must be another model, and that model must have a lower word error in these languages than the one in use, or be a newer version of it. The model in
 * use needs a measured error too: without one there is nothing to be better than.
 *
 * A phone model nobody measured gets the card too (user, 2026-12-24): its pick is chosen for memory, and
 * a model's word error does not depend on the phone.
 */
export function evaluateModelOffer(
  input: OfferInput,
): { kind: 'offer'; offer: ModelOffer } | { kind: 'none'; reason: NoModelOfferReason } {
  const { state } = input;
  const activeId = state.speech.activeId;
  if (!activeId || !state.selection) return { kind: 'none', reason: 'no-setup' };
  if (state.selection.mode === 'desktop') return { kind: 'none', reason: 'desktop-transcribes' };
  if (state.speech.candidateId !== null || state.jobs.some((j) => j.role === 'speech')) return { kind: 'none', reason: 'setup-busy' };

  if (input.devanagari && state.languages.includes('hi')) return { kind: 'none', reason: 'devanagari' };

  const { pick } = setupPick(input);
  if (pick.kind !== 'selected' || pick.basis === 'unmeasured-baseline') return { kind: 'none', reason: 'nothing-to-compare' };
  const { candidateId } = pick;
  if (candidateId === activeId) return { kind: 'none', reason: 'same-model' };
  if (candidateId === state.selection.speechId) return { kind: 'none', reason: 'already-chosen' };
  if (state.speech.failedIds.includes(candidateId)) return { kind: 'none', reason: 'failed-before' };
  if (keptAgainst(candidateId, [...state.modelOffersDeclined, ...(state.speedOfferDeclined ? [state.speedOfferDeclined] : [])], state)) {
    return { kind: 'none', reason: 'declined' };
  }

  const context = { ...input, languages: state.languages };
  const mine = speechModelError(activeId, context);
  const theirs = speechModelError(candidateId, context);
  if (!mine || !theirs) return { kind: 'none', reason: 'nothing-to-compare' };
  const offered = input.candidates?.find((c) => c.id === candidateId) ?? speechCandidate(candidateId);
  const than = (sign: number) =>
    state.languages.flatMap((lang) => {
      const [a, b] = [theirs.byLanguage[lang], mine.byLanguage[lang]];
      return a && b && a.key === b.key && sign * (a.pct - b.pct) > 0 ? [a.key] : [];
    });
  const better = than(-1);
  let why: ModelOffer['why'];
  if (theirs.meanPct < mine.meanPct && better.length > 0) {
    why = { kind: 'fewer-errors', better, worse: than(1) };
  } else if (offered?.supersedes?.includes(activeId)) {
    why = { kind: 'newer-version' };
  } else {
    return { kind: 'none', reason: 'not-better' };
  }
  return {
    kind: 'offer',
    offer: {
      kind: 'model',
      candidateId,
      activeId,
      preference: state.preference,
      languages: [...state.languages],
      appliedAt: state.selection.appliedAt,
      why,
      pick,
    },
  };
}

/** The one card to show: this phone's own speed first, else a better model. A model the user
 *  kept their own over does not come back as the other kind of card. */
export function evaluateOffer(input: OfferInput): SetupOfferResult {
  const speed = evaluateSpeedOffer(input);
  if (speed.kind === 'offer') {
    return keptAgainst(speed.offer.candidateId, input.state.modelOffersDeclined, input.state) ? { kind: 'none', reason: 'declined' } : speed;
  }
  return evaluateModelOffer(input);
}
