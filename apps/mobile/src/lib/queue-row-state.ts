import { parseStage, stageLabel } from '@/ai/pipelineStage';

// What one row of `/transcription-queue` says. Moved out of the screen in v0.31.1 so
// jest can reach it (the screen imports op-sqlite through `@/db`).

/** The fields `rowState` reads from `db/queries.ts`'s `PipelineQueueRow`. */
export interface QueueRowFields {
  stage: string;
  error: string | null;
  nextAt: number | null;
  startedAt: number | null;
}

export interface RowState {
  /** What the row is doing, in words. */
  status: string;
  /** Whether that status is a failure — drives the colour and the retry action. */
  failed: boolean;
  /** The reason, when there is one to show. */
  reason: string | null;
}

export function waitLabel(nextAt: number, now: number): string {
  const seconds = Math.max(0, Math.ceil((nextAt - now) / 1000));
  if (seconds >= 60) return `Retrying in ${Math.ceil(seconds / 60)} min`;
  return `Retrying in ${seconds}s`;
}

export function rowState(row: QueueRowFields, working: boolean, queueRunning: boolean, now: number): RowState {
  const parsed = parseStage(row.stage);
  const label = stageLabel(parsed.step);
  const attempt = parsed.attempts > 0 ? ` · attempt ${parsed.attempts + 1}` : '';

  // v0.31.1: the reason stays while a retry runs. It went blank for the ~50 s of each
  // attempt and came back after, so the one moment the user watches a retry was the
  // one moment the screen forgot why it was retrying. Only success clears it (ADR-0030).
  if (working) return { status: `${label}…${attempt}`, failed: false, reason: row.error };

  if (parsed.failed) {
    return {
      status: `${label} failed`,
      failed: true,
      // ADR-0030's fallback for a row that failed before the reason column existed.
      // "No reason" and "reason not recorded" are different claims and the screen
      // must not make the first one.
      reason: row.error ?? 'Reason not recorded.',
    };
  }

  if (row.nextAt !== null && row.nextAt > now) {
    return { status: waitLabel(row.nextAt, now), failed: false, reason: row.error };
  }

  // `pipeline_started_at` is stamped at the top of a stage and cleared when the stage
  // ends — so a row that still carries one while the queue is NOT running is a stage
  // that was interrupted: the app was killed, or Android froze the process, part-way
  // through. That is the exact condition this whole phase is about, and saying
  // "Queued" for it would hide the one case worth naming. It is not a failure and
  // needs no action: `pending_pipeline` is persisted, so the next drain picks it up
  // at the same stage.
  if (!queueRunning && row.startedAt !== null) {
    return { status: `${label} was interrupted — will resume`, failed: false, reason: row.error };
  }

  return { status: `Queued for ${label.toLowerCase()}${attempt}`, failed: false, reason: row.error };
}
