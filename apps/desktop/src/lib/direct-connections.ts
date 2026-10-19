import type { QueryClient } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { toast } from "sonner";
import * as api from "./api";
import { withStop } from "./device-link";

/** What Allow needs from the app; a test passes stand-ins. */
export interface DirectConnectionsDeps {
  firewallAllow: () => Promise<api.FirewallState>;
  toastError: (message: string) => void;
}

/**
 * Settings → Phone sync's Allow, over `deps`. One at a time (review r5, L3): a second
 * click while one runs gets the running one's promise, so the row can't raise a second
 * UAC prompt. The flag lives here rather than in the row's state so it survives the row
 * remounting (leaving the pane, or Phone sync turning on) while the prompt is open.
 *
 * Decided 2026-10-19 (user, after device run r7f): there is no question after a phone is
 * approved. Phones reach a direct path without the rule; Allow only makes the first sync
 * after the phone app opens about a second faster, so it is an optional extra on the row.
 */
export function directConnections(deps: DirectConnectionsDeps) {
  let allowing: Promise<void> | null = null;
  const listeners = new Set<() => void>();
  const emit = () => {
    for (const fn of listeners) fn();
  };

  /**
   * v0.32 D13: Allow — this program's firewall rule, elevated (one UAC prompt), then the
   * rule read again. Rust picks what Allow deletes from the state it reads (a block rule
   * for this program is replaced). Declining the prompt answers with the state read again,
   * so there is no toast; either way the row re-reads.
   */
  async function allowOnce(qc: QueryClient): Promise<void> {
    try {
      qc.setQueryData(["firewall-state"], await deps.firewallAllow());
    } catch (e) {
      deps.toastError(`Couldn't add the firewall rule: ${withStop(String(e))}`);
    } finally {
      await qc.invalidateQueries({ queryKey: ["firewall-state"] });
    }
  }

  function allow(qc: QueryClient): Promise<void> {
    if (!allowing) {
      allowing = allowOnce(qc).finally(() => {
        allowing = null;
        emit();
      });
      emit();
    }
    return allowing;
  }

  return {
    allow,
    isAllowing: () => allowing !== null,
    subscribe: (fn: () => void) => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
  };
}

const app = directConnections({
  firewallAllow: api.firewallAllow,
  toastError: (message) => toast.error(message),
});

export const allowDirectConnections = app.allow;

/** Whether an Allow is waiting on its UAC prompt. */
export function useAllowingDirectConnections(): boolean {
  return useSyncExternalStore(app.subscribe, app.isAllowing);
}
