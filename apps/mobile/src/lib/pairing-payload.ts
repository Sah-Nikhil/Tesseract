// v0.21 (ADR-0032) — the pure half of pairing.
//
// **No native imports in this file, deliberately** (see apps/mobile/CLAUDE.md). Its
// three functions are the parts of pairing that can actually be got wrong quietly:
// what counts as a valid QR, what counts as a usable stored credential, and what the
// user is told when the desktop says no. Everything they touch is a string or a
// plain object, so they can be unit-tested — whereas `pairing-store.ts` reaches
// SecureStore and `app/pairing.tsx` pulls in expo-camera and expo-device, and neither
// can be imported by jest without heavy native mocking for shallow payoff.

/** What the desktop's QR holds. A Pairing Code, never a token — see CONTEXT.md. */
export interface PairingPayload {
  tsAddr: string | null;
  lanAddr: string | null;
  port: number;
  vaultId: string;
  code: string;
  /** v0.32 Stage A (ADR-0055), dev only: the desktop's iroh EndpointId, sent by a
   *  desktop built with `iroh-proto`. Absent on every other QR. */
  irohId?: string;
  /** Its relay URLs and `ip:port` direct addresses, alongside `irohId`. */
  irohAddrs?: string[];
}

/** What the phone keeps after a successful pair. The token here IS a credential. */
export interface StoredPairing {
  tsAddr: string | null;
  lanAddr: string | null;
  port: number;
  vaultId: string;
  token: string;
  deviceId: string;
  /** v0.30.3: what Settings calls the desktop. `null` until a v0.30.3 desktop says. */
  desktopName: string | null;
  /** v0.32 Stage A, dev only: kept from the QR so a prototype build dials iroh. */
  irohId?: string;
  irohAddrs?: string[];
}

/**
 * v0.32 Stage A: which pairing this is, for the route cache in `api/client.ts`. Two
 * stored pairings with the same identity are the same credential to the same desktop:
 * the token (re-minted on every pair) and the iroh key it is dialled at. The addresses,
 * the Vault id and the desktop's name are left out on purpose, because the walk itself
 * updates them in place (`updateLanAddr`, `updateVaultId`, `updateDesktopName`) and that
 * must not throw away the route it just found.
 */
export function pairingIdentity(p: StoredPairing | null): string | null {
  if (!p) return null;
  return JSON.stringify([p.deviceId, p.token, p.irohId ?? null, p.irohAddrs ?? []]);
}

/**
 * v0.32 Stage A: the optional iroh fields, present only when the source had an id. Old
 * QRs and stored pairings come back exactly as before, with no new keys at all.
 */
function irohFields(v: { irohId?: unknown; irohAddrs?: unknown }): { irohId?: string; irohAddrs?: string[] } {
  if (typeof v.irohId !== 'string' || v.irohId.trim() === '') return {};
  const addrs = Array.isArray(v.irohAddrs) ? v.irohAddrs.filter((a): a is string => typeof a === 'string') : [];
  return { irohId: v.irohId.trim(), irohAddrs: addrs };
}

export function parsePairingPayload(raw: string): PairingPayload | null {
  try {
    const v = JSON.parse(raw) as Partial<PairingPayload>;
    if (typeof v.port !== 'number' || typeof v.code !== 'string' || typeof v.vaultId !== 'string') {
      return null;
    }
    return {
      tsAddr: typeof v.tsAddr === 'string' ? v.tsAddr : null,
      lanAddr: typeof v.lanAddr === 'string' ? v.lanAddr : null,
      port: v.port,
      vaultId: v.vaultId,
      code: v.code,
      ...irohFields(v),
    };
  } catch {
    return null;
  }
}

/**
 * Read a stored blob, rejecting anything that isn't a v0.21 credential.
 *
 * The `deviceId` check is the upgrade path (D12): a blob written before v0.21 holds
 * a token the desktop deleted, and accepting it would produce an app that looks
 * paired and 401s on contact. Treating it as absent sends the user straight to the
 * pairing screen instead — which, combined with `PairingGate`'s `wasPaired` flag, is
 * what turns a silent breakage into a sentence.
 */
export function parseStoredPairing(raw: string | null): StoredPairing | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<StoredPairing>;
    if (typeof v.token !== 'string' || typeof v.deviceId !== 'string') return null;
    if (typeof v.port !== 'number' || typeof v.vaultId !== 'string') return null;
    return {
      tsAddr: typeof v.tsAddr === 'string' ? v.tsAddr : null,
      lanAddr: typeof v.lanAddr === 'string' ? v.lanAddr : null,
      port: v.port,
      vaultId: v.vaultId,
      token: v.token,
      deviceId: v.deviceId,
      // Optional on purpose: every pairing stored before v0.30.3 lacks it, and a
      // missing name must not un-pair a phone.
      desktopName: typeof v.desktopName === 'string' && v.desktopName.trim() !== '' ? v.desktopName : null,
      ...irohFields(v),
    };
  } catch {
    return null;
  }
}

/**
 * What one `/health` probe told us. Three outcomes, not two — and that is the point.
 *
 * `probeHealth` used to return a bare boolean, so a phone whose token had been revoked
 * looked exactly like a laptop that was switched off: every probe "failed",
 * `resolveBaseUrl` exhausted Tailscale, LAN and mDNS in turn, and the user was told
 * **"desktop unreachable (tried Tailscale, LAN, and mDNS rediscovery)"** — sent to
 * debug a network that was working perfectly.
 *
 * `unauthorized` is conclusive and must stop the transport walk: the desktop was
 * found, and it rejected us. Trying the next address spends another timeout to reach
 * the same answer and then reports the wrong one.
 */
export type ProbeResult = 'ok' | 'unauthorized' | 'unreachable';

export function classifyProbe(status: number): ProbeResult {
  if (status === 401) return 'unauthorized';
  // `ok` mirrors fetch's `res.ok` — 2xx. Anything else is a desktop that answered but
  // isn't serving us, which is a reachability problem, not a credential one.
  return status >= 200 && status < 300 ? 'ok' : 'unreachable';
}

/**
 * Is this response fatal to the stored pairing?
 *
 * True means: stop retrying, clear the credential, send the user to re-pair. It is
 * deliberately narrow — a 403 from anywhere is NOT this (the pairing route uses 403
 * for "the desktop declined", which says nothing about an existing device), and
 * neither is a 5xx, which is the desktop's problem and not the phone's.
 */
export function isTerminalAuthFailure(status: number): boolean {
  return status === 401;
}

/**
 * v0.30.2: did a *different* Vault refuse us?
 *
 * The desktop names itself on every 401 (`VAULT_ID_HEADER`). When that name is not
 * the Vault this phone paired with, the 401 is not a revocation: the laptop is
 * running some other Vault — typically a fresh one FirstRun made after an uninstall
 * wiped its config — and the Vault that issued our token may come back. Deleting
 * the credential then would force a re-pair against a Vault that never revoked us.
 *
 * A missing header (a desktop older than v0.30.2) keeps the old reading, so a real
 * revocation on an old desktop still sends the user to re-pair.
 */
export function refusedByAnotherVault(
  refusingVaultId: string | null,
  pairedVaultId: string,
): boolean {
  return !!refusingVaultId && refusingVaultId !== pairedVaultId;
}

/** A failed `POST /pair`, flattened so this file needs nothing from `api/client`. */
export interface PairFailure {
  status: number;
  body?: unknown;
}

/**
 * One sentence per outcome. The status codes are the contract in
 * `packages/shared/src/api.ts`.
 *
 * `null` means the request never got an answer — no network, desktop asleep, wrong
 * address. That is a genuinely different thing from a refusal and must not share
 * wording with one: the old screen rendered `String(e)` for every case, which is how
 * "your laptop said no" and "your Wi-Fi is down" ended up indistinguishable.
 */
export function pairFailureMessage(failure: PairFailure | null): string {
  if (!failure) {
    return 'Couldn’t reach the desktop. Check that Tesseract is open and that both devices are on Tailscale or the same Wi-Fi.';
  }
  switch (failure.status) {
    case 401:
      return 'That pairing code isn’t valid any more. Show a fresh one on the desktop and scan again.';
    case 403:
      return 'The desktop declined this device.';
    case 408:
      return 'Nobody approved this on the desktop in time. Scan a fresh code to try again.';
    // 409 covers three distinct refusals — already-used code, another pairing in
    // flight, device cap reached — and only the desktop knows which, so its own
    // sentence is passed through rather than flattened into a generic one.
    case 409:
      return bodyText(failure.body) ?? 'The desktop couldn’t accept this request right now.';
    case 410:
      return 'That pairing code has expired. Show a fresh one on the desktop and scan again.';
    default:
      return `The desktop returned an error (${failure.status}).`;
  }
}

/** The server wraps errors as `{"error": "..."}`; show the sentence, not the JSON. */
function bodyText(body: unknown): string | null {
  if (typeof body !== 'string' || body.trim() === '') return null;
  try {
    const parsed = JSON.parse(body) as { error?: unknown };
    if (typeof parsed.error === 'string' && parsed.error.trim() !== '') return parsed.error;
  } catch {
    /* not JSON — show it raw rather than dropping the only detail we have */
  }
  return body;
}
