import { initWhisper } from 'whisper.rn'
import { ensureModel, MODELS } from './modelManager'
import type { ModelDownloadProgress, TranscriptResult } from './types'

/**
 * Stage 1 — transcribe a 16 kHz mono WAV file with Whisper (large-v3-turbo).
 *
 * `language: 'en'` is forced (see below) for stability: 'auto' mis-detected
 * accented English and hallucinated. A side effect is that large-v3 renders
 * spoken Hindi as its English *translation* rather than verbatim. To keep the
 * original wording (Hindi in Devanagari), change `language` to 'auto'.
 *
 * The Whisper context is always released before returning, so it never stays
 * resident while the (much larger) extraction LLM loads next.
 */
export async function transcribeAudio(
  wavPath: string,
  onModelProgress?: (p: ModelDownloadProgress) => void,
): Promise<TranscriptResult> {
  const modelPath = await ensureModel(MODELS.whisperTurbo, onModelProgress)
  const ctx = await initWhisper({ filePath: modelPath })
  try {
    const { promise } = ctx.transcribe(wavPath, {
      // ── Transcription language knob ──────────────────────────────────────
      // 'en'   : force English. Stable; large-v3 renders Hindi as its English
      //          translation (loses original wording). Current default.
      // 'auto' : detect per segment; keeps Hindi verbatim (Devanagari) + English.
      //          Reliable with large-v3-turbo. Use this to preserve what was said.
      language: 'en',
      // translate:true would explicitly translate any language → English.
      translate: false,
      // Greedy decoding avoids hallucination spirals (the 62s-for-16s looping).
      temperature: 0,
    })
    const result = await promise
    const segments = result.segments ?? []
    const last = segments[segments.length - 1]
    // whisper.rn segment timestamps are in centiseconds.
    const durationSeconds = last && typeof last.t1 === 'number' ? last.t1 / 100 : 0
    return {
      transcript: (result.result ?? '').trim(),
      durationSeconds,
      detectedLanguage: 'auto',
    }
  } finally {
    await ctx.release()
  }
}
