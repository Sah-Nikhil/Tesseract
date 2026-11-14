import * as SecureStore from 'expo-secure-store';

// Relative, not `@/lib/...`: jest resolves no path aliases, and `pairing-store.test.ts`
// reaches this file.
import { pairingIdentity, parseStoredPairing, storedPairingNeedsUpgrade, type StoredPairing } from './pairing-payload';
import {
  INITIAL_PAIRING_SNAPSHOT,
  nextPairingSnapshot,
  type PairingSnapshot,
  type UnpairReason,
} from './pairing-route';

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
export type { PairingSnapshot } from './pairing-route';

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
// v0.30.2: the synchronous half. See `pairing-route.ts` for why the gate must never
// have to re-read SecureStore to learn about a write this module just made.
let snapshot: PairingSnapshot = INITIAL_PAIRING_SNAPSHOT;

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

// v0.32 Stage A: which credential is stored, as far as this module knows. Unlike
// `revision`, this changes only when the token or the desktop key does: a Disconnect, a new
// pairing, an unpair. `api/client.ts` keys its cached route, its shared walk and its
// "unreachable" mark on it, so a re-pair in the same process never sends the old token
// to the old desktop. Address hint refresh leaves it alone.
let identity: string | null | undefined;
let identityRevision = 0;

function noteIdentity(info: PairingInfo | null): void {
  const next = pairingIdentity(info);
  if (next === identity) return;
  identity = next;
  identityRevision += 1;
}

/** Changes whenever the stored credential does; synchronous, for the route cache. */
export function getPairingIdentityRevision(): number {
  return identityRevision;
}

/** v0.30.2: what is known right now, with no await. Stable identity between changes. */
export function getPairingSnapshot(): PairingSnapshot {
  return snapshot;
}

// The snapshot is updated BEFORE listeners run, so anything a listener or the awaiting
// caller does next already sees the new state. That ordering is the fix, and
// `pairing-store.test.ts` pins it.
function publish(paired: boolean, reason?: UnpairReason): void {
  snapshot = nextPairingSnapshot(snapshot, paired, reason);
  revision += 1;
  for (const l of listeners) l();
}

export async function loadPairing(): Promise<PairingInfo | null> {
  // The `deviceId` guard inside `parseStoredPairing` is the v0.21 upgrade path: a
  // blob written before this release holds a token the desktop deleted, so it is
  // treated as absent rather than as a pairing that 401s on contact.
  const raw = await SecureStore.getItemAsync(KEY);
  const info = parseStoredPairing(raw);
  noteIdentity(info);
  // Only the first read of the session is news; after that every change arrives
  // through `savePairing`/`clearPairing`, which publish themselves.
  if (snapshot.paired === null) publish(info !== null, storedPairingNeedsUpgrade(raw) ? 'upgraded' : undefined);
  return info;
}

/**
 * v0.30.2: SecureStore could not be read at all (Android throws when the keystore is
 * unreadable — a restored backup, a re-encrypted device). "Couldn't tell" resolves as
 * NOT paired, so the app lands on a screen that can fix it; see `PairingGate`.
 */
export function markPairingUnreadable(): void {
  if (snapshot.paired === null) publish(false);
}

export async function savePairing(info: PairingInfo): Promise<void> {
  await SecureStore.setItemAsync(KEY, JSON.stringify(info));
  noteIdentity(info);
  publish(true);
}

/**
 * Forget this phone's credential. `reason` is what the pairing screen tells the user:
 * `revoked` (the default) for everything the phone did not choose, `disconnected` for
 * its own Disconnect, and `upgraded` for a stored v1 pairing.
 */
export async function clearPairing(reason: UnpairReason = 'revoked'): Promise<void> {
  await SecureStore.deleteItemAsync(KEY);
  noteIdentity(null);
  publish(false, reason);
}

/** Refresh authenticated address hints without replacing the pinned desktop key. */
export async function updateAddressHints(
  addrs: string[],
  relayUrl: string | null,
  onlyFor: number,
): Promise<void> {
  if (onlyFor !== identityRevision) return;
  const current = await loadPairing();
  if (onlyFor !== identityRevision || !current) return;
  if (current.relayUrl === relayUrl && current.addrs.length === addrs.length &&
      current.addrs.every((addr, index) => addr === addrs[index])) return;
  await savePairing({ ...current, addrs: [...addrs], relayUrl });
}

/**
 * v0.30.2: the desktop authenticated our token and reports a different `vaultId`
 * than the one stored. Same token accepted means same `devices` table, i.e. the same
 * Vault — its id was re-minted (a config wiped by an uninstall, before ADR-0046).
 * Adopting the new id keeps `refusedByAnotherVault` meaningful: a later genuine
 * revocation must not be mistaken for "another Vault answered".
 *
 * v0.32 Stage A: `onlyFor` is the `getPairingIdentityRevision()` the answer was earned
 * under. If the stored credential changed since, the id belongs to another pairing and
 * is not written.
 */
export async function updateVaultId(vaultId: string, onlyFor?: number): Promise<void> {
  const current = await loadPairing();
  if (onlyFor !== undefined && onlyFor !== identityRevision) return;
  if (!current || current.vaultId === vaultId) return;
  await savePairing({ ...current, vaultId });
}

/**
 * v0.30.3: remember what the desktop calls itself, from an authenticated `/health`.
 * Only a real change is written, so a probe per resolve costs no SecureStore write.
 * `onlyFor` as for `updateVaultId`.
 */
export async function updateDesktopName(desktopName: string, onlyFor?: number): Promise<void> {
  const current = await loadPairing();
  if (onlyFor !== undefined && onlyFor !== identityRevision) return;
  if (!current || current.desktopName === desktopName) return;
  await savePairing({ ...current, desktopName });
}
