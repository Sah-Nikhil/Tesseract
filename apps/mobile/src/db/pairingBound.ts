// v0.37.1 round 12 (review of round 11, finding 2): a sync run writes only into the Vault and the
// pairing it started under.
//
// A run reads a page, a pending row or a cursor from the desktop, then writes it here. The user
// can re-pair in between: the pairing store suspends old credentials before committing the new
// Vault and pairing receipt in one transaction (`commitVaultPairing`). A run that went on
// writing after that put the old Vault's notes into the new Vault's database, committed the old
// Vault's cursor there (so the new Vault's history was skipped), or marked a kept unsent row as
// sent to the old desktop (so the new one never got it).
//
// Every write a run makes goes through `bindToPairing`: inside the write's own transaction, before
// anything is written, it checks that the phone's notes still belong to the run's Vault
// (`sync_meta`'s `DATA_VAULT_KEY`, which `commitVaultPairing` changes in its transaction) and that the
// pairing credential is still the run's (`isCurrent`). Transactions are queued one at a time, so
// a switch either committed before the check (the write is refused) or starts after the write
// commits (and then removes or re-marks what it must). Reads stay direct.

import { runsDirect } from './queuedWrites';
import { DATA_VAULT_KEY } from './vaultSwitchSql';
import { PairingChangedError, SyncRunSupersededError } from '../lib/reachability';

type Result = { rows: Record<string, unknown>[] };
type Exec<R> = (sql: string, params?: never[]) => Promise<R>;

/** The part of op-sqlite's `DB` this wrapper touches. */
export interface BindableDb<R> {
  execute: Exec<R>;
  transaction: (fn: (tx: { execute: Exec<R> }) => Promise<void>) => Promise<void>;
}

export interface PairingBinding {
  /** The Vault the run started under (its stored pairing's `vaultId`). */
  vaultId: string;
  /** Whether the run's pairing credential is still this phone's (`getCredentialGeneration`). */
  isCurrent: () => boolean;
  /** v0.37.2 (review B3): for a sync run, whether it is still the current run (`isCurrentRun`).
   *  A run the stall watch gave up on, or one a newer run replaced, writes nothing more. Absent
   *  for writes that belong to no run (History's one-note push). */
  isRunCurrent?: () => boolean;
}

// v0.37.2 (review B3): defined beside `PairingChangedError`, re-exported for the writers here.
export { SyncRunSupersededError };

export const LOCAL_VAULT_MISMATCH_MESSAGE =
  'The notes on this phone belong to a different Vault. Open Settings → Desktop, disconnect, then scan a new pairing code to choose which notes to keep.';

export class LocalVaultMismatchError extends PairingChangedError {
  constructor() {
    super(LOCAL_VAULT_MISMATCH_MESSAGE);
  }
}

/** Throws `PairingChangedError` unless the phone's notes and credential are still `binding`'s.
 *  A phone that never recorded its Vault (paired before v0.31.15, not yet synced) passes. */
export async function assertBound<R extends Result>(exec: Exec<R>, binding: PairingBinding): Promise<void> {
  if (!binding.isCurrent()) throw new PairingChangedError();
  if (binding.isRunCurrent && !binding.isRunCurrent()) throw new SyncRunSupersededError();
  const r = await exec('SELECT value FROM sync_meta WHERE key = ?', [DATA_VAULT_KEY] as never[]);
  const stored = r.rows[0]?.value;
  if (!binding.isCurrent()) throw new PairingChangedError();
  // v0.37.2 (review B3): checked again after the await, as the credential is. Past this point the
  // write runs to commit inside its transaction, ahead of any newer run's (they queue behind it).
  if (binding.isRunCurrent && !binding.isRunCurrent()) throw new SyncRunSupersededError();
  if (typeof stored === 'string' && stored !== '' && stored !== binding.vaultId) throw new LocalVaultMismatchError();
}

/** `db`, with every transaction and every top-level write refused once the run's pairing has
 *  gone (see the file comment). */
export function bindToPairing<R extends Result, D extends BindableDb<R>>(db: D, binding: PairingBinding): D {
  const transaction = (fn: (tx: { execute: Exec<R> }) => Promise<void>) =>
    db.transaction(async (tx) => {
      await assertBound(tx.execute, binding);
      await fn(tx);
    });
  const execute: Exec<R> = async (sql, params) => {
    if (runsDirect(sql)) return db.execute(sql, params);
    let result: R | undefined;
    await transaction(async (tx) => {
      result = await tx.execute(sql, params);
    });
    return result as R;
  };
  return { ...db, execute, transaction };
}
