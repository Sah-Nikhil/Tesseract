// iroh route helpers shared by the QR, stored pairing, and native adapter.

import { DesktopUnreachableError } from './reachability';
import type { PairingPayload, StoredPairing } from './pairing-payload';

export interface IrohPeer {
  id: string;
  addrs: string[];
  relayUrl?: string | null;
}

const IROH_BASE_PREFIX = 'iroh://';

export function irohPeerOf(source: PairingPayload | StoredPairing): IrohPeer {
  return {
    id: 'endpointId' in source ? source.endpointId : source.desktopEndpointId,
    addrs: source.addrs,
    relayUrl: source.relayUrl,
  };
}

export class IrohUnavailableError extends DesktopUnreachableError {
  constructor() {
    super('The iroh transport is unavailable in this build.');
  }
}

export function irohBase(peer: IrohPeer): string {
  return IROH_BASE_PREFIX + peer.id;
}

export function isIrohBase(base: string): boolean {
  return base.startsWith(IROH_BASE_PREFIX);
}

export function pathOnBase(url: string, base: string): string | null {
  if (!url.startsWith(base)) return null;
  const path = url.slice(base.length);
  return path.startsWith('/') ? path : null;
}

export function irohErrorCode(error: unknown): string | null {
  return typeof error === 'object' && error !== null && 'code' in error
    ? String((error as { code: unknown }).code) : null;
}

/** `fetch`'s headers in any of their three shapes, as a plain record. */
export function headerRecord(headers: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headers) return out;
  if (Array.isArray(headers)) {
    for (const pair of headers) {
      if (Array.isArray(pair) && pair.length === 2) out[String(pair[0])] = String(pair[1]);
    }
    return out;
  }
  const maybeHeaders = headers as { forEach?: unknown };
  if (typeof maybeHeaders.forEach === 'function') {
    (headers as { forEach: (cb: (value: string, key: string) => void) => void }).forEach((value, key) => {
      out[key] = value;
    });
    return out;
  }
  for (const [key, value] of Object.entries(headers as Record<string, unknown>)) {
    if (value !== undefined && value !== null) out[key] = String(value);
  }
  return out;
}

/**
 * The sentence expo-file-system's download rejects with on a non-2xx answer. The iroh
 * download says the same thing, so `downloadFailure` (`lib/attachment-transfer.ts`)
 * reads both transports' failures with one rule.
 */
export function downloadStatusError(status: number): Error {
  return new Error(`Unable to download a file: response has status: ${status}`);
}

/** What `routeTrace` reads of a native route (`@modules/iroh-transport`'s `IrohRoute`). */
export interface RouteReport {
  kind: string;
  addr: string | null;
  rttMs: number | null;
  /** Absent from a native library built before the label existed. */
  label?: string;
  seq?: number | null;
}

/**
 * The `iroh: to <id>… now <label>` trace for an exchange, or `line: null` when its route
 * is the one last reported (`lastKey`); `key` is what to remember next. A change is a new
 * kind or a new `addr` (the desktop's direct candidate set, or the relay URL), never new
 * byte counts, or every `mixed` exchange would count as a change. The line prints the
 * full label, counts included, or `kind addr` from an older native library.
 */
export function routeTrace(lastKey: string, peerId: string, route: RouteReport): { key: string; line: string | null } {
  const key = `${route.kind} ${route.addr ?? '-'}`;
  if (key === lastKey) return { key, line: null };
  const rtt = route.rttMs === null ? '?' : `${Math.round(route.rttMs)} ms`;
  const seq = route.seq === null || route.seq === undefined ? '' : `, #${route.seq}`;
  return { key, line: `iroh: to ${peerId.slice(0, 10)}… now ${route.label ?? key} (rtt ${rtt}${seq})` };
}
