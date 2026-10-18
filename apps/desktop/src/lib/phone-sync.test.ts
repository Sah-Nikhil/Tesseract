import { describe, expect, test } from "bun:test";

import type { ServerStatus } from "./api";
import { RESET_IDENTITY_CONFIRM, devicePathLabel, firewallView, identityProblem, portHint } from "./phone-sync";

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
      hint: "Allowed. Phones on the same network connect directly.",
      tone: "success",
      canAllow: false,
    });
  });

  test("v0_32 missing and disabled offer Allow, each with its own sentence", () => {
    const missing = firewallView("missing");
    const disabled = firewallView("disabled");
    expect(missing?.canAllow).toBe(true);
    expect(disabled?.canAllow).toBe(true);
    expect(missing?.hint).toContain("Blocked by Windows Firewall");
    expect(disabled?.hint).toContain("turned off");
  });

  test("v0_32 unknown says why, and still offers Allow", () => {
    const v = firewallView({ unknown: "netsh exited with code 1" });
    expect(v?.hint).toBe("Couldn't read Windows Firewall: netsh exited with code 1.");
    expect(v?.canAllow).toBe(true);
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
