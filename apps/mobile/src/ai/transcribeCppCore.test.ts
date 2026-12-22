import type { NativeTranscribeCppModule } from '../../modules/transcribe-cpp';
import { createModelGate, createStepAbort, runEngineCall } from './stepAbort';
import {
  createTranscribeCpp,
  parseRunResult,
  RELEASE_RETRY_MS,
  toFsPath,
  toTranscribeCppError,
  TranscribeCppAbortError,
  TranscribeCppBusyError,
  TranscribeCppError,
  transcribeCppFailureKind,
  type TranscribeCppDeps,
} from './transcribeCppCore';

// A fake native module: transcribe() returns a promise the test settles by hand, and
// abort() records the token, like TranscribeCppModule.kt.
function fakeNative() {
  const runs: {
    token: string;
    wav: string;
    language?: string;
    resolve: (v: Record<string, unknown>) => void;
    reject: (e: unknown) => void;
  }[] = [];
  const aborted: string[] = [];
  const calls: string[] = [];
  /** What each release() resolves with, in order; true once the queue is empty. */
  const releaseResults: boolean[] = [];
  const native: NativeTranscribeCppModule = {
    info: () => ({
      supportedVariants: ['armv8', 'dotprod'],
      autoVariant: 'dotprod',
      loadedVariant: null,
      loadError: null,
      cpuFeatures: ['asimddp'],
      modelPath: null,
    }),
    version: () => 'transcribe.cpp 0.5.2',
    load: (modelPath, options) => {
      calls.push(`load ${modelPath} ${JSON.stringify(options)}`);
      return Promise.resolve({
        arch: 'parakeet',
        modelVariant: 'nemotron',
        backend: 'CPU',
        maxTimestampKind: 'token',
        loadMs: 321,
        threads: 4,
        libraryVariant: 'dotprod',
        modelPath,
      });
    },
    transcribe: (wav, options) =>
      new Promise((resolve, reject) => {
        calls.push(`transcribe ${wav}`);
        runs.push({ token: options.token, wav, language: options.language, resolve, reject });
      }),
    abort: (token) => {
      aborted.push(token);
      return true;
    },
    release: () => {
      calls.push('release');
      return Promise.resolve(releaseResults.length > 0 ? releaseResults.shift()! : true);
    },
  };
  return { native, runs, aborted, calls, releaseResults };
}

// Manual timers so the grace period is deterministic.
function manualDeps() {
  const timers: { fn: () => void; ms: number; cleared: boolean }[] = [];
  let n = 0;
  const deps: TranscribeCppDeps = {
    setTimeout: (fn, ms) => {
      const t = { fn, ms, cleared: false };
      timers.push(t);
      return t;
    },
    clearTimeout: (h) => {
      (h as { cleared: boolean }).cleared = true;
    },
    newToken: () => `t${++n}`,
  };
  const fire = () => timers.filter((t) => !t.cleared).forEach((t) => t.fn());
  return { deps, timers, fire };
}

const okRaw = (over: Record<string, unknown> = {}) => ({
  transcript: ' नमस्ते दुनिया',
  segments: [
    { text: ' नमस्ते', t0Ms: 0, t1Ms: 800 },
    { text: ' दुनिया', t0Ms: 800, t1Ms: 1600 },
  ],
  timestampKind: 'word',
  lineSource: 'words',
  timings: { computeMs: 500, audioMs: 2000, melMs: 10, encodeMs: 400, decodeMs: 90 },
  languageIgnored: false,
  inputTooShort: false,
  partial: null,
  arch: 'parakeet',
  threads: 4,
  ...over,
});

const flush = () => new Promise<void>((r) => setImmediate(() => r()));

describe('v0_37 transcribe.cpp result parsing', () => {
  test('keeps segments in order with their times and computes rtf', () => {
    const r = parseRunResult(okRaw());
    expect(r.transcript).toBe(' नमस्ते दुनिया');
    expect(r.segments).toEqual([
      { text: ' नमस्ते', t0Ms: 0, t1Ms: 800 },
      { text: ' दुनिया', t0Ms: 800, t1Ms: 1600 },
    ]);
    expect(r.timestampKind).toBe('word');
    expect(r.lineSource).toBe('words');
    expect(r.timings.rtf).toBeCloseTo(0.25);
    expect(r.partial).toBeNull();
  });

  test('a family without timestamps reads as no lines, kind none', () => {
    const r = parseRunResult(okRaw({ segments: [], timestampKind: 'none', lineSource: 'none' }));
    expect(r.segments).toEqual([]);
    expect(r.timestampKind).toBe('none');
    expect(r.lineSource).toBe('none');
  });

  test('drops blank segments and clamps backwards or negative times', () => {
    const r = parseRunResult(
      okRaw({
        segments: [
          { text: '  ', t0Ms: 0, t1Ms: 10 },
          { text: 'a', t0Ms: -5, t1Ms: 100 },
          { text: 'b', t0Ms: 300, t1Ms: 200 },
        ],
      }),
    );
    expect(r.segments).toEqual([
      { text: 'a', t0Ms: 0, t1Ms: 100 },
      { text: 'b', t0Ms: 300, t1Ms: 300 },
    ]);
  });

  test('a truncated decode keeps its text and says so', () => {
    expect(parseRunResult(okRaw({ partial: 'output truncated' })).partial).toBe('output truncated');
  });

  test('rejects a malformed result instead of passing it on', () => {
    expect(() => parseRunResult(null)).toThrow(TranscribeCppError);
    expect(() => parseRunResult(okRaw({ transcript: 3 }))).toThrow(/transcript/);
    expect(() => parseRunResult(okRaw({ segments: 'x' }))).toThrow(/segments/);
    expect(() => parseRunResult(okRaw({ segments: [{ text: 'a', t0Ms: 'x', t1Ms: 1 }] }))).toThrow(/t0Ms/);
    expect(() => parseRunResult(okRaw({ timings: undefined }))).toThrow(/timings/);
  });
});

describe('v0_37 transcribe.cpp paths', () => {
  test('decodes file URIs and refuses relative paths', () => {
    expect(toFsPath('file:///data/user/0/app/files/models/a%20b.gguf')).toBe(
      '/data/user/0/app/files/models/a b.gguf',
    );
    expect(toFsPath('/sdcard/x.wav')).toBe('/sdcard/x.wav');
    expect(() => toFsPath('models/x.gguf')).toThrow(TranscribeCppError);
  });
});

describe('v0_37 transcribe.cpp calls', () => {
  test('a missing native module rejects with UNAVAILABLE, never throws at import', async () => {
    const t = createTranscribeCpp(null);
    expect(t.available).toBe(false);
    expect(t.info()).toBeNull();
    await expect(t.load('/m.gguf')).rejects.toMatchObject({ code: 'ERR_TRANSCRIBE_CPP_UNAVAILABLE' });
    await expect(t.transcribe('/a.wav')).rejects.toMatchObject({ code: 'ERR_TRANSCRIBE_CPP_UNAVAILABLE' });
    await expect(t.release()).resolves.toBe(true);
  });

  test('load → transcribe resolves the parsed result; release clears the loaded model', async () => {
    const f = fakeNative();
    const t = createTranscribeCpp(f.native, manualDeps().deps);
    await t.load('file:///m/nemotron.gguf', { threads: 4 });
    expect(t.loadedModel()).toBe('/m/nemotron.gguf');
    const p = t.transcribe('/a.wav', { language: 'hi' });
    await flush();
    expect(f.runs[0].language).toBe('hi');
    f.runs[0].resolve(okRaw());
    await expect(p).resolves.toMatchObject({ transcript: ' नमस्ते दुनिया' });
    await t.release();
    expect(t.loadedModel()).toBeNull();
  });

  test("'auto' language sends no hint", async () => {
    const f = fakeNative();
    const t = createTranscribeCpp(f.native, manualDeps().deps);
    const p = t.transcribe('/a.wav', { language: 'auto' });
    expect(f.runs[0].language).toBeUndefined();
    f.runs[0].resolve(okRaw());
    await p;
  });

  test('an abort reaches native code at once and rejects with the partial text once it stops', async () => {
    const f = fakeNative();
    const m = manualDeps();
    const t = createTranscribeCpp(f.native, m.deps);
    const controller = new AbortController();
    const p = t.transcribe('/a.wav', { signal: controller.signal });
    controller.abort();
    expect(f.aborted).toEqual([f.runs[0].token]);
    f.runs[0].resolve({ aborted: true, partialTranscript: 'first chunk', beforeStart: false });
    const err = await p.catch((e) => e);
    expect(err).toBeInstanceOf(TranscribeCppAbortError);
    expect(err.name).toBe('AbortError');
    expect(err.partialTranscript).toBe('first chunk');
    expect(err.nativeStillRunning).toBe(false);
    // The grace timer was cancelled, so nothing fires later.
    expect(m.timers.every((x) => x.cleared)).toBe(true);
  });

  test('native code that does not stop within the grace period still rejects, flagged', async () => {
    const f = fakeNative();
    const m = manualDeps();
    const t = createTranscribeCpp(f.native, m.deps);
    const controller = new AbortController();
    const p = t.transcribe('/a.wav', { signal: controller.signal, abortGraceMs: 1500 });
    controller.abort();
    expect(m.timers[0].ms).toBe(1500);
    m.fire();
    const err = await p.catch((e) => e);
    expect(err).toBeInstanceOf(TranscribeCppAbortError);
    expect(err.nativeStillRunning).toBe(true);
    // The late native result is swallowed (no unhandled rejection, no second settle).
    f.runs[0].reject(Object.assign(new Error('late'), { code: 'ERR_TRANSCRIBE_CPP_RUN' }));
    await flush();
  });

  test('an already-aborted signal never starts a native run', async () => {
    const f = fakeNative();
    const t = createTranscribeCpp(f.native, manualDeps().deps);
    const controller = new AbortController();
    controller.abort();
    const err = await t.transcribe('/a.wav', { signal: controller.signal }).catch((e) => e);
    expect(err).toBeInstanceOf(TranscribeCppAbortError);
    expect(err.beforeStart).toBe(true);
    expect(f.runs).toHaveLength(0);
  });

  test('a result that lands as the abort fires is treated as aborted', async () => {
    const f = fakeNative();
    const t = createTranscribeCpp(f.native, manualDeps().deps);
    const controller = new AbortController();
    const p = t.transcribe('/a.wav', { signal: controller.signal });
    f.runs[0].resolve(okRaw());
    controller.abort();
    await expect(p).rejects.toBeInstanceOf(TranscribeCppAbortError);
  });

  test('native errors keep their code; unknown codes fall back', async () => {
    const f = fakeNative();
    const t = createTranscribeCpp(f.native, manualDeps().deps);
    const p1 = t.transcribe('/a.wav');
    f.runs[0].reject(Object.assign(new Error('busy'), { code: 'ERR_TRANSCRIBE_CPP_BUSY' }));
    await expect(p1).rejects.toMatchObject({ code: 'ERR_TRANSCRIBE_CPP_BUSY', message: 'busy' });
    const p2 = t.transcribe('/a.wav');
    f.runs[1].reject(new Error('weird'));
    await expect(p2).rejects.toMatchObject({ code: 'ERR_TRANSCRIBE_CPP_RUN' });
  });

  test('an abort during load releases the model once the load lands', async () => {
    const f = fakeNative();
    const t = createTranscribeCpp(f.native, manualDeps().deps);
    const controller = new AbortController();
    const p = t.load('/m.gguf', { signal: controller.signal });
    controller.abort();
    await expect(p).rejects.toBeInstanceOf(TranscribeCppAbortError);
    expect(f.calls).toEqual(['load /m.gguf {}', 'release']);
    expect(t.loadedModel()).toBeNull();
  });

  test('transcribeOnce releases on success and on failure', async () => {
    const f = fakeNative();
    const t = createTranscribeCpp(f.native, manualDeps().deps);
    const ok = t.transcribeOnce('/m.gguf', '/a.wav');
    await flush();
    f.runs[0].resolve(okRaw());
    await ok;
    expect(f.calls.filter((c) => c === 'release')).toHaveLength(1);

    const bad = t.transcribeOnce('/m.gguf', '/a.wav');
    await flush();
    f.runs[1].reject(Object.assign(new Error('bad wav'), { code: 'ERR_TRANSCRIBE_CPP_AUDIO' }));
    await expect(bad).rejects.toMatchObject({ code: 'ERR_TRANSCRIBE_CPP_AUDIO' });
    expect(f.calls.filter((c) => c === 'release')).toHaveLength(2);
  });

  test('engineCall: stop() aborts the native run', async () => {
    const f = fakeNative();
    const t = createTranscribeCpp(f.native, manualDeps().deps);
    const call = t.engineCall('/m.gguf', '/a.wav', { language: 'en' });
    const info = await call.load();
    const job = call.start(info);
    job.stop();
    expect(f.aborted).toEqual([f.runs[0].token]);
    f.runs[0].resolve({ aborted: true, partialTranscript: '' });
    await expect(job.promise).rejects.toBeInstanceOf(TranscribeCppAbortError);
    await call.release(info);
    expect(f.calls).toContain('release');
  });
});

describe('v0_37 transcribe.cpp release keeps the one-model promise (review S3)', () => {
  test('engineCall.release resolves only once native reports the model freed', async () => {
    const f = fakeNative();
    const m = manualDeps();
    const t = createTranscribeCpp(f.native, m.deps);
    const call = t.engineCall('/m.gguf', '/a.wav');
    const info = await call.load();
    f.releaseResults.push(false, false);
    let released = false;
    const p = call.release(info).then(() => {
      released = true;
    });
    await flush();
    expect(released).toBe(false);
    expect(m.timers.at(-1)?.ms).toBe(RELEASE_RETRY_MS);
    m.timers.at(-1)!.fn();
    await flush();
    expect(released).toBe(false);
    m.timers.at(-1)!.fn();
    await p;
    expect(released).toBe(true);
    expect(f.calls.filter((c) => c === 'release')).toHaveLength(3);
  });

  test('a stuck run keeps ModelGate shut after the step gives up, until native lets go', async () => {
    const f = fakeNative();
    const m = manualDeps();
    const t = createTranscribeCpp(f.native, m.deps);
    const gate = createModelGate();
    const abort = createStepAbort();
    // Native never settles the run and refuses to free while it is stuck.
    f.releaseResults.push(false, false, false);
    const step = gate.run(() => runEngineCall(t.engineCall('/m.gguf', '/a.wav'), abort)).catch((e) => e);
    await flush();
    expect(f.runs).toHaveLength(1);
    abort.abort();
    await flush(); // runEngineCall calls the job's stop on the next tick
    expect(f.aborted).toEqual([f.runs[0].token]);
    // The grace period ends: the JS call rejects although native code is still running.
    m.fire();
    await flush();
    expect(gate.busy).toBe(true);
    // Two refused releases later the gate is still shut...
    for (let i = 0; i < 2; i++) {
      m.timers.at(-1)!.fn();
      await flush();
      expect(gate.busy).toBe(true);
    }
    // ...and opens once native reports the model freed.
    m.timers.at(-1)!.fn();
    const err = await step;
    expect(err).toBeInstanceOf(Error);
    await flush();
    expect(gate.busy).toBe(false);
  });
});

describe('v0_37 transcribe.cpp release during a load (review S2)', () => {
  test('a release asked for while a load runs leaves nothing reported as loaded', async () => {
    const f = fakeNative();
    let finishLoad: () => void = () => undefined;
    const original = f.native.load;
    f.native.load = (path, options) =>
      new Promise((resolve) => {
        finishLoad = () => resolve(original(path, options));
      });
    const t = createTranscribeCpp(f.native, manualDeps().deps);
    const loading = t.load('/m.gguf');
    await flush();
    await t.release();
    finishLoad();
    await loading;
    expect(t.loadedModel()).toBeNull();
  });
});

describe('v0_37 transcribe.cpp failure kinds for the engine seam (review S4)', () => {
  test('BUSY is a distinct retryable error, never a model failure', () => {
    const e = toTranscribeCppError(Object.assign(new Error('stuck'), { code: 'ERR_TRANSCRIBE_CPP_BUSY' }), 'ERR_TRANSCRIBE_CPP_LOAD');
    expect(e).toBeInstanceOf(TranscribeCppBusyError);
    expect(e.retryable).toBe(true);
    expect(transcribeCppFailureKind(e)).toBe('retry');
  });

  test('only a load failure or a missing runtime count as the model failing', () => {
    const kind = (code: string) =>
      transcribeCppFailureKind(toTranscribeCppError(Object.assign(new Error(code), { code }), 'ERR_TRANSCRIBE_CPP_RUN'));
    expect(kind('ERR_TRANSCRIBE_CPP_LOAD')).toBe('model');
    expect(kind('ERR_TRANSCRIBE_CPP_UNAVAILABLE')).toBe('model');
    expect(kind('ERR_TRANSCRIBE_CPP_VARIANT')).toBe('retry');
    expect(kind('ERR_TRANSCRIBE_CPP_RUN')).toBe('retry');
    expect(kind('ERR_TRANSCRIBE_CPP_AUDIO')).toBe('permanent');
    expect(kind('ERR_TRANSCRIBE_CPP_TOO_LONG')).toBe('permanent');
    expect(transcribeCppFailureKind(new TranscribeCppAbortError())).toBe('abort');
    expect(transcribeCppFailureKind(new Error('other'))).toBe('retry');
  });

  test('a BUSY rejection from load arrives as TranscribeCppBusyError', async () => {
    const f = fakeNative();
    f.native.load = () => Promise.reject(Object.assign(new Error('busy'), { code: 'ERR_TRANSCRIBE_CPP_BUSY' }));
    const t = createTranscribeCpp(f.native, manualDeps().deps);
    const err = await t.load('/m.gguf').catch((e) => e);
    expect(err).toBeInstanceOf(TranscribeCppBusyError);
    expect(transcribeCppFailureKind(err)).toBe('retry');
  });
});
