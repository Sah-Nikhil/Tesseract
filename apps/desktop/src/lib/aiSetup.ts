/**
 * One-tap AI setup (Windows): what the installer's status means on screen.
 *
 * Pure functions over `AiSetupStatus` (Rust's `ai/setup.rs`), so the wording and the
 * arithmetic have tests, plus the small store that carries first run's offer past the
 * moment FirstRun unmounts.
 */
import { useSyncExternalStore } from "react";
import type { AiSetupStatus } from "./api";
import { fmtMb } from "./modelDownloads";

/** Sizes from Rust are exact bytes; labels use the registry's decimal megabytes. */
export function fmtBytes(bytes: number): string {
  return fmtMb(bytes / 1_000_000);
}

export function isSetupRunning(s: AiSetupStatus | null | undefined): boolean {
  return !!s && (s.phase === "running" || s.phase === "stopping");
}

/** Everything the bundle needs is installed. Not "nothing left to download": a
 *  complete `.part` from a stopped run still has to be verified and moved in. */
export function isSetupComplete(s: AiSetupStatus | null | undefined): boolean {
  return (
    !!s &&
    s.items.length > 0 &&
    s.items.every((i) => i.state === "installed" || i.state === "done") &&
    !isSetupRunning(s)
  );
}

/** A `.part` from an earlier run (or a Stop) is waiting to be resumed. */
export function hasPartial(s: AiSetupStatus): boolean {
  return s.items.some((i) => i.state !== "installed" && i.state !== "done" && i.remaining < i.bytes);
}

/** Free space is known and too small for what is left. */
export function lacksSpace(s: AiSetupStatus): boolean {
  return s.freeBytes != null && s.freeBytes < s.neededBytes;
}

/** The start button: "Set up AI (6.4 GB)", "Resume setup (2.1 GB left)", "Retry (…)". */
export function setupActionLabel(s: AiSetupStatus): string {
  const size = fmtBytes(s.remainingBytes);
  if (s.phase === "failed") return `Retry (${size})`;
  if (s.phase === "stopped" || hasPartial(s)) return `Resume setup (${size} left)`;
  return `Set up AI (${size})`;
}

/** Percent of this run done, or null before anything is known. */
export function setupPct(s: AiSetupStatus): number | null {
  if (s.runTotal <= 0) return null;
  return Math.min(100, Math.round((s.runDownloaded / s.runTotal) * 100));
}

/** One line under the control: what is happening, or what went wrong. */
export function setupHint(s: AiSetupStatus): string | null {
  const current = s.items.find((i) => i.key === s.current);
  if (s.phase === "stopping") return "Stopping…";
  if (s.phase === "running") {
    const what = current
      ? current.state === "verifying"
        ? `Checking ${current.label}`
        : `Downloading ${current.label}`
      : "Starting";
    return `${what} · ${fmtBytes(s.runDownloaded)} of ${fmtBytes(s.runTotal)}`;
  }
  if (lacksSpace(s) && s.remainingBytes > 0)
    return `Needs ${fmtBytes(s.neededBytes)} free in the model folder; ${fmtBytes(s.freeBytes ?? 0)} available.`;
  const failed = s.items.filter((i) => i.state === "failed");
  if (failed.length > 0) {
    const first = failed[0];
    const more = failed.length > 1 ? ` (and ${failed.length - 1} more)` : "";
    return `${first.label}: ${first.error ?? "failed"}${more}`;
  }
  if (s.phase === "stopped") return "Stopped. Resume picks up where it left off.";
  return null;
}

/** What still needs downloading, for the first-run offer's description. */
export function missingSummary(s: AiSetupStatus): string {
  const missing = s.items.filter((i) => i.remaining > 0);
  const engines = missing.filter((i) => i.kind === "runtime").length;
  const models = missing.filter((i) => i.kind === "model").length;
  const parts: string[] = [];
  if (engines > 0) parts.push(engines === 1 ? "1 AI engine" : `${engines} AI engines`);
  if (models > 0) parts.push(models === 1 ? "1 model" : `${models} models`);
  return parts.join(" and ");
}

// --- First run's offer ---------------------------------------------------------
//
// FirstRun unmounts the moment `choose_vault` succeeds (App renders the main shell
// once the Vault exists), so an offer made there would vanish with it. FirstRun sets
// this flag before creating the Vault; App's `AiSetupOffer` reads it after. Module
// state, not localStorage: it is for this page load only, and a reload during first
// run simply leaves setup to Settings.

let offerPending = false;
const listeners = new Set<() => void>();

function notify() {
  for (const l of listeners) l();
}

export function requestAiSetupOffer(): void {
  offerPending = true;
  notify();
}

export function dismissAiSetupOffer(): void {
  offerPending = false;
  notify();
}

export function useAiSetupOfferPending(): boolean {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => offerPending,
  );
}
