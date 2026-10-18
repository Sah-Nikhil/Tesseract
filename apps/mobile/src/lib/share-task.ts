import { finishShareTask, shareLog } from '@modules/share-intent';

import { describeFailure } from '@/ai/pipelineStage';
import { runSync as runSyncCore } from '@/api/sync';
import { ensureIrohStarted } from '@/api/iroh-fetch';

import { withDeadline } from './deadline';
import { drainShareInbox } from './share-drain';

/** Must equal `ShareDrainTaskService.TASK_KEY`. */
export const SHARE_TASK_KEY = 'TesseractShareDrain';

/** How long the task waits for its sync. Android froze the process about 9 s into a
 *  task on the phone (2026-09-28), and a frozen task keeps its wake lock, so the task
 *  must end before that. A sync to a reachable desktop took under 1 s. */
export const SHARE_SYNC_DEADLINE_MS = 6_000;

async function runSync() {
  await ensureIrohStarted();
  return runSyncCore();
}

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
    const drainDone = Date.now();
    shareLog(`task: drain done after ${drainDone - started} ms`);
    if (drained.drained > 0) {
      const outcome = await withDeadline(runSync(), SHARE_SYNC_DEADLINE_MS);
      if (!outcome.done) {
        // A late finish still shows: the sync's own `sync: run N done after …` line.
        shareLog(`task: sync still running after ${SHARE_SYNC_DEADLINE_MS} ms; ending the task anyway`);
      } else {
        const sync = outcome.value;
        // v0.32 Stage A gate A4: timed from the drain, where the deadline starts, so
        // this number is the p95 deadline metric. Share intent → sync done is read from
        // logcat timestamps instead: the share sheet's `share: onCreate` line to this
        // one. (`share: saved` comes after the file copy and the user's tap, so time
        // from it leaves those out; record that dwell separately.)
        shareLog(
          `task: sync done ${Date.now() - drainDone} ms after the drain (${Date.now() - started} ms after start), ` +
            `pushed ${sync.pushed}, attachments ${sync.attachmentsPushed}, pulled ${sync.pulled}` +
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
