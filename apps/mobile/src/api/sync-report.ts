import { api } from './client';
import { getDb } from '../db';
import { countPendingBreakdown } from '../db/queries';

/**
 * v0.27 (ADR-0042) D1: tell the desktop what this phone's queue actually looks like.
 *
 * Until now the desktop had `devices.last_seen_at` and nothing else — written by its
 * auth middleware, throttled to once a minute, and unable to tell a pull from a
 * health probe. It could never see `needs_push`, which is the thing a person means
 * when they ask whether their phone is synced. Only this device knows that, so this
 * device sends it.
 *
 * **Best-effort, always.** It runs after the sync it is reporting on has already
 * finished, so a failure here costs the desktop a stale pill and costs the user
 * nothing: no row is left unpushed, no cursor is left uncommitted. A report that
 * could fail the run would make a *reporting* feature able to break *syncing*, which
 * is a bad trade in every direction.
 *
 * It is sent on the failure path too, and that is the case that matters most — a run
 * that threw is exactly the run the desktop needs to be able to explain.
 */
export async function reportSyncOutcome(
  status: string,
  /** v0.37.1 round 12: the sync run's own client, bound to the pairing it started under, so a
   *  run's report never reaches a desktop paired since. */
  client: Pick<typeof api, 'sendSyncReport'> = api,
): Promise<void> {
  try {
    const db = await getDb();
    const pending = await countPendingBreakdown(db);
    await client.sendSyncReport({
      pendingObjects: pending.objects + pending.deletes,
      pendingAttachments: pending.attachments,
      status,
    });
  } catch {
    // Deliberately silent. The desktop is allowed not to know; a desktop older than
    // v0.27 answers 404 here, and turning that into a visible error on the phone
    // would be this phase breaking every build it is supposed to be compatible with.
  }
}
