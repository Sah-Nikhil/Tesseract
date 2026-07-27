import { open, type DB } from '@op-engineering/op-sqlite';
import { MIGRATIONS } from './migrations';

// v0.11 D3: `PRAGMA user_version`-loop migration runner — same pattern as desktop's
// `apps/desktop/src-tauri/src/db/mod.rs`, just in TS over op-sqlite. One connection
// for the app's lifetime (op-sqlite is JSI/synchronous-capable, no pooling needed
// at this scale).
let dbInstance: DB | null = null;

async function runMigrations(db: DB): Promise<void> {
  const result = await db.execute('PRAGMA user_version');
  let version = (result.rows[0]?.user_version as number) ?? 0;
  for (const [n, statements] of MIGRATIONS) {
    if (version < n) {
      await applyMigration(db, n, statements);
      version = n;
    }
  }
}

/** One migration, in its own transaction, with FK enforcement disabled *around* it
 *  and a post-condition FK audit before the commit. Mirrors desktop's
 *  `db/mod.rs::run_migrations_to` / `apply_migration` — SQLite's own documented
 *  procedure for "other kinds of table schema changes".
 *
 *  This is NOT belt-and-braces, and it is not optional for a migration that rebuilds
 *  a table (v0.17's MIGRATION_7 is the first). With `foreign_keys = ON`, `DROP TABLE
 *  objects` performs an implicit `DELETE FROM objects`, and that DELETE FIRES EVERY
 *  `ON DELETE CASCADE` pointing at it — silently emptying object_ext_task,
 *  object_ext_contact, attachments and object_tags before the drop completes.
 *  `PRAGMA defer_foreign_keys` does NOT prevent this: it defers constraint
 *  *checking*, not referential *actions*. And a plain `PRAGMA foreign_keys` is a
 *  documented no-op inside a transaction, so it has to be set out here. */
async function applyMigration(db: DB, n: number, statements: string[]): Promise<void> {
  await db.execute('PRAGMA foreign_keys = OFF');
  try {
    await db.transaction(async (tx) => {
      for (const stmt of statements) {
        await tx.execute(stmt);
      }
      // With enforcement off, a migration that orphans a row would commit happily
      // and surface much later as corrupt data. Throwing here rolls the transaction
      // back and leaves the DB on the previous `user_version`.
      const check = await tx.execute('PRAGMA foreign_key_check');
      if (check.rows.length > 0) {
        throw new Error(`migration ${n} left ${check.rows.length} foreign key violation(s)`);
      }
    });
    await db.execute(`PRAGMA user_version = ${n}`);
  } finally {
    // Restore enforcement whether or not the migration succeeded — this connection
    // lives for the whole app run, and leaving FKs off would silently disable every
    // cascade in the schema.
    await db.execute('PRAGMA foreign_keys = ON');
  }
}

/** Idempotent — safe to call repeatedly; returns the same open connection. */
export async function getDb(): Promise<DB> {
  if (dbInstance) return dbInstance;
  const db = open({ name: 'tesseract.db' });
  // SQLite defaults this OFF per-connection — without it, every `ON DELETE
  // CASCADE` in the schema (attachments/object_tags → objects) silently doesn't
  // fire, leaking orphaned rows on every hard delete. Matches desktop's
  // `db/mod.rs`, which sets the same pragma for the same reason.
  await db.execute('PRAGMA foreign_keys = ON');
  await runMigrations(db);
  dbInstance = db;
  return db;
}

export function nowMs(): number {
  return Date.now();
}
