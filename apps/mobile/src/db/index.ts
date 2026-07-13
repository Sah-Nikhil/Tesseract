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
      await db.transaction(async (tx) => {
        for (const stmt of statements) {
          await tx.execute(stmt);
        }
      });
      await db.execute(`PRAGMA user_version = ${n}`);
      version = n;
    }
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
