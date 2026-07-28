import { useSyncExternalStore } from 'react';

import { isSyncing, subscribeSyncActivity } from '@/api/sync';

/**
 * True while a sync run is in flight (v0.19.3).
 *
 * `runSync` already coalesces overlapping triggers into one promise; this just
 * exposes that promise's lifetime to the UI. Subscription rather than polling
 * because a sync frequently finishes inside a second — the status query's 4s
 * refetch would report "working" for approximately none of the runs it happens to
 * land on, which is worse than not showing the state at all.
 */
export function useSyncActivity(): boolean {
  return useSyncExternalStore(subscribeSyncActivity, isSyncing, isSyncing);
}
