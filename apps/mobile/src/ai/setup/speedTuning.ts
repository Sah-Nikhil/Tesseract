// One-tap AI setup, plan step 6 (decided 2026-12-06): learn this phone's real transcription
// speed from its own ordinary memos and, when that speed means a different model fits the
// user's Fast / Balanced / Accurate position, *offer* the switch. Never switch on its own and
// never run a benchmark: the only input is the timing every transcription already records
// (`pipelineTimings.ts`).
//
// Pure, no native imports, so jest drives every rule. `speedOffer.ts` binds it to the timing log,
// the device check and the setup store.

import {
  correctForObservedSpeed,
  DEFAULT_SPEECH_LANGUAGES,
  parseSpeechLanguages,
  WHISPER_TURBO_ID,
  type ObservedSpeechSpeed,
  type SpeechCandidate,
  type SpeechDeviceProfile,
  type SpeechMeasurement,
  type SpeechPick,
  type SpeechPolicy,
  type SpeechPreference,
  type SpeedCorrection,
} from '@tesseract/shared';

import type { PipelineTiming } from '../pipelineTimings';
import type { SetupOffer, SetupOfferResult } from './modelOffer';
import type { MemoSpeedRecord, SetupState, SpeedCalibration, SpeedOfferDecline } from './setupState';

/**
 * The rules' numbers. Starting points like `SPEECH_POLICY`'s, chosen for these reasons:
 *
 * - `minMemos` 3: one memo can be an outlier (a background app, a cold flash cache); the median
 *   of three already ignores one bad run, and three ordinary memos is a day or two of use.
 * - `maxMemos` 10: the newest ten only, so the figure follows the phone as it is now (an OS
 *   update, a battery-saver habit) and not as it was weeks ago. The log keeps ~20 memos.
 * - `minAudioSeconds` 15: lab speeds (`computeRtfFull`) are full-window figures; a memo of 14 s
 *   or less runs with a shorter window (`whisperWindow.ts`) and computes faster per second of
 *   audio, so it would make the phone look quicker than the lab figure means.
 * - `maxThermalStatus` 1 (light): from moderate throttling up, Android slows the CPU on
 *   purpose, and that run says nothing about the phone's normal speed.
 * - `waitBand` 0.25: a measured wait within ±25% of a same-model lab estimate (inclusive: 0.75 to
 *   1.25 times it, the same distance either way) is the same speed within memo-to-memo noise;
 *   only outside it does a lab-based choice get second-guessed. The same band decides whether a
 *   declined suggestion has changed enough to ask again.
 */
export const SPEED_TUNING = {
  minMemos: 3,
  maxMemos: 10,
  minAudioSeconds: 15,
  maxThermalStatus: 1,
  waitBand: 0.25,
} as const;

/** One ordinary memo's transcription, as the speed learning counts it. */
export interface MemoSpeedSample {
  memoId: string;
  finishedAt: number;
  loadMs: number;
  computeMs: number;
  audioSeconds: number;
}

/**
 * The ordinary memos `modelId` transcribed, newest first, at most `maxMemos`. Kept: transcribe
 * steps of that model (a record from before setup has no model id and ran large-v3-turbo), with
 * the full window (`audioCtx` 0 or absent), at least `minAudioSeconds` of audio, positive load
 * and compute, not a trial or its fallback, and not under moderate or worse thermal throttling.
 * Lab benchmark runs never reach the log (they call `runWhisper`, not `transcribeAudio`). One
 * sample per memo: the newest.
 *
 * Only memos decoded in exactly `languages` count (`TranscribeDetail.languages`, the memo's
 * capture languages): one forced language and several detected (`'auto'`) are different decode
 * work, so a speed measured under one set says nothing about another. A record without the
 * field (before it was recorded) reads as English, the same rule as a memo with NULL
 * `speech_languages`: every memo before ADR-0060 decoded in English.
 *
 * v0.40: a memo decoded in pieces (`TranscribeDetail.pieces`) counts like any other. It loads the
 * model once and its `computeMs` is the decodes alone, so its compute per audio second is that of
 * pieces of ten to twenty seconds, nearer to the lab's clips than one pass over a long memo was.
 */
export function memoSpeedSamples(
  timings: readonly PipelineTiming[],
  modelId: string,
  languages: readonly string[] = DEFAULT_SPEECH_LANGUAGES,
): MemoSpeedSample[] {
  const scope = parseSpeechLanguages(languages);
  const out: MemoSpeedSample[] = [];
  for (const t of timings) {
    if (out.length >= SPEED_TUNING.maxMemos) break;
    if (t.step !== 'transcribe') continue;
    const d = t.detail;
    if ((d.modelId ?? WHISPER_TURBO_ID) !== modelId) continue;
    if ((d.audioCtx ?? 0) !== 0) continue;
    if (!(d.audioSeconds >= SPEED_TUNING.minAudioSeconds)) continue;
    if (!(t.loadMs > 0) || !(t.computeMs > 0)) continue;
    if (d.trial === true) continue;
    // v0.37: a decode that stopped early did not do the memo's full work.
    if (d.partial === true) continue;
    // v0.37.1: two passes (a wrong-script decode and its re-decode) are not one memo's work.
    if (d.redecodedIn !== undefined) continue;
    if (typeof d.thermalStatus === 'number' && d.thermalStatus > SPEED_TUNING.maxThermalStatus) continue;
    if (!sameLanguages(parseSpeechLanguages(d.languages ?? DEFAULT_SPEECH_LANGUAGES), scope)) continue;
    if (out.some((s) => s.memoId === t.memoId)) continue;
    out.push({ memoId: t.memoId, finishedAt: t.finishedAt, loadMs: t.loadMs, computeMs: t.computeMs, audioSeconds: d.audioSeconds });
  }
  return out;
}

function median(xs: readonly number[]): number {
  const sorted = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? (sorted[mid] ?? 0) : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
}

/** The phone's speed for `modelId` from its samples: the median load and the median compute
 *  per audio second, separately, as a lab run records them. Null below `minMemos` samples. */
export function observedSpeed(samples: readonly MemoSpeedSample[], modelId: string): ObservedSpeechSpeed | null {
  if (samples.length < SPEED_TUNING.minMemos) return null;
  return {
    candidateId: modelId,
    coldLoadMs: median(samples.map((s) => s.loadMs)),
    computeRtfFull: median(samples.map((s) => s.computeMs / 1000 / s.audioSeconds)),
  };
}

export interface RankContext {
  profile: SpeechDeviceProfile;
  candidates?: readonly SpeechCandidate[];
  measurements?: readonly SpeechMeasurement[];
  policy?: SpeechPolicy;
}

type CorrectionInput = RankContext & {
  state: SetupState;
  timings: readonly PipelineTiming[];
  /** For applying setup: the slider and languages being applied. Default: the stored ones. */
  preference?: SpeechPreference;
  languages?: readonly string[];
};

export function sameLanguages(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((code, i) => code === b[i]);
}

/**
 * The stored calibration, only while it belongs to the current selection (same model and
 * `appliedAt`) and languages. Every Apply rewrites it in the same transition as the selection,
 * so outside that scope it is left over from something else and is not evidence.
 */
export function usableCalibration(state: SetupState | null): SpeedCalibration | null {
  const c = state?.speedCalibration ?? null;
  const sel = state?.selection ?? null;
  if (!c || !sel || c.speechId !== sel.speechId || c.appliedAt !== sel.appliedAt) return null;
  return sameLanguages(c.languages, state?.languages ?? []) ? c : null;
}

/**
 * Every model with at least `minMemos` ordinary memos in the log, with its measured speed, then
 * any model the (scoped) stored calibration has and the log no longer does (it is a 60-record
 * ring). A model with fresh memos always uses them, never its stored figure. A model whose file
 * was deleted keeps its figure: it measures the phone, not the file, and dropping it would let
 * the lab ranking pick that model again.
 */
export function memoObservations(timings: readonly PipelineTiming[], state: SetupState | null = null): MemoSpeedRecord[] {
  const stored = usableCalibration(state);
  const languages = state?.languages ?? DEFAULT_SPEECH_LANGUAGES;
  const ids: string[] = [];
  for (const t of timings) {
    if (t.step !== 'transcribe') continue;
    const id = t.detail.modelId ?? WHISPER_TURBO_ID;
    if (!ids.includes(id)) ids.push(id);
  }
  const fresh = ids.flatMap((id): MemoSpeedRecord[] => {
    const samples = memoSpeedSamples(timings, id, languages);
    const o = observedSpeed(samples, id);
    return o ? [{ ...o, memos: samples.length }] : [];
  });
  const kept = (stored?.observations ?? []).filter((o) => !fresh.some((f) => f.candidateId === o.candidateId));
  return [...fresh, ...kept];
}

function correctionFrom(primaryId: string, observations: readonly ObservedSpeechSpeed[], input: CorrectionInput): SpeedCorrection | null {
  const observed = observations.find((o) => o.candidateId === primaryId);
  if (!observed) return null;
  return correctForObservedSpeed({
    preference: input.preference ?? input.state.preference,
    languages: input.languages ?? input.state.languages,
    profile: input.profile,
    candidates: input.candidates,
    measurements: input.measurements,
    policy: input.policy,
    observed,
    otherObserved: observations.filter((o) => o.candidateId !== primaryId),
  });
}

/** Whether a ratio of two waits is a change of at most ±25%, endpoints included. */
export function withinWaitBand(ratio: number): boolean {
  return ratio >= 1 - SPEED_TUNING.waitBand && ratio <= 1 + SPEED_TUNING.waitBand;
}

/**
 * The corrected pick, when it is trustworthy enough to act on; else null. It must come from
 * models measured on a phone class (`basis` 'measured'), and one of: the estimate was another
 * class's (the first choice then ignored the slider for want of a speed); the memos differ from
 * this class's own lab figure by more than `waitBand`; or another model's own memos are in the
 * re-run (the phone has measured both, so lab figures no longer decide between them).
 */
export function trustedPick(correction: SpeedCorrection | null): Extract<SpeechPick, { kind: 'selected' }> | null {
  const pick = correction?.pick;
  if (!correction || !pick || pick.kind !== 'selected' || pick.basis !== 'measured') return null;
  const trusted =
    correction.estimateSource === 'similar-phones' || !withinWaitBand(correction.factor) || correction.memoModels.length > 1;
  return trusted ? pick : null;
}

export interface MemoTunedPick {
  pick: Extract<SpeechPick, { kind: 'selected' }>;
  /** The memo speeds behind it, for `speedCalibrated` to keep beyond the timing log. */
  observations: MemoSpeedRecord[];
}

/**
 * The memo-corrected pick `applySetup` uses in place of the lab ranking, or null to rank on the
 * lab figures as before. Measured from the active model's memos, else (right after a switch,
 * before the new model has `minMemos` of its own) the previous model's, else any model the log
 * or the stored calibration has. Stored figures count too (`memoObservations`), so a switch the
 * user took survives the timing log forgetting the memos behind it, and a relaunch.
 */
export function memoCorrectedPick(input: CorrectionInput): MemoTunedPick | null {
  // Scoped to the languages being applied (the stored ones may be about to change).
  const observations = memoObservations(input.timings, { ...input.state, languages: [...(input.languages ?? input.state.languages)] });
  const order = [input.state.speech.activeId, input.state.speech.previousId, ...observations.map((o) => o.candidateId)];
  for (const id of order.filter((x, i): x is string => x !== null && order.indexOf(x) === i)) {
    const correction = correctionFrom(id, observations, input);
    if (!correction) continue;
    const pick = trustedPick(correction);
    return pick ? { pick, observations } : null;
  }
  return null;
}

/** What every suggested switch carries: this phone's speed (below) or a better model
 *  (`modelOffer.ts`). */
export interface OfferBase {
  /** The model suggested, and the one in use now. */
  candidateId: string;
  activeId: string;
  preference: SpeechPreference;
  languages: string[];
  /** `selection.appliedAt` the offer was worked out for; any Apply since makes it stale. */
  appliedAt: number | null;
  /** The pick behind it, ready for `applySetup`. */
  pick: Extract<SpeechPick, { kind: 'selected' }>;
}

/** A suggestion to switch, with every wait the copy shows and where each comes from. */
export interface SpeedOffer extends OfferBase {
  kind: 'speed';
  factor: number;
  /** How many memos the measurement is the median of, and when the newest finished. */
  memos: number;
  newestMemoAt: number;
  /** The model in use: what its memos took, and what the estimate said. */
  current: { waitSec: number; estimateSec: number; estimateSource: 'phone-model' | 'similar-phones' };
  /** The suggested model's wait: scaled from the memos, or its own memos' if it has some. */
  offered: { waitSec: number; source: 'your-memos' | 'scaled-from-memos' };
}

export type NoSpeedOfferReason =
  /** No model is active yet. */
  | 'no-active'
  /** A speech model is downloading or on trial: let that setup finish first. */
  | 'setup-busy'
  /** Fewer than `minMemos` ordinary memos of the active model. */
  | 'too-few-memos'
  /** No recorded lab run of the active model (today: none at all), or the re-run fit nothing. */
  | 'nothing-to-compare'
  /** The corrected ranking keeps the active model. */
  | 'same-model'
  /** The suggested model already failed to load on this phone. */
  | 'failed-before'
  /** The memos agree with this phone class's own lab figure within `waitBand`. */
  | 'within-estimate'
  /** The user turned this down and too little has changed since. */
  | 'declined';

export type SpeedOfferResult = { kind: 'offer'; offer: SpeedOffer } | { kind: 'none'; reason: NoSpeedOfferReason };

/**
 * Whether to suggest a switch now. In order:
 *
 * 1. An active model, and no speech download or trial in flight (that is a setup change still
 *    landing; its model gets its own memos first).
 * 2. At least `minMemos` ordinary memos of the active model (`memoSpeedSamples`); their median
 *    speed corrects every candidate's wait (`correctForObservedSpeed`), and the ranker re-runs
 *    with the user's slider and languages. Nothing recorded to compare with → no offer.
 * 3. The corrected ranking must name a different model, one that has not failed to load here.
 * 4. Hysteresis (`trustedPick`): when the estimate was a lab run on this phone's own class,
 *    the memos must differ from it by more than `waitBand` (±25%, inclusive), unless another model's own
 *    memos are in the re-run too. When it came from another class, the first choice ignored the
 *    slider for want of a speed (`measured-elsewhere`), so a changed ranking is enough.
 * 5. A declined offer is not shown again until setup is applied again, or `minMemos` new memos
 *    have arrived since *and* they suggest another model or move the factor outside `waitBand`
 *    of the declined one. So it is asked at most once per `minMemos` new memos.
 */
export function evaluateSpeedOffer(
  input: RankContext & { state: SetupState; timings: readonly PipelineTiming[] },
): SpeedOfferResult {
  const { state, timings } = input;
  const activeId = state.speech.activeId;
  if (!activeId) return { kind: 'none', reason: 'no-active' };
  if (state.speech.candidateId !== null || state.jobs.some((j) => j.role === 'speech')) {
    return { kind: 'none', reason: 'setup-busy' };
  }
  const samples = memoSpeedSamples(timings, activeId, state.languages);
  if (!observedSpeed(samples, activeId)) return { kind: 'none', reason: 'too-few-memos' };
  const correction = correctionFrom(activeId, memoObservations(timings, state), input);
  const pick = correction?.pick;
  if (!correction || !pick || pick.kind !== 'selected' || pick.basis !== 'measured') {
    return { kind: 'none', reason: 'nothing-to-compare' };
  }
  if (pick.candidateId === activeId) return { kind: 'none', reason: 'same-model' };
  if (state.speech.failedIds.includes(pick.candidateId)) return { kind: 'none', reason: 'failed-before' };
  if (!trustedPick(correction)) return { kind: 'none', reason: 'within-estimate' };

  const newestMemoAt = Math.max(...samples.map((s) => s.finishedAt));
  const declined = state.speedOfferDeclined;
  if (declined && declined.appliedAt === (state.selection?.appliedAt ?? null)) {
    const newMemos = samples.filter((s) => s.finishedAt > declined.newestMemoAt).length;
    const changed = pick.candidateId !== declined.candidateId || !withinWaitBand(correction.factor / declined.factor);
    if (newMemos < SPEED_TUNING.minMemos || !changed) return { kind: 'none', reason: 'declined' };
  }

  return {
    kind: 'offer',
    offer: {
      kind: 'speed',
      candidateId: pick.candidateId,
      activeId,
      preference: state.preference,
      languages: [...state.languages],
      appliedAt: state.selection?.appliedAt ?? null,
      factor: correction.factor,
      memos: samples.length,
      newestMemoAt,
      current: {
        waitSec: correction.observedWaitSec,
        estimateSec: correction.estimatedWaitSec,
        estimateSource: correction.estimateSource,
      },
      offered: correction.waits[pick.candidateId] ?? { waitSec: (pick.expectedWaitMs ?? 0) / 1000, source: 'scaled-from-memos' },
      pick,
    },
  };
}

/** What to remember when the user turns an offer down. */
/** What to remember when the user turns down the offer the tapped card was rendered from. Its
 *  own `appliedAt`, not the current one: a card left over from before an Apply declines nothing
 *  that is offered now. */
export function declineFor(offer: SpeedOffer, now: number): SpeedOfferDecline {
  return {
    candidateId: offer.candidateId,
    factor: offer.factor,
    newestMemoAt: offer.newestMemoAt,
    appliedAt: offer.appliedAt,
    declinedAt: now,
  };
}

/** Whether two offers are the same suggestion (the card shown is the one in the store). */
export function sameOffer(a: SetupOffer | null, b: SetupOffer | null): boolean {
  return (
    a !== null &&
    b !== null &&
    a.kind === b.kind &&
    a.candidateId === b.candidateId &&
    a.activeId === b.activeId &&
    (a.kind !== 'speed' || b.kind !== 'speed' || a.newestMemoAt === b.newestMemoAt) &&
    a.appliedAt === b.appliedAt &&
    a.preference === b.preference &&
    sameLanguages(a.languages, b.languages)
  );
}

/** What the "Switch to …" button names: the offer as it was shown. */
export interface SpeedOfferTarget {
  candidateId: string;
  activeId: string;
  preference: SpeechPreference;
  languages: readonly string[];
  appliedAt: number | null;
}

export function offerTarget(offer: OfferBase): SpeedOfferTarget {
  return {
    candidateId: offer.candidateId,
    activeId: offer.activeId,
    preference: offer.preference,
    languages: [...offer.languages],
    appliedAt: offer.appliedAt,
  };
}

export type SpeedOfferConfirmation =
  | { kind: 'apply'; pick: Extract<SpeechPick, { kind: 'selected' }> }
  /** The suggestion is no longer the one tapped: show `offer` (or none) and wait for a new tap. */
  | { kind: 'changed'; offer: SetupOffer | null };

/**
 * The tap on "Switch to X" is re-checked against a fresh evaluation inside setup's serialized
 * apply. Only the very same suggestion — same model, same model in use, same slider and
 * languages — is applied, and then exactly X. Anything else (new memos moved it, storage or a
 * download changed eligibility, setup changed) is shown afresh and needs another tap.
 */
export function confirmSpeedOffer(target: SpeedOfferTarget, fresh: SetupOfferResult): SpeedOfferConfirmation {
  if (fresh.kind !== 'offer') return { kind: 'changed', offer: null };
  const o = fresh.offer;
  const same =
    o.candidateId === target.candidateId &&
    o.activeId === target.activeId &&
    o.preference === target.preference &&
    sameLanguages(o.languages, target.languages) &&
    o.appliedAt === target.appliedAt &&
    o.pick.candidateId === target.candidateId;
  return same ? { kind: 'apply', pick: o.pick } : { kind: 'changed', offer: o };
}
