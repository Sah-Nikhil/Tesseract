import { Directory, File, Paths } from 'expo-file-system'
import type { DB } from '@op-engineering/op-sqlite'

import { getDb, nowMs } from '@/db'
import {
  applyDecodedAudio,
  applyMoldResult,
  applyTranscript,
  clearMissingWav,
  getContentText,
  listAttachmentsForObject,
  listPendingPipeline,
  markPipelineStarted,
  nextPipelineWakeAt,
  recordPipelineFailure,
  supersedeDesktopTitledDrafts,
} from '@/db/queries'
import { wrapPlainText } from '@/lib/tiptap'
import { transcriptByAfterPhone } from '@/lib/transcription-mode'
import { currentTranscriptionMode } from '@/lib/transcription-mode-store'
import {
  addPipelineStopListener,
  startPipelineService,
  stopPipelineService,
  updatePipelineService,
} from '@modules/pipeline-service'
import { decodeToWav, shareLog } from '@modules/share-intent'

import { isModelDownloaded, MODELS } from './modelManager'
import { moldTranscript } from './molding'
import { isSpeech } from './speech'
import {
  describeFailure,
  MISSING_SHARED_AUDIO_REASON,
  MISSING_WAV_REASON,
  needsWhisper,
  nextRetryDelayMs,
  nextStageOnFailure,
  parseStage,
  type PipelineStep,
  queueNotificationText,
  StepTimeoutError,
  stepDeadlineMs,
  stepTimeoutReason,
  withDeadline,
} from './pipelineStage'
import { transcribeAudio } from './transcription'

let running = false
let currentMemoId: string | null = null
let cancelled = false
/** v0.31.1: the step the foreground notification names, while it is up; null
 *  otherwise. `refreshQueueNotification` relabels it without touching the drain. */
let notificationStep: PipelineStep | null = null

/** Recount the workable queue and rewrite the notification's "N more queued". Only
 *  while the service is up — it must never start one. */
async function refreshQueueNotification(): Promise<void> {
  const step = notificationStep
  if (!step) return
  try {
    const pending = await listPendingPipeline(await getDb())
    if (notificationStep === step) updatePipelineService(queueNotificationText(step, pending.length))
  } catch {
    // best-effort: a stale count is cosmetic, and the next memo relabels it anyway
  }
}

/** How long the drain is willing to sit waiting for a backed-off row before
 * returning. Longer than the 2-minute second backoff, so both waits are servable in
 * one run; short enough that a run cannot park for an hour holding the service open
 * over nothing. */
const MAX_SLEEP_MS = 5 * 60 * 1000

/** How long a single wait slice lasts before the queue is re-read. See the wait
 * branch in the drain for why this is not simply the whole remaining backoff. */
const WAIT_SLICE_MS = 5000

// v0.26 (ADR-0041): "is the queue working, and on what?" as a `useSyncExternalStore`
// pair, the same shape as `api/sync.ts`'s `isSyncing`/`subscribeSyncActivity` and
// for the same reason: a 4-second refetch would miss most short stages entirely, and
// the queue screen's whole job is to show what is happening right now.
type ActivityListener = () => void
const activityListeners = new Set<ActivityListener>()

export function isPipelineRunning(): boolean {
  return running
}

/** The Object id currently being worked, or null. */
export function currentPipelineMemo(): string | null {
  return currentMemoId
}

export function subscribePipelineActivity(listener: ActivityListener): () => void {
  activityListeners.add(listener)
  return () => {
    activityListeners.delete(listener)
  }
}

function emitActivity(): void {
  // `.forEach`, not `for…of` — see `api/sync.ts`'s note on babel runtime helpers.
  activityListeners.forEach((listener) => {
    listener()
  })
}

// The notification's Stop action has to reach JS: stopping the service alone would
// leave this loop running in a process Android is then free to freeze mid-stage,
// which is the exact state the service exists to prevent. Armed once, for the
// module's lifetime — there is one queue.
//
// **`cancelled` is checked between memos, not inside one.** A `whisper.rn` call
// cannot be cancelled once it has started, so Stop means "stop after this one" and
// the checklist says so. Pretending otherwise would mean either lying about it or
// abandoning a transcript the phone has already paid for.
let stopListenerArmed = false
function armStopListener(): void {
  if (stopListenerArmed) return
  stopListenerArmed = true
  addPipelineStopListener(() => {
    cancelled = true
  })
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** Whether the WAV this row needs is still on disk. A `transcribe` row whose file is
 * gone cannot be retried into existence — whisper.rn takes 16 kHz PCM and there is
 * no m4a decoder on the phone, so the surviving compressed copy is useless as input.
 * Treated as present when the check itself throws: refusing to transcribe because a
 * filesystem probe failed would turn a transient error into a terminal one. */
function wavIsMissing(wavPath: string | null): boolean {
  if (!wavPath) return true
  try {
    return !new File(wavPath).exists
  } catch {
    return false
  }
}

const MEMOS_DIR = new Directory(Paths.document, 'memos')

/** v0.31: the local file a shared voice memo arrived as (its first attachment), or
 * null when there is none on disk. Same "a failed probe counts as present" rule as
 * `wavIsMissing`. */
async function sharedAudioPath(db: DB, id: string): Promise<string | null> {
  const path = (await listAttachmentsForObject(db, id))[0]?.localPath ?? null
  if (!path) return null
  try {
    return new File(path).exists ? path : null
  } catch {
    return path
  }
}

/**
 * v0.12 D3: the pipeline queue — one memo at a time, models loaded per task and
 * released. Re-entrant-safe via the module-level `running` guard, so an overlapping
 * trigger no-ops rather than double-processing a row.
 *
 * Crash/kill-safe by construction: progress is persisted in `pending_pipeline` after
 * every step (queries.ts), so a relaunch's next call simply resumes whatever stage
 * each row was last left at.
 *
 * **v0.26 (ADR-0041) — this is no longer foreground-only.** The trigger points are
 * unchanged and so is the loop's shape (D2: no headless JS, no second JS context, no
 * second op-sqlite connection). What changed is that the drain now holds an Android
 * foreground service for its whole lifetime, and Android does not freeze a process
 * that holds one. Before this, locking the screen suspended the JS thread mid-whisper
 * and the next foreground restarted that memo from zero — which is why a single memo
 * always worked and four recorded back to back never finished: progress is persisted
 * *between* stages but never *within* one, and `created_at ASC` put the longest memo
 * at the head of the queue starving the short ones behind it.
 *
 * Three more things this loop now does, each of them one of the three faults:
 *  - a failure records **why** (`pipeline_error`) instead of a bare `catch {}`;
 *  - a failure **backs off** (30 s, then 2 min) instead of spending all three
 *    auto-attempts inside one second;
 *  - a `transcribe` row with no WAV fails **once, terminally**, and says so.
 *
 * **One heavy model at a time, still.** Whisper is 574 MB and Qwen3 is 1.83 GB and
 * `transcription.ts`'s `finally { ctx.release() }` is what stops them being resident
 * together. The service changes *when* the queue runs, never how many things run at
 * once — the phone's version of the desktop's `make_room_for` (ADR-0009 D5).
 */
/**
 * v0.31.29: one line per drain decision to logcat (`adb logcat -s TesseractShare`,
 * lines starting `pipeline:`), like `api/sync-trace.ts` for sync. Release builds strip
 * `console`; the 2026-10-08 phone run saw two shared memos sit at "Queued" for about
 * 2 minutes and the log had nothing to say why.
 */
function trace(message: string): void {
  shareLog(`pipeline: ${message}`)
}

export async function runPipelineQueue(): Promise<void> {
  if (running) {
    trace('trigger: already running')
    // v0.31.1: every capture calls this, and mid-drain it used to no-op — so the
    // notification kept "· 2 more queued" while a third memo sat behind it. Recount
    // and relabel instead; the drain itself picks the new memo up on its next pass.
    void refreshQueueNotification()
    return
  }
  running = true
  cancelled = false
  armStopListener()
  emitActivity()
  trace('drain: start')

  let serviceStarted = false
  try {
    const db = await getDb()
    // Rows whose required model isn't downloaded are skipped for this whole run
    // (D8: the bubble offers setup instead of burning the auto-retry budget) —
    // tracked locally so the loop doesn't spin on the same un-processable row.
    const modelMissingFor = new Set<string>()
    for (;;) {
      if (cancelled) break

      // v0.30.6: the transcript is pushed as soon as Whisper finishes, so the desktop
      // often writes the title while this phone's draft of it is still queued. Once
      // it has, the drafting step is finished work — end it rather than spend 30–60 s
      // of CPU on a title the desktop will refuse (`db/pipelineSql.ts`). Every pass,
      // because a pull can land that title at any moment, including mid-queue.
      await supersedeDesktopTitledDrafts(db)

      const pending = (await listPendingPipeline(db)).filter((r) => !modelMissingFor.has(r.id))
      const row = pending[0]
      trace(row ? `pass: ${pending.length} pending, next ${row.id} ${row.stage}` : 'pass: nothing workable now')
      if (!row) {
        // Nothing workable *now*. Something may still be inside its backoff window,
        // and the service is already holding the process open — so wait for it
        // rather than handing the work back to "whenever the app is next opened",
        // which is the behaviour this phase removes.
        const wakeAt = await nextPipelineWakeAt(db)
        if (wakeAt === null) break
        const waitMs = wakeAt - nowMs()
        if (waitMs <= 0) continue
        if (waitMs > MAX_SLEEP_MS) {
          trace(`drain: next retry in ${Math.round(waitMs / 1000)} s, past the wait limit`)
          break
        }
        trace(`wait: next retry in ${Math.round(waitMs / 1000)} s`)
        // **Waited in slices, not in one go**, and the slice length is the whole
        // point. `running` is true for as long as this drain is alive, so every
        // other trigger — the post-recording one especially — no-ops while it is
        // parked. Sleeping the full two minutes would mean a memo recorded during
        // a backoff sits untouched until that unrelated row's timer expires, which
        // is a worse version of the starvation this phase exists to fix. Each slice
        // re-reads the queue, so a new capture is picked up within `WAIT_SLICE_MS`.
        await sleep(Math.min(waitMs, WAIT_SLICE_MS))
        continue
      }

      const { step } = parseStage(row.stage)
      // v0.31: `decode` needs no model itself, but it exists only to feed Whisper, so
      // it waits for Whisper too. Decoding without it would leave a WAV sitting on
      // disk for a transcription that cannot run.
      const modelReady = needsWhisper(step)
        ? isModelDownloaded(MODELS.whisperTurbo)
        : isModelDownloaded(MODELS.qwen3)
      if (!modelReady) {
        trace(`skip ${row.id}: model not downloaded`)
        modelMissingFor.add(row.id)
        continue
      }

      // v0.31: the shared file is the only copy of that audio on the phone. Gone means
      // terminal, on the first attempt, for the same reason as a missing WAV below.
      let sharedAudio: string | null = null
      if (step === 'decode') {
        sharedAudio = await sharedAudioPath(db, row.id)
        if (!sharedAudio) {
          await recordPipelineFailure(db, row.id, 'decode:failed', MISSING_SHARED_AUDIO_REASON, null)
          continue
        }
      }

      // A recording that is gone is terminal on the first attempt. Burning three
      // attempts and two backoffs on it is theatre, and worse than theatre: it puts
      // a row in the queue that looks like it is still being worked on.
      if (step === 'transcribe' && wavIsMissing(row.wavPath)) {
        await recordPipelineFailure(db, row.id, `${step}:failed`, MISSING_WAV_REASON, null)
        // And stop pointing at a file that is not there, so `hasWav` on the queue
        // row means what it says and the row menu stops offering a retry that can
        // only fast-fail again.
        await clearMissingWav(db, row.id)
        continue
      }

      if (!serviceStarted) {
        // Started on the first real row, not on entry: a drain that finds nothing to
        // do must not flash a notification.
        serviceStarted = startPipelineService(queueNotificationText(step, pending.length))
      } else {
        updatePipelineService(queueNotificationText(step, pending.length))
      }
      notificationStep = serviceStarted ? step : null

      currentMemoId = row.id
      emitActivity()
      await markPipelineStarted(db, row.id)

      // v0.31.1: every step has a deadline (`stepDeadlineMs`). A model call whose
      // promise never settles otherwise parks this loop for good, with `running` true
      // and the service and its notification up (seen on the test phone for 80+ min).
      const deadlineMs = stepDeadlineMs(step, row.durationMs)
      let timedOut = false
      const work = async (): Promise<void> => {
        if (step === 'decode') {
          // Written where the recorder writes its WAVs, and deleted after `transcribe`
          // like theirs. The shared file itself stays: it is the memo's attachment,
          // what plays in the Stream and what the desktop receives.
          MEMOS_DIR.create({ idempotent: true, intermediates: true })
          const wav = new File(MEMOS_DIR, `${row.id}.wav`)
          const durationMs = await decodeToWav(sharedAudio ?? '', wav.uri)
          await applyDecodedAudio(db, row.id, wav.uri, durationMs)
        } else if (step === 'transcribe') {
          // `wavIsMissing` already rejected a null path; this narrows it for TS.
          const wavPath = row.wavPath ?? ''
          // A shared voice note reaches here too: `decode` wrote its WAV and moved it on
          // to this step, so it is drafted by the same rule.
          const { transcript, audioCtx, segments } = await transcribeAudio(wavPath, { memoId: row.id })
          // v0.31.1: "*phone rings*" is Whisper saying it heard no words. Fail the
          // step with the desktop's wording rather than save it as the transcript.
          if (!isSpeech(transcript)) {
            throw new Error(
              transcript
                ? `no speech found in the recording (Whisper heard only "${transcript.slice(0, 80)}")`
                : 'no speech found in the recording',
            )
          }
          // v0.31.10 (ADR-0049): a shortened window makes this a draft, which the
          // desktop re-transcribes on the full window and replaces. The full window
          // (memos over 14 s) is final, as before.
          // v0.31.11 (ADR-0050): unless the mode is `phone`, where every transcript
          // this phone makes is final.
          // v0.31.20: from the memo, not from the setting. The setting may have changed
          // while this memo sat in the queue, and ADR-0050 says a mode change never
          // rewrites memos already captured.
          const transcriptBy = transcriptByAfterPhone(row.modeAtCapture, audioCtx)
          // v0.31.31 (ADR-0054): with its segments, so its lines can be tapped.
          await applyTranscript(db, row.id, wrapPlainText(transcript), transcriptBy, segments)
          try {
            // No `await`: expo-file-system's `File.delete()` is `(): void`, i.e.
            // synchronous. The await was on `undefined` and did nothing — the
            // try/catch is what makes this best-effort, and it still does, because
            // a synchronous throw is exactly what it catches.
            new File(wavPath).delete()
          } catch {
            // best-effort — a leftover WAV wastes space but never blocks the pipeline
          }
        } else {
          const contentText = await getContentText(db, row.id)
          const mold = await moldTranscript(contentText, { memoId: row.id })
          await applyMoldResult(db, row.id, mold)
        }
      }

      const stepStarted = nowMs()
      trace(`${step} ${row.id}: start`)
      try {
        await withDeadline(work(), deadlineMs, stepTimeoutReason(step, deadlineMs))
        trace(`${step} ${row.id}: done after ${nowMs() - stepStarted} ms`)
      } catch (e) {
        timedOut = e instanceof StepTimeoutError
        trace(`${step} ${row.id}: failed after ${nowMs() - stepStarted} ms: ${describeFailure(e)}`)
        const stage = nextStageOnFailure(row.stage)
        const delayMs = nextRetryDelayMs(parseStage(stage).attempts)
        await recordPipelineFailure(
          db,
          row.id,
          stage,
          describeFailure(e),
          delayMs > 0 ? nowMs() + delayMs : null,
        )
      } finally {
        currentMemoId = null
        emitActivity()
      }
      // The call it gave up on may still hold a model; loading the next one beside it
      // is how the phone gets killed for memory. End the drain; the `finally` below
      // stops the service, and the next trigger starts a fresh one.
      if (timedOut) break
    }
  } finally {
    // In a `finally` so a throw anywhere above — including from `getDb` — cannot
    // leave a foreground service and its wake lock running over a dead drain. That
    // is the one defect here that costs the user something whether or not they
    // notice it.
    if (serviceStarted) stopPipelineService()
    trace(cancelled ? 'drain: end (stopped)' : 'drain: end')
    notificationStep = null
    running = false
    currentMemoId = null
    emitActivity()
  }
}
