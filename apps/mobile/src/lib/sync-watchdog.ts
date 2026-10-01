// v0.31.14: a sync run that stops making progress is abandoned, so it can never hold
// the phone's one sync slot for good. Pure, for jest; `api/sync.ts` holds the state.
//
// On 2026-10-01 an offline run sat on "Syncing…" for 4+ minutes and every later
// trigger (the 60 s tick, a capture, Disconnect's "Sync first") joined it instead of
// starting a new one, because `runSync` coalesces into the run in flight. Each step
// already has its own limit; this is the backstop for a step that has none, or a
// wait nobody thought of.

/** No step marked for this long ends the run. Above the longest single step that
 *  makes no mark of its own: a 30 s Object page, and a walk (3 s probe, 5 s mDNS). */
export const SYNC_STALL_MS = 90_000;

/** How often the watch looks. */
export const SYNC_WATCH_INTERVAL_MS = 5_000;

export interface SyncProgress {
  /** When the run last marked a step (ms epoch). */
  at: number;
  /** The step it marked, for the error and the trace. */
  step: string;
  /** A file is being sent or fetched. Exempt: a transfer has no time limit on purpose
   *  (a 190 MB video on a slow link), and the native client ends one whose connection
   *  stalls for 60 s by itself. */
  transferring: boolean;
}

export function syncStalled(progress: SyncProgress, now: number, limitMs = SYNC_STALL_MS): boolean {
  return !progress.transferring && now - progress.at >= limitMs;
}

/** Thrown into the run's caller when the watch gives up on it. Its message is what
 *  Last error shows. */
export class SyncStalledError extends Error {
  constructor(step: string, limitMs = SYNC_STALL_MS) {
    super(`sync stopped: no progress for ${Math.round(limitMs / 1000)} s (at ${step})`);
  }
}

export function isSyncStalled(e: unknown): e is SyncStalledError {
  return e instanceof SyncStalledError;
}
