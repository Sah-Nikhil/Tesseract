// The transcribe step's error classes, in a file with no native imports so the pure engine
// runners (`transcribeCppSpeech.ts`) and their jest tests can throw and check them.
// `ai/transcription.ts` re-exports them; callers keep importing from there.

import { WrongScriptError } from '@tesseract/shared';

/**
 * The model file could not be loaded (or this build cannot run its runtime at all). Only this
 * error fails a trial candidate and falls back to the previous model in the same job, so an
 * engine must never turn a busy runtime, a bad WAV or a failed run into it.
 */
export class ModelLoadError extends Error {}

/**
 * v0.37 (the user's decision of 2026-12-08): the recording itself cannot be transcribed by this
 * engine — unreadable or wrong-format audio (transcribe.cpp `AUDIO`), or longer than the model's
 * input limit (`TOO_LONG`). Retrying the same WAV cannot help, so the queue fails the step on the
 * first attempt (`stageAfterFailure`) and the bubble shows this message as the reason.
 */
export class UnusableAudioError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnusableAudioError';
  }
}

/**
 * v0.37 (the user's decision of 2026-12-08): the engine was called wrongly (transcribe.cpp
 * `ARGS`) — a bug on our side, not a bad model or a bad recording. The transcribe step hands the
 * memo to an installed model on another runtime in the same job, without changing any slot, and
 * records the error in the timing log (`TranscribeDetail.engineError`) so the bug is visible.
 */
export class EngineCallError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EngineCallError';
  }
}

/** Whether a step failure is final at once: no queue retries (`stageAfterFailure`). v0.37.1: a
 *  transcript still in the wrong script (`WrongScriptError`) is final too: the same model on the
 *  same audio writes the same text, and the bubble offers "Transcribe again". */
export function isTerminalStepError(e: unknown): boolean {
  return e instanceof UnusableAudioError || e instanceof WrongScriptError;
}

/** No installed model transcribes the memo's languages (v0.37). The queue's readiness check
 *  normally keeps such a memo from reaching here; this covers a model removed in between. */
export class NoCoveringSpeechModelError extends Error {}
