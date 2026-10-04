import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react'
import { AudioStudioModule, useAudioRecorder as useStudioRecorder } from '@siteed/audio-studio'
import { getRecordingPermissionsAsync, requestRecordingPermissionsAsync } from 'expo-audio'
import { Directory, File, Paths } from 'expo-file-system'

import { pauseMemoPlayback } from '@/components/ui/memo-player'
import { memoDurationMs, mp4DurationMs } from '@/lib/memo-duration'
import { notificationAccess } from '@/lib/notifications'
import {
  afterOrphan,
  hasOrphan,
  nativeSessionOpen,
  orphanDisposition,
  shouldRecoverAfterStartError,
  type NativeRecorderStatus,
  type OrphanOutcome,
  type OrphanStopResult,
  type RecoveryTrigger,
} from '@/lib/recorder-recovery'
import { showToast } from '@/lib/toast'
import { MIC_TOASTS } from '@/lib/toast-messages'
import { stopRecordingService } from '@modules/pipeline-service'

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

/**
 * Move `src` to `dest`, tolerating the move having already happened.
 *
 * expo-file-system's `File.move` defaults to `overwrite: false` and throws
 * "Destination already exists" rather than clobbering — right default, but it makes
 * the call non-idempotent, and finalising a recording is exactly the operation that
 * can arrive twice (see `finalizeRef` below). If the destination is there and the
 * source is gone, the earlier attempt already did this; that is success, not a
 * failure. `overwrite: true` would be the wrong fix — it would let a genuine second
 * recording quietly destroy the first one's audio.
 */
async function moveOnce(src: File, dest: File): Promise<void> {
  if (!src.exists && dest.exists) return
  await src.move(dest)
}

/** The m4a's own length in ms, from its `mvhd` box (`lib/memo-duration.ts`); null if
 *  it can't be read. A few small synchronous reads of box headers, never the audio. */
function m4aDurationMs(file: File): number | null {
  try {
    const size = file.size ?? 0
    if (size <= 0) return null
    const handle = file.open()
    try {
      return mp4DurationMs((offset, length) => {
        handle.offset = offset
        return handle.readBytes(Math.max(0, Math.min(length, size - offset)))
      }, size)
    } finally {
      handle.close()
    }
  } catch {
    return null
  }
}

/** Move a stopped recording's files into `memos/` under `clientId` and describe the
 *  memo. The one path both a normal stop and a recovered orphan (v0.31.12) take.
 *
 *  v0.31.17: `recorderDurationMs` is audio-studio's figure, counted from the WAV; the
 *  memo is saved with the m4a's own length when it has one, because the m4a can run
 *  ~2 s past the WAV (`lib/memo-duration.ts` has why). */
async function saveToMemos(
  clientId: string,
  wavUri: string,
  compressedUri: string | null,
  recorderDurationMs: number,
): Promise<CapturedMemo> {
  MEMOS_DIR.create({ idempotent: true, intermediates: true })
  // Move the raw WAV into permanent storage (audio-studio writes to its own
  // working dir; those files can be evicted).
  const wavDest = new File(MEMOS_DIR, `${clientId}.wav`)
  await moveOnce(new File(wavUri), wavDest)

  // Move the compressed copy too (kept + listenable).
  let localAudioPath = wavDest.uri
  // The WAV is the kept audio only when there is no compressed copy, and the
  // recorder's figure is the WAV's length, so it needs no second reading.
  let fileDurationMs: number | null = null
  if (compressedUri) {
    const src = new File(compressedUri)
    const ext = src.extension || '.m4a'
    const compressedDest = new File(MEMOS_DIR, `${clientId}${ext}`)
    await moveOnce(src, compressedDest)
    localAudioPath = compressedDest.uri
    fileDurationMs = m4aDurationMs(compressedDest)
  }

  const durationMs = memoDurationMs(fileDurationMs, recorderDurationMs)
  return { clientId, localAudioPath, wavPath: wavDest.uri, durationMs, recordedAt: Date.now() }
}

/** audio-studio's own status of the native recorder — a synchronous native call, which
 *  its hook only makes while its state already says "recording". `null` if unreadable,
 *  which `nativeSessionOpen` reads as "nothing open". */
function readNativeStatus(): NativeRecorderStatus | null {
  try {
    return AudioStudioModule.status() as NativeRecorderStatus
  } catch {
    return null
  }
}

function fileExists(uri: string): boolean {
  try {
    return new File(uri).exists
  } catch {
    return false
  }
}

export type MemoRecorderOptions = {
  /** v0.31.12: a native recording this hook didn't open was stopped and kept. The
   *  caller turns it into a capture exactly as it does a normal `stop`'s memo. */
  onOrphanSaved?: (memo: CapturedMemo) => void
}

export function useMemoRecorder({ onOrphanSaved }: MemoRecorderOptions = {}) {
  const studio = useStudioRecorder()
  const [error, setError] = useState<string | null>(null)
  // v0.31.1: every recorder error is a toast (`lib/toast.ts`). The composer used to
  // render it as a line inside its own row, which pushed the controls out of line.
  // `error` stays for anything that wants to read the last one.
  const fail = useCallback((message: string) => {
    setError(message)
    showToast(message)
  }, [])
  const clientIdRef = useRef<string | null>(null)
  /** v0.31.1: this recording ran with `showNotification` off, so audio-studio's stop
   *  won't take its foreground service down (it only does when a notification was
   *  shown), and the app stayed in Android's "active apps" after every recording.
   *  Both finalisations call `releaseSilentService` once the native stop is done. */
  const silentServiceRef = useRef(false)
  const releaseSilentService = useCallback(() => {
    if (!silentServiceRef.current) return
    silentServiceRef.current = false
    stopRecordingService()
  }, [])
  /** In-flight finalisation (keep or discard), so a second call joins the first
   *  instead of running the file moves again — see `stop`. */
  const finalizeRef = useRef<Promise<CapturedMemo | null> | null>(null)
  /** In-flight orphan recovery, so a second caller joins it (and gets its outcome). */
  const orphanRef = useRef<Promise<OrphanOutcome> | null>(null)
  /** In-flight start, so a second mic tap joins it — see `start`. */
  const startingRef = useRef<Promise<boolean> | null>(null)
  const mountCheckedRef = useRef(false)

  /**
   * v0.31.12: stop a native recording this hook didn't open, and keep its audio as a
   * memo if it has any (`lib/recorder-recovery.ts` has the whole story and the rules).
   *
   * It is a finalisation like `stop` and `cancel`: it sits in `finalizeRef` while it
   * runs, so neither can overlap it, and it saves through the same `saveToMemos`
   * (`moveOnce`, a fresh client id — never `clientIdRef`, which belongs to this hook's
   * own recordings). Callers await `finalizeRef` before reading the native status, so
   * they never mistake a stop in flight for an orphan.
   */
  const recoverOrphan = useCallback(async (): Promise<OrphanOutcome> => {
    if (orphanRef.current) return orphanRef.current

    const run = (async (): Promise<OrphanOutcome> => {
      let rec: OrphanStopResult | null = null
      try {
        // No `unpause` first: the hook doesn't know the orphan is paused, and the
        // native stop reads a paused recorder's tail itself (`AudioRecorderManager`'s
        // `stopRecording`). Resuming would record more, and is refused during a call.
        // Through the hook, not the native module, so its own stop de-dupe applies.
        rec = await studio.stopRecording()
      } catch {
        // NOT_RECORDING: it ended between the status read and here. Checked below.
      }
      // Still recording: leave its service alone, it is what lets the mic keep going.
      if (nativeSessionOpen(readNativeStatus())) return 'still-open'
      // Whether the orphan had its notification on is unknown, so its service is
      // stopped either way (stopping a stopped service does nothing).
      silentServiceRef.current = true
      releaseSilentService()

      const plan = orphanDisposition(rec, fileExists)
      if (!plan.keep) {
        for (const uri of plan.leftovers) {
          try {
            new File(uri).delete()
          } catch {}
        }
        return 'discarded'
      }
      try {
        const memo = await saveToMemos(makeClientId(), plan.wavUri, plan.compressedUri, plan.durationMs)
        onOrphanSaved?.(memo)
        return 'saved'
      } catch (e) {
        fail(e instanceof Error ? e.message : 'Failed to save recording.')
        return 'failed'
      }
    })()

    orphanRef.current = run
    finalizeRef.current = run.then(() => null)
    try {
      return await run
    } finally {
      orphanRef.current = null
      finalizeRef.current = null
    }
  }, [studio, fail, releaseSilentService, onOrphanSaved])

  /** Recover an orphan and show what `afterOrphan` says; true when a new recording
   *  should follow. */
  const recoverAndReport = useCallback(
    async (trigger: RecoveryTrigger): Promise<boolean> => {
      const next = afterOrphan(trigger, await recoverOrphan())
      if (next.toast) showToast(next.toast)
      return next.startNew
    },
    [recoverOrphan],
  )

  // v0.31.12: the composer mounting is the one moment an orphan can be found without a
  // failed tap: a rebuilt React tree is exactly how the hook ends up idle over a live
  // native recording. One synchronous status read per mount, never a poll. The strip
  // can't adopt the orphan (audio-studio's hook state only turns "recording" through
  // its own start), so it is stopped and kept, and nothing new starts.
  const checkForOrphanOnMount = useEffectEvent(() => {
    if (mountCheckedRef.current) return
    mountCheckedRef.current = true
    if (!hasOrphan(readNativeStatus(), studio.isRecording || studio.isPaused)) return
    void recoverAndReport('mount')
  })
  useEffect(() => {
    checkForOrphanOnMount()
  }, [])

  /** Permission, then the native start. Throws whatever `startRecording` rejects with. */
  const openRecording = useCallback(async (): Promise<boolean> => {
    let perm = await getRecordingPermissionsAsync()
    if (!perm.granted && perm.canAskAgain) {
      perm = await requestRecordingPermissionsAsync()
    }
    if (!perm.granted) {
      // "Only this time" lapses silently; once Android stops asking, the only way
      // back is the system Settings, so say so. v0.31.12: in a sentence that fits a
      // toast's two lines (`lib/toast-messages.ts`); the longer one was cut off
      // before it reached "Settings".
      fail(perm.canAskAgain ? MIC_TOASTS.denied : MIC_TOASTS.blocked)
      return false
    }

    MEMOS_DIR.create({ idempotent: true, intermediates: true })
    clientIdRef.current = makeClientId()

    // Only when it can be posted: audio-studio rejects the whole recording with
    // NOTIFICATION_PERMISSION_DENIED if `showNotification` is on without it.
    const notify = (await notificationAccess()) === 'granted'
    // v0.31.1: without the notification, audio-studio's stop leaves its service up.
    silentServiceRef.current = !notify

    // v0.31.9: a memo playing through the speaker would be recorded into this one.
    pauseMemoPlayback()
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
      // v0.30.3: without this the card was blank and outlived the recording.
      // `keepAwake` (on by default) starts audio-studio's foreground service, whose
      // own notification has a single space for its title and text; the stop path
      // only stops that service when `showNotification` is set, so after every
      // recording the blank card stayed until the app was killed. Setting it gives
      // the card a title and makes stop take it down. Same id as the service's (1),
      // so it replaces the blank one instead of sitting beside it. No Pause button:
      // the Stream's strip is the one place a recording is paused.
      showNotification: notify,
      notification: {
        title: 'Recording a voice memo',
        text: 'Tap to return to Tesseract',
        android: {
          channelId: 'voice_memo_recording',
          channelName: 'Recording',
          channelDescription: 'Shown while a voice memo is being recorded',
          showPauseResumeActions: false,
        },
      },
    })
    return true
  }, [studio, fail])

  const start = useCallback(async (): Promise<boolean> => {
    // v0.31.12: a second tap while the first start is still in flight joins it. The mic
    // shows idle until the start resolves, and without this the second tap would read
    // the first one's native recording before the hook knows it and stop it as an orphan.
    if (startingRef.current) return startingRef.current

    const run = (async (): Promise<boolean> => {
      setError(null)
      let recovered = false
      try {
        // A stop in flight still reads as an open native recording; let it finish.
        if (finalizeRef.current) await finalizeRef.current
        // v0.31.12: the recorder is still open from a session the hook has forgotten.
        // Checked before starting, not only on ALREADY_RECORDING, because the native
        // start refuses only an unpaused recording: over a paused one it would start
        // anew and that one's files would never be finished.
        if (hasOrphan(readNativeStatus(), studio.isRecording || studio.isPaused)) {
          recovered = true
          if (!(await recoverAndReport('tap'))) return false
        }
        try {
          return await openRecording()
        } catch (e) {
          // The status read missed it (or couldn't be read): recover once, retry once.
          if (!shouldRecoverAfterStartError(e, recovered)) throw e
          if (!(await recoverAndReport('tap'))) return false
          return await openRecording()
        }
      } catch (e) {
        fail(e instanceof Error ? e.message : 'Failed to start recording.')
        return false
      }
    })()

    startingRef.current = run
    try {
      return await run
    } finally {
      startingRef.current = null
    }
  }, [studio, fail, openRecording, recoverAndReport])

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

  /**
   * Finalise and keep the recording.
   *
   * **Must not run twice for one recording.** audio-studio de-dupes the *native*
   * stop — two concurrent `stopRecording()` calls get handed the identical promise
   * and therefore the identical `rec` — but nothing de-dupes the JS work after it.
   * So two callers would both try to move the same file to the same destination:
   * one wins, the other throws "Call to function 'FileSystemFile.move' has been
   * rejected → Destination already exists". That is reachable from the UI the moment
   * a recording has a dedicated stop button that stays live during the ~100-500ms
   * the native stop plus two file moves take (v0.19.2 — the old single mic toggle
   * couldn't produce it, because a second tap started a new recording instead).
   *
   * `finalizeRef` holds the in-flight run so a second caller joins it and gets the
   * same memo back. `moveOnce` is the second line of defence for the case where the
   * two calls aren't concurrent at all.
   */
  const stop = useCallback(async (): Promise<CapturedMemo | null> => {
    if (finalizeRef.current) return finalizeRef.current

    const run = (async (): Promise<CapturedMemo | null> => {
      try {
        await unpause()
        const rec = await studio.stopRecording()
        if (!rec) {
          fail('Recording produced no audio.')
          return null
        }
        const clientId = clientIdRef.current ?? makeClientId()
        const memo = await saveToMemos(
          clientId,
          rec.fileUri,
          rec.compression?.compressedFileUri ?? null,
          rec.durationMs,
        )

        // Retire the id with the recording it belongs to. Leaving it set meant a
        // later finalisation that ran without a `start()` would aim at the files
        // this one just wrote.
        clientIdRef.current = null
        return memo
      } catch (e) {
        fail(e instanceof Error ? e.message : 'Failed to save recording.')
        return null
      } finally {
        releaseSilentService()
      }
    })()

    finalizeRef.current = run
    try {
      return await run
    } finally {
      finalizeRef.current = null
    }
  }, [studio, unpause, fail, releaseSilentService])

  const pause = useCallback(async (): Promise<void> => {
    try {
      await studio.pauseRecording()
    } catch (e) {
      fail(e instanceof Error ? e.message : 'Failed to pause.')
    }
  }, [studio, fail])

  const resume = useCallback(async (): Promise<void> => {
    try {
      await studio.resumeRecording()
    } catch (e) {
      fail(e instanceof Error ? e.message : 'Failed to resume.')
    }
  }, [studio, fail])

  /** Stop recording and discard the audio (the "X" / cancel action). Shares
   *  `finalizeRef` with `stop` for the same reason: two finalisations of one
   *  recording must not both run. If a keep is already in flight it wins — the memo
   *  is saved and this call just waits for it rather than issuing a second native
   *  stop and deleting files the keep is mid-way through moving. */
  const cancel = useCallback(async (): Promise<void> => {
    if (finalizeRef.current) {
      await finalizeRef.current
      return
    }

    const run = (async (): Promise<CapturedMemo | null> => {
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
      releaseSilentService()
      clientIdRef.current = null
      return null
    })()

    finalizeRef.current = run
    try {
      await run
    } finally {
      finalizeRef.current = null
    }
  }, [studio, unpause, releaseSilentService])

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
