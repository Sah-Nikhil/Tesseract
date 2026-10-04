import { finishShareTask, shareLog } from '@modules/share-intent';

import { describeFailure } from '@/ai/pipelineStage';
import { runSync } from '@/api/sync';

import { withDeadline } from './deadline';
import { drainShareInbox } from './share-drain';

/** Must equal `ShareDrainTaskService.TASK_KEY`. */
export const SHARE_TASK_KEY = 'TesseractShareDrain';

/** How long the task waits for its sync. Android froze the process about 9 s into a
 *  task on the phone (2026-09-28), and a frozen task keeps its wake lock, so the task
 *  must end before that. A sync to a reachable desktop took under 1 s. */
export const SHARE_SYNC_DEADLINE_MS = 6_000;

/**
 * v0.31 (ADR-0048, D3 "Send right away"): the headless task `ShareActivity` starts
 * after a share. Drain first (local, milliseconds), then sync, for at most
 * `SHARE_SYNC_DEADLINE_MS`. A sync still running then (a desktop that is off makes it
 * try Tailscale, the LAN and mDNS in turn) is left to finish if the process lives, and
 * otherwise the next sync trigger pushes the rows: they carry `needs_push`, so nothing is
 * lost either way.
 *
 * Every step logs through `shareLog`, because release builds strip `console` and
 * `adb logcat -s TesseractShare` is the only way to watch this run.
 */
export async function shareDrainTask(data: { reason?: string } | undefined): Promise<void> {
  const started = Date.now();
  shareLog(`task: start (${data?.reason ?? 'unknown'})`);
  try {
    const drained = await drainShareInbox();
    shareLog(`task: drain done after ${Date.now() - started} ms`);
    if (drained.drained > 0) {
      const outcome = await withDeadline(runSync(), SHARE_SYNC_DEADLINE_MS);
      if (!outcome.done) {
        shareLog(`task: sync still running after ${SHARE_SYNC_DEADLINE_MS} ms; ending the task anyway`);
      } else {
        const sync = outcome.value;
        shareLog(
          `task: sync pushed ${sync.pushed}, attachments ${sync.attachmentsPushed}, pulled ${sync.pulled}` +
            (sync.errors.length > 0 ? `, errors: ${sync.errors.join('; ')}` : ''),
        );
      }
    }
  } catch (e) {
    shareLog(`task: failed: ${describeFailure(e)}`);
  } finally {
    // Always, success or not: the service holds a wake lock until this runs.
    shareLog(`task: end after ${Date.now() - started} ms, service stopped=${finishShareTask()}`);
  }
}
