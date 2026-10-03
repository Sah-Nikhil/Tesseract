import { useEffect } from 'react';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';

import { isSyncing, subscribeSyncActivity } from '@/api/sync';
import { LOCAL_LIST_QUERY_KEYS, onRunEnd } from '@/lib/local-refresh';

/** v0.31.17: read every local list again (`lib/local-refresh.ts`). Only the lists a
 *  mounted screen shows are fetched; the rest are marked stale. */
export function refreshLocalLists(qc: QueryClient): void {
  LOCAL_LIST_QUERY_KEYS.forEach((key) => {
    void qc.invalidateQueries({ queryKey: key });
  });
}

/** v0.31.17: refresh the local lists each time a sync run ends, pulled rows or not. */
export function useRefreshAfterSync(): void {
  const qc = useQueryClient();
  useEffect(() => subscribeSyncActivity(onRunEnd(isSyncing, () => refreshLocalLists(qc))), [qc]);
}
