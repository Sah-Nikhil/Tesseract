// Pure derivation of an item's sync stage from the two `needs_push` flags —
// split out of the components (moldParse.ts pattern) so jest can cover it
// without touching op-sqlite.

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
  if (pendingCount > 0) {
    const base = `${pendingCount} pending`;
    return failed ? `${base} — sync failed, tap for details` : base;
  }
  if (lastSyncAt === null) return 'Not synced yet';
  if (failed) return 'Sync failed — tap for details';
  return `Synced · ${formatAgo(lastSyncAt, now ?? Date.now())}`;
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
