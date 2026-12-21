import {
  WHISPER_RN_BUILD,
  WHISPER_BASE_Q5_1,
  WHISPER_SMALL_Q5_1,
  WHISPER_TURBO,
  type SpeechDeviceProfile,
  type SpeechMeasurement,
} from '@tesseract/shared';

import type { PipelineTiming } from '../pipelineTimings';
import { commitApply, recordRequest, type ApplyRequest, type CommitInput } from './applyPlan';
import { capabilityNeeds, QWEN3_TITLES, type TitlesDecision } from './artifacts';
import {
  applySelection,
  cancelJob,
  INITIAL_SETUP_STATE,
  parseSetupState,
  queueArtifact,
  serialiseSetupState,
  type SetupState,
} from './setupState';
import { createSetupStore } from './setupStore';
import { declineFor, evaluateSpeedOffer, offerTarget, sameOffer, usableCalibration, type SpeedOffer } from './speedTuning';
import { speedOfferView } from './statusView';

// The module's own store binds AsyncStorage at import; these tests drive their own stores.
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: { getItem: jest.fn(() => Promise.resolve(null)), setItem: jest.fn(() => Promise.resolve()) },
}));

// Synthetic fixtures only (not SPEECH_MEASUREMENTS' recorded lab rows). Balanced ≤ 60 s/min: small
// (55 s, 8%) is Balanced's model, base (15 s) Fast's, turbo (120 s) Accurate's.
const GiB = 2 ** 30;
const TURBO = WHISPER_TURBO.id;
const SMALL = WHISPER_SMALL_Q5_1.id;
const BASE = WHISPER_BASE_Q5_1.id;
const CANDIDATES = [WHISPER_TURBO, WHISPER_SMALL_Q5_1, WHISPER_BASE_Q5_1];
const CLASS = { chip: 'qualcomm:sm7635', ramGb: 12 };

function run(id: string, waitSec: number, wer: number): SpeechMeasurement {
  return {
    candidateId: id,
    hardware: CLASS,
    device: 'fixture',
    runtime: 'whisper.rn',
    runtimeBuild: WHISPER_RN_BUILD,
    decode: 'fixture',
    samples: 'fixture',
    coldLoadMs: 0,
    computeRtfFull: waitSec / 60,
    peakRssBytes: 1 * GiB,
    werPctByLanguage: { en: wer, hi: wer },
    inventsWordsOnSilence: false,
    mixedHiEnWerPct: null,
    passes: { draft: true, final: true },
    record: 'fixture',
    source: 'fixture',
  };
}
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
function memos(modelId: string, waitSec: number, n: number, languages?: string[]): PipelineTiming[] {
  return Array.from({ length: n }, (): PipelineTiming => {
    seq += 1;
    return {
      memoId: `m${seq}`,
      step: 'transcribe',
      finishedAt: seq,
      loadMs: 2000,
      computeMs: (waitSec - 2) * 1000,
      detail: { audioSeconds: 60, transcriptChars: 100, audioCtx: 0, modelId, ...(languages ? { languages } : {}) },
    };
  }).reverse();
}

/** Balanced, English, small active and selected, nothing queued. */
function activeSmall(): SetupState {
  const s = applySelection(INITIAL_SETUP_STATE, {
    preference: 'balanced',
    speechId: SMALL,
    titles: false,
    artifactIds: [SMALL],
    installedIds: [SMALL],
    now: 100,
    mode: 'phone',
  });
  return { ...s, onboarding: 'done', speech: { ...s.speech, activeId: SMALL, candidateId: null } };
}

let clock = 1000;
const NO_TITLES: TitlesDecision = { include: false, reason: 'not-needed' };
function commit(state: SetupState, req: ApplyRequest, timings: readonly PipelineTiming[], titles: TitlesDecision = NO_TITLES) {
  clock += 1;
  const input: CommitInput = {
    req,
    profile: PROFILE,
    timings,
    mode: 'phone',
    needs: capabilityNeeds({ mode: 'phone', pendingSpeechRows: 0, pendingTitleRows: 0 }),
    installedIds: [TURBO, SMALL],
    titlesFor: () => titles,
    now: clock,
    candidates: CANDIDATES,
    measurements: RUNS,
  };
  return commitApply(recordRequest(state, req), input);
}
const apply = (preference: 'fast' | 'balanced' | 'accurate', languages: string[]): ApplyRequest => ({ kind: 'setup', preference, languages });

function offerFor(state: SetupState, timings: readonly PipelineTiming[]): SpeedOffer {
  const r = evaluateSpeedOffer({ state, timings, profile: PROFILE, candidates: CANDIDATES, measurements: RUNS });
  if (r.kind !== 'offer') throw new Error(`expected an offer, got ${r.reason}`);
  return r.offer;
}

describe('v0_37 buttons act on the offer the card was rendered from', () => {
  const slow = memos(SMALL, 110, 3); // → offer X: base
  const quick = memos(SMALL, 20, 3); // → offer Y: turbo (×0.36: turbo 43 s, cost 6.4)

  it('the card carries its own offer, and a newer one in the store is a different suggestion', () => {
    const x = offerFor(activeSmall(), slow);
    const y = offerFor(activeSmall(), [...quick, ...slow].slice(0, 3));
    expect(speedOfferView(x).offer).toBe(x);
    expect(x.candidateId).toBe(BASE);
    expect(y.candidateId).toBe(TURBO);
    expect(sameOffer(x, y)).toBe(false);
    expect(sameOffer(x, { ...x })).toBe(true);
    expect(sameOffer(x, { ...x, candidateId: TURBO })).toBe(false);
    expect(sameOffer(x, { ...x, appliedAt: 7 })).toBe(false);
    expect(sameOffer(x, null)).toBe(false);
  });

  it('Switch rendered for X while the store moved on to Y: X is checked and refused, Y is not applied', () => {
    const x = offerFor(activeSmall(), slow);
    const now = [...quick, ...slow].slice(0, 3); // the memos as they are when the tap lands
    const before = activeSmall();
    const r = commit(before, { kind: 'accept', target: offerTarget(x) }, now);
    expect(r.kind).toBe('offer-changed');
    expect(r.kind === 'offer-changed' && r.offer?.candidateId).toBe(TURBO); // shown for a fresh tap
    // Tapping the card that now shows Y applies Y, and only then.
    const y = offerFor(before, now);
    const applied = commit(before, { kind: 'accept', target: offerTarget(y) }, now);
    expect(applied.kind === 'commit' && applied.state.selection?.speechId).toBe(TURBO);
  });

  it('Keep rendered for X records X’s identity, never the store’s Y', () => {
    const x = offerFor(activeSmall(), slow);
    expect(declineFor(x, 5)).toEqual({ candidateId: BASE, factor: x.factor, newestMemoAt: x.newestMemoAt, appliedAt: 100, declinedAt: 5 });
  });
});

describe('v0_37 a stale acceptance behind an in-flight Apply changes nothing', () => {
  const slow = memos(SMALL, 110, 3);

  it('keeps the newer Apply’s settings, selection and queue', () => {
    const s0 = activeSmall();
    const x = offerFor(s0, slow); // the card on screen: Balanced, English → base
    // An Apply to Fast with English and Hindi was queued first and commits first.
    const first = commit(s0, apply('fast', ['en', 'hi']), slow);
    if (first.kind !== 'commit') throw new Error('expected a commit');
    const s1 = first.state;
    expect(s1.preference).toBe('fast');
    expect(s1.languages).toEqual(['en', 'hi']);
    // The stale tap runs next: it writes nothing up front and is refused at the commit.
    const req: ApplyRequest = { kind: 'accept', target: offerTarget(x) };
    expect(recordRequest(s1, req)).toBe(s1);
    const stale = commit(s1, req, slow);
    expect(stale.kind).toBe('offer-changed');
    // (The caller keeps the state as it was: the store update returns `s` unchanged.)
    expect(s1.preference).toBe('fast');
    expect(s1.languages).toEqual(['en', 'hi']);
    expect(s1.selection).toEqual(first.state.selection);
    expect(s1.jobs).toEqual(first.state.jobs);
  });

  it('an Apply with the same slider and languages also makes the old card stale', () => {
    const s0 = activeSmall();
    const x = offerFor(s0, slow);
    const again = commit(s0, apply('balanced', ['en']), []); // lab pick, small again, new appliedAt
    if (again.kind !== 'commit') throw new Error('expected a commit');
    expect(commit(again.state, { kind: 'accept', target: offerTarget(x) }, slow).kind).toBe('offer-changed');
  });

  it('only a first setup records its slider and languages before the device check', () => {
    const first = recordRequest(INITIAL_SETUP_STATE, apply('accurate', ['hi']));
    expect(first.preference).toBe('accurate');
    expect(first.languages).toEqual(['hi']);
    expect(first.onboarding).toBe('done');
    // With a selection already there, the settings wait for the commit (same write as the rest).
    const s = activeSmall();
    expect(recordRequest(s, apply('accurate', ['hi']))).toBe(s);
    const committed = commit(s, apply('accurate', ['en', 'hi']), []);
    expect(committed.kind === 'commit' && committed.state.preference).toBe('accurate');
    expect(committed.kind === 'commit' && committed.state.languages).toEqual(['en', 'hi']);
  });
});

describe('v0_37 calibration is rewritten on every Apply and scoped to its selection', () => {
  it('fresh evidence → lab-fallback Apply → eviction → relaunch → no stale re-pick', () => {
    // 1. Small at 110 s: Apply takes base on the memos; small stays active while base downloads.
    const slow = memos(SMALL, 110, 3);
    const tunedApply = commit(activeSmall(), apply('balanced', ['en']), slow);
    if (tunedApply.kind !== 'commit') throw new Error('expected a commit');
    expect(tunedApply.state.selection?.speechId).toBe(BASE);
    expect(tunedApply.memoTuned).toBe(true);
    expect(tunedApply.state.speedCalibration?.observations.map((o) => o.candidateId)).toEqual([SMALL]);

    // 2. Four fresh small memos at its estimate: within ±25%, so Apply takes the lab pick, small,
    //    and the calibration is rewritten with the fresh figure (55 s), not kept at 110 s.
    const fresh = [...memos(SMALL, 55, 4), ...slow];
    const labApply = commit(tunedApply.state, apply('balanced', ['en']), fresh);
    if (labApply.kind !== 'commit') throw new Error('expected a commit');
    expect(labApply.memoTuned).toBe(false);
    expect(labApply.state.selection?.speechId).toBe(SMALL);
    const cal = labApply.state.speedCalibration;
    expect(cal?.speechId).toBe(SMALL);
    expect(cal?.appliedAt).toBe(labApply.state.selection?.appliedAt);
    const small = cal?.observations.find((o) => o.candidateId === SMALL);
    expect(2 + (small?.computeRtfFull ?? 0) * 60).toBeCloseTo(55, 6);

    // 3. The log forgets every memo (eviction or a Diagnostics clear) and the app relaunches.
    const relaunched = parseSetupState(serialiseSetupState(labApply.state));
    const afterEviction = commit(relaunched, apply('balanced', ['en']), []);
    if (afterEviction.kind !== 'commit') throw new Error('expected a commit');
    expect(afterEviction.state.selection?.speechId).toBe(SMALL); // not base from the stale 110 s
  });

  it('is ignored outside its selection or languages, and a language change retires it', () => {
    const tuned = commit(activeSmall(), apply('balanced', ['en']), memos(SMALL, 110, 3));
    if (tuned.kind !== 'commit') throw new Error('expected a commit');
    const s = tuned.state;
    expect(usableCalibration(s)).not.toBeNull();
    expect(usableCalibration({ ...s, selection: s.selection && { ...s.selection, appliedAt: 1 } })).toBeNull();
    expect(usableCalibration({ ...s, languages: ['en', 'hi'] })).toBeNull();
    // A slider change keeps the speeds (they measure the phone, not the slider)…
    const fast = commit(s, apply('fast', ['en']), []);
    expect(fast.kind === 'commit' && fast.state.speedCalibration?.observations.map((o) => o.candidateId)).toEqual([SMALL]);
    // …a language change retires them: decoding in other languages is another measurement.
    const hindi = commit(s, apply('balanced', ['en', 'hi']), []);
    expect(hindi.kind === 'commit' && hindi.state.speedCalibration).toBeNull();
  });

  it('deleting a model’s file keeps its measured speed', () => {
    const tuned = commit(activeSmall(), apply('balanced', ['en']), memos(SMALL, 110, 3));
    if (tuned.kind !== 'commit') throw new Error('expected a commit');
    const withoutFile = { ...tuned.state, verified: {} };
    const again = commit(withoutFile, apply('balanced', ['en']), []);
    expect(again.kind === 'commit' && again.state.selection?.speechId).toBe(BASE);
  });
});

describe('v0_37 selection, queue and calibration land in one write', () => {
  function storage(initial: string | null, failWrites = false) {
    let stored = initial;
    const writes: string[] = [];
    return {
      read: () => Promise.resolve(stored),
      write: (value: string) => {
        writes.push(value);
        if (failWrites) return Promise.reject(new Error('disk full'));
        stored = value;
        return Promise.resolve();
      },
      writes,
      stored: () => stored,
    };
  }

  it('one store update persists all three together', async () => {
    const st = storage(serialiseSetupState(activeSmall()));
    const store = createSetupStore(st);
    await store.hydrated();
    store.update((s) => {
      const r = commit(s, apply('balanced', ['en']), memos(SMALL, 110, 3));
      return r.kind === 'commit' ? r.state : s;
    });
    await store.flush();
    expect(st.writes).toHaveLength(1);
    const written = parseSetupState(st.writes[0] ?? null);
    expect(written.selection?.speechId).toBe(BASE);
    expect(written.jobs.map((j) => j.artifactId)).toEqual([BASE]);
    expect(written.speedCalibration?.speechId).toBe(BASE);
  });

  it('a failed write leaves the old record whole: never a new selection without its calibration', async () => {
    const original = serialiseSetupState(activeSmall());
    const st = storage(original, true);
    const store = createSetupStore(st);
    await store.hydrated();
    store.update((s) => {
      const r = commit(s, apply('balanced', ['en']), memos(SMALL, 110, 3));
      return r.kind === 'commit' ? r.state : s;
    });
    await store.flush();
    const relaunched = parseSetupState(st.stored());
    expect(relaunched.selection?.speechId).toBe(SMALL);
    expect(relaunched.speedCalibration).toBeNull();
  });
});

describe('v0_37 speeds are learned per language set', () => {
  it('a language change does not rebuild old-language speeds from the live log', () => {
    // Three English small memos at 110 s (legacy rows without the field read as English).
    const english = memos(SMALL, 110, 3);
    const stillEnglish = commit(activeSmall(), apply('balanced', ['en']), english);
    expect(stillEnglish.kind === 'commit' && stillEnglish.state.selection?.speechId).toBe(BASE);
    // Apply English + Hindi: those memos say nothing about decoding with detection.
    const both = commit(activeSmall(), apply('balanced', ['en', 'hi']), english);
    if (both.kind !== 'commit') throw new Error('expected a commit');
    expect(both.memoTuned).toBe(false);
    expect(both.state.selection?.speechId).toBe(SMALL);
    expect(both.state.speedCalibration).toBeNull();
    // Memos captured in English + Hindi count for that set.
    const tagged = memos(SMALL, 110, 3, ['en', 'hi']);
    const tuned = commit(activeSmall(), apply('balanced', ['en', 'hi']), tagged);
    expect(tuned.kind === 'commit' && tuned.state.selection?.speechId).toBe(BASE);
    expect(tuned.kind === 'commit' && tuned.state.speedCalibration?.languages).toEqual(['en', 'hi']);
  });
});

describe('v0_37 taking a speech suggestion keeps unrelated cancels', () => {
  const measuredTitles: TitlesDecision = { include: true, reason: 'measured' };

  it('a title Cancel made after the tap stands; an ordinary Apply still resets cancels', () => {
    const s0 = queueArtifact(activeSmall(), QWEN3_TITLES.id);
    const slow = memos(SMALL, 110, 3);
    const x = offerFor(s0, slow); // the card, rendered before the Cancel
    const cancelled = cancelJob(s0, QWEN3_TITLES.id); // the user cancels titles while it checks
    const accepted = commit(cancelled, { kind: 'accept', target: offerTarget(x) }, slow, measuredTitles);
    if (accepted.kind !== 'commit') throw new Error('expected a commit');
    expect(accepted.state.selection?.speechId).toBe(BASE);
    expect(accepted.state.jobs.map((j) => j.artifactId)).toEqual([BASE]);
    expect(accepted.state.optOut).toEqual([QWEN3_TITLES.id]);
    // Tapping Switch is consent to the model it names, even if its download was cancelled before.
    const baseCancelled = { ...cancelled, optOut: [...cancelled.optOut, BASE] };
    const again = commit(baseCancelled, { kind: 'accept', target: offerTarget(x) }, slow, measuredTitles);
    expect(again.kind === 'commit' && again.state.jobs.map((j) => j.artifactId)).toEqual([BASE]);
    expect(again.kind === 'commit' && again.state.optOut).toEqual([QWEN3_TITLES.id]);
    // An ordinary Apply is a new setup: cancels reset, titles queue again.
    const reapplied = commit(cancelled, apply('balanced', ['en']), slow, measuredTitles);
    expect(reapplied.kind === 'commit' && reapplied.state.optOut).toEqual([]);
    expect(reapplied.kind === 'commit' && reapplied.state.jobs.map((j) => j.artifactId)).toEqual([BASE, QWEN3_TITLES.id]);
  });
});
