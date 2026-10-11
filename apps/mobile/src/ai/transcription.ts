import { File } from 'expo-file-system'
import { initWhisper } from 'whisper.rn'
import { ensureModel, MODELS } from './modelManager'
import { recordTiming } from './timingLog'
import type { ModelDownloadProgress, TranscriptResult } from './types'
import { audioCtxFor, audioSecondsOf, dropRepeatedSegments, WAV_HEAD_BYTES, wavDurationSeconds } from './whisperWindow'
import { segmentsToStore } from '@/lib/transcript-segments'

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
 *
 * v0.31.2: plus the window. Whisper encodes a full 30 s window however short the memo,
 * so a memo of 14 s or less is transcribed with a smaller `audioCtx` (`whisperWindow.ts`;
 * the option exists only through `patches/whisper.rn@0.7.4.patch`), and a segment that
 * repeats the one before it is dropped.
 *
 * v0.31.10: returns the `audioCtx` it used, so the caller can mark a short-window
 * transcript as a draft (`isDraftWindow`, ADR-0049).
 *
 * v0.31.12: `durationSeconds` and Diagnostics' "audio" seconds are the WAV's real length
 * (`audioSecondsOf`), not the last segment's timestamp, which a short window gets wrong.
 */
export async function transcribeAudio(
  wavPath: string,
  opts?: { memoId?: string; onModelProgress?: (p: ModelDownloadProgress) => void },
): Promise<TranscriptResult> {
  const modelPath = await ensureModel(MODELS.whisperTurbo, opts?.onModelProgress)

  // Timed from *after* ensureModel on purpose: a first-run download is hundreds of
  // megabytes over the network and would swamp the load figure it isn't part of.
  const wavSeconds = wavDuration(wavPath)
  const audioCtx = audioCtxFor(wavSeconds)

  const loadStart = Date.now()
  const ctx = await initWhisper({ filePath: modelPath })
  const loadMs = Date.now() - loadStart
  try {
    const computeStart = Date.now()
    const { promise } = ctx.transcribe(wavPath, {
      // v0.31.2: how much of the 30 s window to encode (0 = all of it).
      audioCtx,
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
    // v0.31.12: the WAV's own length; the last segment's end (centiseconds) only when
    // the header couldn't be read. A short window stamps segments past the audio's end.
    const durationSeconds = audioSecondsOf(wavSeconds, last?.t1)
    // `result.result` is the segments joined; rebuild it only when a repeat was dropped,
    // so a clean transcript comes back byte-for-byte as before.
    const kept = dropRepeatedSegments(segments)
    const droppedRepeats = segments.length - kept.length
    const transcript = (droppedRepeats > 0 ? kept.map((s) => s.text).join('') : (result.result ?? '')).trim()

    if (opts?.memoId) {
      recordTiming({
        memoId: opts.memoId,
        step: 'transcribe',
        finishedAt: Date.now(),
        loadMs,
        computeMs,
        detail: { audioSeconds: durationSeconds, transcriptChars: transcript.length, audioCtx, droppedRepeats },
      })
    }

    return {
      transcript,
      durationSeconds,
      detectedLanguage: 'auto',
      audioCtx,
      // v0.31.31 (ADR-0054): the segments the transcript was made of, after the repeat
      // filter, so the memo screen can play from a line.
      segments: segmentsToStore(kept, durationSeconds),
    }
  } finally {
    await ctx.release()
  }
}
