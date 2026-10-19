/** The version 2 QR contains a Pairing Code and the desktop's pinned key. */
export interface PairingPayload {
  v: 2;
  endpointId: string;
  relayUrl: string | null;
  addrs: string[];
  vaultId: string;
  code: string;
}

/** The token is minted only after desktop approval. */
export interface StoredPairing {
  desktopEndpointId: string;
  relayUrl: string | null;
  addrs: string[];
  vaultId: string;
  token: string;
  deviceId: string;
  desktopName: string | null;
}

/** Address hints and the Vault name may change without changing the credential. */
export function pairingIdentity(p: StoredPairing | null): string | null {
  return p ? JSON.stringify([p.deviceId, p.token, p.desktopEndpointId]) : null;
}

// iroh 1.3 displays an EndpointId as 64 lowercase hexadecimal characters.
export function validEndpointId(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
}

function hints(value: unknown): string[] | null {
  if (!Array.isArray(value) || !value.every((a) => typeof a === 'string' && a.trim() !== '')) return null;
  return value;
}

export function parsePairingPayload(raw: string): PairingPayload | null {
  try {
    const value = JSON.parse(raw) as Record<string, unknown>;
    const addrs = hints(value.addrs);
    if (value.v !== 2 || !validEndpointId(value.endpointId) || addrs === null ||
        !(value.relayUrl === null || typeof value.relayUrl === 'string') ||
        typeof value.vaultId !== 'string' || value.vaultId.trim() === '' ||
        typeof value.code !== 'string' || value.code.trim() === '') return null;
    return { v: 2, endpointId: value.endpointId, relayUrl: value.relayUrl, addrs,
      vaultId: value.vaultId, code: value.code };
  } catch {
    return null;
  }
}

export function parseStoredPairing(raw: string | null): StoredPairing | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Record<string, unknown>;
    const addrs = hints(value.addrs);
    if (!validEndpointId(value.desktopEndpointId) || addrs === null ||
        !(value.relayUrl === null || typeof value.relayUrl === 'string') ||
        typeof value.vaultId !== 'string' || typeof value.token !== 'string' ||
        typeof value.deviceId !== 'string') return null;
    return { desktopEndpointId: value.desktopEndpointId, relayUrl: value.relayUrl,
      addrs, vaultId: value.vaultId, token: value.token, deviceId: value.deviceId,
      desktopName: typeof value.desktopName === 'string' && value.desktopName.trim() !== ''
        ? value.desktopName : null };
  } catch {
    return null;
  }
}

/** A previous credential has a device id and token but no pinned desktop key. */
export function storedPairingNeedsUpgrade(raw: string | null): boolean {
  if (!raw) return false;
  try {
    const value = JSON.parse(raw) as Record<string, unknown>;
    return typeof value.deviceId === 'string' && typeof value.token === 'string' &&
      !('desktopEndpointId' in value);
  } catch {
    return false;
  }
}

export type ProbeResult = 'ok' | 'unauthorized' | 'another-vault' | 'wrong-key' | 'unreachable';

export function classifyProbe(status: number): ProbeResult {
  if (status === 401) return 'unauthorized';
  return status >= 200 && status < 300 ? 'ok' : 'unreachable';
}

export function isTerminalAuthFailure(status: number): boolean {
  return status === 401;
}

export function refusedByAnotherVault(refusingVaultId: string | null, pairedVaultId: string): boolean {
  return !!refusingVaultId && refusingVaultId !== pairedVaultId;
}

/** The four connection failures have distinct, actionable sentences. */
export function connectionFailureMessage(kind: Exclude<ProbeResult, 'ok'>): string {
  switch (kind) {
    case 'unreachable': return 'Couldn’t reach your desktop. Open Tesseract there and try again.';
    case 'unauthorized': return 'This Device is no longer paired with your desktop. Scan a new Pairing Code to reconnect.';
    case 'another-vault': return 'Your desktop is using another Vault. Switch back to the paired Vault to reconnect.';
    case 'wrong-key': return "This doesn't look like your desktop. Re-pair to continue.";
  }
}

/**
 * The sentence above the pairing screen's camera for the `reason` it was opened with, or
 * `undefined` for none. `revoked` (the desktop answered 401: Disconnect or Reset desktop
 * identity there) is D11's own sentence, from `connectionFailureMessage`, so the pairing
 * screen and the sync sheet never word it differently (Stage B device run, finding 3).
 */
export function pairingReasonBanner(reason: string | undefined): string | undefined {
  switch (reason) {
    case 'revoked': return connectionFailureMessage('unauthorized');
    // v0.30.3: this phone's own Disconnect. "No longer paired" would be wrong for a user
    // who just pressed the button.
    case 'disconnected':
      return 'Disconnected from your desktop. Your notes are still on this phone. Scan a new code to pair again.';
    // v0.32 D12: a pairing saved before the encrypted connection.
    case 'upgraded':
      return 'Tesseract now uses an end-to-end encrypted connection to your desktop. Scan a new Pairing Code to reconnect.';
    default: return undefined;
  }
}

export interface PairFailure { status: number; body?: unknown; kind?: 'wrong-key' | 'unreachable' }

export function pairFailureMessage(failure: PairFailure | null): string {
  if (!failure || failure.kind === 'unreachable') return connectionFailureMessage('unreachable');
  if (failure.kind === 'wrong-key') return connectionFailureMessage('wrong-key');
  switch (failure.status) {
    case 401: return 'That Pairing Code isn’t valid any more. Show a fresh one on the desktop and scan again.';
    case 403: return 'The desktop declined this Device.';
    case 408: return 'Nobody approved this on the desktop in time. Scan a fresh Pairing Code to try again.';
    case 409: return bodyText(failure.body) ?? 'The desktop couldn’t accept this request right now.';
    case 410: return 'That Pairing Code has expired. Show a fresh one on the desktop and scan again.';
    default: return `The desktop returned an error (${failure.status}).`;
  }
}

function bodyText(body: unknown): string | null {
  if (typeof body !== 'string' || body.trim() === '') return null;
  try {
    const parsed = JSON.parse(body) as { error?: unknown };
    if (typeof parsed.error === 'string' && parsed.error.trim() !== '') return parsed.error;
  } catch { /* Plain text is already a useful error. */ }
  return body;
}
