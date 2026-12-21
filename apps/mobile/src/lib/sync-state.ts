// Pure derivation of an item's sync stage from the two `needs_push` flags —
// split out of the components (moldParse.ts pattern) so jest can cover it
// without touching op-sqlite.

import { isSyncPausedStatus } from '@tesseract/shared';

/**
 * pending   — object row not yet on the desktop (`objects.needs_push=1`)
 * uploading — row pushed, attachment binary still queued (`attachments.needs_push=1`)
 * synced    — both flags clear; the object is on the desktop Inbox
 */
export type SyncState = 'pending' | 'uploading' | 'synced';

export function deriveSyncState(needsPush: boolean, attachmentPending: boolean): SyncState {
  if (needsPush) return 'pending';
  if (attachmentPending) return 'uploading';
  return 'synced';
}

export interface SyncStatusLineInput {
  pendingCount: number;
  lastSyncAt: number | null;
  lastSyncStatus: string | null; // 'ok' | error string | null (never synced)
  now?: number;
}

/** The Stream header's one-line summary. Pending work wins over the timestamp;
 * an error only annotates (the count already says something is stuck). */
export function formatSyncStatusLine({ pendingCount, lastSyncAt, lastSyncStatus, now }: SyncStatusLineInput): string {
  const failed = lastSyncStatus !== null && lastSyncStatus !== 'ok';
  // v0.37.1 round 10 (ADR-0059): the phone and desktop speak different sync protocols.
  const paused = isSyncPausedStatus(lastSyncStatus);
  if (pendingCount > 0) {
    const base = `${pendingCount} pending`;
    if (paused) return `${base} — update needed, tap for details`;
    return failed ? `${base} — sync failed, tap for details` : base;
  }
  if (paused) return 'Sync paused — update needed, tap for details';
  if (lastSyncAt === null) return 'Not synced yet';
  if (failed) return 'Sync failed — tap for details';
  return `Synced · ${formatAgo(lastSyncAt, now ?? Date.now())}`;
}

/**
 * What the Stream header's status dot shows (v0.19.3).
 *
 * `syncing` outranks everything: while a run is in flight the previous attempt's
 * error is stale, and reporting red over a sync that is at this moment fixing it is
 * the wrong story. After that, an error outranks a backlog — items pending *because*
 * sync is failing is one problem, not two. `pending` on its own is the benign case:
 * the last run succeeded and these were captured since, so they go on the next tick.
 */
export type SyncHealth = 'syncing' | 'failed' | 'paused' | 'pending' | 'ok' | 'never';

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
  if (lastSyncStatus !== null && lastSyncStatus !== 'ok') return 'failed';
  if (lastSyncAt === null) return 'never';
  if (pendingCount > 0) return 'pending';
  return 'ok';
}

/** One-word label for the detail sheet's heading. */
export function syncHealthLabel(health: SyncHealth): string {
  switch (health) {
    case 'syncing':
      return 'Syncing…';
    case 'failed':
      return 'Sync failed';
    case 'paused':
      return 'Update needed';
    case 'pending':
      return 'Waiting to sync';
    case 'ok':
      return 'Connected';
    case 'never':
      return 'Not synced yet';
  }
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
