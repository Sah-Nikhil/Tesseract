import {
  NEMOTRON_35_STREAMING_Q8_0_TC,
  rankSpeechModels,
  SPEECH_MEASUREMENTS,
  SPEECH_PREFERENCES,
  SRAVAANI_10_Q8_0_TC,
  SRAVAANI_15_Q8_0_TC,
  WHISPER_BASE_Q5_1,
  WHISPER_RN_BUILD,
  WHISPER_SMALL_Q5_1,
  WHISPER_TURBO,
  type SpeechDeviceProfile,
  type SpeechMeasurement,
  type SpeechPreference,
} from '@tesseract/shared';

import type { PipelineTiming } from '../pipelineTimings';
import { commitApply, recordRequest, type ApplyRequest } from './applyPlan';
import { capabilityNeeds, phoneSpeechRuntimes } from './artifacts';
import { evaluateModelOffer, evaluateOffer, type ModelOffer, type OfferInput } from './modelOffer';
import { acceptToast, keepOffer } from './offerActions';
import {
  declineModelOffer,
  INITIAL_SETUP_STATE,
  parseSetupState,
  resolveSpeech,
  serialiseSetupState,
  speedCalibrated,
  type InstallJob,
  type SetupState,
} from './setupState';
import type { SetupRuntime } from './setupStore';
import { modelOfferView, NO_TIMINGS_LINE, setupStatusView } from './statusView';
import { evaluateSpeedOffer, offerTarget, sameOffer } from './speedTuning';

const TURBO = WHISPER_TURBO.id;
const SMALL = WHISPER_SMALL_Q5_1.id;
const BASE = WHISPER_BASE_Q5_1.id;
const NEMOTRON = NEMOTRON_35_STREAMING_Q8_0_TC.id;
const SRAVAANI_10 = SRAVAANI_10_Q8_0_TC.id;
const SRAVAANI_15 = SRAVAANI_15_Q8_0_TC.id;

/** A phone set up with `model` in use, nothing queued. */
function using(model: string, over: Partial<SetupState> = {}): SetupState {
  return {
    ...INITIAL_SETUP_STATE,
    onboarding: 'done',
    selection: { speechId: model, titles: false, appliedAt: 100, mode: 'phone' },
    ...over,
    speech: { ...INITIAL_SETUP_STATE.speech, activeId: model, ...over.speech },
  };
}
const speech = (over: Partial<SetupState['speech']>): SetupState['speech'] => ({ ...INITIAL_SETUP_STATE.speech, ...over });
const outcome = (r: ReturnType<typeof evaluateOffer>): string =>
  r.kind === 'none' ? r.reason : `${r.offer.kind}: ${r.offer.candidateId}`;
function offered(r: ReturnType<typeof evaluateModelOffer>): ModelOffer {
  if (r.kind !== 'offer') throw new Error(`expected an offer, got ${r.reason}`);
  return r.offer;
}

// --- The real catalog on the measured phone ---------------------------------------------------

const PHONE = (variant: 'dotprod' | 'armv8' = 'dotprod'): SpeechDeviceProfile => ({
  chip: 'qti:sm7635',
  totalRamBytes: 7_789_641_728,
  lowRamDevice: false,
  freeBytes: 50e9,
  runtimes: phoneSpeechRuntimes(variant),
  installedIds: [],
});
/** Invented figures, in place of the rows SraVaani 1.5 and Nemotron get from the phone: 1.5 is ahead
 *  of Nemotron in both languages, and not ahead of 1.0's own small-sample figure. */
const SIMULATED: readonly SpeechMeasurement[] = [
  ...SPEECH_MEASUREMENTS.filter((m) => m.candidateId !== SRAVAANI_15).map((m) =>
    m.candidateId === NEMOTRON ? { ...m, werPctByLanguage: { en: 19, 'en-IN': 16, hi: 11 } } : m,
  ),
  ...SPEECH_MEASUREMENTS.filter((m) => m.candidateId === SRAVAANI_10).map((m) => ({
    ...m,
    candidateId: SRAVAANI_15,
    languageHint: 'none' as const,
    werPctByLanguage: { en: 30, 'en-IN': 6, hi: 9 },
  })),
];
const simulated = (state: SetupState): OfferInput => ({ state, timings: [], profile: PHONE(), measurements: SIMULATED });

describe('v0_40 a phone on the model setup recommends today sees no card (the committed rows)', () => {
  it.each(['qti:sm7635', 'mediatek:mt6789'])('v0_40 on %s: every slider position, English, Hindi and both, both CPU builds', (chip) => {
    let checked = 0;
    for (const variant of ['dotprod', 'armv8'] as const) {
      for (const languages of [['en'], ['hi'], ['en', 'hi']]) {
        for (const preference of SPEECH_PREFERENCES) {
          const pick = rankSpeechModels({ preference, languages, profile: { ...PHONE(variant), chip } });
          if (pick.kind !== 'selected') throw new Error('no pick');
          const profile = { ...PHONE(variant), chip, installedIds: [pick.candidateId] };
          const state = using(pick.candidateId, { preference, languages });
          expect(outcome(evaluateOffer({ state, timings: [], profile }))).toBe('same-model');
          checked += 1;
        }
      }
    }
    expect(checked).toBe(18);
  });
});

describe('v0_40 a phone set up before SraVaani 1.5 hears about it (invented rows)', () => {
  it('v0_40 Nemotron users, without a single memo: fewer words wrong, in the languages where that is so', () => {
    for (const preference of SPEECH_PREFERENCES) {
      const both = offered(evaluateModelOffer(simulated(using(NEMOTRON, { preference, languages: ['en', 'hi'] }))));
      expect(both).toMatchObject({ candidateId: SRAVAANI_15, activeId: NEMOTRON, preference, languages: ['en', 'hi'], appliedAt: 100 });
      expect(both.why).toEqual({ kind: 'fewer-errors', better: ['en-IN', 'hi'], worse: [] });
      const hindi = offered(evaluateModelOffer(simulated(using(NEMOTRON, { preference, languages: ['hi'] }))));
      expect(hindi.why).toEqual({ kind: 'fewer-errors', better: ['hi'], worse: [] });
    }
  });

  it('v0_40 Nemotron users on a phone model nobody measured hear about it too', () => {
    const profile = { ...PHONE(), chip: 'mediatek:mt6789' };
    for (const languages of [['hi'], ['en', 'hi']]) {
      const o = offered(evaluateModelOffer({ ...simulated(using(NEMOTRON, { languages })), profile }));
      expect([o.candidateId, o.pick.basis]).toEqual([SRAVAANI_15, 'measured-elsewhere']);
    }
  });

  it('v0_40 SraVaani 1.0 users: a newer version, with no claim about accuracy', () => {
    const o = offered(evaluateModelOffer(simulated(using(SRAVAANI_10, { languages: ['hi'] }))));
    expect(o.candidateId).toBe(SRAVAANI_15);
    expect(o.why).toEqual({ kind: 'newer-version' });
    expect(modelOfferView(o).lines).toEqual([
      'It is a newer version of the one you have. It downloads 540 MB.',
      'Nothing changes unless you update.',
    ]);
  });

  it('v0_40 people who speak only English hear nothing about it', () => {
    for (const preference of SPEECH_PREFERENCES) {
      const pick = rankSpeechModels({ preference, languages: ['en'], profile: PHONE(), measurements: SIMULATED });
      if (pick.kind !== 'selected') throw new Error('no pick');
      expect(outcome(evaluateOffer(simulated(using(pick.candidateId, { preference }))))).toBe('same-model');
    }
  });

  it('v0_40 the card says what was measured, names no model and gives the size', () => {
    const state = using(NEMOTRON, { languages: ['en', 'hi'] });
    const o = offered(evaluateModelOffer(simulated(state)));
    const v = modelOfferView(o);
    expect(v.offer).toBe(o);
    expect(v.title).toBe('A better voice model is available');
    expect(v.lines).toEqual([
      'In our tests it got fewer words wrong in Indian English and Hindi. It downloads 540 MB.',
      'Nothing changes unless you update.',
    ]);
    expect([v.acceptLabel, v.declineLabel]).toEqual(['Update', 'Keep current']);
    expect([v.title, ...v.lines].join(' ')).not.toContain('%');
    // Behind over one language although ahead over both: said, not hidden.
    const mixed = modelOfferView({ ...o, why: { kind: 'fewer-errors', better: ['hi'], worse: ['en'] } });
    expect(mixed.lines[0]).toContain('got fewer words wrong in Hindi, and more in English.');
    // Already here, and losing tap-to-play: both said.
    const other = modelOfferView({ ...o, pick: { ...o.pick, downloadBytes: 0, perLineTimings: false } });
    expect(other.lines[0]).toContain('It is already on this phone.');
    expect(other.lines).toContain(NO_TIMINGS_LINE);
  });

  it('v0_40 the status line shows it in the same place as a speed suggestion, short enough for the Settings row', () => {
    const state = using(NEMOTRON, { languages: ['en', 'hi'] });
    const o = offered(evaluateModelOffer(simulated(state)));
    const runtime = {
      phase: 'idle', check: null, speechPick: null, titles: null, activeArtifactId: null, activity: null, staged: {}, waiting: null, notice: null, speedOffer: o,
    } satisfies SetupRuntime;
    const v = setupStatusView({ state, runtime, activeSpeechId: NEMOTRON, titlesInstalled: false });
    expect(v.headline).toBe('Voice update available');
    expect(v.headline.length).toBeLessThanOrEqual(28);
    expect(v.offer?.offer).toBe(o);
  });
});

describe('v0_40 the same card with the phone’s real rows (measured 2026-12-24)', () => {
  const real = (state: SetupState, variant: 'dotprod' | 'armv8' = 'dotprod', chip = 'qti:sm7635'): OfferInput => ({
    state,
    timings: [],
    profile: { ...PHONE(variant), chip },
  });

  it.each(['qti:sm7635', 'mediatek:mt6789'])('v0_40 on %s: Nemotron and SraVaani 1.0 users hear about SraVaani 1.5, in words the rows support', (chip) => {
    const line = (state: SetupState) => modelOfferView(offered(evaluateModelOffer(real(state, 'dotprod', chip)))).lines[0];
    for (const preference of SPEECH_PREFERENCES) {
      expect(line(using(NEMOTRON, { preference, languages: ['en', 'hi'] }))).toBe(
        'In our tests it got fewer words wrong in Indian English and Hindi. It downloads 540 MB.',
      );
      expect(line(using(NEMOTRON, { preference, languages: ['hi'] }))).toBe(
        'In our tests it got fewer words wrong in Hindi. It downloads 540 MB.',
      );
      expect(line(using(SRAVAANI_10, { preference, languages: ['hi'] }))).toBe('It is a newer version of the one you have. It downloads 540 MB.');
    }
  });

  it('v0_40 names only what both models were measured on: Whisper has no Indian English figure', () => {
    // The two English figures come from different recordings; on the American ones 1.5 is far behind.
    const small = offered(evaluateModelOffer(real(using(SMALL, { languages: ['en', 'hi'] }))));
    expect(small.why).toEqual({ kind: 'fewer-errors', better: ['hi'], worse: [] });
    expect(modelOfferView(small).lines[0]).toContain('got fewer words wrong in Hindi.');
    const old = offered(evaluateModelOffer(real(using(SRAVAANI_10, { languages: ['en', 'hi'] }))));
    expect(old.why).toEqual({ kind: 'newer-version' });
  });

  it('v0_40 "better" is said only with a measured lead; a newer version is called newer', () => {
    const title = (id: string) => modelOfferView(offered(evaluateModelOffer(real(using(id, { languages: ['hi'] }))))).title;
    expect(title(NEMOTRON)).toBe('A better voice model is available');
    expect(title(SRAVAANI_10)).toBe('A newer voice model is available');
    const state = using(SRAVAANI_10, { languages: ['hi'] });
    const runtime = {
      phase: 'idle', check: null, speechPick: null, titles: null, activeArtifactId: null, activity: null, staged: {}, waiting: null, notice: null,
      speedOffer: offered(evaluateModelOffer(real(state))),
    } satisfies SetupRuntime;
    const { headline } = setupStatusView({ state, runtime, activeSpeechId: SRAVAANI_10, titlesInstalled: false });
    expect(headline).toBe('Voice update available');
  });

  it('v0_40 nothing is suggested to someone who reads Hindi in Devanagari, where the order turns round', () => {
    for (const languages of [['hi'], ['en', 'hi']]) {
      expect(outcome(evaluateOffer({ ...real(using(NEMOTRON, { languages })), devanagari: true }))).toBe('devanagari');
    }
    // The script says nothing about people who don't speak Hindi.
    expect(outcome(evaluateOffer({ ...input(accurateSmall()), devanagari: true }))).toBe(TO_TURBO);
  });

  it('v0_40 on the armv8 build, where SraVaani 1.5 has no row, nobody is offered it', () => {
    for (const chip of ['qti:sm7635', 'mediatek:mt6789']) {
      for (const active of [NEMOTRON, SRAVAANI_10, SMALL]) {
        for (const languages of [['en'], ['hi'], ['en', 'hi']]) {
          for (const preference of SPEECH_PREFERENCES) {
            expect(outcome(evaluateOffer(real(using(active, { preference, languages }), 'armv8', chip)))).not.toContain(SRAVAANI_15);
          }
        }
      }
    }
  });
});

// --- The rules, on three invented Whisper rows -------------------------------------------------

const GiB = 2 ** 30;
const CANDIDATES = [WHISPER_TURBO, WHISPER_SMALL_Q5_1, WHISPER_BASE_Q5_1];
function run(id: string, waitSec: number, wer: number): SpeechMeasurement {
  return {
    candidateId: id,
    hardware: { chip: 'qualcomm:sm7635', ramGb: 12 },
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
// Balanced → small; Fast → base (less accurate); Accurate → turbo (more accurate).
const RUNS = [run(TURBO, 120, 5), run(SMALL, 55, 8), run(BASE, 15, 12)];
const PROFILE: SpeechDeviceProfile = {
  chip: 'qualcomm:sm7635',
  totalRamBytes: 11.2 * GiB,
  lowRamDevice: false,
  freeBytes: 50e9,
  runtimes: [{ runtime: 'whisper.rn', build: WHISPER_RN_BUILD }],
  installedIds: [SMALL],
};
const input = (state: SetupState, over: Partial<OfferInput> = {}): OfferInput => ({
  state,
  timings: [],
  profile: PROFILE,
  candidates: CANDIDATES,
  measurements: RUNS,
  ...over,
});
let seq = 0;
/** `n` one-minute memos of `modelId`, newest first. */
function memos(modelId: string, waitSec: number, n = 3): PipelineTiming[] {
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
const accurateSmall = (over: Partial<SetupState> = {}): SetupState => using(SMALL, { preference: 'accurate', ...over });
const model = (state: SetupState, over: Partial<OfferInput> = {}) => outcome(evaluateModelOffer(input(state, over)));
const TO_TURBO = `model: ${TURBO}`;

describe('v0_40 when a better model is offered', () => {
  it('v0_40 only for a lower error: a quicker, less accurate pick or an equal one is no card', () => {
    expect(model(accurateSmall())).toBe(TO_TURBO);
    expect(model(using(SMALL, { preference: 'fast' }))).toBe('not-better');
    const equal = [run(TURBO, 120, 5), run(SMALL, 55, 8), run(BASE, 15, 8)];
    expect(model(using(SMALL, { preference: 'fast' }), { measurements: equal })).toBe('not-better');
  });

  it('v0_40 only against something measured', () => {
    expect(model(accurateSmall(), { measurements: RUNS.filter((m) => m.candidateId !== SMALL) })).toBe('nothing-to-compare');
    expect(model(accurateSmall(), { measurements: [] })).toBe('nothing-to-compare');
  });

  it('v0_40 on a phone model nobody measured: what setup would choose there, and still only if it is better', () => {
    const profile = { ...PROFILE, chip: 'mediatek:mt6789' };
    const o = offered(evaluateModelOffer(input(accurateSmall(), { profile })));
    expect([o.candidateId, o.pick.basis]).toEqual([TURBO, 'measured-elsewhere']);
    // Nothing is said about speed, which is unknown there.
    expect(modelOfferView(o).lines.join(' ')).not.toMatch(/speed|slow|quick|second/i);
    const worse = [run(TURBO, 120, 9), run(SMALL, 55, 8), run(BASE, 15, 12)];
    expect(model(accurateSmall(), { profile, measurements: worse })).toBe('not-better');
    // Too little memory for it: setup chooses the smaller model there, and so does the card.
    const heavy = [{ ...run(TURBO, 120, 5), peakRssBytes: 9 * GiB }, run(SMALL, 55, 8)];
    expect(model(accurateSmall(), { profile: { ...profile, totalRamBytes: 7.4 * GiB }, measurements: heavy })).toBe('same-model');
  });

  it('v0_40 never for the default model setup falls back to when no run passed', () => {
    const profile = { ...PROFILE, chip: 'mediatek:mt6789' };
    const failed = RUNS.map((m) => ({ ...m, passes: { draft: true, final: false } }));
    expect(model(accurateSmall(), { profile, measurements: failed })).toBe('nothing-to-compare');
  });

  it('v0_40 a switch the phone’s own memos suggested is not undone there', () => {
    const profile = { ...PROFILE, chip: 'mediatek:mt6789' };
    const calibrated = speedCalibrated(using(SMALL), {
      observations: [
        { candidateId: TURBO, coldLoadMs: 2000, computeRtfFull: 238 / 60, memos: 3 },
        { candidateId: SMALL, coldLoadMs: 2000, computeRtfFull: 53 / 60, memos: 3 },
      ],
      speechId: SMALL,
      appliedAt: 100,
      languages: ['en'],
    });
    expect(model(calibrated, { profile })).toBe('same-model');
  });

  it('v0_40 never before setup, while a download or trial runs, or for a model that failed to load here', () => {
    expect(model({ ...accurateSmall(), selection: null })).toBe('no-setup');
    expect(model({ ...accurateSmall(), speech: speech({ activeId: null }) })).toBe('no-setup');
    const job: InstallJob = { artifactId: BASE, role: 'speech', status: 'failed', attempts: 4, error: 'x', retryAt: null };
    expect(model(accurateSmall({ jobs: [job] }))).toBe('setup-busy');
    expect(model({ ...accurateSmall(), speech: speech({ activeId: SMALL, candidateId: BASE }) })).toBe('setup-busy');
    expect(model({ ...accurateSmall(), speech: speech({ activeId: SMALL, failedIds: [TURBO] }) })).toBe('failed-before');
  });

  it('v0_40 not while the desktop transcribes, nor for a model setup already chose and the user cancelled', () => {
    const selection = { speechId: SMALL, titles: false, appliedAt: 100, mode: 'desktop' as const };
    expect(model(accurateSmall({ selection }))).toBe('desktop-transcribes');
    expect(model(accurateSmall({ selection: { ...selection, speechId: TURBO, mode: 'phone' }, optOut: [TURBO] }))).toBe('already-chosen');
  });

  it('v0_40 the card and Apply always name the same model, memos counted or not', () => {
    const calibrated = speedCalibrated(accurateSmall(), {
      observations: [
        { candidateId: SMALL, coldLoadMs: 2000, computeRtfFull: 53 / 60, memos: 3 },
        { candidateId: TURBO, coldLoadMs: 2000, computeRtfFull: 238 / 60, memos: 3 },
      ],
      speechId: SMALL,
      appliedAt: 100,
      languages: ['en'],
    });
    // Turbo's own memos took 240 s a minute, over Accurate's limit: neither offers it.
    expect(model(calibrated)).toBe('same-model');
    const cases: [SetupState, PipelineTiming[]][] = [
      [calibrated, []],
      [accurateSmall(), []],
      [accurateSmall(), memos(SMALL, 57)],
      [accurateSmall(), [...memos(TURBO, 240), ...memos(SMALL, 55)]],
    ];
    for (const [state, timings] of cases) {
      const applied = commit(state, { kind: 'setup', preference: state.preference, languages: state.languages }, timings);
      const r = evaluateModelOffer(input(state, { timings }));
      expect(applied.kind === 'commit' && applied.state.selection?.speechId).toBe(r.kind === 'offer' ? r.offer.candidateId : SMALL);
    }
  });

  it('v0_40 the phone’s own speed comes first when both have something to say', () => {
    // Small three times quicker than expected: turbo now fits Balanced, and is more accurate too.
    const both = input(using(SMALL), { timings: memos(SMALL, 20) });
    expect(outcome(evaluateSpeedOffer(both))).toBe(`speed: ${TURBO}`);
    expect(outcome(evaluateModelOffer(both))).toBe(TO_TURBO);
    expect(outcome(evaluateOffer(both))).toBe(`speed: ${TURBO}`);
    expect(outcome(evaluateOffer(input(accurateSmall())))).toBe(TO_TURBO);
  });
});

describe('v0_40 "Keep …" is remembered', () => {
  const kept = { candidateId: TURBO, appliedAt: 100, declinedAt: 5 };

  it('v0_40 not offered again until setup is applied again or another model is the better one', () => {
    const state = accurateSmall({ modelOffersDeclined: [kept] });
    expect(outcome(evaluateOffer(input(state)))).toBe('declined');
    // New memos do not bring it back.
    expect(outcome(evaluateOffer(input(state, { timings: memos(SMALL, 55, 9) })))).toBe('declined');
    const again = { ...state, selection: state.selection && { ...state.selection, appliedAt: 200 } };
    expect(outcome(evaluateOffer(input(again)))).toBe(TO_TURBO);
    const other = [run(TURBO, 120, 7), run(SMALL, 55, 8), run(BASE, 100, 4)];
    expect(outcome(evaluateOffer(input(state, { measurements: other })))).toBe(`model: ${BASE}`);
  });

  it('v0_40 every "Keep" counts, not only the last, until setup is applied again', () => {
    const other = { candidateId: BASE, appliedAt: 100, declinedAt: 6 };
    const both = declineModelOffer(declineModelOffer(accurateSmall(), kept), other);
    expect(both.modelOffersDeclined).toEqual([kept, other]);
    expect(outcome(evaluateOffer(input(both)))).toBe('declined');
    // The same answer twice is one entry; answers from before the last Apply are dropped.
    expect(declineModelOffer(both, { ...kept, declinedAt: 9 }).modelOffersDeclined).toEqual([other, { ...kept, declinedAt: 9 }]);
    expect(declineModelOffer(both, { ...kept, appliedAt: 200 }).modelOffersDeclined).toEqual([{ ...kept, appliedAt: 200 }]);
  });

  it('v0_40 it counts for both kinds of card, in both directions', () => {
    const quick = input(using(SMALL, { modelOffersDeclined: [kept] }), { timings: memos(SMALL, 20) });
    expect(outcome(evaluateOffer(quick))).toBe('declined');
    const speedDecline = { ...kept, factor: 0.36, newestMemoAt: 1 };
    expect(outcome(evaluateOffer(input(accurateSmall({ speedOfferDeclined: speedDecline }))))).toBe('declined');
  });

  it('v0_40 the button records the card it was drawn from, and only while that card is current', () => {
    const o = offered(evaluateModelOffer(input(accurateSmall())));
    let state = accurateSmall();
    let runtime = { speedOffer: o } as SetupRuntime;
    const store = {
      runtime: () => runtime,
      patchRuntime: (p: Partial<SetupRuntime>) => {
        runtime = { ...runtime, ...p };
      },
      update: (fn: (s: SetupState) => SetupState) => (state = fn(state)),
    };
    expect(keepOffer({ ...o, candidateId: BASE }, store, 5)).toBe(false);
    expect(state.modelOffersDeclined).toEqual([]);
    expect(keepOffer(o, store, 5)).toBe(true);
    expect(state.modelOffersDeclined).toEqual([kept]);
    expect(state.speedOfferDeclined).toBeNull();
    expect(runtime.speedOffer).toBeNull();
  });

  it('v0_40 stored beside the rest, still version 1; an older or broken record reads as nothing declined', () => {
    const state = accurateSmall({ modelOffersDeclined: [kept] });
    expect(parseSetupState(serialiseSetupState(state)).modelOffersDeclined).toEqual([kept]);
    const read = (modelOffersDeclined: unknown) => parseSetupState(JSON.stringify({ ...state, modelOffersDeclined }));
    expect(read(undefined)).toEqual({ ...state, modelOffersDeclined: [] });
    for (const junk of ['x', 4, [], [{ candidateId: 'no-such-model' }], [{ appliedAt: 100 }, null, 3]]) expect(read(junk).modelOffersDeclined).toEqual([]);
    expect(read([{ candidateId: TURBO, appliedAt: 'x' }]).modelOffersDeclined).toEqual([{ candidateId: TURBO, appliedAt: null, declinedAt: 0 }]);
  });
});

function commit(state: SetupState, req: ApplyRequest, timings: PipelineTiming[] = [], over: Partial<OfferInput> = {}) {
  return commitApply(recordRequest(state, req), {
    req,
    profile: PROFILE,
    timings,
    mode: 'phone',
    needs: capabilityNeeds({ mode: 'phone', pendingSpeechRows: 0, pendingTitleRows: 0 }),
    installedIds: [SMALL],
    titlesFor: () => ({ include: false, reason: 'not-needed' }),
    now: 500,
    candidates: CANDIDATES,
    measurements: RUNS,
    ...over,
  });
}

describe('v0_40 "Switch to …" on a better model takes the way every suggestion takes', () => {
  const state = accurateSmall();
  const accept: ApplyRequest = { kind: 'accept', target: offerTarget(offered(evaluateModelOffer(input(state)))) };

  it('v0_40 exactly that model is queued, and the old one keeps writing memos', () => {
    const r = commit(state, accept);
    if (r.kind !== 'commit') throw new Error('expected a commit');
    expect(r.pick.kind === 'selected' && r.pick.candidateId).toBe(TURBO);
    expect(r.memoTuned).toBe(false);
    expect(r.state.selection).toMatchObject({ speechId: TURBO, appliedAt: 500 });
    expect(r.state.jobs.map((j) => j.artifactId)).toEqual([TURBO]);
    expect(resolveSpeech(r.state, [SMALL])).toEqual({ id: SMALL, trial: false });
    expect(outcome(evaluateOffer(input(r.state)))).toBe('setup-busy');
  });

  it('v0_40 a card that no longer holds changes nothing', () => {
    const changed: [SetupState, Partial<OfferInput>][] = [
      [{ ...state, speech: speech({ activeId: SMALL, failedIds: [TURBO] }) }, {}],
      [{ ...state, selection: state.selection && { ...state.selection, appliedAt: 200 } }, {}],
      [{ ...state, preference: 'fast' as SpeechPreference }, {}],
      [state, { measurements: [run(TURBO, 120, 9), run(SMALL, 55, 8), run(BASE, 100, 4)] }],
    ];
    for (const [s, over] of changed) expect(commit(s, accept, [], over).kind).toBe('offer-changed');
    const other = commit(state, accept, [], changed[3]?.[1]);
    expect(other.kind === 'offer-changed' && other.offer?.candidateId).toBe(BASE);
  });

  it('v0_40 the two kinds are never the same card, and its messages do not blame the memos', () => {
    const both = input(using(SMALL), { timings: memos(SMALL, 20) });
    const speed = evaluateSpeedOffer(both);
    const better = offered(evaluateModelOffer(both));
    if (speed.kind !== 'offer') throw new Error('expected a speed offer');
    expect(sameOffer(speed.offer, better)).toBe(false);
    expect(sameOffer(better, { ...better })).toBe(true);
    expect(sameOffer(better, { ...better, appliedAt: 7 })).toBe(false);
    expect(acceptToast('gone', 'model')).toBe('That suggestion no longer applies.');
    expect(acceptToast('changed', 'model')).toBe('The suggestion has changed. Check it and tap again.');
    expect(acceptToast('gone', 'speed')).toContain('memos');
  });
});
