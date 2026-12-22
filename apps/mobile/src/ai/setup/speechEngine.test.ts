import {
  NEMOTRON_35_STREAMING_Q8_0_TC,
  PARAKEET_TDT_V3_Q8_0_WRN,
  SPEECH_CANDIDATES,
  SPEECH_MEASUREMENTS,
  SRAVAANI_10_Q8_0_TC,
  isTranscribeCppProductionBuild,
  transcribeCppProductionBuild,
  WHISPER_BASE_Q5_1,
  WHISPER_SMALL_Q5_1,
  WHISPER_TURBO,
} from '@tesseract/shared';

import {
  artifactRole,
  declaredTranscribeCppVariant,
  PHONE_ARTIFACTS,
  PHONE_SPEECH_CANDIDATES,
  phoneSpeechCandidate,
  phoneSpeechCandidatesFor,
  phoneSpeechRuntimes,
  speechIdsCovering,
} from './artifacts';
import { PRODUCTION_SPEECH_ENGINE_KEYS, speechEngineFor, speechEngineKey } from './speechEngine';

/** A registry like production's: each key maps to its own name. */
const ENGINES = Object.fromEntries(PRODUCTION_SPEECH_ENGINE_KEYS.map((k) => [k, k]));

describe('v0_37 speech candidates route to their runtime', () => {
  it('Whisper files load through whisper.rn’s Whisper context', () => {
    for (const c of [WHISPER_TURBO, WHISPER_SMALL_Q5_1, WHISPER_BASE_Q5_1]) {
      expect(speechEngineFor(c, ENGINES)).toBe('whisper.rn/whisper');
    }
  });

  it('Parakeet TDT loads through whisper.rn’s Parakeet context', () => {
    expect(speechEngineFor(PARAKEET_TDT_V3_Q8_0_WRN, ENGINES)).toBe('whisper.rn/parakeet-tdt');
  });

  it('Nemotron loads through the production transcribe.cpp module (plan step 4)', () => {
    expect(speechEngineKey(NEMOTRON_35_STREAMING_Q8_0_TC)).toBe('transcribe.cpp/nemotron-asr');
    expect(speechEngineFor(NEMOTRON_35_STREAMING_Q8_0_TC, ENGINES)).toBe('transcribe.cpp/nemotron-asr');
    // A phone that cannot load the module declares only whisper.rn: Nemotron routes nowhere.
    expect(speechEngineFor(NEMOTRON_35_STREAMING_Q8_0_TC, ENGINES, phoneSpeechRuntimes(null))).toBeNull();
    expect(speechEngineFor(NEMOTRON_35_STREAMING_Q8_0_TC, ENGINES, phoneSpeechRuntimes('armv8'))).toBe(
      'transcribe.cpp/nemotron-asr',
    );
  });

  it('SraVaani (a TDT network, kind parakeet-tdt) loads through the production transcribe.cpp module, not whisper.rn', () => {
    expect(speechEngineKey(SRAVAANI_10_Q8_0_TC)).toBe('transcribe.cpp/parakeet-tdt');
    expect(speechEngineFor(SRAVAANI_10_Q8_0_TC, ENGINES)).toBe('transcribe.cpp/parakeet-tdt');
    expect(speechEngineFor(SRAVAANI_10_Q8_0_TC, ENGINES, phoneSpeechRuntimes(null))).toBeNull();
    // Installable (production rows exist), and only ever handed Hindi or English memos.
    expect(phoneSpeechCandidate(SRAVAANI_10_Q8_0_TC.id)).toBe(SRAVAANI_10_Q8_0_TC);
    expect(speechIdsCovering([SRAVAANI_10_Q8_0_TC.id], ['hi'])).toEqual([SRAVAANI_10_Q8_0_TC.id]);
    expect(speechIdsCovering([SRAVAANI_10_Q8_0_TC.id], ['es'])).toEqual([]);
  });

  it('a runtime the build lacks routes nowhere', () => {
    expect(speechEngineFor(WHISPER_TURBO, ENGINES, [])).toBeNull();
  });

  it('every candidate this build ships has a production engine', () => {
    for (const c of PHONE_SPEECH_CANDIDATES) expect(speechEngineFor(c, ENGINES)).not.toBeNull();
  });
});

describe('v0_37 a model only ever gets memos in languages it transcribes', () => {
  const PARAKEET = PARAKEET_TDT_V3_Q8_0_WRN.id;
  const TURBO = WHISPER_TURBO.id;

  it('Parakeet drops out for a Hindi or English+Hindi memo; Whisper stays', () => {
    expect(speechIdsCovering([PARAKEET, TURBO], ['en'])).toEqual([PARAKEET, TURBO]);
    expect(speechIdsCovering([PARAKEET, TURBO], ['hi'])).toEqual([TURBO]);
    expect(speechIdsCovering([PARAKEET, TURBO], ['en', 'hi'])).toEqual([TURBO]);
    expect(speechIdsCovering([PARAKEET], ['hi'])).toEqual([]);
  });

  it('a transcribe.cpp id counts as installed only once a production-build row exists', () => {
    const measured = SPEECH_MEASUREMENTS.some(
      (m) => m.candidateId === NEMOTRON_35_STREAMING_Q8_0_TC.id && isTranscribeCppProductionBuild(m.runtimeBuild),
    );
    expect(speechIdsCovering([NEMOTRON_35_STREAMING_Q8_0_TC.id], ['hi'])).toEqual(measured ? [NEMOTRON_35_STREAMING_Q8_0_TC.id] : []);
  });
});

describe('v0_37 only shipped runtimes reach install, resolve and Settings', () => {
  // Explicit lab-only rows (review finding 5), so this keeps testing the gate after production
  // rows land; the shipped catalog is then whatever `phoneSpeechCandidatesFor` makes of them.
  const LAB_ONLY = SPEECH_MEASUREMENTS.filter((m) => !isTranscribeCppProductionBuild(m.runtimeBuild));

  it('with lab-only rows the phone catalog is the whisper.rn candidates, Parakeet included', () => {
    expect(phoneSpeechCandidatesFor(SPEECH_CANDIDATES, LAB_ONLY).map((c) => c.id)).toEqual(
      SPEECH_CANDIDATES.filter((c) => c.runtime === 'whisper.rn').map((c) => c.id),
    );
    expect(PHONE_SPEECH_CANDIDATES).toEqual(phoneSpeechCandidatesFor(SPEECH_CANDIDATES, SPEECH_MEASUREMENTS));
    expect(phoneSpeechCandidate(PARAKEET_TDT_V3_Q8_0_WRN.id)).toBe(PARAKEET_TDT_V3_Q8_0_WRN);
  });

  it('a transcribe.cpp candidate is installable exactly when the gate lets it in', () => {
    const id = NEMOTRON_35_STREAMING_Q8_0_TC.id;
    const gated = !PHONE_SPEECH_CANDIDATES.some((c) => c.id === id);
    expect(phoneSpeechCandidate(id) === null).toBe(gated);
    expect(artifactRole(id) === null).toBe(gated);
    expect(PHONE_ARTIFACTS.some((a) => a.id === id)).toBe(!gated);
    expect(artifactRole(PARAKEET_TDT_V3_Q8_0_WRN.id)).toBe('speech');
  });
});

describe('v0_37 transcribe.cpp candidates are gated on a production-build row', () => {
  const lab = SPEECH_MEASUREMENTS.find((m) => m.candidateId === NEMOTRON_35_STREAMING_Q8_0_TC.id);
  if (!lab) throw new Error('the Nemotron lab row is missing');

  it('the lab module’s rows alone keep Nemotron out of the phone catalog', () => {
    expect(phoneSpeechCandidatesFor(SPEECH_CANDIDATES, [lab]).map((c) => c.id)).not.toContain(NEMOTRON_35_STREAMING_Q8_0_TC.id);
  });

  it('a row on a production build (any CPU variant) lets it in; the ranker then checks the variant', () => {
    const measured = { ...lab, runtimeBuild: transcribeCppProductionBuild('dotprod') };
    const ids = phoneSpeechCandidatesFor(SPEECH_CANDIDATES, [measured]).map((c) => c.id);
    expect(ids).toContain(NEMOTRON_35_STREAMING_Q8_0_TC.id);
    expect(ids).toContain(WHISPER_TURBO.id);
  });

  it('the phone declares transcribe.cpp with the exact build of the variant it loads', () => {
    expect(phoneSpeechRuntimes('dotprod')).toEqual([
      { runtime: 'whisper.rn', build: expect.stringContaining('whisper.rn@0.7.4') as string },
      { runtime: 'transcribe.cpp', build: 'transcribe.cpp@0.5.2+af4ea6d+ggml.2ca32666+aborthook.1+wrapper.0d8fbe94c46c+armv8.2-a.fp16.dotprod' },
    ]);
    expect(phoneSpeechRuntimes('armv8')[1]?.build).toBe('transcribe.cpp@0.5.2+af4ea6d+ggml.2ca32666+aborthook.1+wrapper.0d8fbe94c46c+armv8-a');
    expect(phoneSpeechRuntimes(null)).toHaveLength(1);
  });
});

describe('v0_37 the transcribe.cpp build a phone declares', () => {
  const info = (over: Partial<{ loadedVariant: string | null; autoVariant: string; loadError: string | null }>) => ({
    loadedVariant: null,
    autoVariant: 'dotprod',
    loadError: null,
    ...over,
  });

  it('the variant loaded in this process wins (the armv8 fallback included), else the auto choice', () => {
    expect(declaredTranscribeCppVariant(info({}))).toBe('dotprod');
    expect(declaredTranscribeCppVariant(info({ loadedVariant: 'armv8' }))).toBe('armv8');
  });

  it('a library that failed to load declares nothing; so does an unknown value', () => {
    expect(declaredTranscribeCppVariant(info({ loadError: 'libtranscribecpp.so failed to load' }))).toBeNull();
    expect(declaredTranscribeCppVariant(info({ autoVariant: 'sve2' }))).toBeNull();
    expect(declaredTranscribeCppVariant(null)).toBeNull();
  });
});
