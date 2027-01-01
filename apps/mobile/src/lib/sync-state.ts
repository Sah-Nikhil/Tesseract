// How the sync stands and how to say it. Pure, so jest can cover it without the database.

import { isSyncPausedStatus, SYNC_PAUSED_PREFIX } from '@tesseract/shared';

/**
 * What the status badge shows (v0.19.3; on the profile circle since v0.45.1).
 *
 * `syncing` outranks everything: while a run is in flight the previous attempt's
 * error is stale, and reporting red over a sync that is at this moment fixing it is
 * the wrong story. After that, an error outranks a backlog — items pending *because*
 * sync is failing is one problem, not two. `pending` on its own is the benign case:
 * the last run succeeded and these were captured since, so they go on the next tick.
 *
 * `away` (v0.45.1, the user, 2026-12-29): no desktop was found. A PC that is off is not a failure.
 */
export type SyncHealth = 'syncing' | 'failed' | 'away' | 'paused' | 'pending' | 'ok' | 'never';

/** The status of a run that found no desktop (`DesktopUnreachableError`), or got no answer from it any more
 *  (`api/client.ts`). With anything else that went wrong in the run, the text goes on and it is a failure. */
const AWAY =
  /^(Error: )?desktop unreachable \([^)]*\)$|^(TypeError: )?Network request failed$|^(Error: )?no answer from the desktop within \d+ s$/;

export interface SyncHealthInput {
  syncing: boolean;
  pendingCount: number;
  lastSyncAt: number | null;
  lastSyncStatus: string | null;
}

export function deriveSyncHealth({
  syncing,
  pendingCount,
  lastSyncAt,
  lastSyncStatus,
}: SyncHealthInput): SyncHealth {
  if (syncing) return 'syncing';
  // v0.37.1 round 10 (ADR-0059): paused until one device is updated. Not a failure: nothing
  // went wrong, and nothing waiting here is lost.
  if (isSyncPausedStatus(lastSyncStatus)) return 'paused';
  if (lastSyncStatus !== null && AWAY.test(lastSyncStatus)) return 'away';
  if (lastSyncStatus !== null && lastSyncStatus !== 'ok') return 'failed';
  if (lastSyncAt === null) return 'never';
  if (pendingCount > 0) return 'pending';
  return 'ok';
}

export function formatAgo(then: number, now: number): string {
  const s = Math.max(0, Math.floor((now - then) / 1000));
  if (s < 60) return 'just now';
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

/** v0.45.1: beside the desktop's name in the profile menu. */
export function syncLine(health: SyncHealth, lastSyncAt: number | null, now: number): string {
  switch (health) {
    case 'syncing':
      return 'Syncing…';
    case 'away':
      return 'Can’t be reached';
    case 'paused':
      return 'Sync is paused';
    case 'failed':
      return 'Sync failed';
    case 'never':
      return 'Not synced yet';
    case 'pending':
    case 'ok':
      return lastSyncAt === null ? 'Not synced yet' : `Synced ${formatAgo(lastSyncAt, now)}`;
  }
}

export interface Waiting {
  objects: number;
  attachments: number;
  deletes: number;
}

/** What hasn't reached the desktop, in words, or null when all of it has. */
export function waitingWords({ objects, attachments, deletes }: Waiting): string | null {
  const parts = (
    [
      [objects, 'capture', 'captures'],
      [attachments, 'file', 'files'],
      [deletes, 'delete', 'deletes'],
    ] as const
  )
    .filter(([n]) => n > 0)
    .map(([n, one, many]) => `${n} ${n === 1 ? one : many}`);
  if (parts.length < 2) return parts[0] ?? null;
  return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

export interface SyncNotice {
  title: string;
  text: string;
  /** The text is an error, word for word: the only diagnosis this phone has, so it can be copied. */
  error: boolean;
}

/** What is wrong and what is waiting, at the top of the profile menu. Null when there is nothing to say. */
export function syncNotice(health: SyncHealth, status: string | null, waiting: Waiting): SyncNotice | null {
  const words = waitingWords(waiting);
  if (health === 'failed') return { title: 'The last sync failed', text: status ?? '', error: true };
  if (health === 'paused') {
    const text = (status ?? '').slice(SYNC_PAUSED_PREFIX.length).trim();
    return { title: 'An update is needed', text: text.charAt(0).toUpperCase() + text.slice(1), error: false };
  }
  if (health === 'never') {
    return { title: 'Nothing has reached your desktop yet', text: 'Check that Tesseract is running there.', error: false };
  }
  if (health === 'away' && words) {
    return { title: 'Waiting to send', text: `${words}. Sent by itself when your desktop is back.`, error: false };
  }
  return null;
}
