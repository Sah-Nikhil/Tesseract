import { useCallback, useRef, useState } from 'react'
import { useAudioRecorder as useStudioRecorder } from '@siteed/audio-studio'
import { getRecordingPermissionsAsync, requestRecordingPermissionsAsync } from 'expo-audio'
import { Directory, File, Paths } from 'expo-file-system'

/**
 * Dual-output voice capture via @siteed/audio-studio:
 *  - raw 16 kHz mono WAV  → Whisper's native input (transcription, transient)
 *  - compressed M4A/AAC   → the kept, listenable copy (small, the memo's audio)
 *
 * 16 kHz mono is exactly Whisper's input, so transcription needs no resampling.
 * The WAV is moved into permanent storage on stop; the pipeline (M3) deletes it
 * after transcription, keeping only the compressed copy unless the user opts to
 * retain raw audio.
 */
const MEMOS_DIR = new Directory(Paths.document, 'memos')

/** Soft target length for a quick memo (~2 minutes). */
export const MEMO_TARGET_MS = 2 * 60 * 1000

export type CapturedMemo = {
  /** Stable client id; also the audio filename stem and Convex dedupe key. */
  clientId: string
  /** Compressed M4A — the kept, listenable copy (stored as the memo's audio). */
  localAudioPath: string
  /** Raw WAV — transcription input; transient (deleted post-transcription in M3). */
  wavPath: string
  durationMs: number
  recordedAt: number
}

function makeClientId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

export function useMemoRecorder() {
  const studio = useStudioRecorder()
  const [error, setError] = useState<string | null>(null)
  const clientIdRef = useRef<string | null>(null)

  const start = useCallback(async (): Promise<boolean> => {
    setError(null)
    try {
      let perm = await getRecordingPermissionsAsync()
      if (!perm.granted && perm.canAskAgain) {
        perm = await requestRecordingPermissionsAsync()
      }
      if (!perm.granted) {
        setError('Microphone permission is required to record.')
        return false
      }

      MEMOS_DIR.create({ idempotent: true, intermediates: true })
      clientIdRef.current = makeClientId()

      await studio.startRecording({
        sampleRate: 16000,
        channels: 1,
        encoding: 'pcm_16bit',
        // Live amplitude analysis drives the on-screen waveform. ~100ms buckets
        // (~10 bars/sec) is plenty for a scrolling meter and cheap on CPU.
        enableProcessing: true,
        intervalAnalysis: 100,
        output: {
          primary: { enabled: true, format: 'wav' },
          compressed: { enabled: true, format: 'aac', bitrate: 64000 },
        },
      })
      return true
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to start recording.')
      return false
    }
  }, [studio])

  /** Leave the paused state before finalising. `stopRecording` straight from a
   *  paused recorder isn't a transition audio-studio documents; resuming first is,
   *  and the extra few ms of silence at the tail is harmless. Both stop paths
   *  (keep and discard) go through this. */
  const unpause = useCallback(async (): Promise<void> => {
    if (!studio.isPaused) return
    try {
      await studio.resumeRecording()
    } catch {
      // Best-effort — if it won't resume, still attempt the stop below.
    }
  }, [studio])

  const stop = useCallback(async (): Promise<CapturedMemo | null> => {
    try {
      await unpause()
      const rec = await studio.stopRecording()
      if (!rec) {
        setError('Recording produced no audio.')
        return null
      }
      const clientId = clientIdRef.current ?? makeClientId()

      // Move the raw WAV into permanent storage (audio-studio writes to its own
      // working dir; those files can be evicted).
      const wavDest = new File(MEMOS_DIR, `${clientId}.wav`)
      await new File(rec.fileUri).move(wavDest)

      // Move the compressed copy too (kept + listenable).
      let localAudioPath = wavDest.uri
      const compressedUri = rec.compression?.compressedFileUri
      if (compressedUri) {
        const src = new File(compressedUri)
        const ext = src.extension || '.m4a'
        const compressedDest = new File(MEMOS_DIR, `${clientId}${ext}`)
        await src.move(compressedDest)
        localAudioPath = compressedDest.uri
      }

      return {
        clientId,
        localAudioPath,
        wavPath: wavDest.uri,
        durationMs: rec.durationMs,
        recordedAt: Date.now(),
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to save recording.')
      return null
    }
  }, [studio, unpause])

  const pause = useCallback(async (): Promise<void> => {
    try {
      await studio.pauseRecording()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to pause.')
    }
  }, [studio])

  const resume = useCallback(async (): Promise<void> => {
    try {
      await studio.resumeRecording()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to resume.')
    }
  }, [studio])

  /** Stop recording and discard the audio (the "X" / cancel action). */
  const cancel = useCallback(async (): Promise<void> => {
    try {
      await unpause()
      const rec = await studio.stopRecording()
      if (rec) {
        try {
          new File(rec.fileUri).delete()
        } catch {}
        const compressed = rec.compression?.compressedFileUri
        if (compressed) {
          try {
            new File(compressed).delete()
          } catch {}
        }
      }
    } catch {
      // Best-effort: discarding shouldn't surface an error.
    }
    clientIdRef.current = null
  }, [studio, unpause])

  // Normalised (0..1) live amplitudes for the waveform. The library accumulates
  // every analysis bucket for the session; the UI only needs a recent window.
  const points = studio.analysisData?.dataPoints
  const ampMax = studio.analysisData?.amplitudeRange?.max ?? 0
  const amplitudes =
    points && ampMax > 0
      ? points.slice(-64).map((d) => Math.min(1, Math.max(0, d.amplitude / ampMax)))
      : []

  return {
    isRecording: studio.isRecording,
    isPaused: studio.isPaused,
    durationMillis: studio.durationMs,
    amplitudes,
    isPreparing: false,
    error,
    start,
    stop,
    pause,
    resume,
    cancel,
  }
}
