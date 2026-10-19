import type { QueryClient } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { toast } from "sonner";
import * as api from "./api";
import { confirmAction, type ConfirmRequest } from "./confirm";
import { withStop } from "./device-link";
import { DIRECT_CONNECTIONS_PROMPT, shouldAskDirectConnections } from "./phone-sync";

/** What Allow and the first-phone question need from the app; a test passes stand-ins. */
export interface DirectConnectionsDeps {
  getSettings: () => Promise<Pick<api.VaultConfig, "directConnectionsPromptShown">>;
  firewallState: () => Promise<api.FirewallState>;
  updateSettings: (patch: { directConnectionsPromptShown: boolean }) => Promise<unknown>;
  firewallAllow: () => Promise<api.FirewallState>;
  confirm: (request: ConfirmRequest) => Promise<boolean>;
  toastError: (message: string) => void;
}

/**
 * Allow and the question, over `deps`. Each is one at a time (review r5, L3): a second
 * call while one runs gets the running one's promise, so two quick approvals ask once,
 * and the Settings row's Allow (disabled through `isAllowing`) can't raise a second UAC
 * prompt while the question's is open.
 */
export function directConnections(deps: DirectConnectionsDeps) {
  let allowing: Promise<void> | null = null;
  let offering: Promise<void> | null = null;
  const listeners = new Set<() => void>();
  const emit = () => {
    for (const fn of listeners) fn();
  };

  /**
   * v0.32 D13: Allow — this program's firewall rule, elevated (one UAC prompt), then the
   * rule read again. Rust picks what Allow deletes from the state it reads (a block rule
   * for this program is replaced). Declining the prompt answers with the state read again,
   * so there is no toast; either way the row re-reads. Used by the Settings row and by the
   * first-phone question, so the two can't drift.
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

  /**
   * v0.32 D13, amended 2026-10-19 (user): right after a phone is approved, ask once
   * whether to allow direct connections, when that would help (`shouldAskDirectConnections`).
   * The installer no longer adds the rule, so this is where most people meet it; Settings
   * keeps the Allow button for later.
   *
   * The flag is written **before** the question shows: shown means asked, whatever the
   * answer, including Esc. An approval where Allow can't help shows nothing and leaves the
   * flag unspent (decided 2026-10-19, after review r5). If the write fails the question is
   * skipped rather than risk asking again on the next approval.
   */
  async function offerOnce(qc: QueryClient): Promise<void> {
    let promptShown: boolean | undefined;
    let state: api.FirewallState | undefined;
    try {
      // Both read fresh: the firewall can change outside the app, and the flag may have
      // been set by an approval a moment ago.
      [promptShown, state] = await Promise.all([
        deps.getSettings().then((cfg) => cfg.directConnectionsPromptShown),
        deps.firewallState(),
      ]);
    } catch (e) {
      console.error("offerDirectConnections: couldn't read the settings or the firewall", e);
      return;
    }
    qc.setQueryData(["firewall-state"], state);
    if (!shouldAskDirectConnections(promptShown, state)) return;
    try {
      await deps.updateSettings({ directConnectionsPromptShown: true });
    } catch (e) {
      console.error("offerDirectConnections: couldn't record the question", e);
      return;
    }
    void qc.invalidateQueries({ queryKey: ["settings"] });
    if (await deps.confirm(DIRECT_CONNECTIONS_PROMPT)) await allow(qc);
  }

  function offer(qc: QueryClient): Promise<void> {
    offering ??= offerOnce(qc).finally(() => {
      offering = null;
    });
    return offering;
  }

  return {
    allow,
    offer,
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
  getSettings: api.getSettings,
  firewallState: api.firewallState,
  updateSettings: api.updateSettings,
  firewallAllow: api.firewallAllow,
  confirm: confirmAction,
  toastError: (message) => toast.error(message),
});

export const allowDirectConnections = app.allow;
export const offerDirectConnections = app.offer;

/** Whether an Allow is waiting on its UAC prompt, from the row or from the question. */
export function useAllowingDirectConnections(): boolean {
  return useSyncExternalStore(app.subscribe, app.isAllowing);
}
