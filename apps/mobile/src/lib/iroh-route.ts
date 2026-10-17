// v0.32 Stage A (ADR-0055): which requests go over iroh, decided without native code.
//
// Pure, so jest reaches it (`api/client.ts` and `api/iroh-fetch.ts` import native
// modules). The prototype is a dev toggle: a phone build made with
// `EXPO_PUBLIC_IROH_PROTO=1`, paired from a QR that carried the desktop's `irohId`,
// sends every request over iroh. Anything else keeps today's TCP path untouched.
//
// **No TCP fallback while the toggle is on.** A request that fails over iroh fails,
// exactly as an unreachable desktop does today. Falling back would hide the iroh
// failures the Stage A gate exists to find, and (worse) would send the bearer token
// over the cleartext LAN to whatever answers there. That includes a build whose JS
// half is on but whose native half is the stub: `transportFor` says `unavailable`
// and nothing is sent at all (2026-10-17 review, finding 1).

import { DesktopUnreachableError } from './reachability';

/** The desktop to dial over iroh. The same shape as `@modules/iroh-transport`'s. */
export interface IrohPeer {
  id: string;
  addrs: string[];
}

/**
 * Whether this build was made with the prototype on. `process.env.EXPO_PUBLIC_*` is
 * inlined by Metro at bundle time, so a release bundle built without the variable has
 * the literal `undefined` here and the toggle can't be turned on at run time.
 */
export const IROH_PROTO_BUILD = process.env.EXPO_PUBLIC_IROH_PROTO === '1';

/** How a route over iroh is written where the TCP path keeps `http://addr:port`. */
const IROH_BASE_PREFIX = 'iroh://';

/** The iroh half of a QR or a stored pairing, or null when it has none. */
export function irohPeerOf(source: { irohId?: string | null; irohAddrs?: readonly string[] | null }): IrohPeer | null {
  const id = typeof source.irohId === 'string' ? source.irohId.trim() : '';
  if (id === '') return null;
  const addrs = Array.isArray(source.irohAddrs)
    ? source.irohAddrs.filter((a): a is string => typeof a === 'string' && a.trim() !== '')
    : [];
  return { id, addrs };
}

/**
 * How to reach the desktop of a pairing (or a QR). Three answers, never "iroh if it
 * happens to work, else TCP":
 *
 * - `tcp`: the source has no `irohId` (a deliberately non-iroh pairing, in any build),
 *   or the build has the prototype off on both halves. Today's path, untouched.
 * - `iroh`: the source has an `irohId` and the real native module is in the build.
 *   Either half being on counts as on: `android/build.gradle` compiles the real module
 *   only with `EXPO_PUBLIC_IROH_PROTO=1`, the same variable the bundle reads, so a real
 *   module means the person building asked for the prototype.
 * - `unavailable`: the source has an `irohId`, the bundle has the prototype on, and the
 *   native module is the stub (or missing). Nothing may be sent: not over iroh, which
 *   isn't there, and not over Tailscale or the LAN, which would leak the token.
 */
export type Transport =
  | { kind: 'tcp' }
  | { kind: 'iroh'; peer: IrohPeer }
  | { kind: 'unavailable'; reason: string };

/** What `unavailable` tells the user; nothing was sent. */
export const IROH_UNAVAILABLE_REASON =
  'This build has the iroh prototype on (EXPO_PUBLIC_IROH_PROTO=1) but not its native transport, ' +
  'so nothing was sent. Rebuild the APK with EXPO_PUBLIC_IROH_PROTO=1 set for Gradle as well.';

export function transportFor(
  buildEnabled: boolean,
  moduleAvailable: boolean,
  source: { irohId?: string | null; irohAddrs?: readonly string[] | null } | null,
): Transport {
  const peer = source ? irohPeerOf(source) : null;
  if (!peer) return { kind: 'tcp' };
  if (moduleAvailable) return { kind: 'iroh', peer };
  if (buildEnabled) return { kind: 'unavailable', reason: IROH_UNAVAILABLE_REASON };
  return { kind: 'tcp' };
}

/**
 * `transportFor` said `unavailable`. A `DesktopUnreachableError`, so a sync run ends at
 * the first one (`api/sync.ts`) with this sentence as its Last error instead of
 * repeating it for every step; nothing was sent anywhere.
 */
export class IrohUnavailableError extends DesktopUnreachableError {
  constructor(reason: string = IROH_UNAVAILABLE_REASON) {
    super(reason);
  }
}

/**
 * What to do with the phone's iroh key on the way to binding the endpoint.
 *
 * - `use`: SecureStore has it.
 * - `mint`: it has none and a new pairing is being claimed, so a fresh identity is
 *   exactly right.
 * - `lost`: it has none but an iroh pairing already exists (every call that is not a
 *   pairing claim). Minting would silently give the phone a new EndpointId: Stage A's
 *   token-only check would hide that, Stage B's token-and-key rule would refuse it. The
 *   phone has to be paired again instead (`identity-reset`, 2026-10-17 review finding 5).
 */
export type IdentityAction = 'use' | 'mint' | 'lost';

export function identityAction(storedKey: string | null, claimingPairing: boolean): IdentityAction {
  if (storedKey !== null && storedKey.trim() !== '') return 'use';
  return claimingPairing ? 'mint' : 'lost';
}

/** `identityAction` said `lost`. The pairing screen's `identity-reset` banner explains it. */
export class IrohIdentityLostError extends Error {
  constructor() {
    super("this phone's iroh key is gone, so it can't prove it is the paired device; pair it again");
    this.name = 'IrohIdentityLostError';
  }
}

export function irohBase(peer: IrohPeer): string {
  return `${IROH_BASE_PREFIX}${peer.id}`;
}

export function isIrohBase(base: string): boolean {
  return base.startsWith(IROH_BASE_PREFIX);
}

/**
 * The path and query of a URL built as `${base}${path}` (the attachment helpers build
 * whole URLs). Null when `url` was not built on `base`.
 */
export function pathOnBase(url: string, base: string): string | null {
  if (!url.startsWith(base)) return null;
  const path = url.slice(base.length);
  return path.startsWith('/') ? path : null;
}

/**
 * v0.25 D6's privacy flag for a route. Over iroh the bytes are encrypted to the
 * desktop's key whatever the desktop's LAN-fallback switch says, so Search is never
 * refused as cleartext there. On TCP the desktop's own answer stands.
 */
export function routeIsCleartext(base: string, reportedLanFallback: boolean): boolean {
  return isIrohBase(base) ? false : reportedLanFallback;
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
