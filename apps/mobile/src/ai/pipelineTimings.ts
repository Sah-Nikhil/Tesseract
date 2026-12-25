// v0.21.2 — perf instrumentation for the on-device pipeline.
//
// Pure module, no native imports, so the ring buffer and the formatting stay inside
// the jest suite — the same split moldParse.ts has from molding.ts. The store that
// actually holds these (AsyncStorage-backed, subscribable) is `timingLog.ts`.
//
// Why load and compute are separate numbers: they have different fixes. `loadMs` is
// the model file going from flash to a ready context — driven by quant size and by
// pipeline.ts's load-per-task/release-after discipline. `computeMs` is the inference
// itself — driven by model tier and thread count. A single "it took 4 minutes" can't
// tell those apart, and they'd be fixed in opposite directions.

import { POSITIONS_PER_SECOND } from './whisperWindow'

/** The two pipeline steps that cost real time (mirrors pipelineStage.ts's `step`). */
export type PipelineStep = 'transcribe' | 'mold'

export type TranscribeDetail = {
  /** Length of the audio Whisper was handed, in seconds. */
  audioSeconds: number
  transcriptChars: number
  /** v0.31.2: the `audioCtx` it ran with (0 = the full 30 s window). Optional because
   *  records saved before v0.31.2 don't have it. */
  audioCtx?: number
  /** v0.31.2: segments dropped for repeating the one before (`dropRepeatedSegments`). */
  droppedRepeats?: number
  /** One-tap AI setup: the speech model that ran (catalog id). Optional: older records
   *  predate the choice and all ran large-v3-turbo. */
  modelId?: string
  /** One-tap AI setup, plan step 6: this run was a model's trial load, or the fallback run after
   *  a trial failed to load. Not an ordinary memo, so the speed learning skips it. */
  trial?: boolean
  /** One-tap AI setup, plan step 6: `PowerManager.THERMAL_STATUS_*` read as the run ended
   *  (0 none, 1 light, 2 moderate …; -1 unknown). A throttled run is not this phone's speed. */
  thermalStatus?: number
  /** One-tap AI setup, plan step 6: the memo's capture languages it was decoded in
   *  (`objects.speech_languages`, ADR-0060). Speed is learned per language set; a record without
   *  it reads as `['en']`, like a memo with NULL `speech_languages`. */
  languages?: string[]
  /** v0.37: the engine stopped early (transcribe.cpp `partial`): its time is not a full decode
   *  of the memo, so the speed learning skips it. */
  partial?: boolean
  /** v0.40: a memo over 30 s, decoded in this many pieces on one loaded model. `computeMs`
   *  is the sum of the decodes, so the row is an ordinary one for the speed learning. */
  pieces?: number
  /** v0.37: transcribe.cpp rejected the language hint and ran again without it, so the compute
   *  time covers two passes. Recorded so a speed figure can be filtered; not skipped today. */
  languageIgnored?: boolean
  /** v0.37: the first engine was called wrongly (transcribe.cpp `ARGS`, our bug) and this run is
   *  the same-job fallback on another runtime: the model that failed, and its error. */
  fellBackFrom?: string
  engineError?: string
  /** v0.37.1: the first decode came back in a script none of the memo's languages use and the
   *  memo was decoded again in this language. The times cover both passes, so the speed learning
   *  skips the row. */
  redecodedIn?: string
}

export type MoldDetail = {
  promptTokens: number
  predictedTokens: number
  /** Decode rate reported by llama.rn's own `timings`, not derived here. */
  tokensPerSecond: number
  /** True when generation stopped because it hit `n_predict` rather than a stop
   *  token — i.e. the token budget was fully spent, which is what a leaked
   *  reasoning block looks like from the outside. */
  hitPredictLimit: boolean
  /** True when the model emitted a `<think>` block despite `/no_think`. Costs the
   *  whole budget when it happens; parseMold strips it, so it is otherwise silent. */
  sawThinkBlock: boolean
  outputChars: number
}

type Common = {
  memoId: string
  /** Epoch ms at which the step finished. */
  finishedAt: number
  /** Model file → ready context. Excludes any first-run download (see transcription.ts). */
  loadMs: number
  /** The inference itself, context already loaded. */
  computeMs: number
}

/** v0.31.10 (ADR-0049): the desktop's full-window transcript replaced this phone's
 *  short-window draft. Not a step the phone ran, so its load and compute are 0. */
export type DesktopTranscriptDetail = {
  /** Words the desktop inserted, deleted or replaced (`lib/transcript-diff.ts`). */
  wordsChanged: number
}

export type PipelineTiming =
  | (Common & { step: 'transcribe'; detail: TranscribeDetail })
  | (Common & { step: 'mold'; detail: MoldDetail })
  | (Common & { step: 'desktopTranscript'; detail: DesktopTranscriptDetail })

/** How many step records to keep. Two per memo, three for a short one whose draft the
 *  desktop replaced, so this is ~20 memos of history. */
export const MAX_TIMINGS = 60

/** v0.31.10: the record for a desktop transcript replacing a draft. */
export function desktopTranscriptTiming(memoId: string, wordsChanged: number, finishedAt: number): PipelineTiming {
  return { memoId, step: 'desktopTranscript', finishedAt, loadMs: 0, computeMs: 0, detail: { wordsChanged } }
}

/** Whether a record is a step this phone ran (and timed), not a note about the memo. */
export function isTimedStep(t: PipelineTiming): boolean {
  return t.step !== 'desktopTranscript'
}

export function totalMs(t: PipelineTiming): number {
  return t.loadMs + t.computeMs
}

/** Newest first — the order the Settings list wants, and the order that makes the
 *  cheap `slice(0, max)` drop the oldest record. */
export function appendTiming(
  list: readonly PipelineTiming[],
  entry: PipelineTiming,
  max: number = MAX_TIMINGS,
): PipelineTiming[] {
  return [entry, ...list].slice(0, max)
}

/** `12.4s` under a minute, `5m 12s` over it. Milliseconds are noise at this scale. */
export function formatMs(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '—'
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`
  const total = Math.round(ms / 1000)
  return `${Math.floor(total / 60)}m ${String(total % 60).padStart(2, '0')}s`
}

/**
 * Multiple of realtime for a transcribe step: 2 means the audio was transcribed in
 * half its own duration. Counts compute only — load is a fixed cost that doesn't
 * scale with the recording, and folding it in would make short memos look far worse
 * than long ones for a reason that has nothing to do with transcription speed.
 */
export function realtimeFactor(audioSeconds: number, computeMs: number): number {
  if (computeMs <= 0 || audioSeconds <= 0) return 0
  return audioSeconds / (computeMs / 1000)
}

/** One line per step, for logcat and for the Settings diagnostics list. */
export function formatTimingLine(t: PipelineTiming): string {
  if (t.step === 'desktopTranscript') {
    const n = t.detail.wordsChanged
    return `desktop transcript · ${n === 0 ? 'unchanged' : `${n} word${n === 1 ? '' : 's'} changed`}`
  }
  const head = `${t.step} · load ${formatMs(t.loadMs)} · compute ${formatMs(t.computeMs)} · total ${formatMs(totalMs(t))}`
  if (t.step === 'transcribe') {
    const x = realtimeFactor(t.detail.audioSeconds, t.computeMs)
    const rt = x > 0 ? ` (${x.toFixed(2)}× realtime)` : ''
    // v0.31.2: say when a short window ran, so a before/after comparison can tell which
    // records it applied to. The full window is today's default and stays unsaid.
    const ctx = t.detail.audioCtx ?? 0
    const window = ctx > 0 ? ` · ${Math.round(ctx / POSITIONS_PER_SECOND)}s window` : ''
    const repeats = t.detail.droppedRepeats ?? 0
    const dropped = repeats > 0 ? ` · ${repeats} repeat${repeats === 1 ? '' : 's'} dropped` : ''
    const model = t.detail.modelId ? ` · ${t.detail.modelId}` : ''
    // v0.37: an engine bug that sent the memo to another runtime stays visible in Diagnostics.
    const fellBack = t.detail.fellBackFrom
      ? ` · ENGINE ERROR in ${t.detail.fellBackFrom}, fell back${t.detail.engineError ? `: ${t.detail.engineError}` : ''}`
      : ''
    const partial = t.detail.partial ? ' · stopped early' : ''
    const pieces = t.detail.pieces ? ` · ${t.detail.pieces} pieces` : ''
    // v0.37.1: a second pass in the memo's language (two passes in these times).
    const again = t.detail.redecodedIn ? ` · decoded again in ${t.detail.redecodedIn}` : ''
    const ignored = t.detail.languageIgnored ? ' · language hint rejected' : ''
    return `${head} · ${Math.round(t.detail.audioSeconds)}s audio${rt} · ${t.detail.transcriptChars} chars${window}${pieces}${dropped}${model}${partial}${again}${ignored}${fellBack}`
  }
  const d = t.detail
  const flags = [
    d.sawThinkBlock ? '<think> LEAKED' : null,
    d.hitPredictLimit ? 'hit n_predict limit' : null,
  ].filter((s): s is string => s !== null)
  const tail = flags.length > 0 ? ` · ${flags.join(' · ')}` : ''
  return `${head} · ${d.promptTokens}→${d.predictedTokens} tok @ ${d.tokensPerSecond.toFixed(1)} tok/s · ${d.outputChars} chars${tail}`
}

/**
 * Roll every step of one memo into a single wall-clock figure. This is the number
 * to compare against the "it took 5-10 minutes" complaint — an individual step's
 * total never shows the serial cost of both models running back to back.
 */
export function memoTotalMs(list: readonly PipelineTiming[], memoId: string): number {
  return list.filter((t) => t.memoId === memoId).reduce((sum, t) => sum + totalMs(t), 0)
}
