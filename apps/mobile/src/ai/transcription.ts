import { retryInMemoScript } from './script-retry'
import { File } from 'expo-file-system'
import { initParakeet, initWhisper } from 'whisper.rn'
import {
  parseSpeechLanguages,
  speechDecodeLanguage,
  transcribeCppLanguageHintFor,
  type SpeechCandidate,
} from '@tesseract/shared'
import { readHardwareProfile } from '@modules/pipeline-service'
import { shareLog } from '@modules/share-intent'
import { PHONE_SPEECH_LANGUAGE } from './setup/artifacts'
import { uncoveredMemoReason } from './setup/memoCoverage'
import {
  recoverInterruptedSpeechTrial,
  reportSpeechLoaded,
  reportSpeechLoadFailed,
  reportSpeechTrialSettled,
  reportSpeechTrialStarting,
  resolveSpeechModel,
  resolveSpeechOnOtherRuntime,
} from './setup/resolver'
import { speechEngineFor, type SpeechEngineRegistry, type SpeechEngineRun, type SpeechEngineRunner } from './setup/speechEngine'
import { EngineCallError, ModelLoadError, NoCoveringSpeechModelError } from './speechErrors'
import { isStepAborted, NEVER_ABORTED, runEngineCall, StepAbortedError, type StepAbort } from './stepAbort'
import { memoPieceFiles } from './memoPieceFiles'
import { readGgufLanguages, transcribeCpp } from './transcribeCpp'
import { runTranscribeCpp, transcribeCppThreads } from './transcribeCppSpeech'
import { recordTiming } from './timingLog'
import { recordScriptCheck } from './scriptCheckLog'
import type { TranscriptResult } from './types'
import { audioCtxFor, audioSecondsOf, dropRepeatedSegments, WAV_HEAD_BYTES, wavDurationSeconds } from './whisperWindow'
import { segmentsToStore, wholeMemoSegment } from '@/lib/transcript-segments'

/**
 * Seconds of audio in the WAV, read from its header (a few KB, never the whole file).
 * Null on any failure: the caller then uses the full window, which is what every memo got
 * before v0.31.2.
 */
function wavDuration(wavPath: string): number | null {
  try {
    const file = new File(wavPath)
    const size = file.size ?? 0
    if (size <= 0) return null
    const handle = file.open()
    try {
      return wavDurationSeconds(handle.readBytes(Math.min(WAV_HEAD_BYTES, size)), size)
    } finally {
      handle.close()
    }
  } catch {
    return null
  }
}

/**
 * One Whisper run exactly as the pipeline does it: load, transcribe with the memo-length
 * window, drop repeated segments, release. Shared by `transcribeAudio` and the lab benchmark
 * (`setup/labBenchmark.ts`), so a lab figure is a figure for the code that ships.
 *
 * `language` is what Whisper decodes in (ADR-0060): the user's one chosen language, forced, or
 * 'auto' when they chose several. English ('en', `PHONE_SPEECH_LANGUAGE`) is the default and
 * what every phone that never chose gets, as before: 'auto' mis-detected accented English and
 * hallucinated, and forced English renders spoken Hindi as its English *translation*.
 *
 * The context is always released before returning, so it never stays resident while the
 * (much larger) title model loads next. Android runs it on the CPU (whisper.rn's `useGpu` is
 * iOS-only), so model tier and thread count are the only levers.
 *
 * v0.31.2: the window. Whisper encodes a full 30 s window however short the memo, so a memo
 * of 14 s or less runs with a smaller `audioCtx` (`whisperWindow.ts`; the option exists only
 * through `patches/whisper.rn@0.7.4.patch`), and a segment repeating the one before is dropped.
 *
 * Throws `ModelLoadError` when the model fails to load, so a caller can tell a bad model file
 * from a failed transcription. (The error classes live in the pure `speechErrors.ts`, so the
 * transcribe.cpp runner and its tests can use them; they are re-exported here.)
 */
export { ModelLoadError, NoCoveringSpeechModelError }

export type WhisperRun = SpeechEngineRun

const toLoadError = (e: unknown): ModelLoadError => new ModelLoadError(e instanceof Error ? e.message : String(e))

/** `noTimestamps` (lab only, via the whisper.rn patch): decode without timestamp tokens, one
 *  segment per 30 s window. Shipping callers leave it off, so transcripts keep their lines.
 *  `abort` (v0.37): the step's deadline stops the native job and discards a late result
 *  (`runEngineCall`); the lab passes none. */
export async function runWhisper(
  modelPath: string,
  wavPath: string,
  language: string = PHONE_SPEECH_LANGUAGE,
  { noTimestamps = false, abort = NEVER_ABORTED }: { noTimestamps?: boolean; abort?: StepAbort } = {},
): Promise<WhisperRun> {
  const wavSeconds = wavDuration(wavPath)
  const audioCtx = audioCtxFor(wavSeconds)

  let loadMs = 0
  const { result, computeMs } = await runEngineCall(
    {
      load: async () => {
        const loadStart = Date.now()
        const ctx = await initWhisper({ filePath: modelPath })
        loadMs = Date.now() - loadStart
        return ctx
      },
      start: (ctx) => {
        const computeStart = Date.now()
        const job = ctx.transcribe(wavPath, {
          // v0.31.2: how much of the 30 s window to encode (0 = all of it).
          audioCtx,
          language,
          // translate:true would explicitly translate any language → English.
          translate: false,
          // Greedy decoding avoids hallucination spirals (the 62s-for-16s looping).
          temperature: 0,
          ...(noTimestamps ? { noTimestamps: true } : {}),
        })
        return { stop: job.stop, promise: job.promise.then((r) => ({ result: r, computeMs: Date.now() - computeStart })) }
      },
      release: (ctx) => ctx.release(),
    },
    abort,
    toLoadError,
  )
  const segments = result.segments ?? []
  const last = segments[segments.length - 1]
  // v0.31.12: the WAV's own length; the last segment's end (centiseconds) only when
  // the header couldn't be read. A short window stamps segments past the audio's end.
  const durationSeconds = audioSecondsOf(wavSeconds, last?.t1)
  // `result.result` is the segments joined; rebuild it only when a repeat was dropped,
  // so a clean transcript comes back byte-for-byte as before.
  const kept = dropRepeatedSegments(segments)
  const droppedRepeats = segments.length - kept.length
  const transcript = (droppedRepeats > 0 ? kept.map((s) => s.text).join('') : (result.result ?? '')).trim()
  return {
    transcript,
    durationSeconds,
    audioCtx,
    droppedRepeats,
    loadMs,
    computeMs,
    // v0.31.31 (ADR-0054): the kept segments, so the memo screen can play from a line.
    segments: segmentsToStore(kept, durationSeconds),
    // v0.37.1 (device run F2): what Whisper heard, for the script check (`retryInMemoScript`).
    ...(result.language ? { detectedLanguage: result.language } : {}),
  }
}

/**
 * One Parakeet TDT run through whisper.rn's Parakeet context (v0.37, the one-tap setup's
 * whisper.rn/parakeet-tdt candidate): load, transcribe the whole WAV, release. The settings are
 * the lab's (`setup/labEngines.ts`), so the lab's figures describe this code: `useGpu: false`
 * (CPU, like Whisper on Android), `audioCtx: 0` (the model's own encoder size; Whisper's window
 * steps mean nothing to Parakeet) and whisper.rn's default thread count (the lab passed the same
 * number explicitly). Parakeet takes no language: TDT v3 detects it among its 25 languages. The
 * resolver only hands it memos whose languages it covers (`speechIdsCovering`), so a Hindi memo
 * never reaches it.
 *
 * parakeet.cpp returns one segment per call stamped t0 = 0 and t1 = the encoder frame count,
 * so there are no per-line times to store: the memo gets one whole-memo line
 * (`wholeMemoSegment`), and setup has already said per-line tap-to-play won't work. `audioCtx`
 * is reported as 0: the model saw the whole memo, so the transcript is not a short-window draft.
 *
 * `abort` (v0.37) calls whisper.rn's `parakeetAbortTranscribe` through the job's `stop` when the
 * step's deadline passes; a result that still arrives is discarded and the context released
 * (`runEngineCall`). Throws `ModelLoadError` when the model fails to load, like `runWhisper`.
 */
export async function runParakeet(modelPath: string, wavPath: string, abort: StepAbort = NEVER_ABORTED): Promise<WhisperRun> {
  const wavSeconds = wavDuration(wavPath)
  let loadMs = 0
  const { result, computeMs } = await runEngineCall(
    {
      load: async () => {
        const loadStart = Date.now()
        const ctx = await initParakeet({ filePath: modelPath, useGpu: false })
        loadMs = Date.now() - loadStart
        return ctx
      },
      start: (ctx) => {
        const computeStart = Date.now()
        const job = ctx.transcribe(wavPath, { audioCtx: 0 })
        return { stop: job.stop, promise: job.promise.then((r) => ({ result: r, computeMs: Date.now() - computeStart })) }
      },
      release: (ctx) => ctx.release(),
    },
    abort,
    toLoadError,
  )
  if (result.isAborted) throw new StepAbortedError('the Parakeet job was aborted')
  const segments = result.segments ?? []
  const transcript = (result.result ?? segments.map((s) => s.text).join('')).trim()
  const durationSeconds = audioSecondsOf(wavSeconds, null)
  return {
    transcript,
    durationSeconds,
    audioCtx: 0,
    droppedRepeats: 0,
    loadMs,
    computeMs,
    segments: wholeMemoSegment(transcript, durationSeconds),
  }
}

/**
 * The production speech engines, keyed by (runtime, kind) (`speechEngine.ts`);
 * `PRODUCTION_SPEECH_ENGINE_KEYS` lists these keys for the routing tests.
 *
 * v0.37 (plan step 4): Nemotron (and since 2026-12-09 SraVaani, kind `parakeet-tdt`) runs on
 * the production transcribe.cpp module through
 * `runTranscribeCpp` (the lab's transcribe.cpp engine calls the same function): the module's auto
 * CPU variant, whisper.rn's default thread count (what the lab measured), the memo's decode
 * language, word-grouped lines. Failures map by `transcribeCppFailureKind`: only a load failure
 * or a missing runtime is `ModelLoadError`; BUSY and failed runs are retried by the queue. A
 * transcribe.cpp candidate reaches this only once `PHONE_SPEECH_CANDIDATES` lets it (a recorded
 * row on a production build) and the ranker picked it (a row on this phone's exact build).
 */
const TRANSCRIBE_CPP_ENGINE: SpeechEngineRunner = {
  run: (r) =>
    runTranscribeCpp(r, {
      engine: transcribeCpp,
      wavSeconds: wavDuration,
      pieces: memoPieceFiles,
      log: shareLog,
      threads: transcribeCppThreads(readHardwareProfile()?.cpuCores),
      modelLanguages: readGgufLanguages,
    }),
}

const PRODUCTION_SPEECH_ENGINES: SpeechEngineRegistry = {
  'whisper.rn/whisper': { run: (r) => runWhisper(r.modelPath, r.wavPath, r.language, { abort: r.abort }) },
  'whisper.rn/parakeet-tdt': { run: (r) => runParakeet(r.modelPath, r.wavPath, r.abort) },
  'transcribe.cpp/nemotron-asr': TRANSCRIBE_CPP_ENGINE,
  // SraVaani 1.0 (a FastConformer TDT): the same runner and module; transcribe.cpp reads the
  // architecture from the GGUF, and the lab-10 rows were measured through this exact call.
  'transcribe.cpp/parakeet-tdt': TRANSCRIBE_CPP_ENGINE,
}

/**
 * Run the resolved candidate on its own runtime and network: the single place a transcription
 * chooses an engine. A candidate this build cannot run (no engine for its runtime and kind)
 * throws `ModelLoadError`, so a trial of it falls back to the active model exactly like a file
 * that fails to load.
 */
function runSpeech(candidate: SpeechCandidate, modelPath: string, wavPath: string, language: string, abort: StepAbort): Promise<WhisperRun> {
  const engine = speechEngineFor(candidate, PRODUCTION_SPEECH_ENGINES)
  if (!engine) {
    return Promise.reject(new ModelLoadError(`${candidate.label} needs the ${candidate.runtime} runtime, which this build cannot run`))
  }
  // transcribe.cpp: the candidate's language-hint mode for this language (Nemotron 'none' until
  // its A/B decides; SraVaani 'native', the same code it always got).
  const languageHint = candidate.runtime === 'transcribe.cpp' ? transcribeCppLanguageHintFor(candidate, language) : undefined
  return engine.run({ modelPath, wavPath, language, abort, ...(languageHint ? { languageHint } : {}) })
}

/**
 * v0.37.1: whether a decode in `language` reaches this candidate's model at all: Whisper takes it,
 * whisper.rn's Parakeet takes none, and a transcribe.cpp model only with a `'native'` hint (with
 * `'none'` a second run would be the same run again).
 */
function takesLanguage(candidate: SpeechCandidate, language: string): boolean {
  if (candidate.runtime === 'transcribe.cpp') return transcribeCppLanguageHintFor(candidate, language) === 'native'
  return candidate.kind === 'whisper'
}

/**
 * Stage 1 — transcribe a 16 kHz mono WAV with the phone's selected speech candidate (Whisper or
 * Parakeet on whisper.rn, Nemotron on transcribe.cpp, routed by `runSpeech`).
 *
 * One-tap AI setup (ADR-0058): the model is whatever `resolveSpeechModel(languages)` says — the
 * same answer the pipeline's readiness check used, and only ever a model covering every one of
 * the memo's languages (v0.37). A newly installed model is on trial: a successful load makes it
 * the active model; a failed load drops it and this same memo is transcribed with the previous
 * model that covers the memo, so a bad replacement never costs a memo.
 *
 * v0.37: `abort` is the step's deadline. Once it fires nothing more is written from here — no
 * trial promotion, no trial verdict, no timing record — and a result that arrives late is
 * discarded (`StepAbortedError`), so the pipeline cannot apply it either.
 *
 * v0.31.10: returns the `audioCtx` it used (for the timing record and self-tuning, which learns
 * only from full-window runs). Since v0.37.2 (ADR-0061) a phone transcript is final whatever the
 * window: no caller marks a short-window one as a draft any more.
 */
export async function transcribeAudio(
  wavPath: string,
  opts: { memoId?: string; languages: readonly string[]; abort?: StepAbort },
): Promise<TranscriptResult & { modelId: string }> {
  const abort = opts.abort ?? NEVER_ABORTED
  // Queued behind a model call that outlived its deadline, this step may have timed out too.
  abort.throwIfAborted()
  recoverInterruptedSpeechTrial()
  const languages = parseSpeechLanguages(opts.languages)
  let model = resolveSpeechModel(languages)
  if (!model) throw new NoCoveringSpeechModelError(uncoveredMemoReason(languages))
  // v0.37 (ADR-0060): the memo's own languages (`objects.speech_languages`, fixed at capture),
  // never the live setting: a language change must not alter memos already queued. A memo from
  // before the column arrives here as ['en'], so it decodes as it always did.
  const language = speechDecodeLanguage(languages)
  // A process killed by the trial (low-memory killer, native abort) throws nothing here; the
  // marker written first is how the next launch knows the trial failed.
  abort.throwIfAborted()
  if (model.trial) await reportSpeechTrialStarting(model.candidate.id)
  // Plan step 6: a trial load, or the fallback after one failed, is not an ordinary memo.
  let trialRun = model.trial
  // v0.37: set when the first engine was called wrongly and another runtime transcribed the memo.
  let engineFallback: { from: string; error: string } | null = null
  let run: WhisperRun
  try {
    run = await runSpeech(model.candidate, model.path, wavPath, language, abort)
  } catch (e) {
    // Past the deadline: nothing is decided about the model, nothing is written.
    if (isStepAborted(e) || abort.aborted) throw e
    if (model.trial && !(e instanceof ModelLoadError)) {
      // The model loaded and the process survived; the failure was the transcription itself
      // (the queue retries it as before). Clear the marker so a relaunch does not count it as a
      // crashed trial; the model stays on trial for the next memo.
      reportSpeechTrialSettled(model.candidate.id)
    }
    // v0.37 (the user's decision of 2026-12-08): the engine was called wrongly (transcribe.cpp
    // `ARGS`) — our bug, not the model's. Another runtime's covering model transcribes this memo
    // in the same job; no slot changes, and the error goes into the timing log below.
    if (e instanceof EngineCallError) {
      const other = resolveSpeechOnOtherRuntime(languages, model.candidate)
      shareLog(`transcribe: ${model.candidate.id} engine error (${e.message}); ${other ? `falling back to ${other.candidate.id}` : 'no other runtime installed'}`)
      if (!other) throw e
      engineFallback = { from: model.candidate.id, error: e.message }
      model = other
      trialRun = false
      run = await runSpeech(model.candidate, model.path, wavPath, language, abort)
    } else {
      if (!(e instanceof ModelLoadError) || !model.trial) throw e
      const fallback = reportSpeechLoadFailed(model.candidate.id, e.message, languages)
      if (!fallback) throw e
      model = fallback
      trialRun = true
      run = await runSpeech(model.candidate, model.path, wavPath, language, abort)
    }
  }
  // A late result after the deadline: no promotion, no timing, and the caller writes nothing.
  abort.throwIfAborted()
  if (model.trial) reportSpeechLoaded(model.candidate.id)

  // v0.37.1 (the user's decision of 2026-12-16): a transcript in a script none of the memo's
  // languages use (Hindi heard as Urdu, written in Arabic script) is decoded again in the memo's
  // language, when the engine can be told that language at all; still wrong, nothing is stored
  // and the step fails with "Couldn't transcribe this memo in Hindi." (`WrongScriptError`).
  // v0.37.2 (the user's decision of 2026-12-21): each such memo is counted, rescued or failed, in
  // Diagnostics (`scriptCheckLog.ts`), to decide whether the script converter is worth building.
  const resolved = model
  const memoId = opts.memoId
  const retry = await retryInMemoScript(
    languages,
    language,
    run,
    (target) => takesLanguage(resolved.candidate, target),
    async (target) => {
      const result = await runSpeech(resolved.candidate, resolved.path, wavPath, target, abort)
      abort.throwIfAborted()
      return result
    },
    memoId ? (check) => recordScriptCheck({ ...check, memoId, at: Date.now(), languages: [...languages] }) : undefined,
  )
  run = retry.result
  const redecodeIn = retry.redecodedIn
  const totalLoadMs = retry.loadMs
  const totalComputeMs = retry.computeMs

  if (opts.memoId) {
    const thermalStatus = readHardwareProfile()?.thermalStatus
    recordTiming({
      memoId: opts.memoId,
      step: 'transcribe',
      finishedAt: Date.now(),
      loadMs: totalLoadMs,
      computeMs: totalComputeMs,
      detail: {
        audioSeconds: run.durationSeconds,
        transcriptChars: run.transcript.length,
        audioCtx: run.audioCtx,
        droppedRepeats: run.droppedRepeats,
        modelId: model.candidate.id,
        ...(trialRun ? { trial: true } : {}),
        // v0.37: a cut-short decode is not this phone's speed; a rejected hint timed two passes.
        ...(run.partial ? { partial: true } : {}),
        ...(run.pieces ? { pieces: run.pieces } : {}),
        ...(retry.languageIgnored ? { languageIgnored: true } : {}),
        ...(engineFallback ? { fellBackFrom: engineFallback.from, engineError: engineFallback.error } : {}),
        // v0.37.1: two passes ran; the speed learning skips the row (`memoSpeedSamples`).
        ...(redecodeIn ? { redecodedIn: redecodeIn } : {}),
        ...(typeof thermalStatus === 'number' ? { thermalStatus } : {}),
        languages,
      },
    })
  }

  return {
    transcript: run.transcript,
    durationSeconds: run.durationSeconds,
    detectedLanguage: 'auto',
    audioCtx: run.audioCtx,
    segments: run.segments,
    ...(run.partial ? { incomplete: true } : {}),
    ...(model.candidate.writesPunctuation === false ? { unpunctuated: true } : {}),
    // v0.37: which model wrote it, so the pipeline can report the first saved transcript of a
    // newly active model (`reportSpeechTranscribed`), which lets the previous model's file go.
    modelId: model.candidate.id,
  }
}
