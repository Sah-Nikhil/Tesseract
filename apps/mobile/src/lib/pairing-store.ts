import * as SecureStore from 'expo-secure-store';

import { parseStoredPairing, type StoredPairing } from '@/lib/pairing-payload';

// v0.21 (ADR-0032) — what the phone keeps after a successful pair.
//
// This is NOT the QR payload any more, and the difference is the whole release. The
// QR carries a short-lived Pairing Code; the token here is minted by the desktop only
// after a human approved this device, and it is returned exactly once. The desktop
// stores only its sha256, so a lost token means re-pairing — there is no recovery.
//
// The shape and its parser live in `pairing-payload.ts` so they can be unit-tested;
// this file is the SecureStore half and the change notification.
export type PairingInfo = StoredPairing;
export type { PairingPayload } from '@/lib/pairing-payload';

const KEY = 'tesseract.pairing';

// v0.21 D13: a `useSyncExternalStore` pair, modelled on `sync-state`/`use-sync-activity`.
//
// It exists because being un-paired can now happen *while the app is running* — the
// desktop revokes this device, or it was paired before v0.21 and its token no longer
// resolves. `PairingGate` used to read SecureStore once on mount and never again, so
// a revoked phone sat on a working-looking UI where every screen silently failed.
// `clearPairing` was exported from this file and called from nowhere for ten releases.
type Listener = () => void;
const listeners = new Set<Listener>();
let revision = 0;

export function subscribePairing(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Cheap, synchronous, and changes whenever the stored pairing does. */
export function getPairingRevision(): number {
  return revision;
}

function notifyPairingChanged(): void {
  revision += 1;
  for (const l of listeners) l();
}

export async function loadPairing(): Promise<PairingInfo | null> {
  // The `deviceId` guard inside `parseStoredPairing` is the v0.21 upgrade path: a
  // blob written before this release holds a token the desktop deleted, so it is
  // treated as absent rather than as a pairing that 401s on contact.
  return parseStoredPairing(await SecureStore.getItemAsync(KEY));
}

export async function savePairing(info: PairingInfo): Promise<void> {
  await SecureStore.setItemAsync(KEY, JSON.stringify(info));
  notifyPairingChanged();
}

export async function clearPairing(): Promise<void> {
  await SecureStore.deleteItemAsync(KEY);
  notifyPairingChanged();
}

/** D5: update just the LAN address after a successful mDNS rediscovery. */
export async function updateLanAddr(lanAddr: string): Promise<void> {
  const current = await loadPairing();
  if (!current) return;
  await savePairing({ ...current, lanAddr });
}
