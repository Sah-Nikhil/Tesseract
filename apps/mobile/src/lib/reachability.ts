import type { ProbeResult } from './pairing-payload';

// v0.31.1: how long "the desktop is unreachable" is believed before the next request
// walks the transports again. Pure, for jest; `api/client.ts` holds the state.
//
// A sync run makes one request per pushed item, then tags, Collections and the pull.
// Offline, each one re-walked Tailscale, the LAN address and a 5 s mDNS scan before
// failing, so the 2026-09-29 phone spent ~90 s per attempt on "Syncing…" (nine walks,
// nine identical errors) and the dot read blue for most of the time it was offline.
// With this, the first request walks, the rest of the run fails at once, and the run
// ends in about one walk's time with one clear error.

/** Short, so a desktop that comes back is found by the next run (every 60 s) and the
 *  command channel's 15 s reconnect is barely delayed. */
export const UNREACHABLE_HOLD_MS = 10_000;

export interface UnreachableMark {
  /** Which pairing the walk failed for — a new pairing must not inherit the verdict. */
  key: string;
  at: number;
}

export function pairingKey(p: { tsAddr: string | null; lanAddr: string | null; port: number; vaultId: string }): string {
  return `${p.tsAddr ?? ''}|${p.lanAddr ?? ''}|${p.port}|${p.vaultId}`;
}

export function stillUnreachable(mark: UnreachableMark | null, key: string, now: number): boolean {
  return mark !== null && mark.key === key && now - mark.at < UNREACHABLE_HOLD_MS;
}

// v0.31.8: the 2026-09-30 phone still spent ~150 s on an offline run, because the walk
// above never ran: `request` reused the address cached while online, and a sync request
// had no timeout at all (React Native's Android HTTP client sets none), so the first one
// hung until Android gave up on the connect.

/** A walk of every transport found no desktop. The one failure that ends a sync run
 *  early: every later step would fail the same way (`stillUnreachable`), and each would
 *  add the same sentence to Last error. */
export class DesktopUnreachableError extends Error {
  constructor(message = 'desktop unreachable (tried Tailscale, LAN, and mDNS rediscovery)') {
    // No `name` of its own: Last error keeps reading "Error: desktop unreachable …".
    super(message);
  }
}

/**
 * v0.37.1 round 11 (review of round 10, finding 2): the phone was re-paired (or unpaired) while
 * this request was finding or using its route. Nothing more is sent under the previous pairing;
 * the request ends like an unreachable desktop does (a sync run stops, its unsent rows keep
 * `needs_push`), and the next request walks under the new pairing.
 */
export class PairingChangedError extends DesktopUnreachableError {
  constructor(message = 'the pairing changed while this request was under way; nothing more was sent under the previous one') {
    super(message);
  }
}

/**
 * v0.37.2 (review B3): the sync run this work belongs to is no longer the current one. The watch
 * gave up on it (`watchForStall`), and a newer run may already have stored or sent newer state, so
 * nothing more of it is written or sent. A `PairingChangedError`, so every existing handler ends
 * the run quietly and lets it say nothing about itself.
 */
export class SyncRunSupersededError extends PairingChangedError {
  constructor() {
    super('a newer sync run replaced this one; it writes nothing more');
  }
}

/** v0.37.2 (review round 2): a sync run's ownership of work it starts — `() => isCurrentRun(gen)`.
 *  Absent for work that belongs to no run (the user's own setting change, pairing, History). */
export type RunOwner = () => boolean;

/** Whether `owner` (if any) still owns its work. */
export function ownerAllows(owner: RunOwner | undefined): boolean {
  return owner === undefined || owner();
}

/** Throws `SyncRunSupersededError` once `owner`'s run is no longer current. */
export function assertOwner(owner: RunOwner | undefined): void {
  if (!ownerAllows(owner)) throw new SyncRunSupersededError();
}

export function isDesktopUnreachable(e: unknown): e is DesktopUnreachableError {
  return e instanceof DesktopUnreachableError;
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

/** What a cached route knows about the Vault beyond its address. */
export interface RouteFacts {
  /** v0.25 D6: is the desktop reachable over the cleartext local-network fallback?
   *  `remoteSearch` refuses to compose a query at all while this is true. */
  lanFallbackEnabled: boolean;
  vaultId: string;
}

/**
 * The route cache after a `/health` check of the route it already holds: `null` to drop
 * it, the same object when the answer says nothing new, or a copy carrying the probe's
 * facts.
 *
 * v0.31.19: the facts are the whole point of re-probing. `checkCachedRoute` read
 * `probe.result` and threw `lanFallbackEnabled` and `vaultId` away, so a route that
 * keeps working keeps whatever privacy state it was cached with. `Route`'s own promise
 * — that flipping the switch on the desktop "takes effect on the phone's next
 * resolution rather than on a restart" — only holds for a route that got dropped, and a
 * working one never is. Turn the fallback on while the phone is connected and D6's gate
 * went on refusing nothing for the rest of the session: the query left the phone over
 * cleartext and the desktop's 403 arrived after the wire crossing, which is the one
 * thing that gate exists to prevent.
 *
 * Returns `route` itself when both agree, so the caller's `cached === route` identity
 * check still means what it says.
 */
export function afterRouteCheck<R extends RouteFacts>(
  route: R,
  probe: { result: ProbeResult } & RouteFacts,
): R | null {
  if (probe.result !== 'ok') return null;
  if (route.lanFallbackEnabled === probe.lanFallbackEnabled && route.vaultId === probe.vaultId) return route;
  return { ...route, lanFallbackEnabled: probe.lanFallbackEnabled, vaultId: probe.vaultId };
}
