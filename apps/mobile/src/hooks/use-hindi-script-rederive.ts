import { useEffect } from 'react';
import type { QueryClient } from '@tanstack/react-query';

import { getDb } from '@/db';
import { rederiveForScript } from '@/db/queries';
import { rederiveQueue } from '@/lib/rederive-queue';
import { hindiScriptStore } from '@/lib/hindi-script-store';
import { refreshLocalLists } from './use-refresh-local-lists';

/** The memo lists and the open memo that show transcripts (the memo screen's own keys). */
const TRANSCRIPT_KEYS = [['captureStream'], ['note'], ['search']];

/**
 * v0.37.1 (ADR-0060, 2026-12-10): when the Hindi script changes — chosen here, or adopted from
 * the desktop on a `/health` probe — show every Hindi memo in it (`rederiveTranscripts`) and read
 * the lists again. The pull does the same after each sync, so a change made while this screen
 * tree was not mounted (a headless drain) still lands. Best effort: a failure leaves memos in the
 * other script, shown as stored.
 */
export function useHindiScriptRederive(queryClient: QueryClient, enabled: boolean): void {
  useEffect(() => {
    if (!enabled) return undefined;
    let last = hindiScriptStore.get().value;
    return hindiScriptStore.subscribe(() => {
      const next = hindiScriptStore.get().value;
      if (next === last) return;
      last = next;
      // Fix round 1 (S6): the same queue as the sync's pass, so an older pass can never write
      // after this one; a full pass, which records the script it finished in.
      void rederiveQueue
        .run(async () => {
          const changed = await rederiveForScript(await getDb(), () => hindiScriptStore.get().value);
          if (changed === 0) return;
          refreshLocalLists(queryClient);
          TRANSCRIPT_KEYS.forEach((key) => void queryClient.invalidateQueries({ queryKey: key }));
        })
        .catch(() => {});
    });
  }, [queryClient, enabled]);
}
