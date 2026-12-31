import { useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';

import { getLastSyncInfo, isSyncing, subscribeSyncActivity } from '@/api/sync';
import { getDb } from '@/db';
import { countPendingBreakdown } from '@/db/queries';
import { useSyncActivity } from '@/hooks/use-sync-activity';
import { onRunEnd } from '@/lib/local-refresh';
import { deriveSyncHealth } from '@/lib/sync-state';

export const SYNC_STATUS_QUERY_KEY = ['syncStatus'];

/** How the sync stands: running or not, how the last run ended, and what hasn't gone up. */
export function useSyncStatus() {
  const syncing = useSyncActivity();
  const qc = useQueryClient();
  // The end of a run is when all of it changes; the interval is for what changes in between.
  useEffect(
    () => subscribeSyncActivity(onRunEnd(isSyncing, () => void qc.invalidateQueries({ queryKey: SYNC_STATUS_QUERY_KEY }))),
    [qc],
  );
  const { data } = useQuery({
    queryKey: SYNC_STATUS_QUERY_KEY,
    queryFn: async () => {
      const [waiting, last] = await Promise.all([countPendingBreakdown(await getDb()), getLastSyncInfo()]);
      return { waiting, last };
    },
    refetchInterval: 8000, // cheap local reads
  });
  const waiting = data?.waiting ?? { objects: 0, attachments: 0, deletes: 0 };
  const last = data?.last ?? { at: null, status: null };
  // Before the first read there is nothing to report, and "not synced yet" would flash at every launch.
  const health = data
    ? deriveSyncHealth({
        syncing,
        pendingCount: waiting.objects + waiting.attachments + waiting.deletes,
        lastSyncAt: last.at,
        lastSyncStatus: last.status,
      })
    : 'ok';
  return { health, waiting, last };
}
