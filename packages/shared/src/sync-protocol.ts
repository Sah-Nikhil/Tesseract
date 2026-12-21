// v0.37.1 round 10 (ADR-0059): phone and desktop sync only when they speak the same sync
// protocol. Mirrors `apps/desktop/src-tauri/src/server/compat.rs`; `scripts/lib/sync-protocol.test.ts`
// keeps the number, the header, the refusal name and the open routes equal on both sides.
//
// The phone sends `SYNC_PROTOCOL_HEADER` on every request and reads `syncProtocol` from
// `/health`. A desktop that sends no number (every desktop before this protocol) or another
// number pauses sync on this phone: nothing is pushed or pulled, every unsent change keeps
// `needs_push`, and the sync status says which device to update. The desktop refuses an
// incompatible phone the same way from its side (426, `SyncProtocolRefusal`), so neither side
// depends on the other to hold back.

/** The sync protocol this build speaks. Raise it, here and in `compat.rs`, whenever a change
 *  to the wire would let an older peer lose or corrupt data. */
export const SYNC_PROTOCOL = 1;

/** The request header the phone names its protocol in. */
export const SYNC_PROTOCOL_HEADER = 'x-tesseract-sync-protocol';

/** The `error` of the desktop's 426 body. */
export const SYNC_PROTOCOL_REFUSED = 'sync-protocol-mismatch';

/** The HTTP status of that refusal: Upgrade Required. Every released phone reads it as a plain
 *  error (not 401, which unpairs, nor 409, which takes the desktop's row), so an older phone
 *  keeps its unsent changes. */
export const SYNC_PROTOCOL_REFUSED_STATUS = 426;

/** Which device must be updated for the two to sync. */
export type SyncUpdateTarget = 'phone' | 'desktop';

/** The desktop's 426 body. */
export interface SyncProtocolRefusal {
  error: typeof SYNC_PROTOCOL_REFUSED;
  update: SyncUpdateTarget;
  desktopProtocol: number;
  phoneProtocol: number | null;
  message?: string | null;
}

export type SyncCompat = { ok: true } | { ok: false; update: SyncUpdateTarget };

/**
 * Whether this phone may sync with the desktop whose `/health` body this is. Fails closed: a
 * body without a whole-number `syncProtocol` (an older desktop, or one that did not parse) asks
 * for the desktop to be updated, because a guess about what it would do with this phone's
 * writes is the thing the protocol exists to stop.
 */
export function syncCompatFromHealth(body: unknown): SyncCompat {
  const raw = body && typeof body === 'object' ? (body as Record<string, unknown>).syncProtocol : undefined;
  return compare(typeof raw === 'number' && Number.isInteger(raw) ? raw : null);
}

/** The desktop's protocol, compared with this phone's. `null` is a desktop that names none. */
function compare(desktop: number | null): SyncCompat {
  if (desktop === SYNC_PROTOCOL) return { ok: true };
  if (desktop !== null && desktop > SYNC_PROTOCOL) return { ok: false, update: 'phone' };
  return { ok: false, update: 'desktop' };
}

/** The compatibility a 426 body states, or null when the answer is not the protocol refusal. */
export function syncCompatFromRefusal(status: number, body: unknown): SyncCompat | null {
  if (status !== SYNC_PROTOCOL_REFUSED_STATUS) return null;
  let parsed: unknown = body;
  if (typeof body === 'string') {
    try {
      parsed = JSON.parse(body);
    } catch {
      return null;
    }
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const r = parsed as Record<string, unknown>;
  if (r.error !== SYNC_PROTOCOL_REFUSED) return null;
  if (r.update === 'phone' || r.update === 'desktop') return { ok: false, update: r.update };
  return null;
}

/**
 * The routes an incompatible pair may still use: none reads or writes Vault data. The health
 * probe, the phone's report on itself, the parked command channel, and Disconnect. Mirrors
 * `compat::open_to_any_protocol`. `path` may carry a query string.
 */
export function routeOpenToAnyProtocol(method: string, path: string): boolean {
  const route = `${method.toUpperCase()} ${path.split('?')[0]}`;
  return OPEN_ROUTES.includes(route);
}

export const OPEN_ROUTES: readonly string[] = [
  'GET /health',
  'POST /devices/me/sync-report',
  'GET /devices/me/commands',
  'DELETE /devices/me',
];

/** Starts every paused status, so the phone's status line can tell it from a failure. */
export const SYNC_PAUSED_PREFIX = 'Sync paused:';

/** The phone's sync status while paused, naming the device to update. */
export function syncPausedMessage(update: SyncUpdateTarget, desktopName?: string | null): string {
  const desktop = desktopName?.trim() ? desktopName.trim() : 'your desktop';
  const which =
    update === 'desktop'
      ? `update Tesseract on ${desktop}. It is older than this phone.`
      : `update Tesseract on this phone. ${desktop} runs a newer version.`;
  return `${SYNC_PAUSED_PREFIX} ${which} Your unsynced changes stay on this phone and sync once both match.`;
}

export function isSyncPausedStatus(status: string | null | undefined): boolean {
  return typeof status === 'string' && status.startsWith(SYNC_PAUSED_PREFIX);
}
