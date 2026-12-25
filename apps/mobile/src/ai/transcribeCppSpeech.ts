// v0.37 (ADR-0058, 2026-12-07 amendment; plan step 4): the transcribe step's engine for
// transcribe.cpp candidates (`transcribe.cpp/nemotron-asr` and, for SraVaani,
// `transcribe.cpp/parakeet-tdt` in `PRODUCTION_SPEECH_ENGINES`). The lab benchmark's transcribe.cpp
// engine calls this same function (`setup/labEngines.ts`), so a lab row describes the code that
// ships, as `runWhisper` does for Whisper.
//
// Pure, with the module injected, so jest pins the failure mapping, the abort path and the lines
// (apps/mobile/CLAUDE.md, "Only pure logic is tested").

import {
  isTranscribeCppCpuVariant,
  transcribeCppHintLanguage,
  transcribeCppRunBuild,
  type TranscribeCppCpuVariant,
  type TranscribeCppLanguageHint,
  type TranscriptSegment,
} from '@tesseract/shared';

import { wholeMemoSegment } from '../lib/transcript-segments';
import type { MemoPieceFiles, OpenMemo } from './memoPieceFiles';
import { findPieceEnd, joinPieces, MAX_PIECE_SECS, needsPieces, PIECE_SAMPLE_RATE, type DecodedPiece } from './memoPieces';
import { whisperRnDefaultThreads } from './setup/labCatalog';

import type { SpeechEngineRequest, SpeechEngineRun } from './setup/speechEngine';
import { EngineCallError, ModelLoadError, UnusableAudioError } from './speechErrors';
import { runEngineCall } from './stepAbort';
import {
  TranscribeCppError,
  transcribeCppFailureKind,
  type LineSource,
  type TimestampKind,
  type TranscribeCpp,
  type TranscribeCppLoadInfo,
  type TranscribeCppResult,
  type TranscriptSegment as TranscribeCppLine,
} from './transcribeCppCore';

/**
 * Threads for a transcribe.cpp run: exactly the lab's rule (`whisperRnDefaultThreads`, whisper.rn's
 * own default `cores == 4 ? 2 : min(4, cores)`), called rather than restated so the lab rows always
 * describe the thread count production uses; undefined lets transcribe.cpp pick when the core
 * count is unknown.
 */
export function transcribeCppThreads(cores: number | null | undefined): number | undefined {
  return whisperRnDefaultThreads(cores) ?? undefined;
}

/** The CPU variant a load reported, checked: a value that is not one of the module's variants is
 *  a malformed result (`ERR_TRANSCRIBE_CPP_RESULT`, retryable), never guessed, because it names
 *  the build a measurement is filed under. */
export function checkedLibraryVariant(v: unknown): TranscribeCppCpuVariant {
  if (isTranscribeCppCpuVariant(v)) return v;
  throw new TranscribeCppError('ERR_TRANSCRIBE_CPP_RESULT', `the module reported an unknown CPU variant: ${String(v)}`);
}

/**
 * How a transcribe.cpp failure reaches the transcribe step:
 * - `'model'` (`LOAD`, the file cannot be loaded; `UNAVAILABLE`, this build cannot run the
 *   runtime) → `ModelLoadError`, which fails a trial and falls back in the same job;
 * - `AUDIO` / `TOO_LONG` → `UnusableAudioError`: the step fails on its first attempt with this
 *   reason on the bubble (the user's decision of 2026-12-08);
 * - `ARGS` → `EngineCallError`: our bug, so the memo goes to a model on another runtime in the
 *   same job and the error is logged (same decision);
 * - `BUSY` (a previous run still holds its model), `RUN`, `RESULT`, `VARIANT`, `NOT_LOADED` and
 *   anything else stay what they are: the queue retries the step and the model keeps its slot.
 */
export function mapTranscribeCppError(e: unknown): unknown {
  const message = e instanceof Error ? e.message : String(e);
  const code = e instanceof TranscribeCppError ? e.code : null;
  if (code === 'ERR_TRANSCRIBE_CPP_AUDIO') {
    return new UnusableAudioError(`The recording could not be read for transcription (${message}).`);
  }
  if (code === 'ERR_TRANSCRIBE_CPP_TOO_LONG') {
    return new UnusableAudioError(`The recording is longer than this model can transcribe (${message}).`);
  }
  if (code === 'ERR_TRANSCRIBE_CPP_ARGS') return new EngineCallError(`transcribe.cpp was called wrongly: ${message}`);
  if (transcribeCppFailureKind(e) !== 'model') return e;
  return new ModelLoadError(message);
}

/**
 * The module's lines as stored transcript segments (ADR-0054): whitespace collapsed, empty lines
 * dropped, times rounded, never decreasing, never past the end of the audio.
 */
export function toStoredSegments(lines: readonly TranscribeCppLine[], audioSeconds: number | null): TranscriptSegment[] {
  const endCap = audioSeconds && audioSeconds > 0 ? Math.round(audioSeconds * 1000) : Number.POSITIVE_INFINITY;
  const out: TranscriptSegment[] = [];
  let floor = 0;
  for (const line of lines) {
    const text = line.text.split(/\s+/).filter(Boolean).join(' ');
    if (!text || !Number.isFinite(line.t0Ms) || !Number.isFinite(line.t1Ms)) continue;
    const startMs = Math.min(endCap, Math.max(floor, Math.round(line.t0Ms)));
    const endMs = Math.min(endCap, Math.max(startMs, Math.round(line.t1Ms)));
    floor = startMs;
    out.push({ startMs, endMs, text });
  }
  return out;
}

export interface TranscribeCppSpeechDeps {
  /** `transcribeCpp` from `ai/transcribeCpp.ts` in production; a fake in jest. `version()` is
   *  read after the load (a library is loaded by then, so it cannot fix another variant) to
   *  label the run's build (`transcribeCppRunBuild`). */
  engine: Pick<TranscribeCpp, 'engineCall' | 'version'>;
  /** The WAV's length from its header; null when it can't be read. */
  wavSeconds: (wavPath: string) => number | null;
  /** v0.40: the memo's samples and its temporary pieces, for a memo over thirty seconds. */
  pieces: MemoPieceFiles;
  /** One line per piece for logcat. Never the memo's words. */
  log?: (line: string) => void;
  threads?: number;
  /** A forced CPU build (the lab's speed comparison). Absent: the module's auto choice. */
  variant?: TranscribeCppCpuVariant;
  /** The model's own language list (GGUF `general.languages`, `readGgufLanguages`); null when
   *  it can't be read. Read only for a `'native'` hint. Absent: treated as unreadable. */
  modelLanguages?: (modelPath: string) => readonly string[] | null;
  now?: () => number;
}

export interface TranscribeCppSpeechRun extends SpeechEngineRun {
  /** The CPU build the module loaded (`libraryVariant`). */
  libraryVariant: TranscribeCppCpuVariant;
  /** `transcribeCppProductionBuild(libraryVariant)`: the build a measurement of this run names. */
  runtimeBuild: string;
  lineSource: LineSource;
  timestampKind: TimestampKind;
  languageIgnored: boolean;
  /** The hint mode the run used (`req.languageHint`, absent = `'none'`). */
  languageHint: TranscribeCppLanguageHint;
  /** The exact hint string handed to the module (`'hi-IN'`); null when no hint was sent. */
  hintSent: string | null;
  /** The module's own figures (native load, native run wall time), beside the JS wall times. For a
   *  memo decoded in pieces the run time is the sum over the pieces. */
  native: { loadMs: number; computeMs: number };
}

/**
 * The language hint a run sends: `transcribeCppHintLanguage` of the memo's decode language under
 * the request's mode, the model's list read only when the mode is `'native'` and there is one
 * language to translate. Exported for the tests.
 */
export function transcribeCppRunHint(
  req: Pick<SpeechEngineRequest, 'modelPath' | 'language' | 'languageHint'>,
  modelLanguages: TranscribeCppSpeechDeps['modelLanguages'],
): { mode: TranscribeCppLanguageHint; hint: string | undefined } {
  const mode = req.languageHint ?? 'none';
  const wanted = mode === 'native' && req.language && req.language !== 'auto';
  let advertised: readonly string[] | null = null;
  if (wanted && modelLanguages) {
    try {
      advertised = modelLanguages(req.modelPath);
    } catch {
      advertised = null;
    }
  }
  return { mode, hint: transcribeCppHintLanguage(req.language, mode, advertised) };
}

type LoadedRun = (wavPath: string) => { stop: () => void; promise: Promise<TranscribeCppResult> };

/**
 * v0.40: a memo over thirty seconds on the loaded model, piece after piece (`memoPieces.ts`). One
 * temporary WAV exists at a time and is deleted once its piece is decoded, whatever happened. An
 * abort stops the running piece, or the reading and copying between two. `computeMs` adds up the
 * decodes only, so it stays comparable with a memo decoded in one pass.
 */
function runInPieces(
  memo: OpenMemo,
  run: LoadedRun,
  { pieces, log }: Pick<TranscribeCppSpeechDeps, 'pieces' | 'log'>,
  abort: SpeechEngineRequest['abort'],
  now: () => number,
): { stop: () => void; promise: Promise<{ result: TranscribeCppResult; computeMs: number; pieces: number }> } {
  let running: ReturnType<LoadedRun> | null = null;
  const pause = async (): Promise<void> => {
    await pieces.pause();
    abort.throwIfAborted();
  };
  const secs = (sample: number): string => (sample / PIECE_SAMPLE_RATE).toFixed(1);

  const work = async () => {
    const done: DecodedPiece[] = [];
    let computeMs = 0;
    log?.(`transcribe: ${secs(memo.totalSamples)} s, in pieces of at most ${MAX_PIECE_SECS} s`);
    for (let start = 0; start < memo.totalSamples; ) {
      const began = now();
      const end = await findPieceEnd(memo, start, pause);
      const found = now();
      try {
        const path = await memo.writePiece(start, end, pause);
        abort.throwIfAborted();
        const decodeStart = now();
        running = run(path);
        const result = await running.promise;
        const decodeMs = now() - decodeStart;
        computeMs += decodeMs;
        done.push({ startSample: start, endSample: end, result });
        log?.(
          `transcribe: piece ${done.length} (${secs(start)}-${secs(end)} s): cut ${found - began} ms, copy ${decodeStart - found} ms, ` +
            `decode ${decodeMs} ms, ${result.transcript.length} chars${result.partial === null ? '' : `, stopped early (${result.partial})`}`,
        );
      } finally {
        running = null;
        memo.removePiece();
      }
      abort.throwIfAborted();
      start = end;
    }
    return { result: joinPieces(done), computeMs, pieces: done.length };
  };
  return { stop: () => running?.stop(), promise: work().finally(() => memo.close()) };
}

/**
 * One transcribe.cpp run as the transcribe step does it: load, transcribe the whole WAV in the
 * memo's decode language (`speechDecodeLanguage`: one code forced, several 'auto' = no hint),
 * passed as the candidate's language-hint mode says (`transcribeCppRunHint`: `'native'` = the
 * model's own spelling from its GGUF, `'none'` = no hint; a model that rejects a hint is re-run
 * without it by the module), release once native code has
 * really freed the model (`releaseUntilIdle`, so `ModelGate` stays shut meanwhile).
 *
 * Under `runEngineCall`: the step deadline aborts the native run (the module's sync abort reaches
 * transcribe.cpp's `poll_abort` and the ggml hook), a result that arrives after the abort is
 * discarded, and the call rejects with `StepAbortedError` — never `ModelLoadError`.
 *
 * Lines: the module's word-grouped lines (Parakeet family) or segments (Whisper family); a family
 * with no timestamps gets one whole-memo line. `audioCtx` is 0: the model saw the whole memo, so
 * the transcript is not a short-window draft. `partial` marks a decode that stopped early.
 *
 * v0.40: a memo of at most `MAX_WHOLE_SECS` is one native call on its own WAV, as it always was; a
 * longer one runs in pieces on the same loaded model (`runInPieces`).
 */
export async function runTranscribeCpp(
  req: SpeechEngineRequest,
  deps: TranscribeCppSpeechDeps,
): Promise<TranscribeCppSpeechRun> {
  const now = deps.now ?? Date.now;
  const { mode, hint } = transcribeCppRunHint(req, deps.modelLanguages);
  const callFor = (wavPath: string) =>
    deps.engine.engineCall(req.modelPath, wavPath, {
      ...(hint ? { language: hint } : {}),
      ...(deps.threads ? { threads: deps.threads } : {}),
      ...(deps.variant ? { variant: deps.variant } : {}),
    });
  const call = callFor(req.wavPath);
  let loadMs = 0;
  let info: TranscribeCppLoadInfo | null = null;
  const { result, computeMs, pieces } = await runEngineCall<
    TranscribeCppLoadInfo,
    { result: TranscribeCppResult; computeMs: number; pieces: number }
  >(
    {
      load: async () => {
        const start = now();
        info = await call.load();
        loadMs = now() - start;
        return info;
      },
      start: (loaded) => {
        // Checked before the run, inside `runEngineCall`'s release scope, so a malformed load
        // result still frees the model.
        checkedLibraryVariant(loaded.libraryVariant);
        const mapped = (e: unknown): never => {
          throw mapTranscribeCppError(e);
        };
        const memo = deps.pieces.open(req.wavPath);
        if (memo && needsPieces(memo.totalSamples)) {
          const job = runInPieces(memo, (wavPath) => callFor(wavPath).start(loaded), deps, req.abort, now);
          return { stop: job.stop, promise: job.promise.catch(mapped) };
        }
        memo?.close();
        const start = now();
        const job = call.start(loaded);
        return {
          stop: job.stop,
          promise: job.promise.then((r) => ({ result: r, computeMs: now() - start, pieces: 1 }), mapped),
        };
      },
      release: (loaded) => call.release(loaded),
    },
    req.abort,
    mapTranscribeCppError,
  );
  // v0.37 (review finding 7): the deadline can fire while the release waits for native code to
  // free the model, after the result was taken. Nothing after the abort may count as a success:
  // the transcribe step re-checks anyway, but the lab would have recorded a row.
  req.abort.throwIfAborted();
  const loaded = info as TranscribeCppLoadInfo | null;
  const header = deps.wavSeconds(req.wavPath);
  const durationSeconds = header ?? (result.timings.audioMs > 0 ? result.timings.audioMs / 1000 : 0);
  const transcript = result.transcript.trim();
  const lines = toStoredSegments(result.segments, durationSeconds);
  const libraryVariant = checkedLibraryVariant(loaded?.libraryVariant);
  return {
    transcript,
    durationSeconds,
    audioCtx: 0,
    droppedRepeats: 0,
    loadMs,
    computeMs,
    segments: lines.length > 0 ? lines : wholeMemoSegment(transcript, durationSeconds),
    partial: result.partial !== null,
    ...(pieces > 1 ? { pieces } : {}),
    libraryVariant,
    // The production string only when the loaded library says it is the pinned, hooked build
    // (review finding 6); an override build is labelled so its rows can never count.
    runtimeBuild: transcribeCppRunBuild(libraryVariant, deps.engine.version()),
    lineSource: result.lineSource,
    timestampKind: result.timestampKind,
    languageIgnored: result.languageIgnored,
    languageHint: mode,
    hintSent: hint ?? null,
    native: { loadMs: loaded?.loadMs ?? 0, computeMs: result.timings.computeMs },
  };
}
