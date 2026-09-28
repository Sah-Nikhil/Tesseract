import { finishShareTask, shareLog } from '@modules/share-intent';

import { describeFailure } from '@/ai/pipelineStage';
import { runSync } from '@/api/sync';

import { drainShareInbox } from './share-drain';

/** Must equal `ShareDrainTaskService.TASK_KEY`. */
export const SHARE_TASK_KEY = 'TesseractShareDrain';

/**
 * v0.31 (ADR-0048, D3 "Send right away"): the headless task `ShareActivity` starts
 * after a share. Drain first (local, milliseconds), then sync. If Android kills the
 * task during the sync, nothing is lost: the drained rows carry `needs_push` and the
 * next sync trigger pushes them.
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
      const sync = await runSync();
      shareLog(
        `task: sync pushed ${sync.pushed}, attachments ${sync.attachmentsPushed}, pulled ${sync.pulled}` +
          (sync.errors.length > 0 ? `, errors: ${sync.errors.join('; ')}` : ''),
      );
    }
  } catch (e) {
    shareLog(`task: failed: ${describeFailure(e)}`);
  } finally {
    // Always, success or not: the service holds a wake lock until this runs.
    shareLog(`task: end after ${Date.now() - started} ms, service stopped=${finishShareTask()}`);
  }
}
