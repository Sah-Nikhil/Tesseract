import type { NativeTranscribeCppModule } from '../../modules/transcribe-cpp';
import { EngineCallError, ModelLoadError, UnusableAudioError } from './speechErrors';
import { createModelGate, createStepAbort, NEVER_ABORTED, StepAbortedError } from './stepAbort';
import { createTranscribeCpp, TranscribeCppBusyError, TranscribeCppError, type TranscribeCppDeps } from './transcribeCppCore';
import type { MemoPieceFiles } from './memoPieceFiles';
import { whisperRnDefaultThreads } from './setup/labCatalog';
import {
  checkedLibraryVariant,
  mapTranscribeCppError,
  runTranscribeCpp,
  toStoredSegments,
  transcribeCppRunHint,
  transcribeCppThreads,
  type TranscribeCppSpeechDeps,
} from './transcribeCppSpeech';

/** What the shipped library's `version()` prints (tcpp_core.cpp `version`). */
const PINNED_VERSION =
  'transcribe.cpp 0.5.2 (commit af4ea6d44ebf23ab6b70b6d698b8bb50d2ec3982; ggml abort hook); variant dotprod; build: android arm64-v8a';

// The production module (`transcribeCppCore.ts`) over a fake native side, so these tests drive
// the same load → run → release code the phone runs, only the JNI is fake.
function fakeNative(over: Partial<NativeTranscribeCppModule> = {}) {
  const runs: { token: string; language?: string; resolve: (v: Record<string, unknown>) => void; reject: (e: unknown) => void }[] = [];
  const calls: string[] = [];
  const aborted: string[] = [];
  const native: NativeTranscribeCppModule = {
    info: () => ({ supportedVariants: ['armv8', 'dotprod'], autoVariant: 'dotprod', loadedVariant: null, loadError: null, cpuFeatures: [], modelPath: null }),
    version: () => PINNED_VERSION,
    load: (modelPath, options) => {
      calls.push(`load ${modelPath} ${JSON.stringify(options)}`);
      return Promise.resolve({
        arch: 'parakeet',
        modelVariant: 'nemotron',
        backend: 'CPU',
        maxTimestampKind: 'token',
        loadMs: 300,
        threads: 4,
        libraryVariant: (options.variant && options.variant !== 'auto' ? options.variant : 'dotprod') as 'dotprod',
        modelPath,
      });
    },
    transcribe: (wav, options) =>
      new Promise((resolve, reject) => {
        calls.push(`transcribe ${wav} ${options.language ?? '-'}`);
        runs.push({ token: options.token, language: options.language, resolve, reject });
      }),
    abort: (token) => {
      aborted.push(token);
      return true;
    },
    release: () => {
      calls.push('release');
      return Promise.resolve(true);
    },
    ...over,
  };
  return { native, runs, calls, aborted };
}

const deps = (): TranscribeCppDeps => {
  let n = 0;
  return { setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>), newToken: () => `t${++n}` };
};

const okRaw = (over: Record<string, unknown> = {}) => ({
  transcript: ' स्कीम मार्को एक हाइकिंग',
  segments: [
    { text: ' स्कीम मार्को', t0Ms: 2400, t1Ms: 3920 },
    { text: ' एक  हाइकिंग', t0Ms: 4640, t1Ms: 9040 },
  ],
  timestampKind: 'word',
  lineSource: 'words',
  timings: { computeMs: 900, audioMs: 9360, melMs: 0, encodeMs: 0, decodeMs: 0 },
  languageIgnored: true,
  inputTooShort: false,
  partial: null,
  arch: 'parakeet',
  threads: 4,
  ...over,
});

/** No memo here is long enough to cut, unless a test says so. */
const WHOLE: MemoPieceFiles = { open: () => null, pause: () => Promise.resolve() };

const flush = () => new Promise<void>((r) => setImmediate(() => r()));

function setup(over: Partial<NativeTranscribeCppModule> = {}, extra: Partial<TranscribeCppSpeechDeps> = {}) {
  const fake = fakeNative(over);
  const engine = createTranscribeCpp(fake.native, deps());
  const d: TranscribeCppSpeechDeps = { engine, wavSeconds: () => 9.36, threads: 4, pieces: WHOLE, ...extra };
  return { ...fake, engine, d };
}

const req = (abort = NEVER_ABORTED, language = 'hi') => ({ modelPath: '/m/nemotron.gguf', wavPath: '/w/memo.wav', language, abort });

describe('v0_37 transcribe.cpp engine in the transcribe step', () => {
  test('a run returns the transcript, word-grouped lines in ms, the loaded build and releases', async () => {
    const s = setup();
    // 'native' with no readable language list: the code goes as it is.
    const p = runTranscribeCpp({ ...req(), languageHint: 'native' }, s.d);
    await flush();
    expect(s.runs[0]?.language).toBe('hi');
    s.runs[0]?.resolve(okRaw());
    const run = await p;
    expect(run.transcript).toBe('स्कीम मार्को एक हाइकिंग');
    expect(run.segments).toEqual([
      { startMs: 2400, endMs: 3920, text: 'स्कीम मार्को' },
      { startMs: 4640, endMs: 9040, text: 'एक हाइकिंग' },
    ]);
    expect(run.audioCtx).toBe(0);
    expect(run.durationSeconds).toBe(9.36);
    expect(run.partial).toBe(false);
    expect(run.languageIgnored).toBe(true);
    expect(run.libraryVariant).toBe('dotprod');
    expect(run.runtimeBuild).toBe('transcribe.cpp@0.5.2+af4ea6d+ggml.2ca32666+aborthook.1+wrapper.0d8fbe94c46c+armv8.2-a.fp16.dotprod');
    expect(s.calls[0]).toBe('load /m/nemotron.gguf {"threads":4}');
    expect(s.calls[s.calls.length - 1]).toBe('release');
  });

  test("several memo languages ('auto') send no hint; a forced variant reaches the load", async () => {
    const s = setup({}, { variant: 'armv8' as const });
    const p = runTranscribeCpp(req(NEVER_ABORTED, 'auto'), s.d);
    await flush();
    expect(s.runs[0]?.language).toBeUndefined();
    s.runs[0]?.resolve(okRaw());
    const run = await p;
    expect(s.calls[0]).toBe('load /m/nemotron.gguf {"threads":4,"variant":"armv8"}');
    expect(run.runtimeBuild.endsWith('+armv8-a')).toBe(true);
  });

  test('a failed model load is a ModelLoadError (the trial falls back)', async () => {
    const s = setup({ load: () => Promise.reject(Object.assign(new Error('bad gguf'), { code: 'ERR_TRANSCRIBE_CPP_LOAD' })) });
    await expect(runTranscribeCpp(req(), s.d)).rejects.toBeInstanceOf(ModelLoadError);
  });

  test('a build without the module is a ModelLoadError', async () => {
    const engine = createTranscribeCpp(null, deps());
    await expect(runTranscribeCpp(req(), { engine, wavSeconds: () => 1, pieces: WHOLE })).rejects.toBeInstanceOf(ModelLoadError);
  });

  test('BUSY at load is retryable, never a ModelLoadError, so no same-job fallback', async () => {
    const s = setup({ load: () => Promise.reject(Object.assign(new Error('still busy'), { code: 'ERR_TRANSCRIBE_CPP_BUSY' })) });
    const e = await runTranscribeCpp(req(), s.d).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(TranscribeCppBusyError);
    expect(e).not.toBeInstanceOf(ModelLoadError);
    expect((e as TranscribeCppBusyError).retryable).toBe(true);
  });

  test('BUSY or RUN during the transcription stays retryable too, and the model is released', async () => {
    for (const code of ['ERR_TRANSCRIBE_CPP_BUSY', 'ERR_TRANSCRIBE_CPP_RUN']) {
      const s = setup();
      const p = runTranscribeCpp(req(), s.d);
      await flush();
      s.runs[0]?.reject(Object.assign(new Error('x'), { code }));
      const e = await p.catch((x: unknown) => x);
      expect(e).toBeInstanceOf(TranscribeCppError);
      expect(e).not.toBeInstanceOf(ModelLoadError);
      expect(s.calls[s.calls.length - 1]).toBe('release');
    }
  });

  test('the error map: only LOAD and UNAVAILABLE become ModelLoadError', () => {
    const err = (code: string) => Object.assign(new TranscribeCppError(code as 'ERR_TRANSCRIBE_CPP_RUN', code), {});
    expect(mapTranscribeCppError(err('ERR_TRANSCRIBE_CPP_LOAD'))).toBeInstanceOf(ModelLoadError);
    expect(mapTranscribeCppError(err('ERR_TRANSCRIBE_CPP_UNAVAILABLE'))).toBeInstanceOf(ModelLoadError);
    for (const code of ['ERR_TRANSCRIBE_CPP_VARIANT', 'ERR_TRANSCRIBE_CPP_AUDIO', 'ERR_TRANSCRIBE_CPP_TOO_LONG', 'ERR_TRANSCRIBE_CPP_RESULT']) {
      expect(mapTranscribeCppError(err(code))).not.toBeInstanceOf(ModelLoadError);
    }
    expect(mapTranscribeCppError(new TranscribeCppBusyError('b'))).not.toBeInstanceOf(ModelLoadError);
  });

  test('the step deadline aborts the native run and a late result is discarded, gate held until release', async () => {
    let releaseNow: (v: boolean) => void = () => undefined;
    const s = setup({
      release: () => {
        s.calls.push('release');
        return new Promise<boolean>((r) => {
          releaseNow = r;
        });
      },
    });
    const gate = createModelGate();
    const abort = createStepAbort();
    const p = gate.run(() => runTranscribeCpp(req(abort), s.d));
    await flush();
    abort.abort();
    await flush();
    expect(s.aborted).toEqual([s.runs[0]?.token]);
    // Native finishes anyway (the result raced the abort): it must not come back as a transcript.
    s.runs[0]?.resolve(okRaw());
    await flush();
    expect(gate.busy).toBe(true);
    releaseNow(true);
    await expect(p).rejects.toBeInstanceOf(StepAbortedError);
    expect(gate.busy).toBe(false);
  });

  test('an abort before the run starts never transcribes and still releases', async () => {
    const abort = createStepAbort();
    let finishLoad: () => void = () => undefined;
    const s = setup({
      load: (modelPath) =>
        new Promise((resolve) => {
          finishLoad = () =>
            resolve({ arch: 'parakeet', modelVariant: 'n', backend: 'CPU', maxTimestampKind: 'token', loadMs: 1, threads: 4, libraryVariant: 'dotprod', modelPath });
        }),
    });
    const p = runTranscribeCpp(req(abort), s.d);
    await flush();
    abort.abort();
    finishLoad();
    await expect(p).rejects.toBeInstanceOf(StepAbortedError);
    expect(s.runs).toHaveLength(0);
    expect(s.calls).toContain('release');
  });

  test('v0_37 a load result with an unknown variant fails the run as RESULT (retryable) and still releases', async () => {
    const s = setup({
      load: (modelPath) =>
        Promise.resolve({ arch: 'parakeet', modelVariant: 'n', backend: 'CPU', maxTimestampKind: 'token', loadMs: 1, threads: 4, libraryVariant: 'sve2' as 'armv8', modelPath }),
    });
    const e = await runTranscribeCpp(req(), s.d).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(TranscribeCppError);
    expect((e as TranscribeCppError).code).toBe('ERR_TRANSCRIBE_CPP_RESULT');
    expect(e).not.toBeInstanceOf(ModelLoadError);
    expect(s.runs).toHaveLength(0);
    expect(s.calls[s.calls.length - 1]).toBe('release');
  });

  test('v0_37 a build made from an unverified source (no abort hook) is labelled +override', async () => {
    const s = setup({
      version: () => 'transcribe.cpp 0.5.2 (commit af4ea6d44ebf23ab6b70b6d698b8bb50d2ec3982; NO ggml abort hook); variant dotprod',
    });
    const p = runTranscribeCpp(req(), s.d);
    await flush();
    s.runs[0]?.resolve(okRaw());
    const run = await p;
    expect(run.runtimeBuild.endsWith('+armv8.2-a.fp16.dotprod+override')).toBe(true);
  });

  test('v0_37 a deadline that fires while the model is being released is not a success', async () => {
    const abort = createStepAbort();
    const s = setup({
      release: () => {
        abort.abort(); // the step's deadline passes while native code frees the model
        return Promise.resolve(true);
      },
    });
    const p = runTranscribeCpp(req(abort), s.d);
    await flush();
    s.runs[0]?.resolve(okRaw());
    await expect(p).rejects.toBeInstanceOf(StepAbortedError);
  });

  test('v0_37 unreadable or too-long audio is UnusableAudioError (final at once); ARGS is EngineCallError (fall back)', async () => {
    for (const [code, cls] of [
      ['ERR_TRANSCRIBE_CPP_AUDIO', UnusableAudioError],
      ['ERR_TRANSCRIBE_CPP_TOO_LONG', UnusableAudioError],
      ['ERR_TRANSCRIBE_CPP_ARGS', EngineCallError],
    ] as const) {
      const s = setup();
      const p = runTranscribeCpp(req(), s.d);
      await flush();
      s.runs[0]?.reject(Object.assign(new Error('bad'), { code }));
      const e = await p.catch((x: unknown) => x);
      expect(e).toBeInstanceOf(cls);
      expect(e).not.toBeInstanceOf(ModelLoadError);
      expect(s.calls[s.calls.length - 1]).toBe('release');
    }
    expect(mapTranscribeCppError(new TranscribeCppError('ERR_TRANSCRIBE_CPP_TOO_LONG', 'x'))).toBeInstanceOf(UnusableAudioError);
  });

  test('a decode that stopped early is marked partial', async () => {
    const s = setup();
    const p = runTranscribeCpp(req(), s.d);
    await flush();
    s.runs[0]?.resolve(okRaw({ partial: 'repetition' }));
    expect((await p).partial).toBe(true);
  });

  test('a family with no timestamps gets one whole-memo line; an unreadable header uses the module audio length', async () => {
    const s = setup({}, { wavSeconds: () => null });
    const p = runTranscribeCpp(req(), s.d);
    await flush();
    s.runs[0]?.resolve(okRaw({ segments: [], timestampKind: 'none', lineSource: 'none' }));
    const run = await p;
    expect(run.durationSeconds).toBe(9.36);
    expect(run.segments).toEqual([{ startMs: 0, endMs: 9360, text: 'स्कीम मार्को एक हाइकिंग' }]);
  });
});

describe('v0_37 transcribe.cpp helpers', () => {
  test('lines never go backwards and never past the audio end', () => {
    expect(
      toStoredSegments(
        [
          { text: 'a', t0Ms: 1000, t1Ms: 2000 },
          { text: ' ', t0Ms: 2000, t1Ms: 2100 },
          { text: 'b', t0Ms: 900, t1Ms: 12000 },
        ],
        10,
      ),
    ).toEqual([
      { startMs: 1000, endMs: 2000, text: 'a' },
      { startMs: 1000, endMs: 10000, text: 'b' },
    ]);
  });

  test('v0_37 production threads are the lab’s rule for every core count', () => {
    for (let cores = 1; cores <= 16; cores++) {
      expect(transcribeCppThreads(cores)).toBe(whisperRnDefaultThreads(cores) ?? undefined);
    }
    expect(transcribeCppThreads(4.5)).toBe(whisperRnDefaultThreads(4.5) ?? undefined);
  });

  test('v0_37 an unknown CPU variant is a malformed result, never a guessed build', () => {
    expect(checkedLibraryVariant('dotprod')).toBe('dotprod');
    expect(() => checkedLibraryVariant(undefined)).toThrow(TranscribeCppError);
    expect(() => checkedLibraryVariant('sve2')).toThrow('unknown CPU variant');
    // The i8mm build was removed (2026-12-10); no row names it, so it is not a known build either.
    expect(() => checkedLibraryVariant('i8mm')).toThrow('unknown CPU variant');
  });

  test('threads follow whisper.rn’s default, as the lab measured', () => {
    expect(transcribeCppThreads(8)).toBe(4);
    expect(transcribeCppThreads(4)).toBe(2);
    expect(transcribeCppThreads(2)).toBe(2);
    expect(transcribeCppThreads(null)).toBeUndefined();
  });
});

// v0.37 (2026-12-10): the language hint in the model's own spelling. Nemotron 3.5's GGUF lists
// `en-US`, `en-GB`, …, `hi-IN` (scripts/lib/gguf-languages.test.ts reads the real header), and
// transcribe.cpp accepts only an exact entry, so the bare ISO code was ignored on every lab-10 clip.
describe('v0_37 transcribe.cpp language hint', () => {
  const NEMOTRON = ['en-US', 'en-GB', 'de-DE', 'hi-IN'];

  test("'native' sends the GGUF's spelling and records what it sent", async () => {
    const read: string[] = [];
    const s = setup({}, { modelLanguages: (path) => (read.push(path), NEMOTRON) });
    const p = runTranscribeCpp({ ...req(), languageHint: 'native' }, s.d);
    await flush();
    expect(s.runs[0]?.language).toBe('hi-IN');
    expect(read).toEqual(['/m/nemotron.gguf']);
    s.runs[0]?.resolve(okRaw({ languageIgnored: false }));
    const run = await p;
    expect(run).toMatchObject({ languageHint: 'native', hintSent: 'hi-IN', languageIgnored: false });
  });

  test("'none' (and an absent mode) sends no hint and never reads the file", async () => {
    for (const languageHint of ['none', undefined] as const) {
      const read: string[] = [];
      const s = setup({}, { modelLanguages: (path) => (read.push(path), NEMOTRON) });
      const p = runTranscribeCpp({ ...req(), ...(languageHint ? { languageHint } : {}) }, s.d);
      await flush();
      expect(s.runs[0]?.language).toBeUndefined();
      expect(s.calls[1]).toBe('transcribe /w/memo.wav -');
      s.runs[0]?.resolve(okRaw({ languageIgnored: false }));
      expect(await p).toMatchObject({ languageHint: 'none', hintSent: null });
      expect(read).toEqual([]);
    }
  });

  test("several languages ('auto') send nothing even in 'native'", async () => {
    const s = setup({}, { modelLanguages: () => NEMOTRON });
    const p = runTranscribeCpp({ ...req(NEVER_ABORTED, 'auto'), languageHint: 'native' }, s.d);
    await flush();
    expect(s.runs[0]?.language).toBeUndefined();
    s.runs[0]?.resolve(okRaw());
    expect((await p).hintSent).toBeNull();
  });

  test('an unreadable or throwing list sends the plain code (the module still decides)', () => {
    const r = { modelPath: '/m/x.gguf', language: 'en', languageHint: 'native' as const };
    expect(transcribeCppRunHint(r, () => null)).toEqual({ mode: 'native', hint: 'en' });
    expect(
      transcribeCppRunHint(r, () => {
        throw new Error('io');
      }),
    ).toEqual({ mode: 'native', hint: 'en' });
    expect(transcribeCppRunHint(r, undefined)).toEqual({ mode: 'native', hint: 'en' });
    expect(transcribeCppRunHint(r, () => NEMOTRON)).toEqual({ mode: 'native', hint: 'en-US' });
  });
});

// v0.40: a memo over thirty seconds, decoded in pieces on one loaded model.
describe('v0_40 a long memo in pieces', () => {
  const HZ = 16_000;
  /** A silent memo of `secs`, whose pieces are `/c/1.wav`, `/c/2.wav`, …; every file event is logged. */
  function longMemo(secs: number, over: { write?: () => Promise<void> } = {}) {
    const files: string[] = [];
    const silence = new Int16Array(4 * HZ);
    let made = 0;
    let onDisk = 0;
    const pieces: MemoPieceFiles = {
      pause: () => Promise.resolve(),
      open: () => ({
        totalSamples: secs * HZ,
        read: (_at, n) => silence.subarray(0, n),
        async writePiece(start, end) {
          onDisk += 1;
          expect(onDisk).toBe(1);
          await over.write?.();
          made += 1;
          files.push(`write ${made} ${start / HZ}-${end / HZ}`);
          return `/c/${made}.wav`;
        },
        removePiece() {
          if (onDisk > 0) files.push(`remove ${made}`);
          onDisk = 0;
        },
        close: () => files.push('close'),
      }),
    };
    return { pieces, files };
  }
  /** Waits for run number `n`; gives up rather than hang when it never starts. */
  async function started(s: ReturnType<typeof setup>, n: number) {
    for (let i = 0; i < 500 && s.runs.length < n; i++) await flush();
    expect(s.runs.length).toBe(n);
  }
  /** Answers each run as it starts with what `answer` gives for its number (from 1). */
  async function answerAll(s: ReturnType<typeof setup>, count: number, answer: (n: number) => Record<string, unknown>) {
    for (let n = 1; n <= count; n++) {
      await started(s, n);
      s.runs[n - 1]?.resolve(answer(n));
    }
  }
  const line = (text: string) => ({ transcript: text, segments: [{ text, t0Ms: 1000, t1Ms: 2000 }] });
  // Silence throughout: the latest quiet stretch of the allowed part, 150 ms before its end.
  const CUTS = [19.85, 39.7];

  test('v0_40 thirty seconds or less is one call on the memo itself', async () => {
    const memo = longMemo(30);
    const s = setup({}, { pieces: memo.pieces });
    const p = runTranscribeCpp(req(), s.d);
    await flush();
    s.runs[0]?.resolve(okRaw());
    const run = await p;
    expect(s.calls).toEqual(['load /m/nemotron.gguf {"threads":4}', 'transcribe /w/memo.wav -', 'release']);
    expect(memo.files).toEqual(['close']);
    expect(run.pieces).toBeUndefined();
  });

  test('v0_40 pieces run one after another on one load, and join into one memo', async () => {
    const memo = longMemo(60);
    const log: string[] = [];
    let clock = 0;
    const s = setup({}, { pieces: memo.pieces, wavSeconds: () => 60, log: (l) => log.push(l), now: () => (clock += 10) });
    const p = runTranscribeCpp({ ...req(), languageHint: 'native' }, s.d);
    await answerAll(s, 3, (n) => okRaw(n === 2 ? { transcript: '', segments: [] } : line(`part ${n}`)));
    const run = await p;
    expect(s.calls).toEqual([
      'load /m/nemotron.gguf {"threads":4}',
      'transcribe /c/1.wav hi',
      'transcribe /c/2.wav hi',
      'transcribe /c/3.wav hi',
      'release',
    ]);
    expect(memo.files).toEqual([
      `write 1 0-${CUTS[0]}`, 'remove 1',
      `write 2 ${CUTS[0]}-${CUTS[1]}`, 'remove 2',
      `write 3 ${CUTS[1]}-60`, 'remove 3',
      'close',
    ]);
    expect(run.transcript).toBe('part 1 part 3');
    expect(run.segments).toEqual([
      { startMs: 1000, endMs: 2000, text: 'part 1' },
      { startMs: 40_700, endMs: 41_700, text: 'part 3' },
    ]);
    // Three decodes of one tick each; the ticks spent cutting and copying are not in it.
    expect(run).toMatchObject({ pieces: 3, computeMs: 30, loadMs: 10, partial: false, durationSeconds: 60 });
    expect(run.native).toEqual({ loadMs: 300, computeMs: 2700 });
    expect(log).toHaveLength(4);
    expect(log[1]).toBe('transcribe: piece 1 (0.0-19.9 s): cut 10 ms, copy 10 ms, decode 10 ms, 6 chars');
  });

  test('v0_40 a piece that stopped early marks the memo, and the later pieces still run', async () => {
    const memo = longMemo(60);
    const s = setup({}, { pieces: memo.pieces });
    const p = runTranscribeCpp(req(), s.d);
    await answerAll(s, 3, (n) => okRaw({ ...line(`part ${n}`), partial: n === 1 ? 'truncated' : null }));
    expect(await p).toMatchObject({ partial: true, transcript: 'part 1 part 2 part 3' });
  });

  test('v0_40 a failed piece fails the memo as before, with its file deleted and the model freed', async () => {
    const memo = longMemo(60);
    const s = setup({}, { pieces: memo.pieces });
    const p = runTranscribeCpp(req(), s.d);
    await started(s, 1);
    s.runs[0]?.reject(Object.assign(new Error('bad'), { code: 'ERR_TRANSCRIBE_CPP_AUDIO' }));
    await expect(p).rejects.toBeInstanceOf(UnusableAudioError);
    expect(memo.files.slice(-2)).toEqual(['remove 1', 'close']);
    expect(s.runs).toHaveLength(1);
    expect(s.calls[s.calls.length - 1]).toBe('release');
  });

  test('v0_40 a piece that cannot be written is retried by the queue, never sent whole', async () => {
    const memo = longMemo(60, { write: () => Promise.reject(new Error('no space left')) });
    const s = setup({}, { pieces: memo.pieces });
    const e = await runTranscribeCpp(req(), s.d).catch((x: unknown) => x);
    expect((e as Error).message).toBe('no space left');
    expect(e).not.toBeInstanceOf(ModelLoadError);
    expect(s.runs).toHaveLength(0);
    expect(s.calls[s.calls.length - 1]).toBe('release');
  });

  test('v0_40 the deadline stops the running piece and starts no other', async () => {
    const memo = longMemo(60);
    const abort = createStepAbort();
    const s = setup({}, { pieces: memo.pieces });
    const p = runTranscribeCpp(req(abort), s.d);
    await started(s, 1);
    abort.abort();
    await flush();
    expect(s.aborted).toEqual([s.runs[0]?.token]);
    s.runs[0]?.resolve(okRaw()); // it finished in the same instant
    await expect(p).rejects.toBeInstanceOf(StepAbortedError);
    expect(s.runs).toHaveLength(1);
    expect(memo.files.slice(-2)).toEqual(['remove 1', 'close']);
    expect(s.calls.filter((c) => c === 'release')).toHaveLength(1);
  });

  test('v0_40 the deadline between two pieces stops the search for the next cut', async () => {
    const memo = longMemo(60);
    const abort = createStepAbort();
    let waits = 0;
    const s = setup({}, { pieces: { ...memo.pieces, pause: () => Promise.resolve(void (waits += 1)) } });
    const p = runTranscribeCpp(req(abort), s.d);
    await started(s, 1);
    const before = waits;
    s.d.pieces.pause = () => {
      waits += 1;
      abort.abort();
      return Promise.resolve();
    };
    s.runs[0]?.resolve(okRaw());
    await expect(p).rejects.toBeInstanceOf(StepAbortedError);
    expect(waits).toBe(before + 1);
    expect(s.runs).toHaveLength(1);
    expect(memo.files[memo.files.length - 1]).toBe('close');
  });
});
