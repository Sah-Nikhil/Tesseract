import { AnotherVaultError, UnauthorizedError, WrongDesktopKeyError } from './connection-errors';
import { connectionFailureMessage, type ProbeResult } from './pairing-payload';

// Reachability belief and shared dial for the pinned desktop key.
/** Short, so a desktop that comes back is found by the next run (every 60 s) and the
 *  command channel's 15 s reconnect is barely delayed. */
export const UNREACHABLE_HOLD_MS = 10_000;

export interface UnreachableMark {
  /** Which pairing the walk failed for — a new pairing must not inherit the verdict. */
  key: string;
  at: number;
}

/** Address hints can refresh without changing this pairing's reachability identity. */
export function pairingKey(p: {
  desktopEndpointId: string;
  vaultId: string;
}): string {
  return `${p.desktopEndpointId}|${p.vaultId}`;
}

export function stillUnreachable(mark: UnreachableMark | null, key: string, now: number): boolean {
  return mark !== null && mark.key === key && now - mark.at < UNREACHABLE_HOLD_MS;
}

// v0.31.8: the 2026-09-30 phone still spent ~150 s on an offline run, because the walk
// above never ran: `request` reused the address cached while online, and a sync request
// had no timeout at all (React Native's Android HTTP client sets none), so the first one
// hung until Android gave up on the connect.

/** A failed dial ends the current sync run without repeated attempts. */
export class DesktopUnreachableError extends Error {
  constructor(message = connectionFailureMessage('unreachable')) {
    super(message);
  }
}

export function isDesktopUnreachable(e: unknown): e is DesktopUnreachableError {
  return e instanceof DesktopUnreachableError;
}

/** D11's four sentences, one per way the paired desktop can't be used. */
const CONNECTION_FAILURE_SENTENCES: readonly string[] = (
  ['unreachable', 'unauthorized', 'another-vault', 'wrong-key'] as const
).map(connectionFailureMessage);

/**
 * One of D11's four connection failures: no desktop answered, it no longer knows this
 * Device, it is on another Vault, or the peer isn't the paired desktop. Known by class
 * (`lib/connection-errors.ts`, review r9 L1), or, for one rethrown as a plain `Error`, by
 * the sentence it carries. Every later request in a run fails the same way, so a run ends
 * at the first one.
 */
export function isConnectionFailure(e: unknown): e is Error {
  return (
    isDesktopUnreachable(e) ||
    e instanceof UnauthorizedError ||
    e instanceof AnotherVaultError ||
    e instanceof WrongDesktopKeyError ||
    (e instanceof Error && CONNECTION_FAILURE_SENTENCES.includes(e.message))
  );
}

/**
 * What a failed run stores as its status (the sync sheet's Last error). A connection
 * failure is D11's sentence alone, without `String(e)`'s "Error: " in front (Stage B
 * device runs, finding 3 and r7d); anything else keeps its error's name, the only clue
 * the phone has to what threw.
 */
export function syncFailureText(e: unknown): string {
  return isConnectionFailure(e) ? e.message : String(e);
}

/**
 * The whole status of a run that threw `e`, after the failures it caught and went on
 * from (`swallowed`, each `"<step>: <error>"`). Those follow as "(also: …)", except, when
 * `e` is a connection failure, the ones that are a connection failure too: they are the
 * same sentence again (device run r7d: "… Re-pair to continue. (also: tags: Error: …
 * Re-pair to continue.; collections: …)"). A different failure still shows, because it is
 * the only record of what else went wrong.
 */
export function syncFailureStatus(e: unknown, swallowed: readonly string[]): string {
  const also = isConnectionFailure(e)
    ? swallowed.filter((line) => !CONNECTION_FAILURE_SENTENCES.some((sentence) => line.endsWith(sentence)))
    : swallowed;
  return also.length > 0 ? `${syncFailureText(e)} (also: ${also.join('; ')})` : syncFailureText(e);
}

/** A small JSON call (a push, tags, Collections, the sync report, a tombstone page). */
export const REQUEST_TIMEOUT_MS = 10_000;
/** A page of up to 500 Objects: the first sync of a big Vault over a slow link. */
export const PAGE_TIMEOUT_MS = 30_000;
/** The `/health` check of the cached address at the start of a run. */
export const ROUTE_CHECK_TIMEOUT_MS = 3_000;

/**
 * How long `request` waits for a response, or null for no limit.
 *
 * - A caller's own `signal` (the command channel's parked poll) wins: its wait is the
 *   point, and it is cancelled from outside.
 * - A file transfer has no limit: a photo or memo over a slow link can legitimately take
 *   longer than any number picked here, and a stale route is caught before it by the
 *   run's route check and by the small calls around it.
 * - `null` asks for no limit; a number is used as given; anything else gets the default.
 */
export function requestTimeoutMs(init?: {
  timeoutMs?: number | null;
  signal?: unknown;
  rawBody?: unknown;
}): number | null {
  if (init?.signal) return null;
  if (init?.timeoutMs === null) return null;
  if (typeof init?.timeoutMs === 'number') return init.timeoutMs;
  if (init?.rawBody !== undefined) return null;
  return REQUEST_TIMEOUT_MS;
}

/**
 * v0.31.14: one walk of the transports at a time. Before, every request that arrived
 * while a walk was running started its own (the Stream's 4 s media query asks once
 * per photo or memo, all at once), each with its own probe and its own mDNS scan, and
 * the scans share one native module, so one walk's `stop()` ended another's scan.
 * A caller that arrives during a walk for the same pairing now waits for that walk's
 * answer. A walk for another pairing (a re-pair mid-walk) starts fresh.
 */
export function createSharedWalk<T>(): (key: string, start: () => Promise<T>) => Promise<T> {
  let current: { key: string; walk: Promise<T> } | null = null;
  return (key, start) => {
    if (current && current.key === key) return current.walk;
    const entry = { key, walk: start() };
    current = entry;
    const clear = () => {
      if (current === entry) current = null;
    };
    entry.walk.then(clear, clear);
    return entry.walk;
  };
}

/**
 * v0.31.8: "the desktop is back" as an edge, so a sync can start the moment any request
 * (usually the command channel's 15 s reconnect) finds it, instead of up to 60 s later on
 * the interval. `failed()` after a walk found nothing; `found()` after one succeeded
 * returns true only for the first success after a failure.
 */
export function createRecoveryEdge(): { failed(): void; found(): boolean } {
  let down = false;
  return {
    failed() {
      down = true;
    },
    found() {
      const was = down;
      down = false;
      return was;
    },
  };
}

// v0.31.19: a route check refreshes what the route knows, not just whether it answers.

/** Facts retained by an authenticated route check. */
export interface RouteFacts {
  vaultId: string;
}

/** Drop a failed route; otherwise refresh its Vault id if it changed. */
export function afterRouteCheck<R extends RouteFacts>(
  route: R,
  probe: { result: ProbeResult } & RouteFacts,
): R | null {
  if (probe.result !== 'ok') return null;
  if (route.vaultId === probe.vaultId) return route;
  return { ...route, vaultId: probe.vaultId };
}
