// v0.37.1 round 12 (review of round 11, finding 1): every local write waits for any open sync
// transaction instead of joining it.
//
// The phone has one SQLite connection. op-sqlite queues `db.transaction(...)` calls behind each
// other, but a plain `db.execute(...)` runs at once on that connection — so a rename, a note
// body save or a learned spelling made while a sync transaction was open ran *inside* that
// transaction. If the sync's write then failed, the rollback undid the user's save after the
// screen had reported it saved. This wrapper sends every top-level statement that can change the
// database through `transaction`, so it queues behind an open sync transaction and commits on
// its own. Reads stay direct (a read can't be undone, and queueing reads would slow every
// screen while a pull runs).
//
// A function that writes more than one statement for one change (the values and the
// `needs_push` / `modified_at` revision that sends them) must still use one `db.transaction`
// itself: queued one by one, a sync transaction could land between its statements.
//
// Never call the wrapped `execute` for a write from inside a `transaction` callback — it would
// wait for the transaction it is part of. Callbacks use their `tx` (every one in `db/` does).

import type { DB } from '@op-engineering/op-sqlite';

/** The part of op-sqlite's `DB` this wrapper touches. */
export interface QueueableDb<R> {
  execute: (sql: string, params?: never[]) => Promise<R>;
  transaction: (fn: (tx: { execute: (sql: string, params?: never[]) => Promise<R> }) => Promise<void>) => Promise<void>;
}

const READ = /^\s*(SELECT|EXPLAIN)\b/i;
const WITH = /^\s*WITH\b/i;
const WRITE_WORD = /\b(INSERT|UPDATE|DELETE|REPLACE)\b/i;
/** Statements that must not run inside a transaction or manage one themselves. */
const PASS_THROUGH = /^\s*(PRAGMA|BEGIN|COMMIT|END|ROLLBACK|SAVEPOINT|RELEASE|VACUUM|ATTACH|DETACH)\b/i;

/** Whether `sql` goes straight to the connection (a read, or a statement that can't be queued). */
export function runsDirect(sql: string): boolean {
  if (READ.test(sql) || PASS_THROUGH.test(sql)) return true;
  return WITH.test(sql) && !WRITE_WORD.test(sql);
}

/** `db` with every top-level write queued as a transaction of its own (see the file comment). */
export function queueTopLevelWrites<R, D extends QueueableDb<R>>(db: D): D {
  const execute = async (sql: string, params?: never[]): Promise<R> => {
    if (runsDirect(sql)) return db.execute(sql, params);
    let result: R | undefined;
    await db.transaction(async (tx) => {
      result = await tx.execute(sql, params);
    });
    return result as R;
  };
  return { ...db, execute };
}

/** op-sqlite starts its implicit commit without awaiting it. Surface commit errors to callers. */
export function awaitTransactionCommit(db: DB): DB {
  const transaction: DB['transaction'] = (write) => db.transaction(async (tx) => {
    let finalized = false;
    await write({
      ...tx,
      commit: async () => {
        const result = await tx.commit();
        finalized = true;
        return result;
      },
      rollback: () => {
        const result = tx.rollback();
        finalized = true;
        return result;
      },
    });
    if (!finalized) await tx.commit();
  });
  return { ...db, transaction };
}
