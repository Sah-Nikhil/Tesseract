import { shareLog } from '@modules/share-intent';

/**
 * v0.31.14: one line per sync step, walk and failed request, to logcat.
 *
 * Release builds strip `console`, so until now a sync on the phone said nothing at all
 * beyond Last error, and the 2026-10-01 run that sat on "Syncing…" for 4+ minutes
 * left no trace of which await it was on. The share module's native `log` is the one
 * channel that survives a release build; `adb logcat -s TesseractShare` shows these
 * lines next to the share path's, each starting with `sync:`.
 */
export function syncTrace(message: string): void {
  shareLog(`sync: ${message}`);
}

/** Milliseconds since `start`, for a trace line. */
export function msSince(start: number): string {
  return `${Date.now() - start} ms`;
}
