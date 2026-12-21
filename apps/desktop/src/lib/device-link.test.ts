import { describe, expect, it } from "bun:test";

import type { Device } from "./api";
import {
  LIVE_WINDOW_MS,
  STALE_AFTER_MS,
  deriveDeviceLink,
  deviceLink,
  deviceStatusLine,
  linkPhrase,
  formatAgo,
  visibleDeviceIds,
  withStop,
} from "./device-link";

const NOW = 1_000_000_000;

/** A phone that has reported a clean run this second, holding its channel open. */
function phone(over: Partial<Device> = {}): Device {
  return {
    id: "d1",
    name: "Pixel 8",
    platform: "android",
    tokenPrefix: "abcdef",
    createdAt: NOW - 86_400_000,
    lastSeenAt: NOW,
    revokedAt: null,
    lastSyncAt: NOW,
    lastSyncStatus: "ok",
    pendingObjects: 0,
    pendingAttachments: 0,
    connected: true,
    ...over,
  };
}

describe("v0_27 deviceLink", () => {
  it("is `never` for a phone paired before v0.27, not a failure", () => {
    // The four columns are nullable with no backfill, so this is every existing
    // device on the first launch after the migration. Reading "has told us nothing"
    // as "told us it is broken" would paint the pill red for everyone on upgrade.
    const old = phone({
      lastSyncAt: null,
      lastSyncStatus: null,
      pendingObjects: null,
      pendingAttachments: null,
    });
    expect(deviceLink(old, NOW)).toBe("never");
  });

  it("reports the phone's own failure, and does not also report the backlog it caused", () => {
    const failing = phone({ lastSyncStatus: "Network request failed", pendingObjects: 4 });
    expect(deviceLink(failing, NOW)).toBe("failed");
  });

  it("counts objects and attachments together as one backlog", () => {
    expect(deviceLink(phone({ pendingObjects: 2, pendingAttachments: 1 }), NOW)).toBe("pending");
    expect(deviceLink(phone({ pendingObjects: 0, pendingAttachments: 1 }), NOW)).toBe("pending");
  });

  it("is `syncing` only while the phone is still on the other end of the channel", () => {
    const running = phone({ lastSyncStatus: "syncing" });
    expect(deviceLink(running, NOW)).toBe("syncing");

    // Backgrounded mid-run: the channel is gone, so `syncing` stops being a claim
    // about the present. It falls back to what the phone knew when it started —
    // never to a failure, because being backgrounded mid-sync is ordinary.
    expect(deviceLink({ ...running, connected: false }, NOW)).toBe("ok");
    expect(deviceLink({ ...running, connected: false, pendingObjects: 3 }, NOW)).toBe("pending");
  });

  it("stops trusting `syncing` once it is older than the live window", () => {
    const stuck = phone({ lastSyncStatus: "syncing", lastSyncAt: NOW - LIVE_WINDOW_MS - 1 });
    expect(deviceLink(stuck, NOW)).toBe("ok");
    expect(deviceLink({ ...stuck, lastSyncAt: NOW - LIVE_WINDOW_MS + 1 }, NOW)).toBe("syncing");
  });

  it("downgrades a stale all-clear to `stale`, but never softens a failure (D8)", () => {
    const quiet = phone({ connected: false, lastSyncAt: NOW - STALE_AFTER_MS - 1 });
    expect(deviceLink(quiet, NOW)).toBe("stale");

    // Well inside the window it is still a claim worth making.
    expect(deviceLink({ ...quiet, lastSyncAt: NOW - STALE_AFTER_MS + 1 }, NOW)).toBe("ok");

    // The override is applied after the precedence above it, not before: "it has
    // been a while" is the less useful of the two sentences.
    const oldFailure = { ...quiet, lastSyncStatus: "Network request failed" };
    expect(deviceLink(oldFailure, NOW)).toBe("failed");
  });

  it("does not call a connected phone stale, however long ago it last synced", () => {
    // It is holding a channel open right now. An hour with nothing to sync is an
    // hour of nothing happening, which is not a thing to warn about.
    const idle = phone({ connected: true, lastSyncAt: NOW - STALE_AFTER_MS * 5 });
    expect(deviceLink(idle, NOW)).toBe("ok");
  });
});

describe("v0_36 the device list shows connected phones only", () => {
  const live = (id: string) => phone({ id, revokedAt: null });
  const gone = (id: string, at: number) => phone({ id, revokedAt: at });

  it("v0_36 one live and one disconnected: only the live one shows", () => {
    expect([...visibleDeviceIds([live("a"), gone("x", 5)])]).toEqual(["a"]);
  });

  it("v0_36 every live phone shows, however many", () => {
    expect([...visibleDeviceIds([live("a"), live("b"), live("c"), gone("x", 5)])].sort()).toEqual(["a", "b", "c"]);
  });

  it("v0_36 nothing but disconnected phones: an empty list", () => {
    expect(visibleDeviceIds([gone("old", 1), gone("new", 9)]).size).toBe(0);
  });
});

describe("v0_30_2 a listener that failed to start", () => {
  it("outranks every device state, because no phone can reach it", () => {
    const s = deriveDeviceLink({
      serverEnabled: true,
      listening: false,
      devices: [phone({ connected: true })],
      now: NOW,
    });
    expect(s.link).toBe("down");
    expect(s.label).toBe("Phone sync can't start");
    expect(s.tone).toBe("destructive");
  });

  it("still says off when the user switched it off", () => {
    const s = deriveDeviceLink({ serverEnabled: false, listening: false, devices: [], now: NOW });
    expect(s.link).toBe("off");
  });

  it("punctuates an OS error before a sentence follows it, and never twice", () => {
    expect(withStop("failed to bind 1.2.3.4:7414: in use (os error 10048)")).toBe(
      "failed to bind 1.2.3.4:7414: in use (os error 10048).",
    );
    expect(withStop("No Tailscale address was detected.")).toBe("No Tailscale address was detected.");
    expect(withStop("trailing space  ")).toBe("trailing space.");
  });

  it("treats an unknown status as listening, so a slow query never paints red", () => {
    const s = deriveDeviceLink({ serverEnabled: true, devices: [phone()], now: NOW });
    expect(s.link).toBe("ok");
  });
});

describe("v0_27 deriveDeviceLink", () => {
  it("says the server is off before it says anything about devices", () => {
    const s = deriveDeviceLink({ serverEnabled: false, devices: [phone()], now: NOW });
    expect(s.link).toBe("off");
    expect(s.label).toBe("Phone sync off");
    expect(s.tone).toBe("muted-foreground");
  });

  it("ignores revoked rows when deciding whether anything is paired", () => {
    const revoked = phone({ revokedAt: NOW - 1000 });
    const s = deriveDeviceLink({ serverEnabled: true, devices: [revoked], now: NOW });
    expect(s.link).toBe("unpaired");
    expect(s.label).toBe("No phone paired");
  });

  it("names the phone, because the user renamed it so they could", () => {
    const s = deriveDeviceLink({ serverEnabled: true, devices: [phone()], now: NOW });
    expect(s.link).toBe("ok");
    expect(s.label).toBe("Pixel 8 · synced just now");
    expect(s.tone).toBe("success");
    expect(s.pulse).toBe(false);
  });

  it("takes the loudest state across devices, and names the phone responsible", () => {
    const fine = phone({ id: "a", name: "Pixel 8" });
    const broken = phone({ id: "b", name: "iPhone", lastSyncStatus: "Network request failed" });
    const s = deriveDeviceLink({ serverEnabled: true, devices: [fine, broken], now: NOW });

    expect(s.link).toBe("failed");
    expect(s.device?.id).toBe("b");
    // Two phones, so the subject is the count — but the state is still the one
    // phone's, which is why `device` still points at it for the popover.
    expect(s.label).toBe("2 phones · sync failed");
  });

  it("prefers a backlog over a phone that has never reported", () => {
    const silent = phone({ id: "a", lastSyncAt: null, lastSyncStatus: null });
    const waiting = phone({ id: "b", pendingObjects: 3 });
    const s = deriveDeviceLink({ serverEnabled: true, devices: [silent, waiting], now: NOW });
    expect(s.link).toBe("pending");
    expect(s.label).toBe("2 phones · 3 waiting");
  });

  it("pulses only while syncing", () => {
    const s = deriveDeviceLink({
      serverEnabled: true,
      devices: [phone({ lastSyncStatus: "syncing" })],
      now: NOW,
    });
    expect(s.pulse).toBe(true);
    expect(s.tone).toBe("info");
    expect(s.label).toBe("Pixel 8 · syncing");
  });
});

describe("v0_27 formatAgo", () => {
  it("words an instant exactly as the phone words it", () => {
    expect(formatAgo(NOW, NOW)).toBe("just now");
    expect(formatAgo(NOW - 59_000, NOW)).toBe("just now");
    expect(formatAgo(NOW - 60_000, NOW)).toBe("1m ago");
    expect(formatAgo(NOW - 3_600_000, NOW)).toBe("1h ago");
    expect(formatAgo(NOW - 86_400_000 * 3, NOW)).toBe("3d ago");
  });

  it("reads a future timestamp as `just now` rather than a negative age", () => {
    expect(formatAgo(NOW + 10_000, NOW)).toBe("just now");
  });
});

// v0.37.1 round 10 (review of round 10, finding 4): a phone on another sync protocol. The gate
// writes the sentence on its row (`server::compat::device_status`), and Settings → Phone sync
// showed "sync failed" over it, which says nothing about which device to update.
describe("v0_37_1 a paused phone says which device to update", () => {
  const sentence =
    "Sync paused: update Tesseract on this phone. It is older than this desktop. Its unsynced changes stay on the phone until it is updated.";
  it("v0_37_1 is paused, amber, and its row shows the update instruction in full", () => {
    const d = phone({ lastSyncStatus: sentence, pendingObjects: 4 });
    expect(deviceLink(d, NOW)).toBe("paused");
    expect(deviceStatusLine("paused", d, NOW)).toBe(sentence);
    expect(linkPhrase("paused", d, NOW)).toBe("sync paused, update needed");
    const pill = deriveDeviceLink({ serverEnabled: true, devices: [d], now: NOW });
    expect(pill.tone).toBe("warn");
    expect(pill.label).toBe("Pixel 8 · sync paused, update needed");
    // A phone's own wording (it names the desktop) is paused too.
    const own = phone({ lastSyncStatus: "Sync paused: update Tesseract on Studio. It is older than this phone. Your unsynced changes stay on this phone and sync once both match." });
    expect(deviceStatusLine(deviceLink(own, NOW), own, NOW)).toContain("update Tesseract on Studio");
  });
  it("v0_37_1 a real failure is still a failure, worded as before", () => {
    const d = phone({ lastSyncStatus: "Error: API error 426" });
    expect(deviceLink(d, NOW)).toBe("failed");
    expect(deviceStatusLine("failed", d, NOW)).toBe("sync failed");
  });
});
