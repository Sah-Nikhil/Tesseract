import type { TimingsCancelled, TimingsPreview, TimingsProgress } from "./api";

/**
 * v0.31.31 (ADR-0054): a run that finds timings for older memos, in words and numbers.
 * The run lives in Rust as its `segment_memo` jobs (`memo_timings`), like a re-tag run;
 * this file only says it. Pure, so it has tests.
 */

const memos = (n: number) => `${n} ${n === 1 ? "memo" : "memos"}`;

/** "about 3 min", "under a minute". */
export function fmtSeconds(secs: number): string {
  if (secs < 60) return "under a minute";
  const mins = Math.round(secs / 60);
  if (mins < 60) return `about ${mins} min`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m === 0 ? `about ${h} h` : `about ${h} h ${m} min`;
}

/** The dialog's line: "12 memos · 41 min of audio · about 6 min". */
export function timingsPreviewLine(p: TimingsPreview): string {
  if (p.memos === 0) return "Every memo that can have timings has them";
  const audioMins = Math.max(1, Math.round(p.audioSeconds / 60));
  return `${memos(p.memos)} · ${audioMins} min of audio · ${fmtSeconds(p.estimatedSeconds)}`;
}

/** How full the bar is: every finished job (timed, skipped or failed) over the total. */
export function timingsPercent(p: Pick<TimingsProgress, "total" | "timed" | "skipped" | "failed">): number {
  if (p.total <= 0) return 0;
  return Math.min(100, Math.floor(((p.timed + p.skipped + p.failed) * 100) / p.total));
}

export function timingsLabel(p: Pick<TimingsProgress, "total" | "timed" | "skipped" | "failed">): string {
  return `Finding timings · ${timingsPercent(p)}%`;
}

/** The toast when a run ends on its own. Skips are expected (a re-run that heard other
 *  words), failures are not and point at Background work. */
export function timingsFinishedMessage(p: Pick<TimingsProgress, "timed" | "skipped" | "failed">): string {
  const skipped = p.skipped > 0 ? ` ${memos(p.skipped)} left without: the words didn't match closely enough.` : "";
  const failed = p.failed > 0 ? ` ${p.failed} failed; Insights → Background work has the reason.` : "";
  return `Timings found for ${memos(p.timed)}.${skipped}${failed}`;
}

export function timingsCancelledMessage(c: TimingsCancelled): string {
  return `Stopped. ${memos(c.timed)} got timings; ${c.removed} not reached.`;
}

/** "The audio slot isn't installed", in Settings' words. */
export function timingsStartFailedMessage(err: unknown): string {
  const s = String(err);
  if (/transcription|whisper|engine|model/i.test(s) && /not|missing|install/i.test(s)) {
    return "Finding timings needs the transcription model. Download it under Settings → AI models.";
  }
  return `Couldn't start: ${s}`;
}
