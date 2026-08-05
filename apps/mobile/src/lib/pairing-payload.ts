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
}

/** What the phone keeps after a successful pair. The token here IS a credential. */
export interface StoredPairing {
  tsAddr: string | null;
  lanAddr: string | null;
  port: number;
  vaultId: string;
  token: string;
  deviceId: string;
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
    };
  } catch {
    return null;
  }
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
