import {
  PARAKEET_TDT_V3_Q8_0_WRN,
  WHISPER_RN_BUILD,
  WHISPER_BASE_Q5_1,
  WHISPER_SMALL_Q5_1,
  WHISPER_TURBO,
  type SpeechDeviceProfile,
  type SpeechMeasurement,
} from '@tesseract/shared';

import type { PipelineTiming } from '../pipelineTimings';
import {
  applySelection,
  declineSpeedOffer,
  INITIAL_SETUP_STATE,
  parseSetupState,
  serialiseSetupState,
  speedCalibrated,
  type SetupState,
} from './setupState';
import {
  confirmSpeedOffer,
  declineFor,
  evaluateSpeedOffer,
  memoCorrectedPick,
  offerTarget,
  withinWaitBand,
  memoSpeedSamples,
  observedSpeed,
  SPEED_TUNING,
  type SpeedOfferResult,
} from './speedTuning';

// Synthetic fixtures only: none of these figures is a measurement, and none enters
// SPEECH_MEASUREMENTS (the recorded lab rows are pinned in packages/shared).

const GiB = 2 ** 30;
const TURBO = WHISPER_TURBO.id; // slow, most accurate
const SMALL = WHISPER_SMALL_Q5_1.id; // middle
const BASE = WHISPER_BASE_Q5_1.id; // quick, least accurate
const CANDIDATES = [WHISPER_TURBO, WHISPER_SMALL_Q5_1, WHISPER_BASE_Q5_1];
const CLASS = { chip: 'qualcomm:sm7635', ramGb: 12 };

function run(id: string, waitSec: number, wer: number, hardware = CLASS): SpeechMeasurement {
  return {
    candidateId: id,
    hardware,
    device: 'fixture',
    runtime: 'whisper.rn',
    runtimeBuild: WHISPER_RN_BUILD,
    decode: 'fixture',
    samples: 'fixture',
    coldLoadMs: 0,
    computeRtfFull: waitSec / 60,
    peakRssBytes: 1 * GiB,
    werPctByLanguage: { en: wer },
    inventsWordsOnSilence: false,
    mixedHiEnWerPct: null,
    passes: { draft: true, final: true },
    record: 'fixture',
    source: 'fixture',
  };
}

// Balanced ≤ 60 s/min: small (55 s, 8%) is Balanced's model; base (15 s) is Fast's; turbo
// (120 s) is Accurate's. A phone 20% slower puts small at 66 s, over budget.
const RUNS = [run(TURBO, 120, 5), run(SMALL, 55, 8), run(BASE, 15, 12)];

const PROFILE: SpeechDeviceProfile = {
  chip: CLASS.chip,
  totalRamBytes: 11.2 * GiB,
  lowRamDevice: false,
  freeBytes: 50e9,
  runtimes: [{ runtime: 'whisper.rn', build: WHISPER_RN_BUILD }],
  installedIds: [TURBO, SMALL],
};

let seq = 0;
/** A transcribe record whose wait for one minute of audio is `waitSec` (`loadMs` of it load,
 *  2 s by default). */
function memo(
  modelId: string | undefined,
  waitSec: number,
  over: {
    audioSeconds?: number;
    loadMs?: number;
    audioCtx?: number;
    trial?: boolean;
    thermalStatus?: number;
    memoId?: string;
    finishedAt?: number;
    partial?: boolean;
    pieces?: number;
    redecodedIn?: string;
  } = {},
): PipelineTiming {
  seq += 1;
  const audioSeconds = over.audioSeconds ?? 60;
  const loadMs = over.loadMs ?? 2000;
  const computeMs = ((waitSec - loadMs / 1000) / 60) * audioSeconds * 1000;
  return {
    memoId: over.memoId ?? `m${seq}`,
    step: 'transcribe',
    finishedAt: over.finishedAt ?? seq,
    loadMs,
    computeMs,
    detail: {
      audioSeconds,
      transcriptChars: 100,
      ...(over.audioCtx !== undefined ? { audioCtx: over.audioCtx } : { audioCtx: 0 }),
      ...(modelId ? { modelId } : {}),
      ...(over.trial ? { trial: true } : {}),
      ...(over.partial ? { partial: true } : {}),
      ...(over.pieces ? { pieces: over.pieces } : {}),
      ...(over.redecodedIn ? { redecodedIn: over.redecodedIn } : {}),
      ...(over.thermalStatus !== undefined ? { thermalStatus: over.thermalStatus } : {}),
    },
  };
}

/** `n` ordinary memos of `modelId`, newest first (the log's order). */
function memos(modelId: string, waitSec: number, n: number, loadMs?: number): PipelineTiming[] {
  return Array.from({ length: n }, () => memo(modelId, waitSec, loadMs !== undefined ? { loadMs } : {})).reverse();
}

/** A phone set up on Balanced with small active, nothing queued. */
function activeSmall(over: Partial<SetupState['speech']> = {}): SetupState {
  const s = applySelection(INITIAL_SETUP_STATE, {
    preference: 'balanced',
    speechId: SMALL,
    titles: false,
    artifactIds: [SMALL],
    installedIds: [SMALL],
    now: 100,
  });
  return { ...s, speech: { ...s.speech, activeId: SMALL, candidateId: null, ...over } };
}

function evaluate(state: SetupState, timings: PipelineTiming[], measurements: SpeechMeasurement[] = RUNS): SpeedOfferResult {
  return evaluateSpeedOffer({ state, timings, profile: PROFILE, candidates: CANDIDATES, measurements });
}

function reason(r: SpeedOfferResult): string {
  return r.kind === 'none' ? r.reason : `offer ${r.offer.candidateId}`;
}

describe('v0_37 memo speed samples', () => {
  it('keeps only ordinary full-window memos of the model, long enough, cool, not a trial', () => {
    const kept = memo(SMALL, 60);
    const timings: PipelineTiming[] = [
      kept,
      memo(BASE, 60), // another model
      memo(SMALL, 60, { audioCtx: 768 }), // short window: faster per second than the lab figure
      memo(SMALL, 60, { audioSeconds: 14 }), // under minAudioSeconds
      memo(SMALL, 60, { trial: true }), // a trial load or its fallback
      memo(SMALL, 60, { thermalStatus: 2 }), // moderate throttling
      { memoId: 'd', step: 'desktopTranscript', finishedAt: 1, loadMs: 0, computeMs: 0, detail: { wordsChanged: 3 } },
      memo(SMALL, 60, { memoId: kept.memoId }), // the same memo again (a retry): newest wins
    ];
    expect(memoSpeedSamples(timings, SMALL).map((s) => s.memoId)).toEqual([kept.memoId]);
    // Light throttling and an unknown status still count.
    expect(memoSpeedSamples([memo(SMALL, 60, { thermalStatus: 1 }), memo(SMALL, 60, { thermalStatus: -1 })], SMALL)).toHaveLength(2);
  });

  it('v0_37 skips a decode the engine stopped early (partial)', () => {
    const kept = memo(SMALL, 60);
    expect(memoSpeedSamples([kept, memo(SMALL, 60, { partial: true })], SMALL).map((s) => s.memoId)).toEqual([kept.memoId]);
  });

  it('v0_40 counts a memo decoded in pieces, one load and all of its audio', () => {
    const long = memo(SMALL, 10, { audioSeconds: 1200, loadMs: 1200, pieces: 13 });
    expect(memoSpeedSamples([long], SMALL)).toEqual([expect.objectContaining({ audioSeconds: 1200, loadMs: 1200, computeMs: 176_000 })]);
    // Its speed is that of a one-minute memo of the same phone.
    expect(observedSpeed([long, memo(SMALL, 10, { loadMs: 1200 }), long].flatMap((t) => memoSpeedSamples([t], SMALL)), SMALL)?.computeRtfFull).toBeCloseTo(8.8 / 60);
  });

  it('v0_37_1 skips a memo decoded twice (a wrong-script decode and its re-decode)', () => {
    const kept = memo(SMALL, 60);
    expect(memoSpeedSamples([kept, memo(SMALL, 60, { redecodedIn: 'hi' })], SMALL).map((s) => s.memoId)).toEqual([kept.memoId]);
  });

  it('reads a record from before setup (no model id) as large-v3-turbo, and keeps the newest ten', () => {
    expect(memoSpeedSamples([memo(undefined, 60)], TURBO)).toHaveLength(1);
    expect(memoSpeedSamples(memos(SMALL, 60, 14), SMALL)).toHaveLength(SPEED_TUNING.maxMemos);
  });

  it('takes the median load and compute, so one bad memo does not move it', () => {
    const o = observedSpeed(memoSpeedSamples([memo(SMALL, 60), memo(SMALL, 600), memo(SMALL, 62)], SMALL), SMALL);
    expect(o?.coldLoadMs).toBe(2000);
    expect((o?.coldLoadMs ?? 0) / 1000 + (o?.computeRtfFull ?? 0) * 60).toBeCloseTo(62, 6);
    expect(observedSpeed(memoSpeedSamples(memos(SMALL, 60, 2), SMALL), SMALL)).toBeNull();
  });

  it('normalises compute by each memo’s own audio length and takes load and compute medians separately', () => {
    // Per-memo: load 1 s / 20 s audio / 1.0× ; load 6 s / 120 s / 2.0× ; load 2 s / 45 s / 1.2×.
    // Medians: load 2 s, compute 1.2 s per audio second. Dividing compute by 60 s instead of the
    // memo's length gives 0.9; a mean gives load 3 s and compute 1.4.
    const timings = [
      memo(SMALL, 61, { loadMs: 1000, audioSeconds: 20 }),
      memo(SMALL, 126, { loadMs: 6000, audioSeconds: 120 }),
      memo(SMALL, 74, { loadMs: 2000, audioSeconds: 45 }),
    ];
    const o = observedSpeed(memoSpeedSamples(timings, SMALL), SMALL);
    expect(o?.coldLoadMs).toBe(2000);
    expect(o?.computeRtfFull).toBeCloseTo(1.2, 9);
  });
});

describe('v0_37 speed suggestion', () => {
  it('offers the quicker model once three memos show the phone well slower than its estimate', () => {
    // small took 110 s (×2): small over budget, base 30 s → Balanced = base.
    const r = evaluate(activeSmall(), memos(SMALL, 110, 3));
    expect(reason(r)).toBe(`offer ${BASE}`);
    if (r.kind !== 'offer') return;
    expect(r.offer.factor).toBeCloseTo(2, 6);
    expect(r.offer.current.waitSec).toBeCloseTo(110, 6);
    expect(r.offer.current.estimateSec).toBeCloseTo(55, 6);
    expect(r.offer.current.estimateSource).toBe('phone-model');
    expect(r.offer.offered.waitSec).toBeCloseTo(30, 6);
    expect(r.offer.offered.source).toBe('scaled-from-memos');
    expect(r.offer.memos).toBe(3);
    expect(r.offer.pick.candidateId).toBe(BASE);
  });

  it('never offers below three memos, with a download or trial in flight, or with no model', () => {
    expect(reason(evaluate(activeSmall(), memos(SMALL, 110, 2)))).toBe('too-few-memos');
    expect(reason(evaluate(activeSmall({ candidateId: TURBO }), memos(SMALL, 110, 3)))).toBe('setup-busy');
    const queued = { ...activeSmall(), jobs: [{ artifactId: BASE, role: 'speech' as const, status: 'queued' as const, attempts: 0, error: null, retryAt: null }] };
    expect(reason(evaluate(queued, memos(SMALL, 110, 3)))).toBe('setup-busy');
    expect(reason(evaluate(INITIAL_SETUP_STATE, memos(SMALL, 110, 3)))).toBe('no-active');
  });

  it('offers nothing while no lab run is recorded', () => {
    expect(reason(evaluate(activeSmall(), memos(SMALL, 110, 3), []))).toBe('nothing-to-compare');
  });

  it('v0_37 on the measured phone (real lab rows), a Whisper small slower than its lab figure suggests Parakeet', () => {
    // Nothing Phone (3a) Pro, English, Balanced: the lab puts small at about 57 s per audio
    // minute (Balanced's model). Memos at 90 s scale every row by about 1.58: Parakeet then
    // waits about 24 s and becomes Balanced's model (11.4 + 5 for no per-line timings, against
    // base's 18.4; small is over budget on its own memos).
    const phone: SpeechDeviceProfile = {
      chip: 'qti:sm7635',
      totalRamBytes: 7_789_641_728,
      lowRamDevice: false,
      freeBytes: 50e9,
      runtimes: [{ runtime: 'whisper.rn', build: WHISPER_RN_BUILD }],
      installedIds: [SMALL],
    };
    const r = evaluateSpeedOffer({ state: activeSmall(), timings: memos(SMALL, 90, 3), profile: phone });
    expect(reason(r)).toBe(`offer ${PARAKEET_TDT_V3_Q8_0_WRN.id}`);
    // The same memos at the lab's own speed: within ±25%, nothing to offer.
    expect(reason(evaluateSpeedOffer({ state: activeSmall(), timings: memos(SMALL, 57, 3), profile: phone }))).not.toMatch(/^offer/);
  });

  it('hysteresis: within ±25% of this class’s own figure it stays, even when the ranking would flip', () => {
    // ×1.2 puts small at 66 s, over Balanced's 60, yet that is within memo noise of 55 s.
    expect(reason(evaluate(activeSmall(), memos(SMALL, 66, 3)))).toBe('within-estimate');
    expect(reason(evaluate(activeSmall(), memos(SMALL, 55, 5)))).toBe('same-model');
  });

  it('an estimate from another phone class needs no ±25% margin: the first pick ignored the slider', () => {
    const other = { chip: 'mediatek:mt6789', ramGb: 12 };
    const elsewhere = [run(TURBO, 120, 5, other), run(SMALL, 55, 8, other), run(BASE, 15, 12, other)];
    const r = evaluate(activeSmall(), memos(SMALL, 66, 3), elsewhere);
    expect(reason(r)).toBe(`offer ${BASE}`);
    expect(r.kind === 'offer' && r.offer.current.estimateSource).toBe('similar-phones');
  });

  it('never offers a model that already failed to load here', () => {
    expect(reason(evaluate(activeSmall({ failedIds: [BASE] }), memos(SMALL, 110, 3)))).toBe('failed-before');
  });

  it('a declined offer stays declined until three new memos change it, or setup is applied again', () => {
    const timings = memos(SMALL, 110, 3);
    const first = evaluate(activeSmall(), timings);
    if (first.kind !== 'offer') throw new Error('expected an offer');
    const declined = declineSpeedOffer(activeSmall(), declineFor(first.offer, 5));
    expect(reason(evaluate(declined, timings))).toBe('declined');
    // Three more memos at the same speed: same model, same factor → still declined.
    expect(reason(evaluate(declined, [...memos(SMALL, 110, 3), ...timings]))).toBe('declined');
    // Two much slower memos: not enough new memos yet.
    expect(reason(evaluate(declined, [...memos(SMALL, 300, 2), ...timings]))).toBe('declined');
    // Three much slower memos move the factor well outside ±25% of the declined one → asked again.
    expect(reason(evaluate(declined, [...memos(SMALL, 300, 3), ...timings]))).toBe(`offer ${BASE}`);
    // Applying setup again forgets the decline.
    const reapplied = { ...declined, selection: declined.selection && { ...declined.selection, appliedAt: 200 } };
    expect(reason(evaluate(reapplied, timings))).toBe(`offer ${BASE}`);
  });
});

describe('v0_37 applying setup with the memo-corrected ranking', () => {
  it('ranks on the memos when they are trusted, else leaves the lab ranking alone', () => {
    const input = { profile: PROFILE, candidates: CANDIDATES, measurements: RUNS };
    expect(memoCorrectedPick({ ...input, state: activeSmall(), timings: memos(SMALL, 110, 3) })?.pick.candidateId).toBe(BASE);
    expect(memoCorrectedPick({ ...input, state: activeSmall(), timings: memos(SMALL, 66, 3) })).toBeNull();
    expect(memoCorrectedPick({ ...input, state: activeSmall(), timings: memos(SMALL, 110, 2) })).toBeNull();
  });

  it('right after taking the suggestion, Apply keeps it: the previous model’s memos still count', () => {
    const input = { profile: PROFILE, candidates: CANDIDATES, measurements: RUNS };
    const switched = activeSmall({ activeId: BASE, previousId: SMALL });
    // base has no memos of its own yet; small's three slow ones still decide.
    expect(memoCorrectedPick({ ...input, state: switched, timings: memos(SMALL, 110, 3) })?.pick.candidateId).toBe(BASE);
    // Later base matches its estimate exactly, but small's own slow memos keep small out.
    const later = [...memos(BASE, 15, 3), ...memos(SMALL, 110, 3)];
    expect(memoCorrectedPick({ ...input, state: switched, timings: later })?.pick.candidateId).toBe(BASE);
    expect(reason(evaluate(switched, later))).toBe('same-model');
  });
});

// Edge fixtures with exact arithmetic (load 15 s, compute a power-of-two fraction of a minute):
// small's estimate is exactly 60 s. ×0.75 → turbo 60 s (cost 8) beats small 45 s (9.5) for
// Balanced; ×1.25 → small 75 s is over budget and base takes Balanced.
const EDGE = [run(TURBO, 80, 5), run(SMALL, 60, 8), run(BASE, 15, 12)];
const LOAD = 15_000;

describe('v0_37 ±25% band, inclusive, on the change in wait', () => {
  it('is symmetric: 0.75 and 1.25 are inside, a 22% quicker wait is inside', () => {
    expect(withinWaitBand(0.75)).toBe(true);
    expect(withinWaitBand(1.25)).toBe(true);
    expect(withinWaitBand(0.78)).toBe(true);
    expect(withinWaitBand(0.7499)).toBe(false);
    expect(withinWaitBand(1.2501)).toBe(false);
  });

  it('offer gate: exactly 25% quicker or slower stays; beyond it offers, in both directions', () => {
    expect(reason(evaluate(activeSmall(), memos(SMALL, 45, 3, LOAD), EDGE))).toBe('within-estimate');
    expect(reason(evaluate(activeSmall(), memos(SMALL, 44, 3, LOAD), EDGE))).toBe(`offer ${TURBO}`);
    expect(reason(evaluate(activeSmall(), memos(SMALL, 75, 3, LOAD), EDGE))).toBe('within-estimate');
    expect(reason(evaluate(activeSmall(), memos(SMALL, 76, 3, LOAD), EDGE))).toBe(`offer ${BASE}`);
  });

  it('re-offer gate after a decline uses the same inclusive band, in both directions', () => {
    const declinedAt = (factor: number) =>
      declineSpeedOffer(activeSmall(), { candidateId: BASE, factor, newestMemoAt: 0, appliedAt: 100, declinedAt: 1 });
    // Now ×2.5 (150 s): exactly 1.25 × a declined ×2 → still declined; a hair more → asked again.
    expect(reason(evaluate(declinedAt(2), memos(SMALL, 150, 3, LOAD), EDGE))).toBe('declined');
    expect(reason(evaluate(declinedAt(1.98), memos(SMALL, 150, 3, LOAD), EDGE))).toBe(`offer ${BASE}`);
    // Now ×1.5 (90 s): exactly 0.75 × a declined ×2 → still declined; a hair less → asked again.
    expect(reason(evaluate(declinedAt(2), memos(SMALL, 90, 3, LOAD), EDGE))).toBe('declined');
    expect(reason(evaluate(declinedAt(2.01), memos(SMALL, 90, 3, LOAD), EDGE))).toBe(`offer ${BASE}`);
  });
});

describe('v0_37 hysteresis waiver counts only models that take part in the ranking', () => {
  it('another model’s memos waive the band only when that model is eligible here', () => {
    const slow = memos(SMALL, 66, 3); // ×1.2: within the band on its own
    expect(reason(evaluate(activeSmall(), slow))).toBe('within-estimate');
    // Turbo's own memos, turbo eligible: both measured here → the waiver applies.
    expect(reason(evaluate(activeSmall(), [...memos(TURBO, 120, 3), ...slow]))).toBe(`offer ${BASE}`);
    // Turbo needs 40 GiB here, so it is filtered out before the roles: its memos waive nothing.
    const turboTooBig = [{ ...run(TURBO, 120, 5), peakRssBytes: 40 * GiB }, run(SMALL, 55, 8), run(BASE, 15, 12)];
    expect(reason(evaluate(activeSmall(), [...memos(TURBO, 120, 3), ...slow], turboTooBig))).toBe('within-estimate');
  });
});

describe('v0_37 "Switch to …" applies exactly the suggestion shown', () => {
  const shownTimings = memos(SMALL, 110, 3);
  const shown = evaluate(activeSmall(), shownTimings);
  if (shown.kind !== 'offer') throw new Error('expected an offer');
  const target = offerTarget(shown.offer);

  it('the same suggestion is applied as the named model itself', () => {
    const c = confirmSpeedOffer(target, evaluate(activeSmall(), shownTimings));
    expect(c.kind === 'apply' && c.pick.candidateId).toBe(BASE);
  });

  it('memos finishing while the card is open withdraw it: nothing applied, the card updates', () => {
    // Four new memos at the estimate pull the median back to 55 s: small stays.
    const c = confirmSpeedOffer(target, evaluate(activeSmall(), [...memos(SMALL, 55, 4), ...shownTimings]));
    expect(c).toEqual({ kind: 'changed', offer: null });
  });

  it('a changed setup or eligibility is shown afresh, never applied on the old tap', () => {
    const fast = { ...activeSmall(), preference: 'fast' as const };
    const c = confirmSpeedOffer(target, evaluate(fast, shownTimings));
    expect(c.kind).toBe('changed');
    expect(c.kind === 'changed' && c.offer?.preference).toBe('fast');
    expect(confirmSpeedOffer(target, evaluate(activeSmall({ failedIds: [BASE] }), shownTimings))).toEqual({
      kind: 'changed',
      offer: null,
    });
    expect(confirmSpeedOffer({ ...target, languages: ['en', 'hi'] }, evaluate(activeSmall(), shownTimings)).kind).toBe('changed');
  });
});

describe('v0_37 a taken suggestion survives the timing log and a relaunch', () => {
  const input = { profile: PROFILE, candidates: CANDIDATES, measurements: RUNS };
  // Small at 110 s led to base; base is active now, small is the fallback.
  const base = activeSmall({ activeId: BASE, previousId: SMALL });
  const switched: SetupState = { ...base, selection: base.selection && { ...base.selection, speechId: BASE } };
  const calibrated = speedCalibrated(switched, {
    observations: [{ candidateId: SMALL, coldLoadMs: 2000, computeRtfFull: 108 / 60, memos: 3 }],
    speechId: BASE,
    appliedAt: 100,
    languages: ['en'],
  });
  // The 60-record ring has evicted every small memo; base matches its own estimate.
  const evicted = memos(BASE, 15, 3);

  it('without the stored figures, Apply would rank on the lab and move back (the regression)', () => {
    expect(memoCorrectedPick({ ...input, state: switched, timings: evicted })).toBeNull();
  });

  it('keeps base after eviction, and after a relaunch (record read back from storage)', () => {
    expect(memoCorrectedPick({ ...input, state: calibrated, timings: evicted })?.pick.candidateId).toBe(BASE);
    const relaunched = parseSetupState(serialiseSetupState(calibrated));
    expect(relaunched.speedCalibration?.observations[0]?.candidateId).toBe(SMALL);
    expect(memoCorrectedPick({ ...input, state: relaunched, timings: evicted })?.pick.candidateId).toBe(BASE);
    // Even with an empty log (cleared in Diagnostics) and no fallback slot.
    const bare = { ...relaunched, speech: { ...relaunched.speech, previousId: null } };
    expect(memoCorrectedPick({ ...input, state: bare, timings: [] })?.pick.candidateId).toBe(BASE);
    expect(reason(evaluate(relaunched, evicted))).toBe('same-model');
  });

  it('fresh memos of a model replace its stored figure', () => {
    // Small now runs at its estimate in fresh memos: Balanced goes back to small, on evidence.
    const fresh = [...memos(SMALL, 55, 3), ...evicted];
    expect(memoCorrectedPick({ ...input, state: calibrated, timings: fresh })?.pick.candidateId).toBe(SMALL);
  });
});
