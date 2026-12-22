import * as SecureStore from 'expo-secure-store';

import { checkpointPairing, commitVaultIdChange, commitVaultPairing, getPairingReceipt, pairingWasCommitted } from '../db/vault-switch';
import { parseStoredPairing, type StoredPairing } from './pairing-payload';
import {
  INITIAL_PAIRING_SNAPSHOT,
  nextPairingSnapshot,
  type PairingSnapshot,
  type UnpairReason,
} from './pairing-route';
import { uuidv7 } from './uuid';
import type { VaultPairingChoiceSnapshot } from '../db/vaultSwitchSql';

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

/**
 * v0.37.1 round 11 (review of round 10, finding 2): which pairing a request belongs to. Unlike
 * `revision`, it moves only when the credential changes or the same Vault's ID is re-minted.
 * A newer LAN address or desktop name keeps the same generation.
 * The API client binds a found route, the probe's side effects and every settings send to the
 * value it started under, so nothing from a previous pairing reaches the new one.
 */
let credentialGeneration = 0;
/** The token last read or written here; `undefined` until the first read. */
let knownToken: string | null | undefined;
/** Saves and clears so far, so a read that overlapped one is not taken as news. */
let credentialWrites = 0;
/** A staged pairing suspends every credential until its Vault transaction settles. */
let vaultTransitions = 0;
let pairingChangedWhileSuspended = false;

function noteCredential(token: string | null): void {
  if (knownToken !== undefined && knownToken !== token) credentialGeneration += 1;
  knownToken = token;
}

/** Synchronous; changes when this phone's pairing credential changes. */
export function getCredentialGeneration(): number {
  return credentialGeneration;
}

export function isCredentialCurrent(generation: number): boolean {
  return vaultTransitions === 0 && credentialGeneration === generation;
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

async function readStoredPairing(replacing = false): Promise<PairingInfo | null> {
  const raw = await SecureStore.getItemAsync(KEY);
  if (!raw) return null;
  let transition: { previous?: unknown; next?: unknown; receipt?: unknown; previousReceipt?: unknown } | undefined;
  try {
    transition = JSON.parse(raw)?.vaultTransition;
  } catch {
    return null;
  }
  if (!transition) return parseStoredPairing(raw);
  const next = parseStoredPairing(JSON.stringify(transition.next ?? null));
  if (!next) return null;
  const receipt = typeof transition.receipt === 'string' ? transition.receipt : next.deviceId;
  const committed = await getPairingReceipt();
  if (committed === receipt) {
    if (replacing) await checkpointPairing();
    return next;
  }
  if (transition.previousReceipt !== committed) return null;
  return parseStoredPairing(JSON.stringify(transition.previous ?? null));
}

export async function loadPairing(): Promise<PairingInfo | null> {
  // The `deviceId` guard inside `parseStoredPairing` is the v0.21 upgrade path: a
  // blob written before this release holds a token the desktop deleted, so it is
  // treated as absent rather than as a pairing that 401s on contact.
  while (vaultTransitions > 0) await credentialQueue;
  const writesBefore = credentialWrites;
  const info = await readStoredPairing();
  // A save or clear while this read was out already noted the newer credential.
  if (credentialWrites !== writesBefore) return loadPairing();
  noteCredential(info?.token ?? null);
  // A read can also resolve a staged commit whose outcome was temporarily unreadable.
  if (snapshot.paired !== (info !== null)) publish(info !== null);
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

/**
 * v0.37.1 round 12 (review of round 11, finding 2): one change to the stored pairing at a time.
 * The metadata updates below read the pairing, then write it back with one field changed; a save
 * of a new pairing that landed between their read and their write was overwritten with the
 * previous pairing's token. Saves, clears and those read-modify-writes now take turns.
 */
let credentialQueue: Promise<unknown> = Promise.resolve();

function inTurn<T>(change: () => Promise<T>): Promise<T> {
  const run = credentialQueue.then(change, change);
  credentialQueue = run.catch(() => {});
  return run;
}

async function savePairingNow(info: PairingInfo): Promise<void> {
  await SecureStore.setItemAsync(KEY, JSON.stringify(info));
  credentialWrites += 1;
  noteCredential(info.token);
  publish(true);
}

// Only failures known to precede the SQLite commit may revoke the new desktop registration.
const uncommittedPairingFailures = new WeakSet<object>();
class PairingCommitUncertainError extends Error {
  constructor(cause: unknown) {
    super('Could not determine whether pairing committed', { cause });
  }
}
export function pairingSaveDefinitelyUncommitted(error: unknown): boolean {
  return typeof error === 'object' && error !== null && uncommittedPairingFailures.has(error);
}

async function commitStagedPairing(
  previous: PairingInfo | null,
  next: PairingInfo,
  receipt: string,
  commit: () => Promise<void>,
): Promise<void> {
  const previousReceipt = await getPairingReceipt();
  await SecureStore.setItemAsync(KEY, JSON.stringify({ vaultTransition: { previous, next, receipt, previousReceipt } }));
  try {
    await commit();
  } catch (e) {
    // If SQLite committed but could not checkpoint, keep the recovery envelope on disk.
    let committed: boolean;
    try {
      committed = await pairingWasCommitted(receipt);
    } catch {
      throw new PairingCommitUncertainError(e);
    }
    if (!committed) throw e;
    noteCredential(next.token);
    return;
  }
  // The receipt already makes the new pairing durable. Compacting the record is optional.
  await SecureStore.setItemAsync(KEY, JSON.stringify(next)).catch(() => {});
  noteCredential(next.token);
}

function finishVaultTransition(): void {
  vaultTransitions -= 1;
  credentialGeneration += 1;
  credentialWrites += 1;
  if (vaultTransitions !== 0 || !pairingChangedWhileSuspended) return;
  pairingChangedWhileSuspended = false;
  publish(true);
}

/**
 * Stage the approved credential alongside the old one before changing SQLite. The Vault and
 * receipt commit together, so an interrupted transition can recover the credential that matches
 * the surviving database. Until the commit settles, old requests cannot send or apply replies.
 */
export function savePairing(
  info: PairingInfo,
  keepUnsent: boolean | null = null,
  confirmed?: VaultPairingChoiceSnapshot,
): Promise<void> {
  vaultTransitions += 1;
  credentialGeneration += 1;
  credentialWrites += 1;
  return inTurn(async () => {
    try {
      const previous = await readStoredPairing(true);
      await commitStagedPairing(previous, info, info.deviceId, () =>
        commitVaultPairing(info.vaultId, keepUnsent, info.deviceId, confirmed),
      );
      pairingChangedWhileSuspended = true;
    } catch (error) {
      if (!(error instanceof PairingCommitUncertainError) && typeof error === 'object' && error !== null) {
        uncommittedPairingFailures.add(error);
      }
      throw error;
    } finally {
      finishVaultTransition();
    }
  });
}

/**
 * Forget this phone's credential. `reason` is what the pairing screen tells the user:
 * `revoked` (the default) for everything the phone did not choose, `disconnected` for
 * its own Disconnect (v0.30.3). A bound clear still has to match when its turn comes.
 */
export function clearPairing(
  reason: UnpairReason = 'revoked',
  generation?: number,
  /** v0.37.2 (review round 3, B1): whether the work that saw the revocation still owns it (a
   *  sync run's `RunOwner`), checked in turn, after any wait there. Absent: always. */
  stillWanted: () => boolean = () => true,
): Promise<void> {
  return inTurn(async () => {
    if (generation !== undefined && !isCredentialCurrent(generation)) return;
    if (!stillWanted()) return;
    await SecureStore.deleteItemAsync(KEY);
    credentialWrites += 1;
    noteCredential(null);
    publish(false, reason);
  });
}

/** Change one field of the stored pairing, in turn with every save and clear, and only while the
 *  stored pairing is `forToken`'s (when given). Returns whether it wrote. */
function updateStored(
  forToken: string | undefined,
  change: (current: PairingInfo) => PairingInfo | null,
  /** v0.37.2 (review round 2): whether the work asking for the change still owns it (a sync
   *  run's `RunOwner`), checked in turn, after the wait. */
  stillWanted: () => boolean = () => true,
): Promise<boolean> {
  return inTurn(async () => {
    if (!stillWanted()) return false;
    const current = await readStoredPairing(true);
    if (!current || !stillWanted()) return false;
    // v0.37.1 round 11: an answer to a previous pairing's token says nothing about this one.
    if (forToken !== undefined && current.token !== forToken) return false;
    const next = change(current);
    if (!next) return false;
    await savePairingNow(next);
    return true;
  });
}

/** D5: update just the LAN address after a successful mDNS rediscovery. */
export async function updateLanAddr(lanAddr: string, forToken?: string, stillWanted?: () => boolean): Promise<void> {
  // v0.37.1 round 11: only into the pairing the walk that found the address belongs to.
  await updateStored(forToken, (current) => ({ ...current, lanAddr }), stillWanted);
}

/**
 * v0.30.2: the desktop authenticated our token and reports a different `vaultId`
 * than the one stored. Same token accepted means same `devices` table, i.e. the same
 * Vault — its id was re-minted (a config wiped by an uninstall, before ADR-0046).
 * Adopting the new id keeps `refusedByAnotherVault` meaningful: a later genuine
 * revocation must not be mistaken for "another Vault answered".
 */
export function updateVaultId(
  oldId: string,
  newId: string,
  forToken: string,
  stillWanted: () => boolean = () => true,
): Promise<void> {
  return inTurn(async () => {
    if (!stillWanted()) return;
    const current = await readStoredPairing(true);
    if (!stillWanted()) return;
    if (current?.token !== forToken || current.vaultId !== oldId || oldId === newId) return;
    const receipt = uuidv7();
    vaultTransitions += 1;
    credentialGeneration += 1;
    credentialWrites += 1;
    try {
      await commitStagedPairing(current, { ...current, vaultId: newId }, receipt, () => commitVaultIdChange(oldId, newId, receipt));
      pairingChangedWhileSuspended = true;
    } finally {
      finishVaultTransition();
    }
  });
}

/**
 * v0.30.3: remember what the desktop calls itself, from an authenticated `/health`.
 * Only a real change is written, so a probe per resolve costs no SecureStore write.
 */
export async function updateDesktopName(desktopName: string, forToken?: string, stillWanted?: () => boolean): Promise<void> {
  await updateStored(forToken, (current) => (current.desktopName === desktopName ? null : { ...current, desktopName }), stillWanted);
}
