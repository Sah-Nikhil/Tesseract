import { isSyncPausedStatus, SYNC_STATUS_OK, SYNC_STATUS_RUNNING } from "@tesseract/shared";

import type { Device } from "./api";

/**
 * v0.27 (ADR-0042) — what the desktop is entitled to say about a phone.
 *
 * Every value here comes from something the phone said about itself (`lastSyncAt`,
 * `lastSyncStatus`, the two pending counts) or from a channel it is holding open
 * right now (`connected`). Nothing is inferred from `lastSeenAt`, which is written by
 * the auth middleware, throttled to a minute, and cannot tell a pull from a health
 * probe — that is the whole reason this phase exists.
 *
 * The module also owns every device-time string on the desktop, so the Inbox pill and
 * Settings → Phone sync cannot describe the same fact in two different vocabularies.
 * They did before this: `Settings.tsx` said "last seen 14 min ago" where the phone's
 * own dot said "14m ago".
 */
export type DeviceLink =
  /** Phone sync is switched off, so nothing can reach this machine at all. */
  | "off"
  /** v0.30.2: Phone sync is on, but nothing is listening — the start failed and Rust
   *  is retrying. Every phone is unreachable, so no per-device state is true. */
  | "down"
  /** Phone sync is on, but no live device is paired. */
  | "unpaired"
  /** Paired and has never reported — including every phone paired before v0.27. */
  | "never"
  /** A run is in flight: the phone said so, and is still holding its channel. */
  | "syncing"
  /** The phone's last run ended with an error, in the phone's own words. */
  | "failed"
  /** v0.37.1 round 10 (ADR-0059): the phone and this desktop speak different sync protocols.
   *  Nothing is wrong with either; one of them needs updating, and the status says which. */
  | "paused"
  /** The phone has rows or binaries it has not managed to send yet. */
  | "pending"
  /** Nothing wrong was reported, but the report is old enough not to be a claim. */
  | "stale"
  /** The phone reported a clean run with nothing waiting. */
  | "ok";

/** The token each state paints with. Names, never hex — colour lives in `tokens.ts`. */
export type DeviceTone = "success" | "warn" | "info" | "destructive" | "muted-foreground";

/**
 * How recently a report has to have arrived for `'syncing'` to still mean "now".
 *
 * A phone that starts a run and is then backgrounded mid-flight leaves `'syncing'` on
 * its row with nothing to follow it, so the value is trusted only while the phone is
 * *also* holding its command channel — and, as a second belt, only this long.
 */
export const LIVE_WINDOW_MS = 120_000;

/**
 * D8: past this, an untroubled report stops being a claim.
 *
 * A stale all-clear is worse than no claim at all — it is the pill sitting green on
 * something the phone said this morning while the phone itself has been in a drawer
 * since. It does **not** soften a reported failure: "it has been a while" is not the
 * more useful of the two sentences.
 */
export const STALE_AFTER_MS = 3_600_000;

const TONES: Record<DeviceLink, DeviceTone> = {
  off: "muted-foreground",
  down: "destructive",
  unpaired: "muted-foreground",
  never: "muted-foreground",
  syncing: "info",
  failed: "destructive",
  paused: "warn",
  pending: "warn",
  stale: "warn",
  ok: "success",
};

/**
 * Which state wins when more than one phone is paired.
 *
 * Higher is louder. `never` sits below `pending`/`stale` because a phone that has told
 * us nothing is not a phone that has told us something is wrong, and `syncing` sits
 * below `never` because a run in progress is the one state that is actively resolving
 * itself.
 */
const SEVERITY: Record<DeviceLink, number> = {
  ok: 0,
  syncing: 1,
  never: 2,
  stale: 3,
  pending: 3,
  failed: 4,
  paused: 4,
  unpaired: 5,
  off: 6,
  down: 7,
};

/** The token a state paints with. The only way to ask — a second copy of this map is
 *  how the Inbox pill and the Settings row start disagreeing about one colour. */
export function toneFor(link: DeviceLink): DeviceTone {
  return TONES[link];
}

/** Live devices only — a revoked row explains history, it does not describe a link. */
export function liveDevices(devices: Device[]): Device[] {
  return devices.filter((d) => d.revokedAt === null);
}

/**
 * Which rows Settings → Phone sync shows, as a set of ids: only connected (live) phones.
 *
 * 2026-11-22, the user's rule: a disconnected (revoked) phone is no longer listed at all.
 * This replaces v0.30.3's "revoked rows fill the room left under `maxDevices`", which
 * showed a struck-through row beside a single live phone and read as a second device.
 * The revoked rows stay in the database (pairing history, `revoked_at` checks); the list
 * just doesn't draw them. `maxDevices` is no longer an input.
 */
export function visibleDeviceIds(devices: Device[]): Set<string> {
  return new Set(liveDevices(devices).map((d) => d.id));
}

function pendingCount(d: Device): number {
  return (d.pendingObjects ?? 0) + (d.pendingAttachments ?? 0);
}

/**
 * One phone's state.
 *
 * The order of the branches is the precedence, and it follows mobile's own
 * `deriveSyncHealth` and its reasons: a run in flight outranks a stale failure
 * (the run may be fixing it), a failure outranks the backlog it caused (one problem,
 * not two), and "never reported" outranks a backlog (a phone that has said nothing is
 * not "waiting", it is unknown).
 */
export function deviceLink(d: Device, now: number): DeviceLink {
  if (d.revokedAt !== null || d.lastSyncAt === null) return "never";

  const age = now - d.lastSyncAt;
  const status = d.lastSyncStatus ?? SYNC_STATUS_OK;

  if (status === SYNC_STATUS_RUNNING) {
    if (d.connected && age < LIVE_WINDOW_MS) return "syncing";
    // A run that began and never said how it ended. Fall through to what the phone
    // knew when it started, which is the most that can honestly be claimed — and
    // never treat it as a failure, because being backgrounded mid-sync is ordinary
    // phone behaviour rather than a fault.
  } else if (isSyncPausedStatus(status)) {
    // v0.37.1 round 10 (ADR-0059): written by this desktop's gate or reported by a phone that
    // knows the protocol. An update to make, not a failure.
    return "paused";
  } else if (status !== SYNC_STATUS_OK) {
    return "failed";
  }

  if (pendingCount(d) > 0) return "pending";
  // D8, applied last and only to the untroubled states above it.
  if (!d.connected && age > STALE_AFTER_MS) return "stale";
  return "ok";
}

export interface DeviceLinkInput {
  /** `VaultConfig.serverEnabled` — with Phone sync off, nothing else is a question. */
  serverEnabled: boolean;
  /** v0.30.2: `false` when Phone sync is on and the listener failed to bind.
   *  Optional so an unknown status reads as listening — an unanswered query must not
   *  paint the pill red. */
  listening?: boolean;
  devices: Device[];
  now: number;
}

export interface DeviceLinkState {
  link: DeviceLink;
  tone: DeviceTone;
  /** The device the state is about, when exactly one is responsible for it. */
  device: Device | null;
  /** How many live devices are paired, which is what turns a name into a count. */
  liveCount: number;
  label: string;
  /** Only `'syncing'` animates: a static blue dot is a static green dot at a glance. */
  pulse: boolean;
}

/** The whole pill, in one value. */
export function deriveDeviceLink({
  serverEnabled,
  listening = true,
  devices,
  now,
}: DeviceLinkInput): DeviceLinkState {
  if (!serverEnabled) return shell("off", null, 0, now);
  if (!listening) return shell("down", null, 0, now);

  const live = liveDevices(devices);
  if (live.length === 0) return shell("unpaired", null, 0, now);

  // The loudest state wins, and the device that produced it is the one the pill
  // names — otherwise a two-phone Vault would report a failure under the wrong name.
  let worst = live[0];
  let worstLink = deviceLink(worst, now);
  for (const d of live.slice(1)) {
    const link = deviceLink(d, now);
    if (SEVERITY[link] > SEVERITY[worstLink]) {
      worst = d;
      worstLink = link;
    }
  }
  return shell(worstLink, worst, live.length, now);
}

function shell(
  link: DeviceLink,
  device: Device | null,
  liveCount: number,
  now: number,
): DeviceLinkState {
  return {
    link,
    tone: TONES[link],
    device,
    liveCount,
    label: deviceLinkLabel(link, device, liveCount, now),
    pulse: link === "syncing",
  };
}

/**
 * The pill's one line.
 *
 * The subject is the device's own name when there is one phone, because `DeviceRow`
 * already exists so the user can answer "which of these is mine?" by renaming it —
 * the pill should use that answer rather than say "Mobile".
 */
function deviceLinkLabel(
  link: DeviceLink,
  device: Device | null,
  liveCount: number,
  now: number,
): string {
  if (link === "off") return "Phone sync off";
  if (link === "down") return "Phone sync can't start";
  if (link === "unpaired") return "No phone paired";
  const subject = liveCount > 1 ? `${liveCount} phones` : (device?.name ?? "Phone");
  return `${subject} · ${linkPhrase(link, device, now)}`;
}

/**
 * What is being said about the phone, without saying which phone.
 *
 * `off` and `unpaired` are unreachable in practice — `deviceLink` never returns them
 * and `deviceLinkLabel` answers both before it gets here — but the switch is total on
 * purpose, so a ninth state added to `DeviceLink` fails the typecheck rather than
 * quietly rendering nothing.
 */
export function linkPhrase(link: DeviceLink, device: Device | null, now: number): string {
  switch (link) {
    case "off":
      return "sync off";
    case "down":
      return "can't start";
    case "unpaired":
      return "not paired";
    case "never":
      return "never synced";
    case "syncing":
      return "syncing";
    case "failed":
      return "sync failed";
    case "paused":
      return "sync paused, update needed";
    case "pending": {
      const n = device ? pendingCount(device) : 0;
      return `${n} waiting`;
    }
    case "stale":
    case "ok":
      // `lastSyncAt` is non-null by construction here — `deviceLink` returns `never`
      // when it isn't — but the phrase has to be total, and "never synced" is the
      // only honest thing to say without one.
      return device?.lastSyncAt == null ? "never synced" : `synced ${formatAgo(device.lastSyncAt, now)}`;
  }
}

/**
 * v0.37.1 round 10 (review of round 10, finding 4): Settings → Phone sync's line for one phone.
 * A paused pair shows the whole sentence that says which device to update (the desktop's gate
 * or the phone wrote it); "sync failed" would send the user looking for a fault that isn't
 * there. Everything else is `linkPhrase`.
 */
export function deviceStatusLine(link: DeviceLink, device: Device | null, now: number): string {
  if (link === "paused" && device && isSyncPausedStatus(device.lastSyncStatus)) return device.lastSyncStatus ?? "";
  return linkPhrase(link, device, now);
}

/**
 * Relative time, worded exactly as the phone words it (`lib/sync-state.ts`'s
 * `formatAgo`). Two devices describing one instant differently is the confusion this
 * phase is meant to remove, not add to.
 *
 * Clamped at zero so clock skew reads as "just now" rather than a negative age.
 */
export function formatAgo(then: number, now: number): string {
  const s = Math.max(0, Math.floor((now - then) / 1000));
  if (s < 60) return "just now";
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

/**
 * v0.30.2: end an OS error message with a full stop before a sentence follows it.
 * `failed to bind …: … (os error 10048)` arrives unpunctuated from Rust, and without
 * this it ran straight into "Tesseract keeps retrying…" in the pill and in Settings.
 */
export function withStop(message: string): string {
  const trimmed = message.trimEnd();
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

/**
 * An absolute timestamp, for the pill's tooltip: when a device was paired. Moved here
 * from `Settings.tsx` so every device-time string has one home.
 *
 * Note what is deliberately *not* rendered this way. `lastSeenAt` is throttled to one
 * write a minute (`LAST_SEEN_THROTTLE_MS`), so the schema's own header forbids showing
 * a recent value as a precise time.
 */
export function fmtWhen(ms: number | null): string {
  if (ms == null) return "never";
  return new Date(ms).toLocaleString();
}

/**
 * The day a device was disconnected, for the Settings row ("disconnected Jul 15").
 * The row used to print `fmtWhen`'s full timestamp down to the second, which is
 * precision nobody reads in a list; the year appears only when it isn't this one.
 */
export function fmtDay(ms: number | null, now: number = Date.now()): string {
  if (ms == null) return "never";
  const d = new Date(ms);
  const sameYear = d.getFullYear() === new Date(now).getFullYear();
  return d.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
  });
}
