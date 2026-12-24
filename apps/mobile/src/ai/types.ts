// Shared types for the on-device AI pipeline (transcription + molding).

export type ModelKey = 'whisperTurbo' | 'qwen3' | 'embeddingGemma'
export type ModelRuntime = 'whisper' | 'llama'

/** A swappable model definition — change models via config, not code. */
export type ModelDescriptor = {
  key: ModelKey
  /** Hugging Face (or any) direct download URL for the GGUF/GGML file. */
  url: string
  /** Local filename under the models directory. */
  fileName: string
  /** Rough size in bytes, used for download progress when the server omits length. */
  approxBytes: number
  runtime: ModelRuntime
  /** Gated models need an Authorization header (handled via a Convex proxy in M5). */
  gated: boolean
}

export type ModelDownloadProgress = {
  key: ModelKey
  receivedBytes: number
  totalBytes: number
  /** 0..1 */
  fraction: number
}

// --- Stage 1: transcription ---

export type TranscriptResult = {
  transcript: string
  /** Seconds of audio transcribed: the WAV's real length, or the last segment's end when
   *  the header can't be read (v0.31.12, `audioSecondsOf`). 0 = unknown. */
  durationSeconds: number
  detectedLanguage: string
  /** v0.31.10: the `audioCtx` Whisper ran with (0 = the full window). Recorded for timings
   *  and self-tuning; since v0.37.2 a shortened window no longer makes a draft (ADR-0061). */
  audioCtx: number
  /** v0.31.31 (ADR-0054): the kept segments, in ms, stored with the transcript so its
   *  lines can be tapped (`segmentsToStore`). */
  segments: import('@tesseract/shared').TranscriptSegment[]
  /** v0.37: the engine stopped early and kept its text (transcribe.cpp `partial`). The pipeline
   *  saves it with the Incomplete mark and keeps the WAV for a re-run (v0.37.2: never a draft). */
  incomplete?: true
  /** v0.40: the model writes no full stops and no capitals (`SpeechCandidate.writesPunctuation`), so
   *  the pipeline makes a clean version of the text. */
  unpunctuated?: true
}
