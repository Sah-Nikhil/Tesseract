import { WHISPER_SMALL_Q5_1, WHISPER_TURBO, type SpeechPick } from '@tesseract/shared';

import { QWEN3_TITLES } from './artifacts';
import { modelsGeneration, notifyModelsChanged, onModelsChanged } from './readiness';
import { applySelection, INITIAL_SETUP_STATE, jobFailed, type SetupState } from './setupState';
import type { SetupRuntime } from './setupStore';
import { DESKTOP_MODE_LINE, languageNotes, NO_TIMINGS_LINE, setupStatusView, toggleLanguage, WAIT_SOURCE_TEXT } from './statusView';
import type { SpeedOffer } from './speedTuning';

const RUNTIME: SetupRuntime = {
  phase: 'idle',
  check: null,
  speechPick: null,
  titles: null,
  activeArtifactId: null,
  activity: null,
  staged: {},
  waiting: null,
  notice: null,
  speedOffer: null,
};

const SMALL = WHISPER_SMALL_Q5_1.id;

function queued(): SetupState {
  return applySelection(INITIAL_SETUP_STATE, {
    preference: 'fast',
    speechId: SMALL,
    titles: true,
    artifactIds: [SMALL, QWEN3_TITLES.id],
    installedIds: [],
    now: 1,
  });
}

function view(state: SetupState, runtime: Partial<SetupRuntime> = {}, activeSpeechId: string | null = null) {
  return setupStatusView({ state, runtime: { ...RUNTIME, ...runtime }, activeSpeechId, titlesInstalled: false });
}

describe('v0_37 setup status line', () => {
  it('shows download progress and the remaining size across the queue', () => {
    const v = view(queued(), {
      activeArtifactId: SMALL,
      activity: 'downloading',
      staged: { [SMALL]: Math.floor(WHISPER_SMALL_Q5_1.artifact.bytes / 2) },
    });
    expect(v.headline).toBe('Downloading Whisper small · 50%');
    expect(v.progress).toBeCloseTo(0.5);
    expect(v.remainingBytes).toBe(Math.ceil(WHISPER_SMALL_Q5_1.artifact.bytes / 2) + QWEN3_TITLES.bytes);
  });

  it('says what the queue waits for', () => {
    expect(view(queued(), { waiting: 'wifi' })).toMatchObject({ headline: 'Waiting for Wi-Fi.', waitingForWifi: true });
    expect(view(queued(), { waiting: 'offline' }).headline).toBe('Waiting for a connection.');
    expect(view(queued(), { waiting: 'memory' }).headline).toContain('memory');
  });

  it('offers Retry once a job has given up, with its reason', () => {
    let s = queued();
    for (let i = 0; i < 4; i++) s = jobFailed(s, SMALL, 'The download server refused the file (HTTP 403).', 0);
    const v = view(s);
    expect(v.canRetry).toBe(true);
    expect(v.headline).toBe('A download stopped.');
    expect(v.lines.join(' ')).toContain('HTTP 403');
  });

  it('reports the ranker’s choice and why nothing qualifies', () => {
    const v = view(INITIAL_SETUP_STATE, {
      speechPick: { kind: 'unavailable', reasons: ['Whisper large-v3-turbo needs 1.1 GB free; 0.2 GB is free.'] },
    });
    expect(v.lines[0]).toContain('not available');
    expect(v.lines[1]).toContain('free');
  });

  it('is ready with the active model, and says when nothing is set up', () => {
    expect(view(INITIAL_SETUP_STATE, {}, WHISPER_TURBO.id).headline).toBe('Ready · Whisper large-v3-turbo');
    expect(view(INITIAL_SETUP_STATE).headline).toContain('Not set up');
  });
});

describe('v0_37 readiness events reach a drain that is already running', () => {
  it('bumps the generation and calls listeners on every change', () => {
    const seen = modelsGeneration();
    let calls = 0;
    const off = onModelsChanged(() => {
      calls += 1;
    });
    notifyModelsChanged();
    notifyModelsChanged();
    // A drain that captured `seen` before the event sees it changed on its next pass.
    expect(modelsGeneration()).toBe(seen + 2);
    expect(calls).toBe(2);
    off();
    notifyModelsChanged();
    expect(calls).toBe(2);
  });
});

describe('v0_37 language picker', () => {
  it('toggles a language, keeps display order, and never empties the choice', () => {
    expect(toggleLanguage(['en'], 'hi')).toEqual(['en', 'hi']);
    expect(toggleLanguage(['hi'], 'en')).toEqual(['en', 'hi']);
    expect(toggleLanguage(['en', 'hi'], 'en')).toEqual(['hi']);
    expect(toggleLanguage(['en'], 'en')).toEqual(['en']);
  });

  it('says mixed Hindi-English is not supported, and that several languages are detected per memo', () => {
    expect(languageNotes(['en'])).toEqual([]);
    expect(languageNotes(['hi']).join(' ')).toContain('mix Hindi and English');
    const both = languageNotes(['en', 'hi']).join(' ');
    expect(both).toContain('detected');
    expect(both).toContain('aren’t supported yet');
  });

  it('v0_37_1 says Hindi is shown in Latin letters and where to change it, not that it is Devanagari', () => {
    const hi = languageNotes(['hi']).join(' ');
    expect(hi).toContain('shown in Latin letters');
    expect(hi).toContain('Settings');
    expect(hi).not.toContain('written in Devanagari');
  });
});

describe('v0_37 tap-to-play warning', () => {
  const pick = (perLineTimings: boolean): SpeechPick => ({
      kind: 'selected',
      candidateId: SMALL,
      basis: 'measured',
      overBudget: false,
      roleFallback: false,
      expectedWaitMs: 40_000,
      errorPct: 8,
      perLineTimings,
      downloadBytes: 0,
      notes: [],
    });

  it('warns when the chosen model has no per-line timings, and only then', () => {
    expect(view(queued(), { speechPick: pick(false) }).lines).toContain(NO_TIMINGS_LINE);
    expect(view(queued(), { speechPick: pick(true) }).lines).not.toContain(NO_TIMINGS_LINE);
    // After a relaunch (no pick in memory) a model with timings says nothing either.
    expect(view(queued()).lines).not.toContain(NO_TIMINGS_LINE);
  });
});

describe('v0_37 speed suggestion copy', () => {
  const pick: Extract<SpeechPick, { kind: 'selected' }> = {
    kind: 'selected',
    candidateId: SMALL,
    basis: 'measured',
    overBudget: false,
    roleFallback: false,
    expectedWaitMs: 30_000,
    waitSource: 'scaled-from-memos',
    errorPct: 8,
    perLineTimings: true,
    downloadBytes: 190_085_487,
    notes: [],
  };
  const offer: SpeedOffer = {
    kind: 'speed',
    candidateId: SMALL,
    activeId: WHISPER_TURBO.id,
    preference: 'balanced',
    languages: ['en'],
    appliedAt: null,
    factor: 2,
    memos: 4,
    newestMemoAt: 9,
    current: { waitSec: 110, estimateSec: 55, estimateSource: 'phone-model' },
    offered: { waitSec: 30, source: 'scaled-from-memos' },
    pick,
  };
  const ready = (): SetupState => ({ ...INITIAL_SETUP_STATE, onboarding: 'done' });

  it('labels every wait with where it comes from', () => {
    const v = view(ready(), { speedOffer: offer }, WHISPER_TURBO.id);
    expect(v.headline).toBe('A better model fits');
    expect(v.headline.length).toBeLessThanOrEqual(28);
    expect(v.offer?.title).toBe('This phone is slower than expected');
    const text = v.offer?.lines.join(' ') ?? '';
    expect(text).toContain('Your last 4 memos took about 110 s per minute of audio with Whisper large-v3-turbo (measured from your memos)');
    expect(text).toContain('Setup expected about 55 s (measured on your phone model)');
    expect(text).toContain('Whisper small fits Balanced better: about 30 s per minute (estimated from your memos). It downloads 190 MB.');
    expect(v.offer?.acceptLabel).toBe('Switch to Whisper small');
    expect(v.offer?.declineLabel).toBe('Keep Whisper large-v3-turbo');
    const elsewhere = view(ready(), { speedOffer: { ...offer, factor: 0.5, current: { ...offer.current, estimateSource: 'similar-phones' } } }, WHISPER_TURBO.id);
    expect(elsewhere.offer?.title).toBe('This phone is faster than expected');
    expect(elsewhere.offer?.lines.join(' ')).toContain(`(${WAIT_SOURCE_TEXT['similar-phones']})`);
  });

  it('uses a neutral title when the waits it shows read the same', () => {
    const even = { ...offer, factor: 1.004, current: { waitSec: 55.2, estimateSec: 55, estimateSource: 'similar-phones' as const } };
    const v = view(ready(), { speedOffer: even }, WHISPER_TURBO.id);
    expect(v.offer?.title).toBe('Your memos suggest another model');
    expect(v.offer?.lines.join(' ')).toContain('took about 55 s per minute');
    expect(v.offer?.lines.join(' ')).toContain('Setup expected about 55 s');
  });

  it('labels the chosen model’s wait, and shows no card without an offer', () => {
    expect(view(queued(), { speechPick: pick }).lines[0]).toBe(
      'Transcription: Whisper small. About 30 s for a one-minute memo (estimated from your memos).',
    );
    expect(view(queued(), { speechPick: { ...pick, waitSource: 'phone-model' } }).lines[0]).toContain('(measured on your phone model)');
    const none = view(ready(), {}, WHISPER_TURBO.id);
    expect(none.offer).toBeNull();
    expect(none.headline).toBe('Ready · Whisper large-v3-turbo');
  });
});

// v0.37.1 (device run N1, 2026-12-16): Apply with "Transcribed by" on Desktop chose Nemotron and
// queued nothing (by design: the desktop transcribes), but the screen only said "No transcription
// model on this phone", so three taps of Apply looked broken.
describe('v0_37_1 a setup applied in Desktop mode says why nothing downloads', () => {
  const applied = (mode: 'desktop' | 'phone') =>
    applySelection(INITIAL_SETUP_STATE, {
      preference: 'balanced',
      speechId: SMALL,
      titles: false,
      artifactIds: [],
      installedIds: [],
      now: 1,
      mode,
    });

  it('v0_37_1 Desktop mode: the reason and what starts the download come first', () => {
    const s = { ...applied('desktop'), onboarding: 'done' as const };
    const v = view(s);
    expect(v.headline).toBe('No transcription model on this phone.');
    expect(v.lines[0]).toBe(DESKTOP_MODE_LINE);
  });

  it('v0_37_1 any other mode, a download under way, or a model in use says nothing of the kind', () => {
    expect(view({ ...applied('phone'), onboarding: 'done' }).lines).not.toContain(DESKTOP_MODE_LINE);
    expect(view({ ...applied('desktop'), onboarding: 'done' }, {}, SMALL).lines).not.toContain(DESKTOP_MODE_LINE);
    expect(view(queued()).lines).not.toContain(DESKTOP_MODE_LINE);
  });
});
