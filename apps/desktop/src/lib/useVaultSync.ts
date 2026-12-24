import { useCallback, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import * as api from "./api";
import { requestLinkDrain } from "./linkDrain";
import { invalidateObjectViews, invalidateQueueViews } from "./queries";

/** run_sync's rejection while import placements still wait for review (v0.13 D9). */
const UNREVIEWED_IMPORTS_RE = /^UNREVIEWED_IMPORTS:(\d+)$/;

/** The one-line summary. `tray::sync_summary_line` words the same thing in Rust: change both. */
function syncSummary(s: Awaited<ReturnType<typeof api.runSync>>): string {
  const gen = s.generativeSkipped
    ? " · AI naming/tags skipped (model not installed)"
    : ` · ${s.named} named · ${s.tagged} tagged`;
  const cleaned = s.collectionsCleaned > 0 ? ` · ${s.collectionsCleaned} empty collection cleaned up` : "";
  // v0.19.5: the one number that says "this pass was blind to N cards". It is
  // NOT part of `loose`/`filed` — those only count what Sync could see — so it
  // goes last and only when non-zero, which is the state that needs explaining.
  const waiting = s.awaitingEmbedding > 0 ? ` · ${s.awaitingEmbedding} still waiting to be embedded` : "";
  return `${s.embedded} embedded · ${s.filed} filed · ${s.newClusters} new · ${s.loose} loose · ${s.pinnedUntouched} pinned untouched${gen}${cleaned}${waiting}`;
}

export interface VaultSync {
  syncing: boolean;
  sync: (allowUnreviewedImports?: boolean) => Promise<void>;
  /** How many import placements stopped the last Sync, while the question about them is open. */
  unreviewedImports: number | null;
  dismissGate: () => void;
}

/**
 * Sync, for every button that runs it: the Inbox toolbar, and since v0.42.1 the Graph's header
 * and the create bar. Held once in `App.tsx`, so leaving a screen loses neither "Syncing…" nor
 * the question about unreviewed imports.
 */
export function useVaultSync(): VaultSync {
  const qc = useQueryClient();
  const [syncing, setSyncing] = useState(false);
  const running = useRef(false);
  const [unreviewedImports, setUnreviewedImports] = useState<number | null>(null);

  const sync = useCallback(
    async (allowUnreviewedImports?: boolean) => {
      if (running.current) return;
      running.current = true;
      // v0.35 Amendment 3: Sync also drains the pending link-reconcile list (not awaited).
      void requestLinkDrain();
      setSyncing(true);
      try {
        toast(syncSummary(await api.runSync(allowUnreviewedImports)));
        invalidateObjectViews(qc);
      } catch (e) {
        // v0.13 D9: pending import-placement insights block Sync until reviewed or
        // explicitly overridden — every other error is only reported.
        const match = UNREVIEWED_IMPORTS_RE.exec(String(e));
        if (match) setUnreviewedImports(Number(match[1]));
        else toast(`Sync failed: ${String(e)}`);
      } finally {
        running.current = false;
        setSyncing(false);
        // v0.30: in `finally`. Sync drains the queue in step 1 and enqueues an Insights
        // scan in step 10, so the queue has moved whether the pass succeeded, failed
        // partway, or was refused by the import gate — a success-only invalidation would
        // leave the work pill stale in exactly the cases worth looking at it.
        invalidateQueueViews(qc);
      }
    },
    [qc],
  );
  const dismissGate = useCallback(() => setUnreviewedImports(null), []);
  return { syncing, sync, unreviewedImports, dismissGate };
}
