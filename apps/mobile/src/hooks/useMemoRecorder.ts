import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react'
import { AudioStudioModule, useAudioRecorder as useStudioRecorder } from '@siteed/audio-studio'
import { getRecordingPermissionsAsync, requestRecordingPermissionsAsync } from 'expo-audio'
import { File } from 'expo-file-system'

import { pauseMemoPlayback } from '@/components/ui/memo-player'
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
import {
  abortRecording,
  ackFinishing,
  beginRecording,
  discardInterrupted,
  dropActive,
  hasUnfinishedRecordings,
  listInterrupted,
  makeClientId,
  MEMOS_DIR,
  parkActive,
  placeFinishing,
  recorderLog,
  releaseInFlight,
  releaseRecordingToken,
  settleRecorder,
  startFinishInterrupted,
  startFinishStopped,
  type CapturedMemo,
} from '@/lib/recorder-session'
import {
  RECORDING_KEPT_TOAST,
  RESUMED_PART_DISCARDED_TOAST,
  sessionDurationMs,
  type InterruptedCard,
} from '@/lib/recording-interrupt'
import { showToast } from '@/lib/toast'
import { MIC_TOASTS } from '@/lib/toast-messages'
import { getDb } from '@/db'
import { captureRowsExist } from '@/db/queries'
import { stopRecordingService } from '@modules/pipeline-service'

export type { CapturedMemo } from '@/lib/recorder-session'

/**
 * Dual-output voice capture via @siteed/audio-studio:
 *  - raw 16 kHz mono WAV  → Whisper's native input (transcription, transient)
 *  - compressed M4A/AAC   → the kept, listenable copy (small, the memo's audio)
 *
 * 16 kHz mono is exactly Whisper's input, so transcription needs no resampling.
 * The WAV is moved into permanent storage on stop; the pipeline deletes it after
 * transcription, keeping only the compressed copy.
 *
 * v0.37 (ADR-0058, 2026-12-12): every recording is written down before its native start
 * (`lib/recorder-session.ts`), under a file name of ours (`partStem`). A recording the app was
 * killed in waits on the Stream as interrupted (Resume / Finish / Discard), unless the user
 * ended the app themself, which discards it (`lib/recording-interrupt.ts`).
 */

/** Soft target length for a quick memo (~2 minutes). */
export const MEMO_TARGET_MS = 2 * 60 * 1000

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

/** v0.37 fix round 1 (review B6): the recorder is closed only when its status was read and
 *  says so. An unreadable status counts as open: cleaning up under a live recorder would cut
 *  the file it is still writing. */
function nativeKnownClosed(): boolean {
  try {
    return !nativeSessionOpen(AudioStudioModule.status() as NativeRecorderStatus)
  } catch {
    return false
  }
}

export type MemoRecorderOptions = {
  /**
   * v0.37 fix round 1: write the memo's rows for a finished recording — a normal stop, an
   * orphan, a card's Finish, or a finish replayed after a kill. Awaited; it must use
   * `memo.objectId` / `memo.attachmentId` and write only rows that are missing, because the
   * recording's record is forgotten (and its sources deleted) only after it resolves. A throw
   * keeps the recording on its card.
   */
  onMemo: (memo: CapturedMemo) => Promise<void>
}

export function useMemoRecorder({ onMemo }: MemoRecorderOptions) {
  const studio = useStudioRecorder()
  const [error, setError] = useState<string | null>(null)
  /** v0.37: recordings cut off by the end of the app, waiting for Resume / Finish / Discard. */
  const [interrupted, setInterrupted] = useState<InterruptedCard[]>([])
  /** v0.37: the earlier parts' length while a resumed recording runs, so the strip's clock
   *  goes on from where it was cut off. */
  const [baseDurationMs, setBaseDurationMs] = useState(0)
  /** v0.37: the interrupted recording a card button is working on (one at a time). */
  const [cardBusy, setCardBusy] = useState<string | null>(null)
  const cardBusyRef = useRef<string | null>(null)
  const refreshInterrupted = useCallback(() => {
    try {
      setInterrupted(listInterrupted())
    } catch {}
  }, [])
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
  /** The look at what an earlier process left behind, its half-done finishes included. */
  const settledRef = useRef<Promise<void>>(Promise.resolve())

  /**
   * v0.37 fix round 1 (review B4): a finishing record becomes a memo — its file(s) placed in
   * `memos/`, the memo's rows written by `onMemo` with the record's ids, and only then the
   * record forgotten and its sources deleted (`ackFinishing`). Any failure keeps the record and
   * the audio, and the card offers Finish again (same ids). Null on failure (already toasted).
   */
  const deliver = useCallback(
    async (id: string): Promise<CapturedMemo | null> => {
      try {
        const memo = await placeFinishing(id)
        await onMemo(memo)
        await ackFinishing(id)
        return memo
      } catch (e) {
        releaseInFlight(id)
        recorderLog(`delivery of ${id} failed: ${e instanceof Error ? e.message : String(e)}; kept on its card`)
        fail(e instanceof Error && e.message ? `${e.message} ${RECORDING_KEPT_TOAST}` : RECORDING_KEPT_TOAST)
        return null
      } finally {
        refreshInterrupted()
      }
    },
    [onMemo, fail, refreshInterrupted],
  )

  /**
   * v0.31.12: stop a native recording this hook didn't open, and keep its audio as a
   * memo if it has any (`lib/recorder-recovery.ts` has the whole story and the rules).
   *
   * It is a finalisation like `stop` and `cancel`: it sits in `finalizeRef` while it
   * runs, so neither can overlap it, and it finishes through the same finishing record
   * (a fresh client id — never `clientIdRef`, which belongs to this hook's own recordings).
   * Callers await `finalizeRef` before reading the native status, so they never mistake a
   * stop in flight for an orphan.
   *
   * v0.37 fix round 1 (review B6, B7): nothing is cleaned up unless the recorder is known
   * closed afterwards; a stop that gave no result keeps the persisted part as an interrupted
   * recording (never deleted by its name), and a "too short" result is deleted only once the
   * file's own header says so.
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
        // NOT_RECORDING / STOP_FAILED: checked below; the files are recovered by name.
      }
      // Still recording, or unknown: leave everything alone (its service lets the mic go on).
      if (!nativeKnownClosed()) return 'still-open'
      releaseRecordingToken()
      // Whether the orphan had its notification on is unknown, so its service is
      // stopped either way (stopping a stopped service does nothing).
      silentServiceRef.current = true
      releaseSilentService()

      const fileUri = rec?.fileUri
      if (!rec || !fileUri) {
        const parked = await parkActive({ verifyShort: false })
        recorderLog(`orphan stop gave no result: ${parked}`)
        refreshInterrupted()
        if (parked === 'parked') showToast(RECORDING_KEPT_TOAST)
        return 'failed'
      }
      const plan = orphanDisposition(rec, fileExists)
      recorderLog(`orphan stopped: ${plan.keep ? `keeping ${plan.durationMs} ms` : 'reported too short or missing'}`)
      if (!plan.keep) {
        const parked = await parkActive({ verifyShort: true }, { fileUri })
        refreshInterrupted()
        if (parked === 'parked') {
          showToast(RECORDING_KEPT_TOAST)
          return 'failed'
        }
        return 'discarded'
      }
      try {
        // v0.37: a resumed recording is joined with its earlier parts.
        const id = await startFinishStopped({ fileUri: plan.wavUri, compressedUri: plan.compressedUri }, makeClientId())
        return (await deliver(id)) ? 'saved' : 'failed'
      } catch (e) {
        refreshInterrupted()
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
  }, [studio, fail, releaseSilentService, refreshInterrupted, deliver])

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

  /** v0.37: settle, then replay finishes an earlier process left half done. */
  const settleAndReplay = useCallback(
    (): Promise<void> =>
      settleRecorder(nativeKnownClosed)
        .then(async ({ cards, replay }) => {
          setInterrupted(cards)
          for (const id of replay) {
            recorderLog(`replaying the finish of ${id}`)
            await deliver(id)
          }
        })
        .catch((e: unknown) => {
          recorderLog(`settle failed: ${e instanceof Error ? e.message : String(e)}`)
          refreshInterrupted()
        }),
    [deliver, refreshInterrupted],
  )

  /** The look at launch is over; and one that had to be put off then, because the recorder's status could not
   *  be read, is made now. */
  const whenSettled = useCallback(async (): Promise<void> => {
    await settledRef.current
    if (hasUnfinishedRecordings()) await settleAndReplay()
  }, [settleAndReplay])

  // v0.31.12: the composer mounting is the one moment an orphan can be found without a
  // failed tap: a rebuilt React tree is exactly how the hook ends up idle over a live
  // native recording. One synchronous status read per mount, never a poll. The strip
  // can't adopt the orphan (audio-studio's hook state only turns "recording" through
  // its own start), so it is stopped and kept, and nothing new starts.
  const checkForOrphanOnMount = useEffectEvent(() => {
    if (mountCheckedRef.current) return
    mountCheckedRef.current = true
    if (!hasOrphan(readNativeStatus(), studio.isRecording || studio.isPaused)) {
      // v0.37 (ADR-0058, 2026-12-12): no recording open, so one still marked active, or a
      // working file no recording names, was cut off. Kept as a card unless the evidence says
      // the user closed the app while it recorded. `settleRecorder` re-checks that the
      // recorder is known closed (an unreadable status defers it).
      settledRef.current = settleAndReplay()
      return
    }
    settledRef.current = recoverAndReport('mount')
      .catch(() => false)
      .then(() => settleAndReplay())
  })
  useEffect(() => {
    checkForOrphanOnMount()
  }, [])

  /** Permission, then the native start. Throws whatever `startRecording` rejects with.
   *  v0.37: `resumeId` records a new part of that interrupted recording. */
  const openRecording = useCallback(async (resumeId: string | null): Promise<boolean> => {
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

    // Only when it can be posted: audio-studio rejects the whole recording with
    // NOTIFICATION_PERMISSION_DENIED if `showNotification` is on without it.
    const notify = (await notificationAccess()) === 'granted'

    // v0.37 (ADR-0058, 2026-12-12): written down before the native start, under a file name
    // of ours, so a kill from here on leaves a record of its files, pid and token. Fix round 1
    // (review B5): a failed write throws here and nothing starts; a resumed recording stays
    // on its card.
    let begun: Awaited<ReturnType<typeof beginRecording>>
    try {
      begun = await beginRecording(resumeId, makeClientId(), nativeKnownClosed())
    } catch (e) {
      // v0.40: refused because one is waiting, perhaps one it only just found: show its card.
      refreshInterrupted()
      throw e
    }
    if (!begun) {
      refreshInterrupted()
      fail('That recording is no longer there.')
      return false
    }
    clientIdRef.current = begun.session.id
    setBaseDurationMs(sessionDurationMs(begun.session))
    if (resumeId) refreshInterrupted()

    // v0.31.1: without the notification, audio-studio's stop leaves its service up.
    silentServiceRef.current = !notify

    // v0.31.9: a memo playing through the speaker would be recorded into this one.
    pauseMemoPlayback()
    try {
      await studio.startRecording({
        // v0.37: `<filename>.wav` and `<filename>.m4a` in the files dir (audio-studio's
        // `createRecordingFile`), instead of a random UUID nothing could tell apart.
        filename: begun.stem,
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
    } catch (e) {
      // Nothing was recorded: forget the part (a resumed recording waits again).
      await abortRecording()
      setBaseDurationMs(0)
      refreshInterrupted()
      throw e
    }
    return true
  }, [studio, fail, refreshInterrupted])

  /** v0.37: `resumeId` continues that interrupted recording (Resume on its card). */
  const start = useCallback(async (resumeId: string | null = null): Promise<boolean> => {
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
          return await openRecording(resumeId)
        } catch (e) {
          // The status read missed it (or couldn't be read): recover once, retry once.
          if (!shouldRecoverAfterStartError(e, recovered)) throw e
          if (!(await recoverAndReport('tap'))) return false
          return await openRecording(resumeId)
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
   * `finalizeRef` holds the in-flight run so a second caller joins it and gets the
   * same memo back; `moveOnce` and the finishing record's ids cover the case where the
   * two calls aren't concurrent at all.
   *
   * v0.37 fix round 1 (review B4, B5): the stopped recording becomes a finishing record
   * before anything moves, and the memo's rows are written (`onMemo`) before the record is
   * forgotten. A failed stop or a failed write keeps the audio on a card.
   */
  const stop = useCallback(async (): Promise<CapturedMemo | null> => {
    if (finalizeRef.current) return finalizeRef.current

    const run = (async (): Promise<CapturedMemo | null> => {
      try {
        await unpause()
        let rec: Awaited<ReturnType<typeof studio.stopRecording>> | null = null
        let stopError: unknown = null
        try {
          rec = await studio.stopRecording()
        } catch (e) {
          stopError = e
        }
        const closed = nativeKnownClosed()
        if (closed) releaseRecordingToken()
        if (stopError || !rec?.fileUri) {
          // Never deleted by its persisted name: kept as an interrupted recording, unless its
          // own header says it holds less than a second.
          if (closed) await parkActive({ verifyShort: !stopError })
          refreshInterrupted()
          fail(stopError instanceof Error ? `${stopError.message} ${RECORDING_KEPT_TOAST}` : 'Recording produced no audio.')
          return null
        }
        const clientId = clientIdRef.current ?? makeClientId()
        // v0.37: a fresh recording keeps its AAC; a resumed one is joined with its earlier
        // parts into one WAV memo dated when the first part started.
        const id = await startFinishStopped(
          { fileUri: rec.fileUri, compressedUri: rec.compression?.compressedFileUri ?? null },
          clientId,
        )
        // Retire the id with the recording it belongs to. Leaving it set meant a
        // later finalisation that ran without a `start()` would aim at the files
        // this one just wrote.
        clientIdRef.current = null
        return await deliver(id)
      } catch (e) {
        // The finishing record could not be written: the files are where they were, and the
        // recording is still marked active, so the next launch shows it as a card.
        refreshInterrupted()
        fail(e instanceof Error ? e.message : 'Failed to save recording.')
        return null
      } finally {
        setBaseDurationMs(0)
        releaseSilentService()
      }
    })()

    finalizeRef.current = run
    try {
      return await run
    } finally {
      finalizeRef.current = null
    }
  }, [studio, unpause, fail, releaseSilentService, refreshInterrupted, deliver])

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
   *  stop and deleting files the keep is mid-way through moving.
   *
   *  v0.37 fix round 1: the files are deleted (by the recording's record) only once the
   *  recorder is known closed; the X on a resumed recording drops only the new part. */
  const cancel = useCallback(async (): Promise<void> => {
    if (finalizeRef.current) {
      await finalizeRef.current
      return
    }

    const run = (async (): Promise<CapturedMemo | null> => {
      try {
        await unpause()
        await studio.stopRecording()
      } catch {
        // Best-effort: discarding shouldn't surface an error.
      }
      releaseSilentService()
      clientIdRef.current = null
      setBaseDurationMs(0)
      if (!nativeKnownClosed()) {
        recorderLog('discard: the recorder did not close; its files are left for the next launch')
        return null
      }
      releaseRecordingToken()
      // v0.37: the X on a resumed recording drops only the new part; the earlier ones are
      // never thrown away with it (their card's Discard does that).
      try {
        if ((await dropActive()) === 'kept-earlier') {
          refreshInterrupted()
          showToast(RESUMED_PART_DISCARDED_TOAST)
        }
      } catch {}
      return null
    })()

    finalizeRef.current = run
    try {
      await run
    } finally {
      finalizeRef.current = null
    }
  }, [studio, unpause, releaseSilentService, refreshInterrupted])

  /** v0.37: one card action at a time; a second tap while one runs is ignored. */
  const runCardAction = useCallback(
    async (id: string, action: () => Promise<void>): Promise<void> => {
      if (cardBusyRef.current) return
      cardBusyRef.current = id
      setCardBusy(id)
      try {
        await action()
      } finally {
        cardBusyRef.current = null
        setCardBusy(null)
        refreshInterrupted()
      }
    },
    [refreshInterrupted],
  )

  /** v0.37: Resume — record a new part; finishing joins the parts into one memo. */
  const resumeInterrupted = useCallback(
    (id: string) =>
      runCardAction(id, async () => {
        await start(id)
      }),
    [runCardAction, start],
  )

  /** v0.37: Finish — the interrupted recording becomes a memo, transcribed as usual. */
  const finishInterruptedRecording = useCallback(
    (id: string) =>
      runCardAction(id, async () => {
        try {
          const ready = await startFinishInterrupted(id)
          if (ready) await deliver(ready)
        } catch (e) {
          fail(e instanceof Error ? e.message : 'Failed to save recording.')
        }
      }),
    [runCardAction, deliver, fail],
  )

  /** v0.37: Discard — its files are deleted (a memo already written keeps its audio). */
  const discardInterruptedRecording = useCallback(
    (id: string) =>
      runCardAction(id, async () => {
        try {
          await discardInterrupted(id, async (objectId) => {
            const db = await getDb()
            return (await captureRowsExist(db, objectId, '')).object
          })
        } catch (e) {
          fail(e instanceof Error ? e.message : 'Failed to discard the recording.')
        }
      }),
    [runCardAction, fail],
  )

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
    // v0.37: a resumed recording's clock goes on from its earlier parts.
    durationMillis: baseDurationMs + studio.durationMs,
    amplitudes,
    isPreparing: false,
    error,
    start,
    stop,
    pause,
    resume,
    cancel,
    interrupted,
    cardBusy,
    resumeInterrupted,
    finishInterrupted: finishInterruptedRecording,
    discardInterrupted: discardInterruptedRecording,
    whenSettled,
  }
}
