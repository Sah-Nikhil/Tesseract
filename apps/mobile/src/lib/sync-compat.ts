// v0.37.1 round 10 (ADR-0059): this phone syncs only with a desktop on the same sync protocol.
//
// Pure, so jest drives it; `api/client.ts` holds the state (the last `/health` answer's
// compatibility) and calls `gateRequest` before every request it sends. The rules themselves
// (which routes stay open, what a body says, the paused sentence) are in
// `@tesseract/shared`'s `sync-protocol.ts`, shared with the desktop's `server/compat.rs`.
//
// What "paused" keeps: nothing is pushed, so every unsent row and file keeps `needs_push`;
// nothing is pulled, so the cursor stays where it was and nothing this phone holds is written
// over. Pairing is untouched: the probe, the phone's report, the command channel and Disconnect
// stay open, so the desktop can show which device to update and the user can still unpair.

import {
  routeOpenToAnyProtocol,
  SYNC_PROTOCOL,
  SYNC_PROTOCOL_HEADER,
  syncPausedMessage,
  type SyncCompat,
  type SyncUpdateTarget,
} from '@tesseract/shared';

/** The headers every request to the desktop carries: the token, and this phone's protocol. The
 *  only place a request's `Authorization` is built (`scripts/lib/sync-protocol.test.ts`). */
export function authHeaders(token: string): Record<string, string> {
  return { Authorization: `Bearer ${token}`, [SYNC_PROTOCOL_HEADER]: String(SYNC_PROTOCOL) };
}

/** Sync is paused: the phone and the desktop speak different protocols. Never a reachability
 *  failure (the desktop answered) and never an unpairing (the token is fine). */
export class SyncPausedError extends Error {
  constructor(
    public readonly update: SyncUpdateTarget,
    desktopName?: string | null,
  ) {
    super(syncPausedMessage(update, desktopName));
    this.name = 'SyncPausedError';
  }
}

export function isSyncPaused(e: unknown): e is SyncPausedError {
  return e instanceof SyncPausedError;
}

/**
 * Throws `SyncPausedError` when `method path` reads or writes Vault data and the desktop is not
 * known to be compatible. `compat` null (no `/health` answer read yet) fails closed: the caller
 * found the route through a probe, so null means the answer was never read.
 */
export function gateRequest(
  compat: SyncCompat | null,
  method: string,
  path: string,
  desktopName?: string | null,
): void {
  if (routeOpenToAnyProtocol(method, path)) return;
  if (compat?.ok) return;
  throw new SyncPausedError(compat ? compat.update : 'desktop', desktopName);
}

// --- Which answer the gate believes (review of round 10, finding 1) ---------------------------

/**
 * v0.37.1 round 10 (review of round 10, finding 1): the compatibility the gate reads, bound to
 * the route it was learned on and to when the answer that said it was sent. One global value
 * let any late answer overwrite it: a `/health` probe of a route already replaced, or one sent
 * before a 426 that arrived after it, reopened the gate (and adopted and sent settings) after
 * the route in use had said the protocols differ.
 */
export interface BoundCompat {
  /** The route the answer came from (`routeKey`). */
  route: string;
  compat: SyncCompat;
  /** When the request that brought the answer was sent (`nextSendOrder`). */
  sentOrder: number;
}

/** A route's identity for the binding: the address and the credential it was reached with. */
export function routeKey(route: { base: string; token: string }): string {
  return `${route.base}\n${route.token}`;
}

let sendOrder = 0;

/** A number taken just before a request is sent; later sends get larger numbers. */
export function nextSendOrder(): number {
  sendOrder += 1;
  return sendOrder;
}

/**
 * The binding after an answer arrives, or `null` to ignore it. An answer is believed only when
 * it is about the route in use now (`active`), and was sent after the answer already believed
 * for that route: a probe of a replaced route, or an answer sent before the one now believed,
 * says nothing about the route now. `active` null (no route in use) believes nothing.
 */
export function acceptCompat(
  current: BoundCompat | null,
  active: string | null,
  answer: BoundCompat,
): BoundCompat | null {
  if (active === null || answer.route !== active) return null;
  if (current && current.route === answer.route && answer.sentOrder < current.sentOrder) return null;
  return answer;
}

/** What the gate reads for the route in use: the bound answer when it is about that route, else
 *  nothing (fails closed in `gateRequest`). */
export function compatFor(bound: BoundCompat | null, active: string | null): SyncCompat | null {
  return bound && active !== null && bound.route === active ? bound.compat : null;
}
