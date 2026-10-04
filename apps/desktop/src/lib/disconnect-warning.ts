import { SYNC_STATUS_RUNNING } from "@tesseract/shared";

import type { Device } from "./api";
import { LIVE_WINDOW_MS } from "./device-link";

/**
 * v0.31.15 — whether pressing Disconnect on a phone should warn first, and what to say.
 *
 * Revoking a phone mid-run cuts it off between two requests: whatever it had not sent
 * yet stays on the phone, unsynced, until it pairs again. The desktop knows about a
 * run only from the phone's own reports (ADR-0042): one with status `'syncing'` when a
 * run starts, one with the outcome when it ends, each carrying the push-queue counts.
 *
 * Only the report fields are read, never `connected` or `lastSeenAt`. `lastSyncAt` is
 * the desktop's own clock at the moment the report arrived (`handlers::sync_report`
 * stamps it), so comparing it with `now` has no phone-clock skew in it.
 */
export type DisconnectReport = Pick<
  Device,
  "lastSyncAt" | "lastSyncStatus" | "pendingObjects" | "pendingAttachments"
>;

/**
 * How long a `'syncing'` report is believed. The same 2 minutes the device row uses
 * before it stops saying "syncing" (`LIVE_WINDOW_MS`), so the row and this dialog
 * agree about one phone.
 *
 * Why a limit at all: a phone killed or swiped away mid-run never sends the end
 * report, and its row would say `'syncing'` forever. Why 2 minutes: an ordinary run is
 * seconds long, and a run long enough to outlive the window (a large upload) still
 * gets a warning below, because the start report carried the counts it set out to send.
 *
 * Unlike the row, this does not also require `connected`. A wrong "it is syncing"
 * costs one extra click; a missing one loses the user the rest of a run.
 */
export const RUNNING_REPORT_TRUST_MS = LIVE_WINDOW_MS;

export interface DisconnectWarning {
  /** `syncing`: a run is in flight. `pending`: the last report left items unsent. */
  kind: "syncing" | "pending";
  /** Items the last report said were waiting to upload (Objects + attachments). */
  pending: number;
  description: string;
  okLabel: string;
  cancelLabel: string;
}

function items(n: number): string {
  return n === 1 ? "1 item" : `${n} items`;
}

/** Null means "no warning": the caller keeps its ordinary confirm. */
export function disconnectWarning(report: DisconnectReport, now: number): DisconnectWarning | null {
  // Negative counts are floored in Rust (`record_sync_report`); floor here as well so a
  // malformed value can never cancel out a real one.
  const pending = Math.max(0, report.pendingObjects ?? 0) + Math.max(0, report.pendingAttachments ?? 0);

  const running =
    report.lastSyncStatus === SYNC_STATUS_RUNNING &&
    report.lastSyncAt !== null &&
    // A report stamped a moment "after" now (a negative age) counts as fresh.
    now - report.lastSyncAt < RUNNING_REPORT_TRUST_MS;

  if (running) {
    return {
      kind: "syncing",
      pending,
      description:
        "This phone is syncing right now. Disconnecting stops it; anything it hasn't sent stays on the phone until it pairs again.",
      okLabel: "Disconnect anyway",
      cancelLabel: "Wait",
    };
  }

  if (pending > 0) {
    return {
      kind: "pending",
      pending,
      description: `This phone still has ${items(pending)} waiting to upload. ${
        pending === 1 ? "It stays" : "They stay"
      } on the phone until it pairs again.`,
      okLabel: "Disconnect anyway",
      cancelLabel: "Cancel",
    };
  }

  return null;
}
