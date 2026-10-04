import type { RetagCancelled, RetagProgress, RetagQueued } from "./api";

/**
 * v0.31.23: a re-tag run, in words and numbers (plan `v0.31.23-retag-what-you-choose.md`).
 *
 * The run itself lives in Rust as its `suggest_tags` jobs (`sync::retag`), so it
 * survives leaving a screen and restarting the app. This file only says it: the bar's
 * percentage, the estimate before you start, and the toasts. Pure, so it has tests.
 *
 * Until v0.31.23 this held a "Rebuild AI tags is running" flag, because the rebuild was
 * one long promise that outlived the Settings screen. The progress query replaced it.
 */

const objects = (n: number) => `${n} ${n === 1 ? "Object" : "Objects"}`;

/** How full the bar is: finished jobs (done or failed) over the run's total. */
export function retagPercent(p: Pick<RetagProgress, "total" | "done" | "failed">): number {
  if (p.total <= 0) return 0;
  return Math.min(100, Math.floor(((p.done + p.failed) * 100) / p.total));
}

/** The bar's label: "Re-tagging · 40%". */
export function retagLabel(p: Pick<RetagProgress, "total" | "done" | "failed">): string {
  return `Re-tagging · ${retagPercent(p)}%`;
}

/** "about 13 min" for a run of `n` Objects at `secondsPerObject`. */
export function fmtEstimate(n: number, secondsPerObject: number): string {
  const secs = n * secondsPerObject;
  if (secs < 60) return "under a minute";
  const mins = Math.round(secs / 60);
  if (mins < 60) return `about ${mins} min`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m === 0 ? `about ${h} h` : `about ${h} h ${m} min`;
}

/** The dialog's line before you start: "212 Objects · about 13 min". */
export function previewLine(n: number, secondsPerObject: number): string {
  if (n === 0) return "Nothing to re-tag";
  return `${objects(n)} · ${fmtEstimate(n, secondsPerObject)}`;
}

/** Why a scope can come back empty, or leave named Objects out. */
const NOT_TAGGABLE = "pinned, not read yet, or in a Collection that takes no tag suggestions";

/** The toast after a run was started. */
export function startedMessage(q: RetagQueued): string {
  if (q.objects === 0) return `Nothing to re-tag: ${NOT_TAGGABLE}.`;
  const left = q.skipped > 0 ? ` ${objects(q.skipped)} left alone: ${NOT_TAGGABLE}.` : "";
  return `Re-tagging ${objects(q.objects)} in the background.${left}`;
}

/** The toast when a run ends on its own (exit criterion 7: it says how many). */
export function finishedMessage(p: Pick<RetagProgress, "done" | "failed">): string {
  const failed =
    p.failed > 0 ? ` ${p.failed} failed; Insights → Background work has the reason.` : "";
  return `Re-tagged ${objects(p.done)}.${failed}`;
}

/** The toast after Cancel: what is done stays done. */
export function cancelledMessage(c: RetagCancelled): string {
  return `Stopped. ${objects(c.done)} re-tagged; the other ${c.removed} keep their tags.`;
}

/**
 * The run that just ended on its own, seen between two polls: the run `prev` showed as
 * active is still the last run (`startedAt`) and has nothing left waiting. `null`
 * otherwise, including for a run that was cancelled (`wasCancelled`).
 */
export function runEnded(
  prev: RetagProgress | null | undefined,
  next: RetagProgress | null | undefined,
): RetagProgress | null {
  if (!prev?.active || !next || next.active || next.startedAt !== prev.startedAt) return null;
  if (wasCancelled(next.startedAt)) return null;
  return next;
}

// Cancel says what it did in its own toast; the end-of-run toast must not say it again.
const cancelled = new Set<number>();

export function markCancelled(startedAt: number): void {
  cancelled.add(startedAt);
}

export function wasCancelled(startedAt: number): boolean {
  return cancelled.has(startedAt);
}

/** "The generative model isn't installed", in the words Settings uses. */
export function startFailedMessage(err: unknown): string {
  const s = String(err);
  if (/not installed/i.test(s)) return "Re-tagging needs the Titles & tags model. Download it under Settings → AI models.";
  return `Couldn't start re-tagging: ${s}`;
}
