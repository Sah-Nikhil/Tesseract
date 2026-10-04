import { describe, expect, it } from "bun:test";

import { RUNNING_REPORT_TRUST_MS, disconnectWarning, type DisconnectReport } from "./disconnect-warning";

const NOW = 1_000_000_000;

/** A clean report that arrived this second. */
function report(over: Partial<DisconnectReport> = {}): DisconnectReport {
  return {
    lastSyncAt: NOW,
    lastSyncStatus: "ok",
    pendingObjects: 0,
    pendingAttachments: 0,
    ...over,
  };
}

describe("v0_31_15 disconnectWarning", () => {
  it("says nothing for a clean report, so Disconnect keeps its ordinary confirm", () => {
    expect(disconnectWarning(report(), NOW)).toBeNull();
  });

  it("says nothing for a phone that has never reported", () => {
    const never = report({ lastSyncAt: null, lastSyncStatus: null, pendingObjects: null, pendingAttachments: null });
    expect(disconnectWarning(never, NOW)).toBeNull();
  });

  it("warns that a fresh running report means the phone is syncing now", () => {
    const w = disconnectWarning(report({ lastSyncStatus: "syncing", lastSyncAt: NOW - 30_000 }), NOW);
    expect(w?.kind).toBe("syncing");
    expect(w?.description).toBe(
      "This phone is syncing right now. Disconnecting stops it; anything it hasn't sent stays on the phone until it pairs again.",
    );
    expect(w?.cancelLabel).toBe("Wait");
    expect(w?.okLabel).toBe("Disconnect anyway");
  });

  it("stops believing a running report once it is older than the trust window", () => {
    // A phone killed mid-run never sends the end report.
    expect(RUNNING_REPORT_TRUST_MS).toBe(120_000);
    const justInside = report({ lastSyncStatus: "syncing", lastSyncAt: NOW - RUNNING_REPORT_TRUST_MS + 1 });
    const atTheEdge = report({ lastSyncStatus: "syncing", lastSyncAt: NOW - RUNNING_REPORT_TRUST_MS });
    expect(disconnectWarning(justInside, NOW)?.kind).toBe("syncing");
    expect(disconnectWarning(atTheEdge, NOW)).toBeNull();
    expect(disconnectWarning(report({ lastSyncStatus: "syncing", lastSyncAt: NOW - 3_600_000 }), NOW)).toBeNull();
  });

  it("treats a running report stamped slightly in the future as fresh", () => {
    const ahead = report({ lastSyncStatus: "syncing", lastSyncAt: NOW + 5_000 });
    expect(disconnectWarning(ahead, NOW)?.kind).toBe("syncing");
  });

  it("falls back to the pending count when a stale running report had items to send", () => {
    const w = disconnectWarning(
      report({ lastSyncStatus: "syncing", lastSyncAt: NOW - 10 * 60_000, pendingObjects: 2, pendingAttachments: 1 }),
      NOW,
    );
    expect(w?.kind).toBe("pending");
    expect(w?.pending).toBe(3);
  });

  it("warns, more softly, when the last report left items waiting, and names the count", () => {
    const w = disconnectWarning(report({ pendingObjects: 4, pendingAttachments: 3 }), NOW);
    expect(w?.kind).toBe("pending");
    expect(w?.pending).toBe(7);
    expect(w?.description).toBe("This phone still has 7 items waiting to upload. They stay on the phone until it pairs again.");
    expect(w?.cancelLabel).toBe("Cancel");
    expect(w?.okLabel).toBe("Disconnect anyway");
  });

  it("uses the singular for one waiting item", () => {
    const w = disconnectWarning(report({ pendingAttachments: 1 }), NOW);
    expect(w?.description).toBe("This phone still has 1 item waiting to upload. It stays on the phone until it pairs again.");
  });

  it("warns about waiting items after a failed run too", () => {
    const w = disconnectWarning(report({ lastSyncStatus: "Network request failed", pendingObjects: 2 }), NOW);
    expect(w?.kind).toBe("pending");
  });

  it("never lets a negative count cancel out a real one", () => {
    const w = disconnectWarning(report({ pendingObjects: -5, pendingAttachments: 2 }), NOW);
    expect(w?.pending).toBe(2);
  });

  it("names the pending count on a syncing warning as well", () => {
    const w = disconnectWarning(report({ lastSyncStatus: "syncing", pendingObjects: 5 }), NOW);
    expect(w?.kind).toBe("syncing");
    expect(w?.pending).toBe(5);
  });
});
