import { describe, expect, it } from 'bun:test';

import {
  chipKey,
  correctForObservedSpeed,
  DEFAULT_SPEECH_LANGUAGES,
  geometricMeanErrorPct,
  NEMOTRON_35_STREAMING_Q8_0_TC,
  PARAKEET_TDT_V3_Q8_0_WRN,
  parseModelArtifact,
  parseSpeechLanguages,
  parseSpeechPreference,
  ramClassGb,
  rankSpeechModels,
  SPEECH_CANDIDATES,
  SPEECH_LANGUAGES,
  SPEECH_MEASUREMENTS,
  SPEECH_POLICY,
  SRAVAANI_10_Q8_0_TC,
  computeRtfFor,
  speechDecodeLanguage,
  speechLanguageGapNotes,
  TRANSCRIBE_CPP_LAB_BUILD,
  transcribeCppProductionBuild,
  isTranscribeCppProductionBuild,
  rowForLanguageHints,
  speedRowFor,
  transcribeCppLanguageHintFor,
  WHISPER_RN_BUILD,
  waitSecondsPerMinute,
  WHISPER_TURBO,
  WHISPER_TURBO_ID,
  type SpeechCandidate,
  type SpeechDeviceProfile,
  type SpeechMeasurement,
  type TranscribeCppCpuVariant,
} from './speech-setup';

/** What the removed i8mm library's build string was (lab-10, 2026-12-09); nothing may count it. */
const RETIRED_I8MM_BUILD = `${transcribeCppProductionBuild('dotprod')}.i8mm`;

const GiB = 2 ** 30;

// Synthetic fixtures for the ranker's arithmetic only. They are not measurements and never
// enter SPEECH_MEASUREMENTS.
function candidate(id: string, over: Partial<SpeechCandidate> = {}): SpeechCandidate {
  return {
    id,
    label: id,
    artifact: { id, filename: `${id}.bin`, url: `https://example.invalid/${id}.bin`, bytes: 100_000_000, sha256: 'a'.repeat(64) },
    runtime: 'whisper.rn',
    kind: 'whisper',
    languages: ['en', 'hi'],
    perLineTimings: true,
    ...over,
  };
}

const A = candidate('a'); // slow, most accurate
const B = candidate('b'); // middle
const C = candidate('c'); // fast, least accurate

/** A run whose wait for one minute of audio is `waitSec` (all compute, no load). */
function run(id: string, waitSec: number, wer: Record<string, number>, over: Partial<SpeechMeasurement> = {}): SpeechMeasurement {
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
    werPctByLanguage: wer,
    inventsWordsOnSilence: false,
    mixedHiEnWerPct: null,
    passes: { draft: true, final: true },
    record: 'fixture',
    source: 'fixture',
    ...over,
  };
}

// With SPEECH_POLICY (Balanced ≤ 60 s/min, Fast ≤ 20, Accurate ≤ 180, 30 s free, 0.1/s):
//   a: 120 s, 5%  → over Balanced's budget; Accurate's model
//   b:  50 s, 8%  → cost 8 + 0.1 × 20 = 10; Balanced's model
//   c:  15 s, 12% → cost 12; quicker than b and within 20 s, so Fast's model
const RUNS = [run('a', 120, { en: 5 }), run('b', 50, { en: 8 }), run('c', 15, { en: 12 })];

const PROFILE: SpeechDeviceProfile = {
  chip: 'qualcomm:sm7635',
  totalRamBytes: 11.2 * GiB,
  lowRamDevice: false,
  freeBytes: 50e9,
  runtimes: [{ runtime: 'whisper.rn', build: WHISPER_RN_BUILD }],
  installedIds: [],
};

function pick(over: Partial<Parameters<typeof rankSpeechModels>[0]> = {}) {
  return rankSpeechModels({
    preference: 'balanced',
    profile: PROFILE,
    candidates: [A, B, C],
    measurements: RUNS,
    policy: SPEECH_POLICY,
    baselineId: 'a',
    ...over,
  });
}

function id(p: ReturnType<typeof rankSpeechModels>): string | null {
  return p.kind === 'selected' ? p.candidateId : null;
}

function notes(p: ReturnType<typeof rankSpeechModels>): string {
  return p.kind === 'selected' ? p.notes.join(' ') : p.reasons.join(' ');
}

describe('v0_37 speech catalog', () => {
  it('reads the baseline from the shared artifact with the agreed id', () => {
    expect(WHISPER_TURBO.id).toBe(WHISPER_TURBO_ID);
    expect(WHISPER_TURBO.artifact.id).toBe(WHISPER_TURBO_ID);
    expect(WHISPER_TURBO.artifact.filename.endsWith('.bin')).toBe(true);
  });

  it('every candidate artifact is well formed and ids are unique', () => {
    for (const c of SPEECH_CANDIDATES) {
      expect(parseModelArtifact(c.artifact)).toEqual(c.artifact);
      expect(c.artifact.id).toBe(c.id);
    }
    expect(new Set(SPEECH_CANDIDATES.map((c) => c.id)).size).toBe(SPEECH_CANDIDATES.length);
    expect(new Set(SPEECH_CANDIDATES.map((c) => c.artifact.filename)).size).toBe(SPEECH_CANDIDATES.length);
  });

  it('the shipping Whisper files are multilingual and return per-line timings', () => {
    for (const c of SPEECH_CANDIDATES.filter((x) => x.kind === 'whisper')) {
      expect(c.languages).toEqual(SPEECH_LANGUAGES.map((l) => l.code));
      expect(c.perLineTimings).toBe(true);
    }
  });

  it('rejects malformed artifacts', () => {
    const ok = { id: 'x', filename: 'x.bin', url: 'https://h/x.bin', bytes: 1, sha256: 'b'.repeat(64) };
    expect(() => parseModelArtifact({ ...ok, sha256: 'B'.repeat(64) })).toThrow();
    expect(() => parseModelArtifact({ ...ok, url: 'http://h/x.bin' })).toThrow();
    expect(() => parseModelArtifact({ ...ok, filename: '../x.bin' })).toThrow();
    expect(() => parseModelArtifact({ ...ok, bytes: 0 })).toThrow();
    expect(() => parseModelArtifact(null)).toThrow();
  });

  it('every shipped measurement names a catalog candidate, its runtime and the counted build', () => {
    for (const m of SPEECH_MEASUREMENTS) {
      const c = SPEECH_CANDIDATES.find((x) => x.id === m.candidateId);
      expect(c?.runtime).toBe(m.runtime);
      // transcribe.cpp: the lab-only module's row (provenance) or one row per production variant.
      if (m.runtime === 'whisper.rn') expect(m.runtimeBuild).toBe(WHISPER_RN_BUILD);
      else expect(m.runtimeBuild === TRANSCRIBE_CPP_LAB_BUILD || isTranscribeCppProductionBuild(m.runtimeBuild)).toBe(true);
      expect(m.record.length).toBeGreaterThan(0);
      expect(m.source).toContain('results-');
    }
  });

  it('unknown preferences read as Balanced', () => {
    expect(parseSpeechPreference('fast')).toBe('fast');
    expect(parseSpeechPreference('turbo')).toBe('balanced');
    expect(parseSpeechPreference(undefined)).toBe('balanced');
  });
});

describe('v0_37 speech languages', () => {
  it('a stored choice keeps known codes only, once each, in display order, never empty', () => {
    expect(parseSpeechLanguages(['hi', 'en', 'hi', 'xx', 3])).toEqual(['en', 'hi']);
    expect(parseSpeechLanguages([])).toEqual(['en']);
    expect(parseSpeechLanguages(undefined)).toEqual(['en']);
    expect(parseSpeechLanguages('hi')).toEqual(['en']);
    expect(DEFAULT_SPEECH_LANGUAGES).toEqual(['en']);
  });

  it('one language is forced; several let Whisper detect; nothing chosen is English', () => {
    expect(speechDecodeLanguage(['en'])).toBe('en');
    expect(speechDecodeLanguage(['hi'])).toBe('hi');
    expect(speechDecodeLanguage(['en', 'hi'])).toBe('auto');
    expect(speechDecodeLanguage([])).toBe('en');
  });

  it('error is the geometric mean across languages, each floored first', () => {
    expect(geometricMeanErrorPct([4, 16], 1)).toBeCloseTo(8, 6);
    expect(geometricMeanErrorPct([0, 16], 1)).toBeCloseTo(4, 6);
    expect(geometricMeanErrorPct([9], 1)).toBeCloseTo(9, 6);
  });

  it('wait is load plus compute for one minute of audio', () => {
    expect(waitSecondsPerMinute({ coldLoadMs: 2000, computeRtfFull: 0.5 })).toBe(32);
  });
});

describe('v0_37 hardware classes', () => {
  it('rounds reported RAM up to the size the phone is sold with', () => {
    expect(ramClassGb(11.2 * GiB)).toBe(12);
    expect(ramClassGb(7.4 * GiB)).toBe(8);
    expect(ramClassGb(5.6 * GiB)).toBe(6);
    expect(ramClassGb(3.7 * GiB)).toBe(4);
    expect(ramClassGb(null)).toBeNull();
    expect(ramClassGb(0)).toBeNull();
  });

  it('keys the chip by SoC, else by hardware, else null', () => {
    expect(chipKey('QTI', 'SM7635', 'qcom')).toBe('qti:sm7635');
    expect(chipKey('unknown', 'SM7635', null)).toBe('soc:sm7635');
    expect(chipKey(null, 'unknown', 'mt6789')).toBe('hw:mt6789');
    expect(chipKey(null, null, '')).toBeNull();
  });
});

describe('v0_37 roles on a measured class', () => {
  it('Balanced takes the lowest cost within 60 s per minute, never a slower model', () => {
    const p = pick();
    expect(id(p)).toBe('b');
    expect(p.kind === 'selected' && p.overBudget).toBe(false);
    expect(p.kind === 'selected' && p.roleFallback).toBe(false);
    expect(p.kind === 'selected' && p.expectedWaitMs).toBe(50_000);
    expect(p.kind === 'selected' && p.errorPct).toBeCloseTo(8, 6);
  });

  it('Balanced’s cost charges each second past the free 30 s', () => {
    // d: 7 + 0.1 × 28 = 9.8 beats b's 10; e: 7.5 + 2.8 = 10.3 does not.
    const D = candidate('d');
    expect(id(pick({ candidates: [A, B, C, D], measurements: [...RUNS, run('d', 58, { en: 7 })] }))).toBe('d');
    const E = candidate('e');
    expect(id(pick({ candidates: [A, B, C, E], measurements: [...RUNS, run('e', 58, { en: 7.5 })] }))).toBe('b');
  });

  it('Balanced falls back to the fastest model, flagged, when nothing is within its budget', () => {
    const slow = [run('a', 200, { en: 5 }), run('b', 90, { en: 8 }), run('c', 70, { en: 12 })];
    const p = pick({ measurements: slow });
    expect(id(p)).toBe('c');
    expect(p.kind === 'selected' && p.overBudget).toBe(true);
    expect(notes(p)).toContain('fastest');
  });

  it('Fast takes the most accurate model quicker than Balanced within 20 s per minute', () => {
    expect(id(pick({ preference: 'fast' }))).toBe('c');
    // c2 is quicker than b and more accurate than c. f is more accurate still but takes 25 s
    // (it lacks timings, so its cost, 9 + 5, keeps it out of Balanced too).
    const C2 = candidate('c2');
    const F = candidate('f', { perLineTimings: false });
    const runs = [...RUNS, run('c2', 18, { en: 10.5 }), run('f', 25, { en: 9 })];
    expect(id(pick({ preference: 'fast', candidates: [A, B, C, C2, F], measurements: runs }))).toBe('c2');
  });

  it('Fast with no quicker model uses Balanced’s and says why', () => {
    const p = pick({ preference: 'fast', candidates: [A, B], measurements: RUNS.slice(0, 2) });
    expect(id(p)).toBe('b');
    expect(p.kind === 'selected' && p.roleFallback).toBe(true);
    expect(notes(p)).toContain('quicker');
  });

  it('Accurate takes the most accurate model better than Balanced within 180 s per minute', () => {
    expect(id(pick({ preference: 'accurate' }))).toBe('a');
    // a2 is more accurate still but takes 200 s per minute.
    const A2 = candidate('a2');
    const runs = [...RUNS, run('a2', 200, { en: 3 })];
    expect(id(pick({ preference: 'accurate', candidates: [A, A2, B, C], measurements: runs }))).toBe('a');
  });

  it('Accurate with no better model uses Balanced’s and says why', () => {
    const p = pick({ preference: 'accurate', candidates: [B, C], measurements: RUNS.slice(1) });
    expect(id(p)).toBe('b');
    expect(p.kind === 'selected' && p.roleFallback).toBe(true);
    expect(notes(p)).toContain('more accurate');
  });

  it('each model fills one role at most', () => {
    // f is the fastest and the most accurate, so it is Balanced; Fast and Accurate fall back.
    const F = candidate('f');
    const runs = [run('f', 10, { en: 4 }), run('b', 50, { en: 8 })];
    for (const preference of ['balanced', 'fast', 'accurate'] as const) {
      const p = pick({ preference, candidates: [F, B], measurements: runs });
      expect(id(p)).toBe('f');
    }
    // g is quicker and more accurate than Balanced's b, but lacks timings (cost 6 + 5 = 11 > 10),
    // so it is Fast's model, and Accurate may not take it again.
    const G = candidate('g', { perLineTimings: false });
    const gRuns = [run('b', 50, { en: 8 }), run('g', 15, { en: 6 })];
    expect(id(pick({ preference: 'balanced', candidates: [B, G], measurements: gRuns }))).toBe('b');
    expect(id(pick({ preference: 'fast', candidates: [B, G], measurements: gRuns }))).toBe('g');
    const acc = pick({ preference: 'accurate', candidates: [B, G], measurements: gRuns });
    expect(id(acc)).toBe('b');
    expect(acc.kind === 'selected' && acc.roleFallback).toBe(true);
  });

  it('a model without per-line timings is eligible, costs more, and is flagged', () => {
    const NT = candidate('nt', { perLineTimings: false });
    const T = candidate('t');
    // Same numbers: the one with timings wins Balanced.
    const same = [run('nt', 40, { en: 7 }), run('t', 40, { en: 7 })];
    expect(id(pick({ candidates: [NT, T], measurements: same }))).toBe('t');
    // Alone it is still chosen, and the pick says tap-to-play won't work.
    const p = pick({ candidates: [NT], measurements: [run('nt', 40, { en: 7 })] });
    expect(id(p)).toBe('nt');
    expect(p.kind === 'selected' && p.perLineTimings).toBe(false);
    // Missing the flag counts as no timings.
    const U = candidate('u', { perLineTimings: undefined });
    const q = pick({ candidates: [U], measurements: [run('u', 40, { en: 7 })] });
    expect(q.kind === 'selected' && q.perLineTimings).toBe(false);
  });

  it('a model failing either role is not eligible (ADR-0058: long finals too)', () => {
    const runs = [run('a', 120, { en: 5 }, { passes: { draft: true, final: false } }), ...RUNS.slice(1)];
    expect(id(pick({ preference: 'accurate', measurements: runs }))).toBe('b');
    const noDraft = [run('c', 15, { en: 12 }, { passes: { draft: false, final: true } }), ...RUNS.slice(0, 2)];
    expect(id(pick({ preference: 'fast', measurements: noDraft }))).toBe('b');
  });

  it('a measurement from another runtime build does not count', () => {
    const runs = RUNS.map((m) => (m.candidateId === 'c' ? { ...m, runtimeBuild: 'whisper.rn@0.8.0' } : m));
    expect(id(pick({ preference: 'fast', measurements: runs }))).toBe('b');
  });

  it('a model whose measured peak leaves too little headroom is skipped', () => {
    const runs = RUNS.map((m) => (m.candidateId === 'b' ? { ...m, peakRssBytes: 10 * GiB } : m));
    expect(id(pick({ measurements: runs }))).toBe('c');
  });

  it('an installed model breaks a tie', () => {
    const tie = [run('a', 40, { en: 7 }), run('b', 40, { en: 7 })];
    expect(id(pick({ measurements: tie, candidates: [A, B] }))).toBe('a');
    expect(id(pick({ measurements: tie, candidates: [A, B], profile: { ...PROFILE, installedIds: ['b'] } }))).toBe('b');
  });

  it('reports what is left to download, counting staged bytes', () => {
    const p = pick({ preference: 'fast', profile: { ...PROFILE, stagedBytes: { c: 40_000_000 } } });
    expect(p.kind === 'selected' && p.downloadBytes).toBe(60_000_000);
    const q = pick({ preference: 'fast', profile: { ...PROFILE, installedIds: ['c'] } });
    expect(q.kind === 'selected' && q.downloadBytes).toBe(0);
  });

  it('ignores the mixed Hindi-English slot: no model is offered for mixed speech yet', () => {
    const runs = RUNS.map((m) => (m.candidateId === 'b' ? { ...m, mixedHiEnWerPct: 95 } : m));
    expect(id(pick({ measurements: runs }))).toBe('b');
  });
});

describe('v0_37 languages in the ranking', () => {
  const X = candidate('x');
  const Y = candidate('y');

  it('ranks on the geometric mean across the chosen languages', () => {
    // x: √(4 × 16) = 8, y: 9 → x is Balanced (an arithmetic mean, 10 vs 9, would pick y).
    const runs = [run('x', 40, { en: 4, hi: 16 }), run('y', 40, { en: 9, hi: 9 })];
    const p = pick({ languages: ['en', 'hi'], candidates: [X, Y], measurements: runs, baselineId: 'x' });
    expect(id(p)).toBe('x');
    expect(p.kind === 'selected' && p.errorPct).toBeCloseTo(8, 6);
    // Hindi alone: y's 9 beats x's 16.
    expect(id(pick({ languages: ['hi'], candidates: [X, Y], measurements: runs, baselineId: 'x' }))).toBe('y');
  });

  it('a model above 20% in any chosen language is not eligible', () => {
    const runs = [run('x', 40, { en: 4, hi: 21 }), run('y', 40, { en: 9, hi: 12 })];
    const both = pick({ languages: ['en', 'hi'], candidates: [X, Y], measurements: runs, baselineId: 'y' });
    expect(id(both)).toBe('y');
    const onlyX = pick({ languages: ['en', 'hi'], candidates: [X], measurements: runs.slice(0, 1), baselineId: 'x' });
    expect(onlyX.kind).toBe('unavailable');
    expect(notes(onlyX)).toContain('Hindi');
    // Hindi not chosen: its Hindi error does not matter.
    expect(id(pick({ languages: ['en'], candidates: [X, Y], measurements: runs, baselineId: 'y' }))).toBe('x');
  });

  it('the worst recorded run sets a language’s error', () => {
    const runs = [run('x', 40, { en: 4, hi: 12 }), run('x', 40, { en: 4, hi: 22 }, { hardware: { chip: 'other', ramGb: 8 } })];
    expect(pick({ languages: ['hi'], candidates: [X], measurements: runs, baselineId: 'x' }).kind).toBe('unavailable');
  });

  it('an English-only model drops out once another language is chosen', () => {
    const EN = candidate('tiny.en', { languages: ['en'] });
    const runs = [run('tiny.en', 10, { en: 3 }), run('x', 40, { en: 6, hi: 10 })];
    expect(id(pick({ languages: ['en'], candidates: [EN, X], measurements: runs, baselineId: 'x' }))).toBe('tiny.en');
    expect(id(pick({ languages: ['en', 'hi'], candidates: [EN, X], measurements: runs, baselineId: 'x' }))).toBe('x');
    const alone = pick({ languages: ['en', 'hi'], candidates: [EN], measurements: runs.slice(0, 1), baselineId: 'tiny.en' });
    expect(alone.kind).toBe('unavailable');
    expect(notes(alone)).toContain('Hindi');
  });

  it('a language measured nowhere keeps the baseline and says it is unmeasured', () => {
    // a is the baseline; every run measured English only.
    const p = pick({ languages: ['en', 'hi'] });
    expect(id(p)).toBe('a');
    expect(p.kind === 'selected' && p.basis).toBe('unmeasured-baseline');
    expect(p.kind === 'selected' && p.errorPct).toBeNull();
    expect(notes(p)).toContain('Hindi');
    // This class is measured (in English), so it does not claim the phone is unmeasured.
    expect(notes(p)).not.toContain('This phone has not been measured');
  });
});

describe('v0_37 silence filter', () => {
  it('a model that writes words on silence is never eligible, however accurate', () => {
    const runs = [run('a', 120, { en: 5 }), run('b', 50, { en: 2 }, { inventsWordsOnSilence: true }), run('c', 15, { en: 12 })];
    const p = pick({ measurements: runs });
    expect(id(p)).toBe('c');
    const only = pick({ candidates: [B], measurements: runs, baselineId: 'b' });
    expect(only.kind).toBe('unavailable');
    expect(notes(only)).toContain('nobody is speaking');
  });
});

describe('v0_37 rankSpeechModels on an unknown or unmeasured phone', () => {
  it('an unknown chip gets the baseline when its worst measured peak fits, whatever the slider', () => {
    const profile = { ...PROFILE, chip: 'mediatek:mt6789' };
    expect(id(pick({ preference: 'fast', profile }))).toBe('a');
    const p = pick({ preference: 'accurate', profile });
    expect(p.kind === 'selected' && p.basis).toBe('measured-elsewhere');
  });

  it('an unknown chip with little RAM gets the smallest measured model that fits', () => {
    const runs = [
      run('a', 120, { en: 5 }, { peakRssBytes: 3 * GiB }),
      run('b', 50, { en: 8 }, { peakRssBytes: 1.2 * GiB }),
      run('c', 15, { en: 12 }, { peakRssBytes: 0.6 * GiB }),
    ];
    const profile = { ...PROFILE, chip: 'mediatek:mt6789', totalRamBytes: 3.6 * GiB };
    expect(id(pick({ measurements: runs, profile }))).toBe('c');
  });

  it('a different RAM class of a measured chip is treated as unmeasured', () => {
    const p = pick({ preference: 'fast', profile: { ...PROFILE, totalRamBytes: 7.4 * GiB } });
    expect(p.kind === 'selected' && p.basis).toBe('measured-elsewhere');
  });

  it('with no measurements at all, keeps today’s baseline and says it is unmeasured', () => {
    const p = rankSpeechModels({ preference: 'fast', profile: { ...PROFILE, chip: null }, measurements: [] });
    expect(id(p)).toBe(WHISPER_TURBO_ID);
    expect(p.kind === 'selected' && p.basis).toBe('unmeasured-baseline');
    expect(p.kind === 'selected' && p.expectedWaitMs).toBeNull();
    expect(p.kind === 'selected' && p.perLineTimings).toBe(true);
    expect(notes(p)).toContain('No phone has been measured yet');
    expect(notes(p)).not.toContain('Hindi');
  });

  it('with no measurements and Hindi chosen, still the baseline, noting Hindi is unmeasured', () => {
    const p = rankSpeechModels({ preference: 'balanced', profile: PROFILE, languages: ['hi'], measurements: [] });
    expect(id(p)).toBe(WHISPER_TURBO_ID);
    expect(p.kind === 'selected' && p.basis).toBe('unmeasured-baseline');
    expect(notes(p)).toContain('Hindi');
  });

  it('refuses when measured peaks exist for the baseline and none fit', () => {
    const runs = [run('a', 120, { en: 5 }, { peakRssBytes: 8 * GiB })];
    const p = pick({ measurements: runs, profile: { ...PROFILE, chip: null, totalRamBytes: 3.6 * GiB } });
    expect(p.kind).toBe('unavailable');
  });

  it('never falls back to a baseline that failed on this phone or over the language cap', () => {
    const failedHere = [run('a', 120, { en: 5 }, { passes: { draft: true, final: false } })];
    expect(pick({ candidates: [A], measurements: failedHere }).kind).toBe('unavailable');
    const poorHindi = [run('a', 120, { en: 5, hi: 40 })];
    expect(pick({ languages: ['hi'], candidates: [A], measurements: poorHindi }).kind).toBe('unavailable');
  });
});

describe('v0_37 rankSpeechModels hard filters', () => {
  it('no runtime, a low-RAM device or an unsupported language leaves nothing', () => {
    expect(pick({ profile: { ...PROFILE, runtimes: [] } }).kind).toBe('unavailable');
    expect(pick({ profile: { ...PROFILE, lowRamDevice: true } }).kind).toBe('unavailable');
    const lang = pick({ languages: ['ja'] });
    expect(lang.kind).toBe('unavailable');
    expect(notes(lang)).toContain('Japanese');
  });

  it('counts staging and the reserve against free space, but not for installed models', () => {
    const tight = { ...PROFILE, freeBytes: 300_000_000 };
    const p = pick({ preference: 'fast', profile: tight });
    expect(p.kind).toBe('unavailable');
    expect(notes(p)).toContain('free');
    expect(id(pick({ preference: 'fast', profile: { ...tight, installedIds: ['c'] } }))).toBe('c');
  });
});

describe('v0_37 speed learned from the phone’s memos (plan step 6)', () => {
  /** The phone's memos measured `id` at `waitSec` per audio minute (all compute, no load). */
  const observed = (cid: string, waitSec: number) => ({ candidateId: cid, coldLoadMs: 0, computeRtfFull: waitSec / 60 });
  const correct = (over: Partial<Parameters<typeof correctForObservedSpeed>[0]> = {}) =>
    correctForObservedSpeed({
      preference: 'balanced',
      profile: PROFILE,
      candidates: [A, B, C],
      measurements: RUNS,
      policy: SPEECH_POLICY,
      baselineId: 'a',
      observed: observed('b', 50),
      ...over,
    });

  it('memos that match the estimate change nothing', () => {
    const c = correct();
    expect(c?.factor).toBeCloseTo(1, 9);
    expect(c?.estimateSource).toBe('phone-model');
    expect(id(c?.pick ?? pick())).toBe('b');
    expect(c?.pick.kind === 'selected' && c.pick.waitSource).toBe('your-memos');
  });

  it('a phone twice as slow as estimated moves Balanced to the quicker model, with scaled waits', () => {
    // b 100 s (over 60), c 30 s (within), a 240 s → Balanced = c.
    const c = correct({ observed: observed('b', 100) });
    expect(c?.factor).toBeCloseTo(2, 9);
    expect(id(c?.pick ?? pick())).toBe('c');
    expect(c?.pick.kind === 'selected' && c.pick.expectedWaitMs).toBe(30_000);
    expect(c?.pick.kind === 'selected' && c.pick.waitSource).toBe('scaled-from-memos');
    expect(c?.waits.b).toEqual({ waitSec: 100, source: 'your-memos' });
    expect(c?.waits.a?.waitSec).toBeCloseTo(240, 6);
  });

  it('a phone much quicker than estimated moves Balanced to the more accurate model', () => {
    // ×0.4: a 48 s, cost 5 + 0.1 × 18 = 6.8; b 20 s, cost 8 → Balanced = a.
    expect(id(correct({ observed: observed('b', 20) })?.pick ?? pick())).toBe('a');
  });

  it('keeps the user’s slider: Fast still means the quickest role', () => {
    expect(id(correct({ preference: 'fast', observed: observed('b', 100) })?.pick ?? pick())).not.toBe('a');
  });

  it('an unmeasured class is corrected from the class whose speed is closest to the memos', () => {
    const quick = { chip: 'qualcomm:sm8650', ramGb: 12 };
    const slow = { chip: 'mediatek:mt6789', ramGb: 12 };
    const runs = [
      run('a', 60, { en: 5 }, { hardware: quick }),
      run('b', 25, { en: 8 }, { hardware: quick }),
      run('c', 8, { en: 12 }, { hardware: quick }),
      run('a', 240, { en: 5 }, { hardware: slow }),
      run('b', 100, { en: 8 }, { hardware: slow }),
      run('c', 30, { en: 12 }, { hardware: slow }),
    ];
    const c = correct({ profile: { ...PROFILE, chip: 'samsung:s5e8835' }, measurements: runs, observed: observed('b', 110) });
    expect(c?.estimateSource).toBe('similar-phones');
    expect(c?.estimatedWaitSec).toBeCloseTo(100, 6);
    expect(c?.factor).toBeCloseTo(1.1, 6);
    expect(id(c?.pick ?? pick())).toBe('c');
  });

  it('another model’s own memos keep its measured wait instead of the scaled one', () => {
    // b matches its estimate, but c's own memos took 70 s: c is no longer quicker than b, so Fast
    // has no model of its own. Scaled alone, c would be 15 s and Fast's model.
    expect(id(correct({ preference: 'fast' })?.pick ?? pick())).toBe('c');
    const c = correct({ preference: 'fast', otherObserved: [observed('c', 70)] });
    expect(id(c?.pick ?? pick())).toBe('b');
    expect(c?.waits.c).toEqual({ waitSec: 70, source: 'your-memos' });
    expect(c?.memoModels).toEqual(['b', 'c']);
  });

  it('counts another model’s memos only when that model takes part in the ranking', () => {
    // a needs 40 GiB here: filtered out before the roles, so its memos are not "in the re-run".
    const tooBig = [run('a', 120, { en: 5 }, { peakRssBytes: 40 * GiB }), run('b', 50, { en: 8 }), run('c', 15, { en: 12 })];
    expect(correct({ measurements: tooBig, otherObserved: [observed('a', 100)] })?.memoModels).toEqual(['b']);
    expect(correct({ otherObserved: [observed('a', 100)] })?.memoModels).toEqual(['b', 'a']);
  });

  it('a pass on a similar phone never masks a failure recorded on this phone’s class', () => {
    // b's speed is known only on another class; c passes there but failed drafts on this class.
    const remote = { chip: 'mediatek:mt6789', ramGb: 12 };
    const runs = [
      run('a', 240, { en: 5 }, { hardware: remote }),
      run('b', 100, { en: 8 }, { hardware: remote }),
      run('c', 30, { en: 12 }, { hardware: remote }),
      run('c', 30, { en: 12 }, { passes: { draft: false, final: true } }),
    ];
    const c = correct({ measurements: runs, observed: observed('b', 110) });
    expect(c?.estimateSource).toBe('similar-phones');
    // Without c (33 s) nothing is within Balanced's budget: the fastest eligible model, b.
    expect(id(c?.pick ?? pick())).toBe('b');
    // The same rows with c passing here too: c takes Balanced on its scaled wait.
    const passing = runs.map((m, i) => (i === 3 ? { ...m, passes: { draft: true, final: true } } : m));
    expect(id(correct({ measurements: passing, observed: observed('b', 110) })?.pick ?? pick())).toBe('c');
  });

  it('degrades to nothing when there is nothing to compare', () => {
    // The recorded lab rows name none of the fixture models.
    expect(correct({ measurements: SPEECH_MEASUREMENTS })).toBeNull();
    expect(correct({ measurements: undefined })).toBeNull();
    // A model with no recorded run, no RAM size, or a zero speed.
    expect(correct({ observed: observed('d', 50) })).toBeNull();
    expect(correct({ profile: { ...PROFILE, totalRamBytes: null } })).toBeNull();
    expect(correct({ observed: observed('b', 0) })).toBeNull();
  });
});

// --- Real rows: the December 2026 phone lab (SPEECH_MEASUREMENTS) ---------------------------

/** The measured phone: Nothing Phone (3a) Pro, as its device check reports it. */
const PHONE_3A_PRO: SpeechDeviceProfile = {
  chip: 'qti:sm7635',
  totalRamBytes: 7_789_641_728,
  lowRamDevice: false,
  freeBytes: 50e9,
  runtimes: [{ runtime: 'whisper.rn', build: WHISPER_RN_BUILD }],
  installedIds: [],
};
const BOTH_RUNTIMES: SpeechDeviceProfile = {
  ...PHONE_3A_PRO,
  runtimes: [...PHONE_3A_PRO.runtimes, { runtime: 'transcribe.cpp', build: TRANSCRIBE_CPP_LAB_BUILD }],
};
const SMALL = 'whisper-small-q5_1';
const BASE = 'whisper-base-q5_1';
const PARAKEET = PARAKEET_TDT_V3_Q8_0_WRN.id;
const NEMOTRON = NEMOTRON_35_STREAMING_Q8_0_TC.id;
const HINDI_RUNTIME_NOTE = 'Hindi needs the transcribe.cpp runtime, not in this build.';

function real(preference: 'fast' | 'balanced' | 'accurate', languages: string[], profile = PHONE_3A_PRO) {
  return rankSpeechModels({ preference, profile, languages });
}

describe('v0_37 speech candidates are (runtime, model) pairs', () => {
  it('the new candidates name their runtime and network, with distinct ids', () => {
    expect(PARAKEET_TDT_V3_Q8_0_WRN).toMatchObject({ runtime: 'whisper.rn', kind: 'parakeet-tdt', perLineTimings: false });
    // Plan step 4: the production module groups Nemotron's word times into lines.
    expect(NEMOTRON_35_STREAMING_Q8_0_TC).toMatchObject({ runtime: 'transcribe.cpp', kind: 'nemotron-asr', perLineTimings: true });
    expect(PARAKEET.startsWith('wrn-')).toBe(true);
    expect(NEMOTRON.startsWith('tc-')).toBe(true);
  });

  it('languages come from the model cards: Parakeet v3 has no Hindi, Nemotron has every offered language', () => {
    expect(PARAKEET_TDT_V3_Q8_0_WRN.languages).toEqual(['en', 'es', 'fr', 'de', 'pt', 'it']);
    expect(NEMOTRON_35_STREAMING_Q8_0_TC.languages).toEqual(SPEECH_LANGUAGES.map((l) => l.code));
  });

  it('a run counts only on its candidate’s runtime and the exact counted build', () => {
    const tcCandidate = candidate('t', { runtime: 'transcribe.cpp', kind: 'nemotron-asr' });
    const both: SpeechDeviceProfile = {
      ...PROFILE,
      runtimes: [...PROFILE.runtimes, { runtime: 'transcribe.cpp', build: TRANSCRIBE_CPP_LAB_BUILD }],
    };
    const good = run('t', 15, { en: 5 }, { runtime: 'transcribe.cpp', runtimeBuild: TRANSCRIBE_CPP_LAB_BUILD });
    expect(pick({ profile: both, candidates: [tcCandidate], measurements: [good], baselineId: 'x' }).kind).toBe('selected');
    // Recorded on another build, or filed under the other runtime: not this candidate's record.
    const otherBuild = { ...good, runtimeBuild: 'transcribe.cpp@0.6.0' };
    const otherRuntime = { ...good, runtime: 'whisper.rn' as const, runtimeBuild: WHISPER_RN_BUILD };
    for (const m of [otherBuild, otherRuntime]) {
      expect(pick({ profile: both, candidates: [tcCandidate], measurements: [m], baselineId: 'x' }).kind).toBe('unavailable');
    }
  });

  it('a candidate on a runtime the build lacks is filtered with a stated reason', () => {
    const tcCandidate = candidate('t', { label: 'T', runtime: 'transcribe.cpp', kind: 'nemotron-asr' });
    const m = run('t', 15, { en: 5 }, { runtime: 'transcribe.cpp', runtimeBuild: TRANSCRIBE_CPP_LAB_BUILD });
    const p = pick({ candidates: [tcCandidate], measurements: [m], baselineId: 'x' });
    expect(p.kind).toBe('unavailable');
    expect(notes(p)).toContain('T needs the transcribe.cpp runtime, which is not in this build.');
    expect(notes(p)).toContain('English needs the transcribe.cpp runtime, not in this build.');
  });
});

describe('v0_37 picks on the measured phone (real lab rows)', () => {
  it('English: Fast → Parakeet v3 on whisper.rn; Balanced and Accurate → Whisper small', () => {
    const fast = real('fast', ['en']);
    expect(id(fast)).toBe(PARAKEET);
    expect(fast.kind === 'selected' && fast.basis).toBe('measured');
    // 525 ms load + 0.251 × 60 s (English, full-window clips).
    expect(fast.kind === 'selected' && fast.expectedWaitMs).toBe(15_585);
    expect(fast.kind === 'selected' && fast.perLineTimings).toBe(false);
    // Small: 220 ms + 0.496 × 60 s ≈ 30.0 s, inside the free allowance, so it costs its 13.1;
    // Parakeet 11.4 + 5 (no per-line timings) = 16.4.
    const balanced = real('balanced', ['en']);
    expect(id(balanced)).toBe(SMALL);
    expect(balanced.kind === 'selected' && balanced.expectedWaitMs).toBe(29_980);
    expect(balanced.kind === 'selected' && balanced.overBudget).toBe(false);
    // Nothing more accurate than small is left once Parakeet is Fast's: Accurate shares Balanced's.
    const accurate = real('accurate', ['en']);
    expect(id(accurate)).toBe(SMALL);
    expect(accurate.kind === 'selected' && accurate.roleFallback).toBe(true);
  });

  it('with per-line timings Parakeet would take Balanced (the timings penalty decides it)', () => {
    const timed = SPEECH_CANDIDATES.map((c) => (c.id === PARAKEET ? { ...c, perLineTimings: true } : c));
    const p = rankSpeechModels({ preference: 'balanced', profile: PHONE_3A_PRO, languages: ['en'], candidates: timed });
    expect(id(p)).toBe(PARAKEET);
    expect(id(rankSpeechModels({ preference: 'fast', profile: PHONE_3A_PRO, languages: ['en'], candidates: timed }))).toBe(BASE);
  });

  it('today’s turbo is never picked: it writes words on silence', () => {
    for (const pref of ['fast', 'balanced', 'accurate'] as const) {
      for (const langs of [['en'], ['hi'], ['en', 'hi']]) expect(id(real(pref, langs))).not.toBe(WHISPER_TURBO_ID);
    }
    expect(notes(real('balanced', ['hi']))).toContain('Whisper large-v3-turbo writes words when nobody is speaking.');
  });

  it('Hindi and English+Hindi: nothing on whisper.rn passes, and setup says Hindi needs transcribe.cpp', () => {
    for (const langs of [['hi'], ['en', 'hi']]) {
      for (const pref of ['fast', 'balanced', 'accurate'] as const) {
        const p = real(pref, langs);
        expect(p.kind).toBe('unavailable');
        expect(p.kind === 'unavailable' && p.reasons[0]).toBe(HINDI_RUNTIME_NOTE);
        expect(notes(p)).toContain('Nemotron 3.5 ASR 0.6B needs the transcribe.cpp runtime, which is not in this build.');
      }
    }
  });

  it('with transcribe.cpp in the build, English+Hindi and Hindi → Nemotron', () => {
    for (const langs of [['en', 'hi'], ['hi']]) {
      for (const pref of ['fast', 'balanced', 'accurate'] as const) {
        const p = real(pref, langs, BOTH_RUNTIMES);
        expect(id(p)).toBe(NEMOTRON);
        expect(notes(p)).not.toContain('runtime');
      }
    }
    const p = real('balanced', ['en', 'hi'], BOTH_RUNTIMES);
    // √(19.2 × 8.8) = 13.0; 322 ms + mean(0.290, 0.294) × 60 s.
    expect(p.kind === 'selected' && p.errorPct).toBeCloseTo(13.0, 1);
    expect(p.kind === 'selected' && p.expectedWaitMs).toBe(17_842);
  });

  it('with transcribe.cpp in the build, English picks are unchanged (Nemotron is 19.2 % in English)', () => {
    expect(id(real('fast', ['en'], BOTH_RUNTIMES))).toBe(PARAKEET);
    expect(id(real('balanced', ['en'], BOTH_RUNTIMES))).toBe(SMALL);
  });

  it('an unmeasured phone gets the smallest measured model that fits, for English only', () => {
    const other: SpeechDeviceProfile = { ...PHONE_3A_PRO, chip: 'mediatek:mt6789', totalRamBytes: 3.6 * GiB };
    const p = rankSpeechModels({ preference: 'balanced', profile: other, languages: ['en'] });
    expect(id(p)).toBe(BASE);
    expect(p.kind === 'selected' && p.basis).toBe('measured-elsewhere');
    expect(rankSpeechModels({ preference: 'balanced', profile: other, languages: ['hi'] }).kind).toBe('unavailable');
  });
});

describe('v0_37 build identity and the full-window speed rule', () => {
  it('a transcribe.cpp build other than the measured one cannot reuse its rows', () => {
    const rebuilt: SpeechDeviceProfile = {
      ...PHONE_3A_PRO,
      runtimes: [
        ...PHONE_3A_PRO.runtimes,
        { runtime: 'transcribe.cpp', build: TRANSCRIBE_CPP_LAB_BUILD.replace('dotprod0+i8mm0', 'dotprod1+i8mm1') },
      ],
    };
    for (const pref of ['fast', 'balanced', 'accurate'] as const) {
      expect(id(real(pref, ['en', 'hi'], rebuilt))).not.toBe(NEMOTRON);
    }
    // A whisper.rn build with another patch: none of the whisper.rn rows count either.
    const otherPatch: SpeechDeviceProfile = {
      ...PHONE_3A_PRO,
      runtimes: [{ runtime: 'whisper.rn', build: 'whisper.rn@0.7.4+patch.000000000000' }],
    };
    const p = real('balanced', ['en'], otherPatch);
    expect(p.kind === 'selected' && p.basis).not.toBe('measured');
  });

  it('a language set’s compute is the mean of its languages’ full-window figures, else the pooled one', () => {
    const m = { computeRtfFull: 1.078, computeRtfFullByLanguage: { en: 0.496, hi: 1.722 } };
    expect(computeRtfFor(m, ['en'])).toBeCloseTo(0.496, 6);
    expect(computeRtfFor(m, ['en', 'hi'])).toBeCloseTo(1.109, 6);
    expect(computeRtfFor(m, ['en', 'es'])).toBe(1.078);
    expect(computeRtfFor({ computeRtfFull: 0.3 }, ['en'])).toBe(0.3);
    expect(waitSecondsPerMinute({ coldLoadMs: 220, ...m }, ['en'])).toBeCloseTo(29.98, 2);
  });

  it('the setup screen can name the missing runtime before any device check', () => {
    const runtimes = PHONE_3A_PRO.runtimes;
    expect(speechLanguageGapNotes({ languages: ['en', 'hi'], runtimes })).toEqual([HINDI_RUNTIME_NOTE]);
    expect(speechLanguageGapNotes({ languages: ['en'], runtimes })).toEqual([]);
    expect(speechLanguageGapNotes({ languages: ['hi'], runtimes: BOTH_RUNTIMES.runtimes })).toEqual([]);
  });
});

describe('v0_37 the production transcribe.cpp build must be measured before Nemotron is offered', () => {
  const PROD = (variant: TranscribeCppCpuVariant): SpeechDeviceProfile => ({
    ...PHONE_3A_PRO,
    runtimes: [...PHONE_3A_PRO.runtimes, { runtime: 'transcribe.cpp', build: transcribeCppProductionBuild(variant) }],
  });
  const UNMEASURED_NOTE = 'Hindi needs transcribe.cpp, whose build in this app has not been measured yet.';
  /** The rows with no production transcribe.cpp build: the "unmeasured" cases say so explicitly,
   *  so they keep testing that state after production rows are added (review finding 5). */
  const LAB_ONLY = SPEECH_MEASUREMENTS.filter((m) => !isTranscribeCppProductionBuild(m.runtimeBuild));
  const ranked = (preference: 'fast' | 'balanced' | 'accurate', languages: string[], profile: SpeechDeviceProfile, measurements = LAB_ONLY) =>
    rankSpeechModels({ preference, profile, languages, measurements });
  const labRow = SPEECH_MEASUREMENTS.find((m) => m.candidateId === NEMOTRON);
  if (!labRow) throw new Error('the Nemotron lab row is missing');
  /** The lab row as if re-measured on a production build (same figures, new build). */
  const onBuild = (variant: TranscribeCppCpuVariant): SpeechMeasurement => ({
    ...labRow,
    runtimeBuild: transcribeCppProductionBuild(variant),
  });

  it('build strings: one per CPU variant, none equal to the lab build', () => {
    expect(transcribeCppProductionBuild('dotprod')).toBe('transcribe.cpp@0.5.2+af4ea6d+ggml.2ca32666+aborthook.1+wrapper.0d8fbe94c46c+armv8.2-a.fp16.dotprod');
    expect(new Set((['armv8', 'dotprod'] as const).map(transcribeCppProductionBuild)).size).toBe(2);
    expect(isTranscribeCppProductionBuild(TRANSCRIBE_CPP_LAB_BUILD)).toBe(false);
    expect(isTranscribeCppProductionBuild(transcribeCppProductionBuild('armv8'))).toBe(true);
    // The i8mm build was removed (2026-12-10): its string is no longer a production build.
    expect(isTranscribeCppProductionBuild(RETIRED_I8MM_BUILD)).toBe(false);
  });

  it('today (lab rows only): Hindi is unavailable, the reasons lead with the unmeasured build, not turbo’s silence', () => {
    for (const languages of [['hi'], ['en', 'hi']]) {
      const p = ranked('balanced', languages, PROD('dotprod'));
      expect(p.kind).toBe('unavailable');
      const reasons = p.kind === 'unavailable' ? p.reasons : [];
      expect(reasons[0]).toBe(UNMEASURED_NOTE);
      expect(reasons).toContain('Nemotron 3.5 ASR 0.6B has not been measured on this build of transcribe.cpp yet.');
    }
    expect(speechLanguageGapNotes({ languages: ['en', 'hi'], runtimes: PROD('dotprod').runtimes, measurements: LAB_ONLY })).toEqual([
      UNMEASURED_NOTE,
    ]);
    // English is unchanged: Nemotron is filtered, the whisper.rn picks stand.
    expect(id(ranked('balanced', ['en'], PROD('dotprod')))).toBe(SMALL);
  });

  it('a lab row and per-variant production rows coexist: each phone counts only its own variant’s figures', () => {
    const dot = { ...onBuild('dotprod'), coldLoadMs: 300, computeRtfFull: 0.2, computeRtfFullByLanguage: { en: 0.2, hi: 0.2 } };
    const arm = { ...onBuild('armv8'), coldLoadMs: 400, computeRtfFull: 0.5, computeRtfFullByLanguage: { en: 0.5, hi: 0.5 } };
    const rows = [...LAB_ONLY, dot, arm];
    const wait = (variant: 'armv8' | 'dotprod') => {
      const p = ranked('balanced', ['hi'], PROD(variant), rows);
      return p.kind === 'selected' && p.candidateId === NEMOTRON ? p.expectedWaitMs : null;
    };
    expect(wait('dotprod')).toBe(Math.round((0.3 + 0.2 * 60) * 1000));
    expect(wait('armv8')).toBe(Math.round((0.4 + 0.5 * 60) * 1000));
    // A build with neither row (the retired i8mm string): unmeasured, whatever the other rows say.
    const i8mm: SpeechDeviceProfile = { ...PHONE_3A_PRO, runtimes: [...PHONE_3A_PRO.runtimes, { runtime: 'transcribe.cpp', build: RETIRED_I8MM_BUILD }] };
    expect(ranked('balanced', ['hi'], i8mm, rows).kind).toBe('unavailable');
  });

  it('a row on the phone’s exact variant makes Nemotron the Hindi pick; another variant’s row does not', () => {
    const withDotprod = [...LAB_ONLY, onBuild('dotprod')];
    const pick = (variant: 'armv8' | 'dotprod') =>
      rankSpeechModels({ preference: 'balanced', profile: PROD(variant), languages: ['hi'], measurements: withDotprod });
    expect(id(pick('dotprod'))).toBe(NEMOTRON);
    const armv8 = pick('armv8');
    expect(armv8.kind).toBe('unavailable');
    expect(armv8.kind === 'unavailable' && armv8.reasons[0]).toBe(UNMEASURED_NOTE);
  });
});

describe('v0_37 lab-10 rows: the production transcribe.cpp build measured on this phone', () => {
  const PROD = (variant: TranscribeCppCpuVariant): SpeechDeviceProfile => ({
    ...PHONE_3A_PRO,
    runtimes: [...PHONE_3A_PRO.runtimes, { runtime: 'transcribe.cpp', build: transcribeCppProductionBuild(variant) }],
  });
  const PREFS = ['fast', 'balanced', 'accurate'] as const;
  /** The real rows only (no `measurements` override): what setup ranks on a shipped phone. */
  const shipped = (preference: (typeof PREFS)[number], languages: string[], variant: TranscribeCppCpuVariant = 'dotprod') =>
    rankSpeechModels({ preference, profile: PROD(variant), languages });
  /** The real rows without SraVaani's (catalogued 2026-12-09): Nemotron's Hindi picks on its own. */
  const NO_SRAVAANI = SPEECH_MEASUREMENTS.filter((m) => m.candidateId !== SRAVAANI_10_Q8_0_TC.id);
  const withoutSraVaani = (preference: (typeof PREFS)[number], languages: string[], variant: TranscribeCppCpuVariant = 'dotprod') =>
    rankSpeechModels({ preference, profile: PROD(variant), languages, measurements: NO_SRAVAANI });
  const selected = (p: ReturnType<typeof rankSpeechModels>) => {
    if (p.kind !== 'selected') throw new Error(`expected a pick, got ${JSON.stringify(p)}`);
    return p;
  };

  it('one Nemotron row per production variant, beside the lab row', () => {
    const builds = SPEECH_MEASUREMENTS.filter((m) => m.candidateId === NEMOTRON).map((m) => m.runtimeBuild);
    expect(builds).toEqual([
      TRANSCRIBE_CPP_LAB_BUILD,
      transcribeCppProductionBuild('dotprod'),
      transcribeCppProductionBuild('armv8'),
    ]);
  });

  it('no row names the removed i8mm build (2026-12-10)', () => {
    expect(SPEECH_MEASUREMENTS.some((m) => /i8mm(?!0)/.test(m.runtimeBuild))).toBe(false);
    expect(SPEECH_MEASUREMENTS.some((m) => m.runtimeBuild === RETIRED_I8MM_BUILD)).toBe(false);
  });

  it('dotprod (this phone’s declared build), Nemotron alone: Hindi → Nemotron in every slot, Balanced on merit, Fast and Accurate share it', () => {
    for (const pref of PREFS) {
      const p = selected(withoutSraVaani(pref, ['hi']));
      expect(p.candidateId).toBe(NEMOTRON);
      expect(p.basis).toBe('measured');
      expect(p.perLineTimings).toBe(true);
      expect(p.overBudget).toBe(false);
      expect(p.errorPct).toBeCloseTo(8.8, 6);
      // 334 ms load + 0.252 × 60 s (Hindi, full-window clips of the dotprod build).
      expect(p.expectedWaitMs).toBe(15_454);
      expect(p.roleFallback).toBe(pref !== 'balanced');
      expect(notes(p)).not.toContain('transcribe.cpp');
    }
  });

  it('dotprod: English+Hindi → Nemotron in every slot (geomean 13.0 %, 14.7 s per audio minute)', () => {
    for (const pref of PREFS) {
      const p = selected(shipped(pref, ['en', 'hi']));
      expect(p.candidateId).toBe(NEMOTRON);
      // √(19.2 × 8.8) = 13.0; 334 ms + mean(0.228, 0.252) × 60 s.
      expect(p.errorPct).toBeCloseTo(13.0, 1);
      expect(p.expectedWaitMs).toBe(14_734);
      expect(p.roleFallback).toBe(pref !== 'balanced');
    }
    expect(speechLanguageGapNotes({ languages: ['en', 'hi'], runtimes: PROD('dotprod').runtimes })).toEqual([]);
  });

  it('dotprod: English picks are unchanged (Nemotron is 19.2 % in English; whisper.rn keeps every slot)', () => {
    expect(selected(shipped('fast', ['en'])).candidateId).toBe(PARAKEET);
    expect(selected(shipped('fast', ['en'])).expectedWaitMs).toBe(15_585);
    expect(selected(shipped('balanced', ['en'])).candidateId).toBe(SMALL);
    const accurate = selected(shipped('accurate', ['en']));
    expect(accurate.candidateId).toBe(SMALL);
    expect(accurate.roleFallback).toBe(true);
  });

  it('each variant waits by its own row: armv8 is the slowest, and every variant picks the same models', () => {
    const wait = (variant: TranscribeCppCpuVariant, languages: string[]) =>
      selected(withoutSraVaani('balanced', languages, variant)).expectedWaitMs;
    expect(wait('dotprod', ['hi'])).toBe(15_454);
    expect(wait('armv8', ['hi'])).toBe(18_148); // 328 ms + 0.297 × 60 s
    expect(selected(shipped('balanced', ['en', 'hi'], 'armv8')).expectedWaitMs).toBe(17_998);
    for (const variant of ['armv8'] as const) {
      for (const pref of PREFS) {
        expect(id(shipped(pref, ['hi'], variant))).toBe(id(shipped(pref, ['hi'])));
        expect(id(withoutSraVaani(pref, ['hi'], variant))).toBe(NEMOTRON);
        expect(id(shipped(pref, ['en', 'hi'], variant))).toBe(NEMOTRON);
        expect(id(shipped(pref, ['en'], variant))).toBe(id(shipped(pref, ['en'])));
      }
    }
  });

  it('a phone without the module, or on an unverified (+override) build, gets no Hindi pick from these rows', () => {
    expect(real('balanced', ['hi']).kind).toBe('unavailable');
    const rebuilt: SpeechDeviceProfile = {
      ...PHONE_3A_PRO,
      runtimes: [...PHONE_3A_PRO.runtimes, { runtime: 'transcribe.cpp', build: `${transcribeCppProductionBuild('dotprod')}+override` }],
    };
    expect(rankSpeechModels({ preference: 'balanced', profile: rebuilt, languages: ['hi'] }).kind).toBe('unavailable');
  });
});

describe('v0_37 SraVaani 1.0 on the production transcribe.cpp build (hosted 2026-12-09)', () => {
  const PROD = (variant: TranscribeCppCpuVariant): SpeechDeviceProfile => ({
    ...PHONE_3A_PRO,
    runtimes: [...PHONE_3A_PRO.runtimes, { runtime: 'transcribe.cpp', build: transcribeCppProductionBuild(variant) }],
  });
  const PREFS = ['fast', 'balanced', 'accurate'] as const;
  const SRAVAANI = SRAVAANI_10_Q8_0_TC.id;
  const shipped = (preference: (typeof PREFS)[number], languages: string[], variant: TranscribeCppCpuVariant = 'dotprod') =>
    rankSpeechModels({ preference, profile: PROD(variant), languages });
  const selected = (p: ReturnType<typeof rankSpeechModels>) => {
    if (p.kind !== 'selected') throw new Error(`expected a pick, got ${JSON.stringify(p)}`);
    return p;
  };

  it('the candidate: our hosted GGUF at one pinned commit, transcribe.cpp, word-grouped lines, the card’s languages', () => {
    expect(SPEECH_CANDIDATES).toContain(SRAVAANI_10_Q8_0_TC);
    expect(SRAVAANI_10_Q8_0_TC).toMatchObject({ id: 'tc-sravaani-1.0-q8_0', runtime: 'transcribe.cpp', kind: 'parakeet-tdt', perLineTimings: true });
    expect(SRAVAANI_10_Q8_0_TC.artifact).toEqual({
      id: 'tc-sravaani-1.0-q8_0',
      filename: 'sravaani-1.0-Q8_0.gguf',
      url: 'https://huggingface.co/V3SPER/sravaani-1.0-gguf/resolve/28989d6c7e9dea41d41b234a5afada7aa6db82c9/sravaani-1.0-Q8_0.gguf',
      bytes: 524_326_080,
      sha256: '4d5a80ac254fcd523a27de0e60df2d10dd049b425c2114a6fa12eeb824a4b853',
    });
    // Of what setup offers, the card lists Hindi and English (capability; English fails the cap).
    expect(SRAVAANI_10_Q8_0_TC.languages).toEqual(['en', 'hi']);
  });

  it('one row per production variant, no lab-module row; 7.8 % Hindi, English over the cap on every build', () => {
    const rows = SPEECH_MEASUREMENTS.filter((m) => m.candidateId === SRAVAANI);
    expect(rows.map((m) => m.runtimeBuild)).toEqual(
      (['dotprod', 'armv8'] as const).map(transcribeCppProductionBuild),
    );
    for (const m of rows) {
      expect(m.werPctByLanguage.hi).toBe(7.8);
      expect(m.werPctByLanguage.en).toBeGreaterThan(SPEECH_POLICY.maxLanguageErrorPct);
      expect(m.inventsWordsOnSilence).toBe(false);
    }
  });

  it('dotprod: Hindi → SraVaani in every slot (7.8 % vs Nemotron 8.8 %, 7.5 s vs 15.5 s per audio minute)', () => {
    for (const pref of PREFS) {
      const p = selected(shipped(pref, ['hi']));
      expect(p.candidateId).toBe(SRAVAANI);
      expect(p.basis).toBe('measured');
      expect(p.perLineTimings).toBe(true);
      expect(p.overBudget).toBe(false);
      expect(p.errorPct).toBeCloseTo(7.8, 6);
      // 213 ms load + 0.122 × 60 s (Hindi, full-window clips of the dotprod build).
      expect(p.expectedWaitMs).toBe(7_533);
      expect(p.downloadBytes).toBe(524_326_080);
      // Balanced on merit (both inside the free allowance, so cost = error: 7.8 < 8.8). Nemotron is
      // neither quicker (Fast) nor more accurate (Accurate), so both roles share Balanced's model.
      expect(p.roleFallback).toBe(pref !== 'balanced');
      expect(notes(p)).not.toContain('transcribe.cpp');
    }
  });

  it('English and English+Hindi never pick it: the 20 % cap drops it (29.7 % English), no special case', () => {
    for (const pref of PREFS) {
      expect(id(shipped(pref, ['en']))).not.toBe(SRAVAANI);
      expect(id(shipped(pref, ['en', 'hi']))).toBe(NEMOTRON);
    }
    expect(id(shipped('fast', ['en']))).toBe(PARAKEET);
    expect(id(shipped('balanced', ['en']))).toBe(SMALL);
    expect(selected(shipped('balanced', ['en', 'hi'])).expectedWaitMs).toBe(14_734);
    // Ranked on its own, the reason is the error cap.
    const alone = rankSpeechModels({ preference: 'balanced', profile: PROD('dotprod'), languages: ['en', 'hi'], candidates: [SRAVAANI_10_Q8_0_TC] });
    expect(alone.kind).toBe('unavailable');
    expect(notes(alone)).toContain('SraVaani 1.0 misses too many words in English.');
    // The same rows with English under the cap would compete for English+Hindi on the geomean
    // (√(19.9 × 7.8) = 12.5 < Nemotron's 13.0): only the measured error keeps it out.
    const underCap = SPEECH_MEASUREMENTS.map((m) =>
      m.candidateId === SRAVAANI ? { ...m, werPctByLanguage: { ...m.werPctByLanguage, en: 19.9 } } : m,
    );
    expect(id(rankSpeechModels({ preference: 'balanced', profile: PROD('dotprod'), languages: ['en', 'hi'], measurements: underCap }))).toBe(SRAVAANI);
  });

  it('each variant waits by its own row and picks SraVaani for Hindi', () => {
    const wait = (variant: TranscribeCppCpuVariant) => selected(shipped('balanced', ['hi'], variant)).expectedWaitMs;
    expect(wait('dotprod')).toBe(7_533);
    expect(wait('armv8')).toBe(11_317); // 217 ms + 0.185 × 60 s
    for (const variant of ['armv8'] as const) {
      for (const pref of PREFS) expect(id(shipped(pref, ['hi'], variant))).toBe(SRAVAANI);
    }
  });

  it('a phone without the module, on the lab build or on a +override build never gets it', () => {
    expect(real('balanced', ['hi']).kind).toBe('unavailable');
    // The lab-only module's build: Nemotron's lab row counts there, SraVaani has none.
    expect(id(real('balanced', ['hi'], BOTH_RUNTIMES))).toBe(NEMOTRON);
    const labAlone = rankSpeechModels({ preference: 'balanced', profile: BOTH_RUNTIMES, languages: ['hi'], candidates: [SRAVAANI_10_Q8_0_TC] });
    expect(notes(labAlone)).toContain('SraVaani 1.0 has not been measured on this build of transcribe.cpp yet.');
    const override: SpeechDeviceProfile = {
      ...PHONE_3A_PRO,
      runtimes: [...PHONE_3A_PRO.runtimes, { runtime: 'transcribe.cpp', build: `${transcribeCppProductionBuild('dotprod')}+override` }],
    };
    expect(rankSpeechModels({ preference: 'balanced', profile: override, languages: ['hi'] }).kind).toBe('unavailable');
  });
});

describe('v0_37 transcribe.cpp language hint: a row counts only for the mode it was measured with (2026-12-10)', () => {
  const PROD: SpeechDeviceProfile = {
    ...PHONE_3A_PRO,
    runtimes: [...PHONE_3A_PRO.runtimes, { runtime: 'transcribe.cpp', build: transcribeCppProductionBuild('dotprod') }],
  };
  const selected = (p: ReturnType<typeof rankSpeechModels>) => {
    if (p.kind !== 'selected') throw new Error(`expected a pick, got ${JSON.stringify(p)}`);
    return p;
  };
  const nemotronRow = (variant: TranscribeCppCpuVariant) => {
    const m = SPEECH_MEASUREMENTS.find(
      (x) => x.candidateId === NEMOTRON && x.runtimeBuild === transcribeCppProductionBuild(variant),
    );
    if (!m) throw new Error('no Nemotron row');
    return m;
  };
  /** A hypothetical hint-on dotprod row: English 5 %, Hindi 30 % (not a measurement). */
  const NATIVE_ROW: SpeechMeasurement = {
    ...nemotronRow('dotprod'),
    languageHint: 'native',
    werPctByLanguage: { en: 5, hi: 30 },
    computeRtfFullByLanguage: { en: 0.3, hi: 0.4 },
  };
  const ONLY_NEMOTRON = (extra: SpeechMeasurement[] = []) => [
    ...SPEECH_MEASUREMENTS.filter((m) => m.candidateId === NEMOTRON),
    ...extra,
  ];

  it('the lab-10 rows are labelled with what they ran, figures unchanged', () => {
    for (const v of ['dotprod', 'armv8'] as const) {
      const n = nemotronRow(v);
      expect(n.languageHint).toBe('none');
      expect(n.decode).toContain('languageHint=none');
      expect(n.decode).toContain('languageIgnored');
      expect(n.werPctByLanguage).toEqual({ en: 19.2, hi: 8.8 });
      const s = SPEECH_MEASUREMENTS.find(
        (x) => x.candidateId === SRAVAANI_10_Q8_0_TC.id && x.runtimeBuild === transcribeCppProductionBuild(v),
      );
      expect(s?.languageHint).toBe('native');
      expect(s?.decode).toContain('languageHint=native');
    }
    // The lab-only module's row and whisper.rn rows carry no mode.
    expect(SPEECH_MEASUREMENTS.filter((m) => m.languageHint === undefined).every((m) => !isTranscribeCppProductionBuild(m.runtimeBuild))).toBe(true);
  });

  it('production modes: Nemotron none, SraVaani native (both what they run today); absent → none', () => {
    expect(transcribeCppLanguageHintFor(NEMOTRON_35_STREAMING_Q8_0_TC, 'en')).toBe('none');
    expect(transcribeCppLanguageHintFor(NEMOTRON_35_STREAMING_Q8_0_TC, 'hi')).toBe('none');
    expect(transcribeCppLanguageHintFor(SRAVAANI_10_Q8_0_TC, 'hi')).toBe('native');
    expect(transcribeCppLanguageHintFor(WHISPER_TURBO, 'hi')).toBe('none');
    const perLang = { languageHint: { default: 'none' as const, byLanguage: { hi: 'native' as const } } };
    expect(transcribeCppLanguageHintFor(perLang, 'hi')).toBe('native');
    expect(transcribeCppLanguageHintFor(perLang, 'en')).toBe('none');
  });

  it('a hint-on row never counts for hint-off production: same picks, same figures', () => {
    for (const langs of [['en'], ['hi'], ['en', 'hi']]) {
      const without = selected(rankSpeechModels({ preference: 'balanced', profile: PROD, languages: langs, measurements: ONLY_NEMOTRON() }));
      const withNative = selected(rankSpeechModels({ preference: 'balanced', profile: PROD, languages: langs, measurements: ONLY_NEMOTRON([NATIVE_ROW]) }));
      expect(withNative.errorPct).toBe(without.errorPct);
      expect(withNative.expectedWaitMs).toBe(without.expectedWaitMs);
    }
  });

  it('a hint-off row never counts for hint-on production', () => {
    const native: SpeechCandidate = { ...NEMOTRON_35_STREAMING_Q8_0_TC, languageHint: { default: 'native' } };
    const p = rankSpeechModels({ preference: 'balanced', profile: PROD, languages: ['hi'], candidates: [native], measurements: ONLY_NEMOTRON() });
    expect(p.kind).toBe('unavailable');
    const q = selected(
      rankSpeechModels({ preference: 'balanced', profile: PROD, languages: ['en'], candidates: [native], measurements: ONLY_NEMOTRON([NATIVE_ROW]) }),
    );
    expect(q.errorPct).toBeCloseTo(5, 6);
  });

  it('per-language modes take each language from its own row', () => {
    // Native for English (5 %), none for Hindi (8.8 %).
    const mixed: SpeechCandidate = { ...NEMOTRON_35_STREAMING_Q8_0_TC, languageHint: { default: 'none', byLanguage: { en: 'native' } } };
    const p = selected(
      rankSpeechModels({ preference: 'balanced', profile: PROD, languages: ['hi'], candidates: [mixed], measurements: ONLY_NEMOTRON([NATIVE_ROW]) }),
    );
    expect(p.errorPct).toBeCloseTo(8.8, 6);
    expect(p.expectedWaitMs).toBe(15_454);
    const en = selected(
      rankSpeechModels({ preference: 'balanced', profile: PROD, languages: ['en'], candidates: [mixed], measurements: ONLY_NEMOTRON([NATIVE_ROW]) }),
    );
    expect(en.errorPct).toBeCloseTo(5, 6);
    expect(en.expectedWaitMs).toBe(18_334); // 334 ms + 0.3 × 60 s from the native row
    // Both: each language's error from its own row, √(5 × 8.8).
    const both = selected(
      rankSpeechModels({ preference: 'balanced', profile: PROD, languages: ['en', 'hi'], candidates: [mixed], measurements: ONLY_NEMOTRON([NATIVE_ROW]) }),
    );
    expect(both.errorPct).toBeCloseTo(Math.sqrt(5 * 8.8), 6);
  });

  it('rowForLanguageHints keeps the matching languages and drops a row with none', () => {
    const mixed: SpeechCandidate = { ...NEMOTRON_35_STREAMING_Q8_0_TC, languageHint: { default: 'none', byLanguage: { en: 'native' } } };
    expect(rowForLanguageHints(NATIVE_ROW, mixed)).toMatchObject({ werPctByLanguage: { en: 5 }, computeRtfFullByLanguage: { en: 0.3 } });
    expect(rowForLanguageHints(nemotronRow('dotprod'), mixed)).toMatchObject({ werPctByLanguage: { hi: 8.8 } });
    expect(rowForLanguageHints(NATIVE_ROW, NEMOTRON_35_STREAMING_Q8_0_TC)).toBeNull();
    // Unchanged: a row with no mode, or a candidate on another runtime.
    const whisperRow = SPEECH_MEASUREMENTS.find((m) => m.runtime === 'whisper.rn');
    if (!whisperRow) throw new Error('no whisper row');
    expect(rowForLanguageHints(whisperRow, WHISPER_TURBO)).toBe(whisperRow);
    expect(rowForLanguageHints(nemotronRow('dotprod'), NEMOTRON_35_STREAMING_Q8_0_TC)).toBe(nemotronRow('dotprod'));
  });
});

describe('v0_37 self-tuning reads the same speed row as the ranker (review 2026-12-10, N3)', () => {
  // Candidate b has two rows on the class: a cut-down English-only row first (30 s/min) and one
  // measured in English and Hindi (50 s/min). For ['en', 'hi'] the ranker reads the second.
  const cutFirst = run('b', 30, { en: 8 });
  const both = run('b', 50, { en: 8, hi: 9 });
  const measurements = [run('a', 120, { en: 5, hi: 6 }), cutFirst, both, run('c', 15, { en: 12, hi: 13 })];
  const languages = ['en', 'hi'];

  it('speedRowFor prefers the row measured in every chosen language, else the first', () => {
    expect(speedRowFor([cutFirst, both], languages)).toBe(both);
    expect(speedRowFor([cutFirst, both], ['en'])).toBe(cutFirst);
    expect(speedRowFor([cutFirst], languages)).toBe(cutFirst);
    expect(speedRowFor([], languages)).toBeUndefined();
  });

  it('the memo correction compares with the wait the ranker showed for the pick', () => {
    const shown = pick({ measurements, languages, preference: 'balanced' });
    expect(id(shown)).toBe('b');
    expect(shown.kind === 'selected' && shown.expectedWaitMs).toBe(50_000);
    const c = correctForObservedSpeed({
      preference: 'balanced',
      profile: PROFILE,
      candidates: [A, B, C],
      measurements,
      policy: SPEECH_POLICY,
      baselineId: 'a',
      languages,
      observed: { candidateId: 'b', coldLoadMs: 0, computeRtfFull: 50 / 60 },
    });
    expect(c?.estimatedWaitSec).toBeCloseTo(50, 6);
    expect(c?.factor).toBeCloseTo(1, 9);
    expect(id(c?.pick ?? shown)).toBe('b');
  });
});
