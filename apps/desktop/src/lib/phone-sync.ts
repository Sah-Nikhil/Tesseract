import type { DevicePath, FirewallState, ServerStatus } from "./api";
import type { ConfirmRequest } from "./confirm";
import { withStop } from "./device-link";

/**
 * v0.32 — the sentences Settings → Phone sync says about the encrypted phone connection
 * (ADR-0055): the desktop key's state (D6), the firewall rule (D13), the UDP port (D7)
 * and how each phone reaches this desktop. Pure, so each state has a test and no state
 * can fall through to a blank row.
 */

/** A colour from the token set, for a hint's text. */
export type HintTone = "success" | "warn" | "muted";

/**
 * D6: Phone sync is held back because of the desktop key, and what the user can do.
 * `null` when the key is fine (or nothing has been read yet).
 */
export interface IdentityProblem {
  /** Which command the action runs: `confirm_repair_after_restore` or
   *  `reset_desktop_identity`. */
  kind: "repair" | "reset";
  /** `destructive` when something is broken, `warn` when it is waiting for an answer. */
  tone: "destructive" | "warn";
  title: string;
  body: string;
  /** The reason Rust gave, shown under the body. */
  detail: string | null;
  actionLabel: string;
  confirm: ConfirmRequest;
}

/** The one confirmation for a new desktop key, whether asked for or forced. */
export const RESET_IDENTITY_CONFIRM: ConfirmRequest = {
  title: "Reset the desktop identity?",
  description:
    "This computer gets a new desktop key. Every phone is disconnected and must re-pair with a new pairing code. Their notes stay on the phones.",
  okLabel: "Reset and disconnect phones",
  danger: true,
};

export function identityProblem(status: ServerStatus | undefined): IdentityProblem | null {
  switch (status?.identityState) {
    case "needsRepairConfirmation":
      return {
        kind: "repair",
        tone: "warn",
        title: "This Vault was paired from another computer.",
        body: "Phone sync waits until you re-pair. That disconnects the phones this Vault remembers, and each one needs a new pairing code to sync with this computer.",
        detail: null,
        actionLabel: "Re-pair phones",
        confirm: {
          title: "Re-pair your phones?",
          description:
            "Every phone this Vault remembers is disconnected. Each needs a new pairing code to sync with this computer. Their notes stay on the phones.",
          okLabel: "Disconnect and re-pair",
          danger: true,
        },
      };
    case "unreadable":
      return {
        kind: "reset",
        tone: "destructive",
        title: "This desktop's key can't be read, so Phone sync won't start.",
        body: "Resetting the desktop identity makes a new key. Every phone must then re-pair.",
        detail: status.identityError ? `Reason: ${withStop(status.identityError)}` : null,
        actionLabel: "Reset desktop identity",
        confirm: RESET_IDENTITY_CONFIRM,
      };
    default:
      return null;
  }
}

/** D13: the "Direct connections" row. `null` hides the row (no Windows Firewall). */
export interface FirewallView {
  hint: string;
  tone: HintTone;
  /** Offer the Allow button, which raises one UAC prompt. */
  canAllow: boolean;
}

export function firewallView(state: FirewallState | undefined): FirewallView | null {
  if (state === undefined) return { hint: "Checking…", tone: "muted", canAllow: false };
  if (state === "notApplicable") return null;
  if (state === "allowed") {
    return { hint: "Allowed. Phones on the same network connect directly.", tone: "success", canAllow: false };
  }
  if (state === "missing") {
    return { hint: "Blocked by Windows Firewall. Phones sync through the relay instead.", tone: "warn", canAllow: true };
  }
  if (state === "disabled") {
    return {
      hint: "The firewall rule is turned off. Phones sync through the relay instead.",
      tone: "warn",
      canAllow: true,
    };
  }
  // `unknown`: the rule may well be there (a localised Windows prints labels the
  // parser can't read), but Allow is still the one way to make sure from here.
  return { hint: `Couldn't read Windows Firewall: ${withStop(state.unknown)}`, tone: "warn", canAllow: true };
}

/** D7: the Port row's hint, from what was actually bound. */
export function portHint(
  status: ServerStatus | undefined,
  serverPort: number,
): { text: string; tone: HintTone } | null {
  if (!status?.running || status.udpPort == null) return null;
  if (status.portFallback) {
    return {
      text: `Port ${serverPort} was taken, so Phone sync is using UDP ${status.udpPort} for now.`,
      tone: "warn",
    };
  }
  return { text: `Listening on UDP ${status.udpPort}.`, tone: "muted" };
}

/** How a phone's live connections reach this desktop, for its row. */
export function devicePathLabel(path: DevicePath | null): string | null {
  switch (path) {
    case "direct":
      return "direct";
    case "relay":
      return "via relay";
    case "mixed":
      return "direct and via relay";
    default:
      return null;
  }
}
