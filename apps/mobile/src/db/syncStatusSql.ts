// v0.37.2 (review round 2, blocker 1): the two sync-status writes that happen outside a run's
// bound database — Last error for a run the stall watch gave up on, and for a run that found the
// phone's notes belonging to another Vault. Both are queued transactions, so they can wait behind
// another write; whether the write still belongs to the current state is decided inside the
// transaction, after that wait (`stillCurrent`), never before it.

/** `sync_meta` keys of the Stream header's status (`api/sync.ts`). */
export const LAST_SYNC_AT_KEY = 'tesseract.lastSyncAt';
export const LAST_SYNC_STATUS_KEY = 'tesseract.lastSyncStatus';

interface StatusTx {
  execute: (sql: string, params?: never[]) => Promise<unknown>;
}

interface StatusDb {
  transaction: (fn: (tx: StatusTx) => Promise<void>) => Promise<void>;
}

/** Writes Last error (`status`, at `at`) in a queued transaction, only if `stillCurrent()` holds
 *  once the transaction runs. Returns whether it wrote. */
export async function recordSyncStatus(db: StatusDb, status: string, at: number, stillCurrent: () => boolean): Promise<boolean> {
  let wrote = false;
  await db.transaction(async (tx) => {
    if (!stillCurrent()) return;
    await tx.execute('INSERT OR REPLACE INTO sync_meta (key, value) VALUES (?, ?), (?, ?)', [
      LAST_SYNC_AT_KEY,
      String(at),
      LAST_SYNC_STATUS_KEY,
      status,
    ] as never[]);
    wrote = true;
  });
  return wrote;
}
