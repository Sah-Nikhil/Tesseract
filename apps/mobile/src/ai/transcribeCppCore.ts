// v0.37 (ADR-0058, 2026-12-07 amendment): the logic behind `transcribeCpp.ts`, with the
// native module injected so jest can drive it (apps/mobile/CLAUDE.md, "Only pure logic is
// tested"). Nothing here imports native code.
//
// Rules this file owns:
// - one model loaded at a time (the native module enforces it too and frees the old one);
// - an AbortSignal really stops native work: the abort reaches transcribe.cpp's
//   `poll_abort` hook (between chunks and after each decode step), and the call rejects with
//   `TranscribeCppAbortError` once the native run has returned. If native code does not
//   return within `abortGraceMs` (stuck inside one encoder pass), the call rejects anyway with
//   `nativeStillRunning: true`; the module then refuses a new load (ERR_TRANSCRIBE_CPP_BUSY)
//   until that run ends, so two models are never resident at once;
// - every result is checked before it reaches a caller.

import type {
  NativeLoadResult,
  NativeTranscribeCppInfo,
  NativeTranscribeCppModule,
  TranscribeCppVariant,
} from '../../modules/transcribe-cpp';

export type { TranscribeCppVariant } from '../../modules/transcribe-cpp';

export type TimestampKind = 'none' | 'segment' | 'word' | 'token';
/** Where the lines came from: grouped word times (Parakeet family, whose own segments are
 *  whole utterances), the family's segments (Whisper), or none (no timestamps). */
export type LineSource = 'words' | 'segments' | 'none';

/** One line of a transcript, in milliseconds from the start of the audio. */
export interface TranscriptSegment {
  text: string;
  t0Ms: number;
  t1Ms: number;
}

export interface TranscribeCppTimings {
  /** Wall time of the native run (both runs when a language hint was retried). */
  computeMs: number;
  audioMs: number;
  /** transcribe.cpp's own split; 0 = the family does not report it. */
  melMs: number;
  encodeMs: number;
  decodeMs: number;
  /** computeMs / audioMs; 0 for empty audio. */
  rtf: number;
}

export interface TranscribeCppResult {
  transcript: string;
  /** Lines with times; empty when the family returns no timestamps (`timestampKind: 'none'`). */
  segments: TranscriptSegment[];
  timestampKind: TimestampKind;
  lineSource: LineSource;
  timings: TranscribeCppTimings;
  /** The model rejected the language hint and ran without it. */
  languageIgnored: boolean;
  /** Too little audio for this model: an empty transcript, not a failure. */
  inputTooShort: boolean;
  /** Set when the decode stopped early (length cap or repetition) but kept its text. */
  partial: string | null;
  arch: string;
  threads: number;
}

export type TranscribeCppLoadInfo = NativeLoadResult;
export type TranscribeCppInfo = NativeTranscribeCppInfo;

export interface LoadOptions {
  /** CPU threads; 0 or absent lets transcribe.cpp pick. */
  threads?: number;
  /** CPU build to load. Decided once per process; see TranscribeCppNative.kt. */
  variant?: TranscribeCppVariant | 'auto';
  /** A load cannot be interrupted; an abort during it releases the model once it lands. */
  signal?: AbortSignal;
}

export interface TranscribeOptions {
  /** ISO code, or 'auto' / absent for no hint. */
  language?: string;
  threads?: number;
  signal?: AbortSignal;
  /** How long to wait for native code to return after an abort. Default 3000 ms. */
  abortGraceMs?: number;
}

export const DEFAULT_ABORT_GRACE_MS = 3000;

/** A transcribe.cpp call stopped by its AbortSignal. `name` is 'AbortError'. */
export class TranscribeCppAbortError extends Error {
  /** Text from chunks finished before the abort ('' if none). */
  readonly partialTranscript: string;
  /** The abort landed before the native run started. */
  readonly beforeStart: boolean;
  /** Native code had not returned within the grace period when this was thrown. */
  readonly nativeStillRunning: boolean;
  constructor(opts: { partialTranscript?: string; beforeStart?: boolean; nativeStillRunning?: boolean } = {}) {
    super(
      opts.nativeStillRunning
        ? 'transcription aborted; native code had not stopped yet'
        : 'transcription aborted',
    );
    this.name = 'AbortError';
    this.partialTranscript = opts.partialTranscript ?? '';
    this.beforeStart = opts.beforeStart ?? false;
    this.nativeStillRunning = opts.nativeStillRunning ?? false;
  }
}

export type TranscribeCppErrorCode =
  | 'ERR_TRANSCRIBE_CPP_UNAVAILABLE'
  | 'ERR_TRANSCRIBE_CPP_VARIANT'
  | 'ERR_TRANSCRIBE_CPP_BUSY'
  | 'ERR_TRANSCRIBE_CPP_NOT_LOADED'
  | 'ERR_TRANSCRIBE_CPP_ARGS'
  | 'ERR_TRANSCRIBE_CPP_LOAD'
  | 'ERR_TRANSCRIBE_CPP_AUDIO'
  | 'ERR_TRANSCRIBE_CPP_TOO_LONG'
  | 'ERR_TRANSCRIBE_CPP_RUN'
  | 'ERR_TRANSCRIBE_CPP_RESULT';

/**
 * How a caller (the transcribe step's engine seam) must treat a failure. Only `'model'` may
 * become a `ModelLoadError`: that fails a trial candidate and falls back in the same job, so a
 * busy runtime or a bad WAV must never reach it, or a good model is marked failed.
 *
 * - `'model'`: the file cannot be loaded here (`LOAD`), or this build cannot run it at all
 *   (`UNAVAILABLE`).
 * - `'retry'`: nothing is wrong with the model or the memo; try the step again later. `BUSY`
 *   (a previous run has not let go), `VARIANT` (fixed per process, gone after a restart),
 *   `NOT_LOADED`, `RUN`, `RESULT`, and anything not from this module.
 * - `'permanent'`: retrying this memo cannot help: `AUDIO` (unreadable or wrong-format WAV),
 *   `TOO_LONG` (over the family's input limit), `ARGS` (a caller bug).
 * - `'abort'`: the caller's own AbortSignal stopped it; not a failure of anything.
 */
export type TranscribeCppFailureKind = 'model' | 'retry' | 'permanent' | 'abort';

const FAILURE_KIND: Record<TranscribeCppErrorCode, Exclude<TranscribeCppFailureKind, 'abort'>> = {
  ERR_TRANSCRIBE_CPP_LOAD: 'model',
  ERR_TRANSCRIBE_CPP_UNAVAILABLE: 'model',
  ERR_TRANSCRIBE_CPP_BUSY: 'retry',
  ERR_TRANSCRIBE_CPP_VARIANT: 'retry',
  ERR_TRANSCRIBE_CPP_NOT_LOADED: 'retry',
  ERR_TRANSCRIBE_CPP_RUN: 'retry',
  ERR_TRANSCRIBE_CPP_RESULT: 'retry',
  ERR_TRANSCRIBE_CPP_AUDIO: 'permanent',
  ERR_TRANSCRIBE_CPP_TOO_LONG: 'permanent',
  ERR_TRANSCRIBE_CPP_ARGS: 'permanent',
};

export class TranscribeCppError extends Error {
  readonly code: TranscribeCppErrorCode;
  /** `failureKind(this) === 'retry'`. */
  readonly retryable: boolean;
  constructor(code: TranscribeCppErrorCode, message: string) {
    super(message);
    this.name = 'TranscribeCppError';
    this.code = code;
    this.retryable = FAILURE_KIND[code] === 'retry';
  }
}

/** The runtime is still holding a previous run's model. Retryable, never a bad model. */
export class TranscribeCppBusyError extends TranscribeCppError {
  constructor(message: string) {
    super('ERR_TRANSCRIBE_CPP_BUSY', message);
    this.name = 'TranscribeCppBusyError';
  }
}

export function transcribeCppFailureKind(e: unknown): TranscribeCppFailureKind {
  if (e instanceof TranscribeCppAbortError) return 'abort';
  if (e instanceof TranscribeCppError) return FAILURE_KIND[e.code];
  return 'retry';
}

export function isTranscribeCppAbort(e: unknown): e is TranscribeCppAbortError {
  return e instanceof TranscribeCppAbortError;
}

const KNOWN_CODES = new Set<string>([
  'ERR_TRANSCRIBE_CPP_UNAVAILABLE',
  'ERR_TRANSCRIBE_CPP_VARIANT',
  'ERR_TRANSCRIBE_CPP_BUSY',
  'ERR_TRANSCRIBE_CPP_NOT_LOADED',
  'ERR_TRANSCRIBE_CPP_ARGS',
  'ERR_TRANSCRIBE_CPP_LOAD',
  'ERR_TRANSCRIBE_CPP_AUDIO',
  'ERR_TRANSCRIBE_CPP_TOO_LONG',
  'ERR_TRANSCRIBE_CPP_RUN',
  'ERR_TRANSCRIBE_CPP_RESULT',
]);

/** Expo rejects with an Error carrying the Kotlin CodedException's `code`. */
export function toTranscribeCppError(e: unknown, fallback: TranscribeCppErrorCode): TranscribeCppError {
  if (e instanceof TranscribeCppError) return e;
  const raw = (e as { code?: unknown } | null)?.code;
  const message = e instanceof Error ? e.message : String(e);
  const code = typeof raw === 'string' && KNOWN_CODES.has(raw) ? (raw as TranscribeCppErrorCode) : fallback;
  return code === 'ERR_TRANSCRIBE_CPP_BUSY' ? new TranscribeCppBusyError(message) : new TranscribeCppError(code, message);
}

/**
 * A filesystem path for native code. expo-file-system hands out `file://` URIs; the module
 * takes paths only, so the URI is decoded here (`%20` → space). Anything not absolute is
 * refused rather than resolved against some working directory.
 */
export function toFsPath(pathOrUri: string): string {
  let p = pathOrUri;
  if (p.startsWith('file://')) {
    p = p.slice('file://'.length);
    try {
      p = decodeURIComponent(p);
    } catch {
      throw new TranscribeCppError('ERR_TRANSCRIBE_CPP_ARGS', `malformed file URI: ${pathOrUri}`);
    }
  }
  if (!p.startsWith('/')) {
    throw new TranscribeCppError('ERR_TRANSCRIBE_CPP_ARGS', `not an absolute path: ${pathOrUri}`);
  }
  return p;
}

function num(v: unknown, field: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) {
    throw new TranscribeCppError('ERR_TRANSCRIBE_CPP_RESULT', `result field ${field} is not a number`);
  }
  return v;
}

function str(v: unknown, field: string): string {
  if (typeof v !== 'string') {
    throw new TranscribeCppError('ERR_TRANSCRIBE_CPP_RESULT', `result field ${field} is not a string`);
  }
  return v;
}

const TIMESTAMP_KINDS: readonly TimestampKind[] = ['none', 'segment', 'word', 'token'];

/**
 * Checks and shapes a native run result (tcpp_core.h `run`). Segments with no text after
 * trimming are dropped, and their times are clamped so t0 ≤ t1 and neither is negative;
 * segments are kept in the model's order.
 */
export function parseRunResult(raw: unknown): TranscribeCppResult {
  if (raw === null || typeof raw !== 'object') {
    throw new TranscribeCppError('ERR_TRANSCRIBE_CPP_RESULT', 'result is not an object');
  }
  const r = raw as Record<string, unknown>;
  const transcript = str(r.transcript, 'transcript');
  if (!Array.isArray(r.segments)) {
    throw new TranscribeCppError('ERR_TRANSCRIBE_CPP_RESULT', 'result field segments is not an array');
  }
  const segments: TranscriptSegment[] = [];
  r.segments.forEach((s, i) => {
    if (s === null || typeof s !== 'object') {
      throw new TranscribeCppError('ERR_TRANSCRIBE_CPP_RESULT', `segment ${i} is not an object`);
    }
    const seg = s as Record<string, unknown>;
    const text = str(seg.text, `segments[${i}].text`);
    const t0 = Math.max(0, num(seg.t0Ms, `segments[${i}].t0Ms`));
    const t1 = Math.max(t0, num(seg.t1Ms, `segments[${i}].t1Ms`));
    if (text.trim() !== '') segments.push({ text, t0Ms: t0, t1Ms: t1 });
  });
  const kindRaw = str(r.timestampKind, 'timestampKind');
  const timestampKind: TimestampKind =
    segments.length === 0
      ? 'none'
      : (TIMESTAMP_KINDS as readonly string[]).includes(kindRaw)
        ? (kindRaw as TimestampKind)
        : 'segment';
  const lineSource: LineSource =
    segments.length === 0 ? 'none' : r.lineSource === 'words' ? 'words' : 'segments';
  const t = r.timings as Record<string, unknown> | null | undefined;
  if (t === null || typeof t !== 'object') {
    throw new TranscribeCppError('ERR_TRANSCRIBE_CPP_RESULT', 'result field timings is not an object');
  }
  const computeMs = num(t.computeMs, 'timings.computeMs');
  const audioMs = num(t.audioMs, 'timings.audioMs');
  return {
    transcript,
    segments,
    timestampKind,
    lineSource,
    timings: {
      computeMs,
      audioMs,
      melMs: num(t.melMs ?? 0, 'timings.melMs'),
      encodeMs: num(t.encodeMs ?? 0, 'timings.encodeMs'),
      decodeMs: num(t.decodeMs ?? 0, 'timings.decodeMs'),
      rtf: audioMs > 0 ? computeMs / audioMs : 0,
    },
    languageIgnored: r.languageIgnored === true,
    inputTooShort: r.inputTooShort === true,
    partial: typeof r.partial === 'string' ? r.partial : null,
    arch: typeof r.arch === 'string' ? r.arch : '',
    threads: typeof r.threads === 'number' ? r.threads : 0,
  };
}

/** Pause between release attempts while a stuck run still holds its model. */
export const RELEASE_RETRY_MS = 1000;

export interface TranscribeCppDeps {
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
  /** A token unique within this process. */
  newToken: () => string;
}

const defaultDeps = (): TranscribeCppDeps => {
  const prefix = Math.random().toString(36).slice(2, 10);
  let n = 0;
  return {
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
    newToken: () => `${prefix}-${++n}`,
  };
};

/** The pieces of one model call in `stepAbort.ts`'s `EngineCall` shape. */
export interface TranscribeCppEngineCall {
  load(): Promise<TranscribeCppLoadInfo>;
  start(info: TranscribeCppLoadInfo): { stop: () => void; promise: Promise<TranscribeCppResult> };
  release(info: TranscribeCppLoadInfo): Promise<void>;
}

export interface TranscribeCpp {
  /** True when the native module is in this build. */
  readonly available: boolean;
  info(): TranscribeCppInfo | null;
  version(): string | null;
  /** Loads a model, releasing any loaded one first. */
  load(modelPath: string, opts?: LoadOptions): Promise<TranscribeCppLoadInfo>;
  /** Transcribes a 16 kHz mono 16-bit WAV with the loaded model. */
  transcribe(wavPath: string, opts?: TranscribeOptions): Promise<TranscribeCppResult>;
  /** Frees the loaded model. Resolves false when a stuck run will free it on return. */
  release(): Promise<boolean>;
  /**
   * Resolves only once the model is really freed: retries `release()` (each try aborts the
   * run and waits up to 5 s natively) every RELEASE_RETRY_MS until it reports true. What
   * `engineCall` and `transcribeOnce` use, so `ModelGate` stays shut while a stuck run still
   * holds memory; the gate's own callers wait under their step deadlines.
   */
  releaseUntilIdle(): Promise<void>;
  /** load → transcribe → release, releasing on every path. */
  transcribeOnce(
    modelPath: string,
    wavPath: string,
    opts?: TranscribeOptions & Pick<LoadOptions, 'variant'>,
  ): Promise<TranscribeCppResult>;
  /** The same call split for `runEngineCall` (stop = abort, release = free). */
  engineCall(
    modelPath: string,
    wavPath: string,
    opts?: Omit<TranscribeOptions, 'signal'> & Pick<LoadOptions, 'variant'>,
  ): TranscribeCppEngineCall;
  /** The model path the last successful load reported, or null. */
  loadedModel(): string | null;
}

export function createTranscribeCpp(
  native: NativeTranscribeCppModule | null,
  deps: TranscribeCppDeps = defaultDeps(),
): TranscribeCpp {
  let loadedPath: string | null = null;
  // Bumped by every release(): a load that was in flight when a release was asked for has
  // its model freed natively on the way out (ModelLifecycle), so it must not report it loaded.
  let releaseGen = 0;

  const need = (): NativeTranscribeCppModule => {
    if (!native) {
      throw new TranscribeCppError(
        'ERR_TRANSCRIBE_CPP_UNAVAILABLE',
        'the TranscribeCpp native module is not in this build',
      );
    }
    return native;
  };

  const release = async (): Promise<boolean> => {
    loadedPath = null;
    releaseGen += 1;
    if (!native) return true;
    try {
      return await native.release();
    } catch (e) {
      throw toTranscribeCppError(e, 'ERR_TRANSCRIBE_CPP_RUN');
    }
  };

  const releaseUntilIdle = async (): Promise<void> => {
    while (!(await release())) {
      await new Promise<void>((resolve) => deps.setTimeout(resolve, RELEASE_RETRY_MS));
    }
  };

  const load = async (modelPath: string, opts: LoadOptions = {}): Promise<TranscribeCppLoadInfo> => {
    const n = need();
    const path = toFsPath(modelPath);
    if (opts.signal?.aborted) throw new TranscribeCppAbortError({ beforeStart: true });
    loadedPath = null;
    const gen = releaseGen;
    let info: TranscribeCppLoadInfo;
    try {
      info = await n.load(path, {
        ...(opts.threads ? { threads: opts.threads } : {}),
        ...(opts.variant ? { variant: opts.variant } : {}),
      });
    } catch (e) {
      throw toTranscribeCppError(e, 'ERR_TRANSCRIBE_CPP_LOAD');
    }
    if (opts.signal?.aborted) {
      await release().catch(() => undefined);
      throw new TranscribeCppAbortError({ beforeStart: true });
    }
    if (gen === releaseGen) loadedPath = path;
    return info;
  };

  const transcribe = (wavPath: string, opts: TranscribeOptions = {}): Promise<TranscribeCppResult> => {
    let n: NativeTranscribeCppModule;
    let path: string;
    try {
      n = need();
      path = toFsPath(wavPath);
    } catch (e) {
      return Promise.reject(e);
    }
    const { signal } = opts;
    if (signal?.aborted) return Promise.reject(new TranscribeCppAbortError({ beforeStart: true }));
    const token = deps.newToken();
    const call = n.transcribe(path, {
      token,
      ...(opts.language && opts.language !== 'auto' ? { language: opts.language } : {}),
      ...(opts.threads ? { threads: opts.threads } : {}),
    });

    return new Promise<TranscribeCppResult>((resolve, reject) => {
      let settled = false;
      let graceTimer: unknown = null;
      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        if (graceTimer !== null) deps.clearTimeout(graceTimer);
        signal?.removeEventListener('abort', onAbort);
        fn();
      };
      function onAbort() {
        try {
          n.abort(token);
        } catch {
          // the run will still end at its next checkpoint or the grace timer
        }
        const graceMs = opts.abortGraceMs ?? DEFAULT_ABORT_GRACE_MS;
        graceTimer = deps.setTimeout(
          () => finish(() => reject(new TranscribeCppAbortError({ nativeStillRunning: true }))),
          graceMs,
        );
      }
      signal?.addEventListener('abort', onAbort);

      call.then(
        (raw) =>
          finish(() => {
            const r = raw as Record<string, unknown> | null;
            if (r && r.aborted === true) {
              reject(
                new TranscribeCppAbortError({
                  partialTranscript: typeof r.partialTranscript === 'string' ? r.partialTranscript : '',
                  beforeStart: r.beforeStart === true,
                }),
              );
              return;
            }
            if (signal?.aborted) {
              // Finished in the same instant the abort fired: the caller has stopped
              // waiting for it, so it is an abort, not a result.
              reject(new TranscribeCppAbortError());
              return;
            }
            try {
              resolve(parseRunResult(raw));
            } catch (e) {
              reject(e);
            }
          }),
        (e) =>
          finish(() =>
            reject(signal?.aborted ? new TranscribeCppAbortError() : toTranscribeCppError(e, 'ERR_TRANSCRIBE_CPP_RUN')),
          ),
      );
    });
  };

  return {
    available: native !== null,
    info: () => {
      try {
        return native?.info() ?? null;
      } catch {
        return null;
      }
    },
    version: () => {
      try {
        return native?.version() ?? null;
      } catch {
        return null;
      }
    },
    load,
    transcribe,
    release,
    releaseUntilIdle,
    async transcribeOnce(modelPath, wavPath, opts = {}) {
      await load(modelPath, { threads: opts.threads, variant: opts.variant, signal: opts.signal });
      try {
        return await transcribe(wavPath, opts);
      } finally {
        await releaseUntilIdle().catch(() => undefined);
      }
    },
    engineCall(modelPath, wavPath, opts = {}) {
      return {
        load: () => load(modelPath, { threads: opts.threads, variant: opts.variant }),
        start: () => {
          const controller = new AbortController();
          return {
            stop: () => controller.abort(),
            promise: transcribe(wavPath, { ...opts, signal: controller.signal }),
          };
        },
        // Never report released while native code still holds the model (ModelGate's
        // one-model promise; review S3).
        release: () => releaseUntilIdle(),
      };
    },
    loadedModel: () => loadedPath,
  };
}
