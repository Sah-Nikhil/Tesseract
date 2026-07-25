// v0.16.1: one formatter for `TesseractObject.durationMs`, shared so a memo reads
// identically on the desktop card, the mobile Stream bubble and the Timeline row.
// Lives here rather than in either app's lib/ for the same reason `tokens.ts` does:
// two implementations of "how long is this memo" would drift.

/**
 * A memo's recorded length as a clock string — `0:07`, `1:42`, `1:05:30`.
 * Seconds are always two digits; the hour part appears only past an hour.
 * Returns `null` for null/undefined/negative/NaN input, so callers can render
 * nothing at all rather than a "0:00" that looks like a broken recording.
 */
export function formatDuration(ms: number | null | undefined): string | null {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return null;
  // Round rather than floor: a 6.7s memo reading "0:06" looks like a lost second.
  const total = Math.round(ms / 1000);
  const seconds = total % 60;
  const minutes = Math.floor(total / 60) % 60;
  const hours = Math.floor(total / 3600);
  const mm = hours > 0 ? String(minutes).padStart(2, '0') : String(minutes);
  const ss = String(seconds).padStart(2, '0');
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}
