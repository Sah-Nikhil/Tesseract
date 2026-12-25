import { NEMOTRON_35_STREAMING_Q8_0_TC, PARAKEET_TDT_V3_Q8_0_WRN, SPEECH_CANDIDATES, SRAVAANI_10_Q8_0_TC, SRAVAANI_15_Q8_0_TC } from '@tesseract/shared';

import {
  isTooSlow,
  LAB_CATALOG,
  LAB_VAD_MODEL,
  labClipLanguage,
  labEntry,
  labFsPath,
  labHeadToHeadPairs,
  labHintParam,
  labLanguageHint,
  labVariantParam,
  labRunFileNames,
  labSupportsLanguage,
  whisperRnDefaultThreads,
} from './labCatalog';

/** The shipping Whisper trio, which the lab reuses through `wrnShipping` (`shippingId`). The
 *  newer shipping candidates are copies of lab rows instead; see the test below. */
const SHIPPING_WHISPER = SPEECH_CANDIDATES.filter((c) => c.kind === 'whisper');

describe('v0_37 lab catalog', () => {
  it('v0_37 every entry is pinned to a commit with a sha256 and a positive size', () => {
    for (const e of LAB_CATALOG) {
      expect(e.revision).toMatch(/^[0-9a-f]{40}$/);
      expect(e.url).toBe(`https://huggingface.co/${e.repo}/resolve/${e.revision}/${e.filename}`);
      expect(e.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(Number.isInteger(e.bytes) && e.bytes > 0).toBe(true);
      expect(e.filename).toMatch(/^[A-Za-z0-9._-]+$/);
      expect(e.englishCapable).toBe(true);
      expect(e.languages).toContain('en');
    }
  });

  it('v0_37 ids and file names are unique, so one lab folder can hold any mix', () => {
    expect(new Set(LAB_CATALOG.map((e) => e.id)).size).toBe(LAB_CATALOG.length);
    const isVariant = (e: (typeof LAB_CATALOG)[number]) => e.noTimestamps === true || e.vadChunk === true;
    const files = LAB_CATALOG.filter((e) => !isVariant(e)).map((e) => e.filename);
    expect(new Set(files).size).toBe(files.length);
    // Entries that share a file (a decode variant and its base, or two variants of a file with
    // no plain entry, like IndicWhisper) agree on it exactly, and decode it differently.
    const byFile = new Map<string, (typeof LAB_CATALOG)[number][]>();
    for (const e of LAB_CATALOG) byFile.set(e.filename, [...(byFile.get(e.filename) ?? []), e]);
    for (const group of byFile.values()) {
      for (const e of group) {
        expect(e.sha256).toBe(group[0].sha256);
        expect(e.bytes).toBe(group[0].bytes);
      }
      const modes = group.map((e) => `${e.engine} ${e.noTimestamps === true} ${e.vadChunk === true}`);
      expect(new Set(modes).size).toBe(modes.length);
    }
    // A VAD row runs on its own engine and without timestamps (what it exists for).
    for (const e of LAB_CATALOG.filter((x) => x.vadChunk)) {
      expect(e.engine).toBe('whisper.rn/whisper-vadchunk');
      expect(e.noTimestamps).toBe(true);
    }
    expect(LAB_CATALOG.filter((x) => x.engine === 'whisper.rn/whisper-vadchunk').every((x) => x.vadChunk)).toBe(true);
  });

  it('v0_37 the VAD model is pinned and kept out of the run list', () => {
    expect(LAB_VAD_MODEL.revision).toMatch(/^[0-9a-f]{40}$/);
    expect(LAB_VAD_MODEL.url).toBe(
      `https://huggingface.co/${LAB_VAD_MODEL.repo}/resolve/${LAB_VAD_MODEL.revision}/${LAB_VAD_MODEL.filename}`,
    );
    expect(LAB_VAD_MODEL.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(LAB_CATALOG.some((e) => e.filename === LAB_VAD_MODEL.filename)).toBe(false);
  });

  it('v0_37 runs in tier order', () => {
    const tiers = LAB_CATALOG.map((e) => e.tier);
    expect([...tiers].sort((a, b) => a - b)).toEqual(tiers);
  });

  it('v0_37 reuses the shipping candidates byte-for-byte', () => {
    for (const c of SHIPPING_WHISPER) {
      const e = LAB_CATALOG.find((x) => x.shippingId === c.id);
      expect(e).toBeDefined();
      expect(e?.engine).toBe('whisper.rn/whisper');
      expect(e?.sha256).toBe(c.artifact.sha256);
      expect(e?.bytes).toBe(c.artifact.bytes);
      expect(e?.url).toBe(c.artifact.url);
    }
  });

  it('v0_37 transcribe.cpp rows respect the phone subset', () => {
    const tc = LAB_CATALOG.filter((e) => e.engine === 'transcribe.cpp');
    expect(tc.length).toBeGreaterThan(0);
    for (const e of tc) {
      expect(e.bytes).toBeLessThanOrEqual(1_300_000_000);
      expect(e.family).not.toMatch(/^(medasr|gigaam|multitalker|moss|orukeet|parakeet-primeline)/);
    }
  });

  it('v0_37 tier 1 is exactly the six head-to-head models on both runtimes', () => {
    const tier1 = LAB_CATALOG.filter((e) => e.tier === 1);
    expect(tier1).toHaveLength(12);
    const pairs = labHeadToHeadPairs(tier1);
    expect(pairs.map(([a]) => a.family).sort()).toEqual(
      ['parakeet-tdt-0.6b-v3', 'whisper-base', 'whisper-large-v3-turbo', 'whisper-medium', 'whisper-small', 'whisper-tiny'],
    );
  });
});

describe('v0_37 lab run rules', () => {
  it("v0_37 thread count mirrors whisper.rn's default", () => {
    expect(whisperRnDefaultThreads(4)).toBe(2);
    expect(whisperRnDefaultThreads(8)).toBe(4);
    expect(whisperRnDefaultThreads(6)).toBe(4);
    expect(whisperRnDefaultThreads(2)).toBe(2);
    expect(whisperRnDefaultThreads(3)).toBe(3);
    expect(whisperRnDefaultThreads(null)).toBeNull();
    expect(whisperRnDefaultThreads(0)).toBeNull();
  });

  it('v0_37 file URIs become plain paths for the native module', () => {
    expect(labFsPath('file:///storage/emulated/0/Android/data/x/files/lab/a%20b.gguf')).toBe(
      '/storage/emulated/0/Android/data/x/files/lab/a b.gguf',
    );
    expect(labFsPath('/data/a.bin')).toBe('/data/a.bin');
  });

  it('v0_37 too slow means compute over eight times the audio', () => {
    expect(isTooSlow(80_001, 10)).toBe(true);
    expect(isTooSlow(80_000, 10)).toBe(false);
    expect(isTooSlow(1_000, 0)).toBe(false);
  });

  it('v0_37 each run gets its own result files', () => {
    expect(labRunFileNames(123)).toEqual({ results: 'results-123.json', meta: 'meta-123.json' });
  });
});

describe('v0_37 lab languages', () => {
  const id = (x: string) => {
    const e = labEntry(x);
    if (!e) throw new Error(`no lab entry ${x}`);
    return e;
  };

  it('v0_37 multilingual Whisper has Hindi; .en files and Parakeet v3 do not', () => {
    for (const e of LAB_CATALOG) {
      if (/^whisper-/.test(e.family) && !e.family.endsWith('.en')) expect(e.languages).toContain('hi');
      if (e.family.endsWith('.en')) expect(e.languages).toEqual(['en']);
    }
    expect(id('wrn:parakeet-tdt-0.6b-v3-q8_0').languages).not.toContain('hi');
    expect(id('wrn:parakeet-tdt-0.6b-v3-q8_0').languages).toHaveLength(25);
    expect(id('tc:parakeet-tdt-0.6b-v3-q8_0').languages).not.toContain('hi');
    // The shipping trio is multilingual, and the turbo file keeps large-v3's Cantonese.
    for (const c of SHIPPING_WHISPER) expect(LAB_CATALOG.find((x) => x.shippingId === c.id)?.languages).toContain('hi');
    expect(id('wrn:whisper-large-v3-turbo-q8_0').languages).toContain('yue');
    expect(id('wrn:whisper-small-q8_0').languages).not.toContain('yue');
  });

  it("v0_37 transcribe.cpp rows carry T3's languages", () => {
    expect(id('tc:nemotron-3.5-asr-streaming-0.6b-q8_0').languages).toContain('hi');
    expect(id('tc:qwen3-asr-0.6b-q8_0').languages).toContain('hi');
    expect(id('tc:parakeet-unified-en-0.6b-q8_0').languages).toEqual(['en']);
    expect(id('tc:canary-180m-flash-q8_0').languages).toEqual(['en', 'de', 'es', 'fr']);
    // The same Whisper weights list the same languages on both runtimes.
    for (const [a, b] of labHeadToHeadPairs()) expect([...a.languages].sort()).toEqual([...b.languages].sort());
  });

  it('v0_37 a clip without a language is English, and a model runs only clips in its languages', () => {
    expect(labClipLanguage({})).toBe('en');
    expect(labClipLanguage({ language: null })).toBe('en');
    expect(labClipLanguage({ language: ' ' })).toBe('en');
    expect(labClipLanguage({ language: 'hi' })).toBe('hi');
    expect(labSupportsLanguage(id('wrn:whisper-base-q8_0'), 'hi')).toBe(true);
    expect(labSupportsLanguage(id('wrn:whisper-base.en-q8_0'), 'hi')).toBe(false);
    expect(labSupportsLanguage(id('wrn:whisper-base.en-q8_0'), 'en')).toBe(true);
    expect(labSupportsLanguage(id('wrn:parakeet-tdt-0.6b-v3-q4_0'), 'hi')).toBe(false);
  });
});

describe('v0_37 shipping candidates copied from lab rows', () => {
  it('v0_37 Parakeet (whisper.rn), Nemotron and SraVaani (transcribe.cpp) ship the exact file the lab measured', () => {
    const pairs = [
      [PARAKEET_TDT_V3_Q8_0_WRN, 'wrn:parakeet-tdt-0.6b-v3-q8_0', 'whisper.rn/parakeet'],
      [NEMOTRON_35_STREAMING_Q8_0_TC, 'tc:nemotron-3.5-asr-streaming-0.6b-q8_0', 'transcribe.cpp'],
      [SRAVAANI_10_Q8_0_TC, 'tc:sravaani-1.0-q8_0', 'transcribe.cpp'],
      [SRAVAANI_15_Q8_0_TC, 'tc:sravaani-1.5-q8_0', 'transcribe.cpp'],
    ] as const;
    for (const [c, labId, engine] of pairs) {
      const e = LAB_CATALOG.find((x) => x.id === labId);
      expect(e?.engine).toBe(engine);
      expect(c.artifact.url).toBe(e?.url);
      expect(c.artifact.filename).toBe(e?.filename);
      expect(c.artifact.bytes).toBe(e?.bytes);
      expect(c.artifact.sha256).toBe(e?.sha256);
      // Setup offers a subset of the lab's languages, never one the model lacks.
      for (const lang of c.languages) expect(e?.languages).toContain(lang);
    }
  });
});

describe('v0_37 lab language hint (hint=native|none, 2026-12-10)', () => {
  const entry = (id: string) => {
    const e = labEntry(id);
    if (!e) throw new Error(`no lab entry ${id}`);
    return e;
  };

  test('the deep link names a mode or nothing', () => {
    expect(labHintParam('native')).toBe('native');
    expect(labHintParam('none')).toBe('none');
    expect(labHintParam('NATIVE')).toBeUndefined();
    expect(labHintParam('')).toBeUndefined();
    expect(labHintParam(undefined)).toBeUndefined();
  });

  test('v0_37 a deep link naming a CPU build this app does not ship is refused with a message, never run as auto', () => {
    expect(labVariantParam(undefined)).toEqual({});
    expect(labVariantParam('')).toEqual({});
    expect(labVariantParam('dotprod')).toEqual({ variant: 'dotprod' });
    expect(labVariantParam('armv8')).toEqual({ variant: 'armv8' });
    const old = labVariantParam('i8mm');
    expect(old.variant).toBeUndefined();
    expect(old.error).toContain('variant=i8mm');
    expect(labVariantParam('DOTPROD').error).toBeDefined();
  });

  test('an asked-for mode wins; absent, the shipping candidate’s own mode for that language', () => {
    const nemotron = entry('tc:nemotron-3.5-asr-streaming-0.6b-q8_0');
    expect(labLanguageHint(nemotron, 'hi', 'native')).toBe('native');
    expect(labLanguageHint(nemotron, 'hi', 'none')).toBe('none');
    expect(labLanguageHint(nemotron, 'hi')).toBe(NEMOTRON_35_STREAMING_Q8_0_TC.languageHint?.default);
    expect(labLanguageHint(nemotron, 'hi')).toBe('none');
    expect(labLanguageHint(entry('tc:sravaani-1.0-q8_0'), 'hi')).toBe('native');
    expect(labLanguageHint(entry('tc:sravaani-1.5-q8_0'), 'hi')).toBe('none');
    // A transcribe.cpp model setup does not ship: the translated hint.
    const other = LAB_CATALOG.find((e) => e.engine === 'transcribe.cpp' && e.id.startsWith('tc:whisper-'));
    expect(other && labLanguageHint(other, 'hi')).toBe('native');
    // whisper.rn entries take no mode.
    const wrn = LAB_CATALOG.find((e) => e.engine === 'whisper.rn/whisper');
    expect(wrn && labLanguageHint(wrn, 'hi', 'native')).toBeUndefined();
  });
});
