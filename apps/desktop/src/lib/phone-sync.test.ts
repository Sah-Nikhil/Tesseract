import { describe, expect, test } from "bun:test";

import type { ServerStatus } from "./api";
import {
  NETWORK_PROFILE_PATH,
  RESET_IDENTITY_CONFIRM,
  devicePathLabel,
  firewallView,
  identityProblem,
  portHint,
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

  // Decided 2026-10-19 (user, after device run r7f): phones reach a direct path without
  // the rule, so Allow is optional and only speeds up the first sync.
  test("v0_32 a missing or turned-off rule offers Allow as optional", () => {
    const hint = "Phones sync directly. Allow makes the first sync after the phone app opens a little faster.";
    for (const state of ["missing", "disabled"] as const) {
      expect(firewallView(state)).toEqual({
        hint,
        tone: "muted",
        canAllow: true,
        tip: "Adds a rule for this app in Windows Firewall, for private networks only. Windows asks first.",
      });
    }
  });

  // D13 amended 2026-10-19: the rule is private-only, so on a Public network the row
  // says how to mark it Private instead of offering a rule that wouldn't apply.
  test("v0_32 a Public network gets the Windows setting, not Allow", () => {
    const v = firewallView("publicNetwork");
    expect(v?.hint).toBe(
      "Phones still sync. For a faster first sync at home, set this network to Private in Windows.",
    );
    expect(v?.canAllow).toBe(false);
    expect(v?.tip).toBe(NETWORK_PROFILE_PATH);
    expect(NETWORK_PROFILE_PATH).toContain("Network & internet");
    expect(NETWORK_PROFILE_PATH).toContain("Network profile type → Private");
  });

  // Decided 2026-10-19 (user, after review r5): Allow replaces a block rule for this app.
  test("v0_32 a block rule offers Allow, which replaces it", () => {
    const v = firewallView("blocked");
    expect(v?.hint).toBe("Phones sync directly. Allow replaces the rule that blocks this app, for a faster first sync.");
    expect(v?.canAllow).toBe(true);
    expect(v?.tip).toContain("the blocking one included");
  });

  // Review r6 (M1): a block rule Allow's delete might not remove gets no Allow, so no UAC
  // prompt that changes nothing.
  test("v0_32 a block rule Allow can't remove gets a calm line and no Allow", () => {
    const v = firewallView("blockedByRule");
    expect(v?.hint).toBe("Phones still sync. A rule in Windows Defender Firewall blocks this app.");
    expect(v?.tone).toBe("muted");
    expect(v?.canAllow).toBe(false);
    expect(v?.tip).toBe("Windows Defender Firewall with Advanced Security → Inbound Rules");
  });

  // Review r5 (M3): "Block all incoming connections", or a policy ignoring local rules.
  test("v0_32 Windows blocking all incoming connections gets no Allow", () => {
    const v = firewallView("inboundBlocked");
    expect(v?.hint).toBe("Phones still sync. Windows blocks all incoming connections on this network.");
    expect(v?.canAllow).toBe(false);
    expect(v?.tip).toContain("can't change it");
  });

  // Review r5 (M1): a domain network only is never judged as Private.
  test("v0_32 a work network gets a calm line and no Allow", () => {
    const v = firewallView("otherNetwork");
    expect(v?.hint).toBe("Phones still sync on this network.");
    expect(v?.canAllow).toBe(false);
    expect(v?.tip).toContain("work (domain) network");
  });

  test("v0_32 an unreadable firewall keeps Allow and puts the reason in the tooltip", () => {
    const v = firewallView({ unknown: "Windows Firewall couldn't be read: Access is denied" });
    expect(v).toEqual({
      hint: "Couldn't check Windows Firewall. Allow for a faster first sync after the phone app opens.",
      tone: "muted",
      canAllow: true,
      tip: "Windows Firewall couldn't be read: Access is denied.",
    });
  });

  // Phones sync in every state, directly or through the relay: nothing here is a warning,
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
