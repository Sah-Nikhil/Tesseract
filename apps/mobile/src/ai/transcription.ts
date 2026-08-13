import { initWhisper } from 'whisper.rn'
import { ensureModel, MODELS } from './modelManager'
import { recordTiming } from './timingLog'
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
 *
 * Runs on the CPU on Android, always: whisper.rn's `useGpu` is iOS-only. That is
 * why the timings below matter — there is no GPU path to fall back on, so model
 * tier and thread count are the only levers.
 */
export async function transcribeAudio(
  wavPath: string,
  opts?: { memoId?: string; onModelProgress?: (p: ModelDownloadProgress) => void },
): Promise<TranscriptResult> {
  const modelPath = await ensureModel(MODELS.whisperTurbo, opts?.onModelProgress)

  // Timed from *after* ensureModel on purpose: a first-run download is hundreds of
  // megabytes over the network and would swamp the load figure it isn't part of.
  const loadStart = Date.now()
  const ctx = await initWhisper({ filePath: modelPath })
  const loadMs = Date.now() - loadStart
  try {
    const computeStart = Date.now()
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
    const computeMs = Date.now() - computeStart
    const segments = result.segments ?? []
    const last = segments[segments.length - 1]
    // whisper.rn segment timestamps are in centiseconds.
    const durationSeconds = last && typeof last.t1 === 'number' ? last.t1 / 100 : 0
    const transcript = (result.result ?? '').trim()

    if (opts?.memoId) {
      recordTiming({
        memoId: opts.memoId,
        step: 'transcribe',
        finishedAt: Date.now(),
        loadMs,
        computeMs,
        detail: { audioSeconds: durationSeconds, transcriptChars: transcript.length },
      })
    }

    return {
      transcript,
      durationSeconds,
      detectedLanguage: 'auto',
    }
  } finally {
    await ctx.release()
  }
}
