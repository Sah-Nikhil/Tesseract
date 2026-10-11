// Shared types for the on-device AI pipeline (transcription + extraction + embeddings).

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
  /** v0.31.10: the `audioCtx` Whisper ran with (0 = the full window). A shortened one
   *  makes the transcript a draft (`isDraftWindow`, ADR-0049). */
  audioCtx: number
  /** v0.31.31 (ADR-0054): the kept segments, in ms, stored with the transcript so its
   *  lines can be tapped (`segmentsToStore`). */
  segments: import('@tesseract/shared').TranscriptSegment[]
}

// --- Stage 2: extraction ---

export type FieldSource = 'local' | 'cloud'

/** An AI-inferred field carrying its own confidence and a traceable source snippet. */
export type InferredField<T> = {
  value: T
  /** 0..1 */
  confidence: number
  /** Short quote from the transcript supporting this value. */
  sourceSnippet: string
  source: FieldSource
}

export type ClosenessTier = 'inner_circle' | 'good_friends' | 'acquaintances'

export type ContactDetails = {
  phone?: string
  email?: string
  instagram?: string
}

/** The full field bag for one person the memo talks about. */
export type ExtractionPerson = {
  name?: InferredField<string>
  dateOfBirth?: InferredField<string>
  bio?: InferredField<string>
  whereYouKnowThemFrom?: InferredField<string>
  quickbits?: InferredField<string[]>
  worldview?: InferredField<string>
  /** School, address, and other basic factual details. */
  basicDetails?: InferredField<string>
  tags?: InferredField<string[]>
  closeness?: InferredField<ClosenessTier>
  contactDetails?: InferredField<ContactDetails>
}

/** @deprecated alias kept for callers that flatten a single person. */
export type ExtractionPrimaryPerson = ExtractionPerson

export type ExtractionResult = {
  /**
   * Every person the memo talks about, each carrying their OWN attributed fields.
   * Ordered: people[0] is the primary subject. A memo that mentions several people
   * yields one populated entry per person (no more empty name-only drafts).
   */
  people: ExtractionPerson[]
  /** 0..1 overall confidence in the extraction. */
  overallConfidence: number
}
