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
  /** More detail on hover (`title=`), so the hint stays one line. */
  tip?: string;
}

/** Where Windows 11 keeps a network's Public / Private switch. */
export const NETWORK_PROFILE_PATH =
  "Windows Settings → Network & internet → Wi-Fi (or Ethernet) → your network → Network profile type → Private";

/**
 * Where Allow is offered it is optional (decided 2026-10-19, user, after device run r7f):
 * the desktop's own outbound UDP opens Windows' stateful firewall for the phone's replies,
 * so phones reach a direct path without the rule. The rule only makes the first sync after
 * the phone app opens go direct at once, about a second sooner.
 */
const DIRECT_ALLOW = "Phones sync directly. Allow makes the first sync after the phone app opens a little faster.";

/** What Allow does, on hover, so the hint stays one line. */
const ALLOW_TIP = "Adds a rule for this app in Windows Firewall, for private networks only. Windows asks first.";

/**
 * Phones sync in every state, directly or through the relay, so none of them is an error:
 * the row is a calm hint in the muted tone, never a warning (privacy and security never at
 * the cost of friction, user 2026-10-19).
 */
export function firewallView(state: FirewallState | undefined): FirewallView | null {
  if (state === undefined) return { hint: "Checking…", tone: "muted", canAllow: false };
  if (state === "notApplicable") return null;
  if (state === "allowed") {
    return { hint: "Phones connect directly on this network.", tone: "success", canAllow: false };
  }
  // A missing and a turned-off rule read the same: Allow fixes both.
  if (state === "missing" || state === "disabled") {
    return { hint: DIRECT_ALLOW, tone: "muted", canAllow: true, tip: ALLOW_TIP };
  }
  if (state === "publicNetwork") {
    // D13 amended 2026-10-19: the rule stays private-only, so Allow would add a rule that
    // doesn't apply here. Marking the network Private is the fix.
    return {
      hint: "Phones still sync. For a faster first sync at home, set this network to Private in Windows.",
      tone: "muted",
      canAllow: false,
      tip: NETWORK_PROFILE_PATH,
    };
  }
  if (state === "blocked") {
    // Windows lets a block rule win over any allow. Decided 2026-10-19 (user, after review
    // r5): Allow replaces it. Most come from dismissing Windows' own firewall pop-up.
    return {
      hint: "Phones sync directly. Allow replaces the rule that blocks this app, for a faster first sync.",
      tone: "muted",
      canAllow: true,
      tip: "Allow removes this app's incoming UDP rules in Windows Firewall, the blocking one included, and adds one for private networks.",
    };
  }
  if (state === "blockedByRule") {
    // A block rule Allow's delete might not remove (any protocol, a path spelled another
    // way, or one Allow already failed to replace): no Allow, so no UAC prompt that changes
    // nothing (review r6, M1). The rule is the user's or an admin's to change.
    return {
      hint: "Phones still sync. A rule in Windows Defender Firewall blocks this app.",
      tone: "muted",
      canAllow: false,
      tip: "Windows Defender Firewall with Advanced Security → Inbound Rules",
    };
  }
  if (state === "inboundBlocked") {
    // "Block all incoming connections", or a policy that ignores rules made on this PC:
    // no rule can fix it, so no Allow (review r5, M3).
    return {
      hint: "Phones still sync. Windows blocks all incoming connections on this network.",
      tone: "muted",
      canAllow: false,
      tip: "Set in Windows Security → Firewall & network protection, or by your organisation's policy. An app's rule can't change it.",
    };
  }
  if (state === "otherNetwork") {
    // A domain (work) network only: the rule is private-only and the network's policy
    // decides, so nothing to offer (review r5, M1).
    return {
      hint: "Phones still sync on this network.",
      tone: "muted",
      canAllow: false,
      tip: "This is a work (domain) network, so its policy decides what can connect.",
    };
  }
  // `unknown`: the rule may well be there, but Allow is still the one way to make sure
  // from here. The reason goes in the tooltip.
  return {
    hint: "Couldn't check Windows Firewall. Allow for a faster first sync after the phone app opens.",
    tone: "muted",
    canAllow: true,
    tip: withStop(state.unknown),
  };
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
