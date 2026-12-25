import {
  WHISPER_RN_BUILD,
  WHISPER_BASE_Q5_1,
  WHISPER_SMALL_Q5_1,
  WHISPER_TURBO,
  type SpeechDeviceProfile,
  type SpeechMeasurement,
  type TranscriptionMode,
} from '@tesseract/shared';

import type { PipelineTiming } from '../pipelineTimings';
import { runApply, runFollowMode, type ApplyDeps, type ApplyOutcome, type PendingRows } from './applyPlan';
import { acceptOffer, acceptToast, keepOffer } from './offerActions';
import { evaluateModelOffer } from './modelOffer';
import { applySelection, INITIAL_SETUP_STATE, parseSetupState, serialiseSetupState, type SetupState } from './setupState';
import { createSetupStore, type DeviceCheckSummary } from './setupStore';
import { evaluateSpeedOffer, type SpeedOffer } from './speedTuning';

// The module's own store binds AsyncStorage at import; these tests drive their own stores.
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: { getItem: jest.fn(() => Promise.resolve(null)), setItem: jest.fn(() => Promise.resolve()) },
}));

// Synthetic fixtures only (not SPEECH_MEASUREMENTS' recorded lab rows).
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
  installedIds: [],
};
const SUMMARY: DeviceCheckSummary = {
  checkedAt: 0,
  chip: CLASS.chip,
  ramGb: 12,
  totalRamBytes: PROFILE.totalRamBytes,
  freeBytes: 50e9,
  lowMemory: false,
  thermalStatus: 0,
  model: 'fixture',
};

let seq = 0;
function memos(modelId: string, waitSec: number, n: number): PipelineTiming[] {
  return Array.from({ length: n }, (): PipelineTiming => {
    seq += 1;
    return {
      memoId: `m${seq}`,
      step: 'transcribe',
      finishedAt: seq,
      loadMs: 2000,
      computeMs: (waitSec - 2) * 1000,
      detail: { audioSeconds: 60, transcriptChars: 100, audioCtx: 0, modelId },
    };
  }).reverse();
}

/** Balanced, English, small active and selected (Phone mode), nothing queued. */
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

function deferred<T>() {
  let resolve: (v: T) => void = () => {};
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

/** A storage whose writes fail from the `failFrom`-th on (1-based); `Infinity` never fails. */
function storage(initial: SetupState | null, failFrom = Infinity) {
  let stored = initial ? serialiseSetupState(initial) : null;
  const landed: string[] = [];
  let n = 0;
  return {
    read: () => Promise.resolve(stored),
    write: (value: string) => {
      n += 1;
      if (n >= failFrom) return Promise.reject(new Error('disk full'));
      stored = value;
      landed.push(value);
      return Promise.resolve();
    },
    landed,
    stored: () => stored,
  };
}

function harness(initial: SetupState | null, opts: { failFrom?: number; installed?: string[] } = {}) {
  const st = storage(initial, opts.failFrom);
  const store = createSetupStore(st);
  const ctl = {
    mode: 'phone' as TranscriptionMode,
    rows: null as ReturnType<typeof deferred<PendingRows>> | null,
    timings: [] as PipelineTiming[],
    device: () => Promise.resolve({ profile: PROFILE, summary: SUMMARY }),
    /** v0.37: memos holding the model configuration fixed (`changeGate.ts`). */
    busy: 0,
  };
  const kick = jest.fn();
  let clock = 1000;
  const deps: ApplyDeps = {
    store,
    checkDevice: () => ctl.device(),
    hydrateTimings: () => Promise.resolve(),
    timings: () => ctl.timings,
    modeReady: () => Promise.resolve(),
    modeNow: () => ctl.mode,
    pendingRows: () => (ctl.rows ? ctl.rows.promise : Promise.resolve({ speech: 0, titles: 0 })),
    speechQueueCount: () => Promise.resolve(ctl.busy),
    installedIds: () => opts.installed ?? [],
    titlesFor: () => () => ({ include: false, reason: 'not-needed' }),
    adoptLegacy: () => {},
    kickInstaller: kick,
    now: () => {
      clock += 1;
      return clock;
    },
    trace: () => {},
    candidates: CANDIDATES,
    measurements: RUNS,
  };
  return { st, store, ctl, kick, deps };
}

describe('v0_37 Apply commits the mode as it is at the commit', () => {
  it('a switch to Desktop while Apply reads the memo queue leaves no phone selection, download or kick', async () => {
    const h = harness({ ...INITIAL_SETUP_STATE, onboarding: 'done' });
    h.ctl.rows = deferred<PendingRows>();
    const applying = runApply({ kind: 'setup', preference: 'balanced', languages: ['en'] }, h.deps);
    await new Promise((r) => setTimeout(r, 0)); // Apply is now waiting on the queue read
    h.ctl.mode = 'desktop'; // the desktop's answer lands
    h.ctl.rows.resolve({ speech: 0, titles: 0 });
    expect(await applying).toBe('applied');
    const s = h.store.get();
    expect(s.selection?.mode).toBe('desktop');
    expect(s.jobs).toEqual([]);
    expect(h.kick).not.toHaveBeenCalled();
  });

  it('control: staying in Phone mode queues the model and kicks the installer', async () => {
    const h = harness({ ...INITIAL_SETUP_STATE, onboarding: 'done' });
    expect(await runApply({ kind: 'setup', preference: 'balanced', languages: ['en'] }, h.deps)).toBe('applied');
    expect(h.store.get().selection?.mode).toBe('phone');
    expect(h.store.get().jobs.map((j) => j.artifactId)).toEqual([SMALL]);
    expect(h.kick).toHaveBeenCalledTimes(1);
  });

  it('the mode follower uses the same rule: the mode after the queue read decides', async () => {
    const queued = applySelection({ ...INITIAL_SETUP_STATE, onboarding: 'done' }, {
      preference: 'balanced',
      speechId: SMALL,
      titles: false,
      artifactIds: [SMALL],
      installedIds: [],
      now: 100,
      mode: 'phone',
    });
    const h = harness(queued);
    h.ctl.mode = 'phone';
    h.ctl.rows = deferred<PendingRows>();
    const following = runFollowMode(h.deps);
    await new Promise((r) => setTimeout(r, 0));
    h.ctl.mode = 'desktop';
    h.ctl.rows.resolve({ speech: 0, titles: 0 });
    await following;
    expect(h.store.get().selection?.mode).toBe('desktop');
    expect(h.store.get().jobs).toEqual([]);
    expect(h.kick).not.toHaveBeenCalled();
  });
});

describe('v0_37 a failed Apply never pairs new settings with the old selection', () => {
  /** Every record that reached storage: new languages only ever with the new selection. */
  function consistent(landed: string[], oldAppliedAt: number): boolean {
    return landed.every((raw) => {
      const s = parseSetupState(raw);
      const newLanguages = s.languages.length === 2;
      const newSelection = s.selection !== null && s.selection.appliedAt !== oldAppliedAt;
      return newLanguages === newSelection;
    });
  }

  it.each([
    ['every write fails', 1],
    ['the first write lands, the rest fail', 2],
  ])('%s: relaunch reads matching settings and selection', async (_label, failFrom) => {
    const h = harness(activeSmall(), { failFrom, installed: [SMALL] });
    await runApply({ kind: 'setup', preference: 'fast', languages: ['en', 'hi'] }, h.deps);
    expect(consistent(h.st.landed, 100)).toBe(true);
    const relaunched = parseSetupState(h.st.stored());
    const newLanguages = relaunched.languages.length === 2;
    expect(newLanguages).toBe(relaunched.selection?.appliedAt !== 100);
  });

  it('a device check that throws writes nothing', async () => {
    const h = harness(activeSmall(), { installed: [SMALL] });
    h.ctl.device = () => Promise.reject(new Error('probe failed'));
    expect(await runApply({ kind: 'setup', preference: 'fast', languages: ['en', 'hi'] }, h.deps)).toBe('failed');
    expect(h.st.landed).toEqual([]);
    const relaunched = parseSetupState(h.st.stored());
    expect(relaunched.preference).toBe('balanced');
    expect(relaunched.languages).toEqual(['en']);
    expect(h.store.get().languages).toEqual(['en']);
  });
});

describe('v0_37 the card’s buttons: stale Keep, failed Switch', () => {
  const slow = memos(SMALL, 110, 3); // → base
  const withTurbo = [...memos(TURBO, 10, 3), ...slow]; // turbo's own memos → turbo, no newer small memo
  function offer(state: SetupState, timings: PipelineTiming[]): SpeedOffer {
    const r = evaluateSpeedOffer({ state, timings, profile: { ...PROFILE, installedIds: [TURBO, SMALL] }, candidates: CANDIDATES, measurements: RUNS });
    if (r.kind !== 'offer') throw new Error(`expected an offer, got ${r.reason}`);
    return r.offer;
  }

  it('Keep on a stale card writes nothing, so the newer card is still offered', async () => {
    const h = harness(activeSmall());
    await h.store.hydrated();
    const x = offer(activeSmall(), slow);
    const y = offer(activeSmall(), withTurbo);
    expect([x.candidateId, y.candidateId]).toEqual([BASE, TURBO]);
    h.store.patchRuntime({ speedOffer: y });
    expect(keepOffer(x, h.store, 5)).toBe(false);
    expect(h.store.get().speedOfferDeclined).toBeNull();
    expect(h.store.runtime().speedOffer).toBe(y);
    const again = evaluateSpeedOffer({
      state: h.store.get(),
      timings: withTurbo,
      profile: { ...PROFILE, installedIds: [TURBO, SMALL] },
      candidates: CANDIDATES,
      measurements: RUNS,
    });
    expect(again.kind === 'offer' && again.offer.candidateId).toBe(TURBO);
    // Keep on the current card is recorded.
    expect(keepOffer(y, h.store, 6)).toBe(true);
    expect(h.store.get().speedOfferDeclined?.candidateId).toBe(TURBO);
  });

  it('a failed Switch toasts and works the suggestion out again, so it can be retried', async () => {
    const h = harness(activeSmall());
    await h.store.hydrated();
    const x = offer(activeSmall(), slow);
    h.store.patchRuntime({ speedOffer: x });
    const refresh = jest.fn(() => {
      h.store.patchRuntime({ speedOffer: x });
      return Promise.resolve();
    });
    const failed = await acceptOffer(x, { store: h.store, apply: () => Promise.resolve<ApplyOutcome>('failed'), refresh });
    expect(failed).toBe('failed');
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(h.store.runtime().speedOffer).toBe(x); // the card is back
    expect(acceptToast('failed')).toContain('could not start');
    const ok = jest.fn(() => Promise.resolve());
    expect(await acceptOffer(x, { store: h.store, apply: () => Promise.resolve<ApplyOutcome>('applied'), refresh: ok })).toBe('applied');
    expect(ok).not.toHaveBeenCalled();
    expect(acceptToast('applied')).toBeNull();
  });
});

describe('v0_37 a model change waits for an empty transcription queue (ADR-0058, 2026-12-10)', () => {
  it('a slider or language change with memos transcribing changes nothing and checks nothing', async () => {
    const h = harness(activeSmall(), { installed: [SMALL] });
    h.ctl.busy = 2;
    const device = jest.fn(() => Promise.resolve({ profile: PROFILE, summary: SUMMARY }));
    h.ctl.device = device;
    expect(await runApply({ kind: 'setup', preference: 'fast', languages: ['en', 'hi'] }, h.deps)).toBe('queue-busy');
    expect(device).not.toHaveBeenCalled();
    expect(h.st.landed).toEqual([]);
    expect(h.store.get().preference).toBe('balanced');
    expect(h.store.get().languages).toEqual(['en']);
    expect(h.store.get().selection?.appliedAt).toBe(100);
    expect(h.kick).not.toHaveBeenCalled();
  });

  it('control: the same change with an empty queue is applied', async () => {
    const h = harness(activeSmall(), { installed: [SMALL] });
    h.ctl.busy = 0;
    expect(await runApply({ kind: 'setup', preference: 'fast', languages: ['en'] }, h.deps)).toBe('applied');
    expect(h.store.get().preference).toBe('fast');
    expect(h.store.get().selection?.appliedAt).not.toBe(100);
  });

  it('v0_40 a level that keeps the same model needs no download, and the next memo is tidied by it', async () => {
    const h = harness(activeSmall(), { installed: [SMALL] });
    // Nothing more accurate fits this phone, so Accurate runs Balanced's model (`assignRoles`).
    const deps = { ...h.deps, candidates: [WHISPER_SMALL_Q5_1], measurements: [run(SMALL, 55, 8)] };
    expect(await runApply({ kind: 'setup', preference: 'accurate', languages: ['en'] }, deps)).toBe('applied');
    const s = h.store.get();
    expect([s.preference, s.selection?.speechId, s.speech.activeId, s.speech.candidateId]).toEqual(['accurate', SMALL, SMALL, null]);
    expect(s.jobs).toEqual([]);
  });

  it('a first setup (no selection yet) is not a change and is never gated', async () => {
    const h = harness({ ...INITIAL_SETUP_STATE, onboarding: 'done' });
    h.ctl.busy = 5;
    expect(await runApply({ kind: 'setup', preference: 'balanced', languages: ['en'] }, h.deps)).toBe('applied');
    expect(h.store.get().selection).not.toBeNull();
  });

  it('accepting a self-tuning switch is gated too: nothing changes and the card comes back', async () => {
    const h = harness(activeSmall(), { installed: [SMALL] });
    await h.store.hydrated();
    const x = (() => {
      const r = evaluateSpeedOffer({
        state: activeSmall(),
        timings: memos(SMALL, 110, 3),
        profile: { ...PROFILE, installedIds: [TURBO, SMALL] },
        candidates: CANDIDATES,
        measurements: RUNS,
      });
      if (r.kind !== 'offer') throw new Error(`expected an offer, got ${r.reason}`);
      return r.offer;
    })();
    h.store.patchRuntime({ speedOffer: x });
    h.ctl.busy = 1;
    const refresh = jest.fn(() => {
      h.store.patchRuntime({ speedOffer: x });
      return Promise.resolve();
    });
    const outcome = await acceptOffer(x, {
      store: h.store,
      apply: (target) => runApply({ kind: 'accept', target }, h.deps),
      refresh,
    });
    expect(outcome).toBe('busy');
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(h.store.runtime().speedOffer).toBe(x);
    expect(h.store.get().speech.activeId).toBe(SMALL);
    expect(h.store.get().jobs).toEqual([]);
    expect(h.st.landed).toEqual([]);
    expect(acceptToast('busy')).toContain('still transcribing');
  });

  it('v0_40 a better model is held back, retried and applied like any suggestion', async () => {
    const state: SetupState = { ...activeSmall(), preference: 'accurate' };
    const h = harness(state, { installed: [SMALL] });
    await h.store.hydrated();
    const r = evaluateModelOffer({ state, timings: [], profile: PROFILE, candidates: CANDIDATES, measurements: RUNS });
    if (r.kind !== 'offer') throw new Error(`expected an offer, got ${r.reason}`);
    const x = r.offer;
    const refresh = jest.fn(() => {
      h.store.patchRuntime({ speedOffer: x });
      return Promise.resolve();
    });
    const tap = () => acceptOffer(x, { store: h.store, apply: (target) => runApply({ kind: 'accept', target }, h.deps), refresh });
    await refresh();

    h.ctl.busy = 1;
    expect(await tap()).toBe('busy');
    h.ctl.busy = 0;
    h.ctl.device = () => Promise.reject(new Error('probe'));
    expect(await tap()).toBe('failed');
    expect(h.store.runtime().speedOffer).toBe(x);
    expect(h.store.get().selection?.speechId).toBe(SMALL);
    expect(h.kick).not.toHaveBeenCalled();

    h.ctl.device = () => Promise.resolve({ profile: PROFILE, summary: SUMMARY });
    expect(await tap()).toBe('applied');
    expect(h.store.get().selection?.speechId).toBe(TURBO);
    expect(h.store.get().jobs.map((j) => j.artifactId)).toEqual([TURBO]);
    expect(h.store.get().speech.activeId).toBe(SMALL);
    expect(h.store.runtime().speedOffer).toBeNull();
    expect(h.kick).toHaveBeenCalledTimes(1);
  });
});
