import { describe, expect, test } from "bun:test";

import type { ServerStatus } from "./api";
import {
  DIRECT_CONNECTIONS_PROMPT,
  NETWORK_PROFILE_PATH,
  RESET_IDENTITY_CONFIRM,
  devicePathLabel,
  firewallView,
  identityProblem,
  portHint,
  shouldAskDirectConnections,
} from "./phone-sync";

// v0.32 Stage B: what Settings → Phone sync says about the desktop key, the firewall
// rule and the UDP port. A state that maps to nothing would be a blank row, which on
// this pane reads as "fine".

function status(over: Partial<ServerStatus> = {}): ServerStatus {
  return {
    running: true,
    error: null,
    desktopKeyShort: "7C1E09B4",
    relayUrl: "https://euc1-1.relay.n0.iroh-canary.iroh.link./",
    udpPort: 7414,
    portFallback: false,
    identityState: "ready",
    identityError: null,
    ...over,
  };
}

describe("v0_32 identityProblem", () => {
  test("v0_32 a ready key, or no status yet, is not a problem", () => {
    expect(identityProblem(status())).toBeNull();
    expect(identityProblem(undefined)).toBeNull();
  });

  test("v0_32 a restored Vault asks to re-pair, through the repair command", () => {
    const p = identityProblem(status({ running: false, identityState: "needsRepairConfirmation" }));
    expect(p?.kind).toBe("repair");
    expect(p?.title).toBe("This Vault was paired from another computer.");
    expect(p?.confirm.danger).toBe(true);
    expect(p?.confirm.description).toContain("new pairing code");
  });

  test("v0_32 an unreadable key offers the reset, says every phone re-pairs, and gives the reason", () => {
    const p = identityProblem(
      status({ running: false, identityState: "unreadable", identityError: "DPAPI: the data is invalid" }),
    );
    expect(p?.kind).toBe("reset");
    expect(p?.tone).toBe("destructive");
    expect(p?.body).toContain("Every phone must then re-pair");
    expect(p?.detail).toBe("Reason: DPAPI: the data is invalid.");
    expect(p?.confirm).toBe(RESET_IDENTITY_CONFIRM);
    expect(RESET_IDENTITY_CONFIRM.description).toContain("must re-pair");
    expect(RESET_IDENTITY_CONFIRM.danger).toBe(true);
  });

  test("v0_32 an unreadable key with no reason shows no reason line", () => {
    expect(identityProblem(status({ identityState: "unreadable" }))?.detail).toBeNull();
  });
});

describe("v0_32 firewallView", () => {
  test("v0_32 allowed needs no button", () => {
    expect(firewallView("allowed")).toEqual({
      hint: "Phones connect directly on this network.",
      tone: "success",
      canAllow: false,
    });
  });

  test("v0_32 a missing or turned-off rule offers Allow, calmly", () => {
    const hint = "Phones sync through the relay. Allow direct connections for faster sync on this network.";
    for (const state of ["missing", "disabled"] as const) {
      expect(firewallView(state)).toEqual({ hint, tone: "muted", canAllow: true });
    }
  });

  // D13 amended 2026-10-19: the rule is private-only, so on a Public network the row
  // says how to mark it Private instead of offering a rule that wouldn't apply.
  test("v0_32 a Public network gets the Windows setting, not Allow", () => {
    const v = firewallView("publicNetwork");
    expect(v?.hint).toBe(
      "Phones sync through the relay. For faster sync at home, set this network to Private in Windows.",
    );
    expect(v?.canAllow).toBe(false);
    expect(v?.tip).toBe(NETWORK_PROFILE_PATH);
    expect(NETWORK_PROFILE_PATH).toContain("Network & internet");
    expect(NETWORK_PROFILE_PATH).toContain("Network profile type → Private");
  });

  // Decided 2026-10-19 (user, after review r5): Allow replaces a block rule for this app.
  test("v0_32 a block rule offers Allow, which replaces it", () => {
    const v = firewallView("blocked");
    expect(v?.hint).toBe("Phones sync through the relay. Allow direct connections to replace the rule that blocks them.");
    expect(v?.canAllow).toBe(true);
    expect(v?.tip).toContain("the blocking one included");
  });

  // Review r6 (M1): a block rule Allow's delete might not remove gets no Allow, so no UAC
  // prompt that changes nothing.
  test("v0_32 a block rule Allow can't remove gets a calm line and no Allow", () => {
    const v = firewallView("blockedByRule");
    expect(v?.hint).toBe("Phones sync through the relay. A rule in Windows Defender Firewall blocks this app.");
    expect(v?.tone).toBe("muted");
    expect(v?.canAllow).toBe(false);
    expect(v?.tip).toBe("Windows Defender Firewall with Advanced Security → Inbound Rules");
  });

  // Review r5 (M3): "Block all incoming connections", or a policy ignoring local rules.
  test("v0_32 Windows blocking all incoming connections gets no Allow", () => {
    const v = firewallView("inboundBlocked");
    expect(v?.hint).toBe("Phones sync through the relay. Windows blocks all incoming connections on this network.");
    expect(v?.canAllow).toBe(false);
    expect(v?.tip).toContain("can't change it");
  });

  // Review r5 (M1): a domain network only is never judged as Private.
  test("v0_32 a work network gets a calm line and no Allow", () => {
    const v = firewallView("otherNetwork");
    expect(v?.hint).toBe("Phones sync through the relay on this network.");
    expect(v?.canAllow).toBe(false);
    expect(v?.tip).toContain("work (domain) network");
  });

  test("v0_32 an unreadable firewall keeps Allow and puts the reason in the tooltip", () => {
    const v = firewallView({ unknown: "Windows Firewall couldn't be read: Access is denied" });
    expect(v).toEqual({
      hint: "Couldn't check Windows Firewall. Allow direct connections for faster sync.",
      tone: "muted",
      canAllow: true,
      tip: "Windows Firewall couldn't be read: Access is denied.",
    });
  });

  // Sync works through the relay in every state but allowed: nothing here is a warning,
  // and nothing says "Blocked by Windows Firewall" (user rule, 2026-10-19).
  test("v0_32 no firewall state is a warning", () => {
    const states = [
      "missing",
      "disabled",
      "publicNetwork",
      "blocked",
      "blockedByRule",
      "inboundBlocked",
      "otherNetwork",
      { unknown: "x" },
    ] as const;
    for (const state of states) {
      const v = firewallView(state);
      expect(v?.tone).toBe("muted");
      expect(v?.hint).not.toContain("Blocked by");
    }
  });

  test("v0_32 no Windows Firewall hides the row; a pending read says so", () => {
    expect(firewallView("notApplicable")).toBeNull();
    expect(firewallView(undefined)).toEqual({ hint: "Checking…", tone: "muted", canAllow: false });
  });
});

// D13, amended 2026-10-19: asked once, after a phone is approved, only when Allow helps.
describe("v0_32 shouldAskDirectConnections", () => {
  test("v0_32 asked when never shown and the private network has no rule (or a turned-off one)", () => {
    expect(shouldAskDirectConnections(false, "missing")).toBe(true);
    expect(shouldAskDirectConnections(false, "disabled")).toBe(true);
  });

  // Decided 2026-10-19 (user, after review r5): Allow replaces a block rule, so it helps.
  test("v0_32 asked when a block rule for this app wins", () => {
    expect(shouldAskDirectConnections(false, "blocked")).toBe(true);
    expect(shouldAskDirectConnections(true, "blocked")).toBe(false);
  });

  test("v0_32 never asked again once shown, whatever the firewall says", () => {
    expect(shouldAskDirectConnections(true, "missing")).toBe(false);
    expect(shouldAskDirectConnections(true, "disabled")).toBe(false);
  });

  test("v0_32 not asked before the settings are read", () => {
    expect(shouldAskDirectConnections(undefined, "missing")).toBe(false);
  });

  test("v0_32 not asked when Allow wouldn't help or isn't needed", () => {
    const states = [
      "allowed",
      "publicNetwork",
      "blockedByRule",
      "inboundBlocked",
      "otherNetwork",
      "notApplicable",
      { unknown: "x" },
      undefined,
    ] as const;
    for (const state of states) {
      expect(shouldAskDirectConnections(false, state)).toBe(false);
    }
  });

  test("v0_32 the question is calm and names its buttons", () => {
    expect(DIRECT_CONNECTIONS_PROMPT).toEqual({
      title: "Allow direct connections for faster sync?",
      description: "Phones sync either way, through the relay. Windows asks first.",
      okLabel: "Allow",
      cancelLabel: "Not now",
    });
    expect(DIRECT_CONNECTIONS_PROMPT.danger).toBeUndefined();
  });
});

describe("v0_32 portHint", () => {
  test("v0_32 the bound port, and a warning when the fixed port was taken", () => {
    expect(portHint(status(), 7414)).toEqual({ text: "Listening on UDP 7414.", tone: "muted" });
    expect(portHint(status({ udpPort: 53122, portFallback: true }), 7414)).toEqual({
      text: "Port 7414 was taken, so Phone sync is using UDP 53122 for now.",
      tone: "warn",
    });
  });

  test("v0_32 nothing while Phone sync isn't running", () => {
    expect(portHint(status({ running: false, udpPort: null }), 7414)).toBeNull();
    expect(portHint(status({ running: false, udpPort: 7414 }), 7414)).toBeNull();
    expect(portHint(undefined, 7414)).toBeNull();
  });
});

describe("v0_32 devicePathLabel", () => {
  test("v0_32 each path has a label; no live connection has none", () => {
    expect(devicePathLabel("direct")).toBe("direct");
    expect(devicePathLabel("relay")).toBe("via relay");
    expect(devicePathLabel("mixed")).toBe("direct and via relay");
    expect(devicePathLabel(null)).toBeNull();
  });
});
