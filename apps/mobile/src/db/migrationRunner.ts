// The phone's `PRAGMA user_version` migration runner (v0.11 D3), pure over an op-sqlite-shaped
// connection so `scripts/lib/migration-runner.test.ts` runs it on bun's SQLite. `db/index.ts`
// hands it the real connection and `MIGRATIONS`.
//
// v0.37.1 fix round 1 (B2):
// - The version is written **inside** each migration's transaction. It used to be written after
//   the commit, so an app killed between the two kept the new schema at the old version, and
//   every later launch failed re-running the migration ("duplicate column name:
//   transcript_original") — the database could no longer be opened.
// - Recovery for a phone already stuck that way: an `ALTER TABLE … ADD COLUMN …` whose column
//   already exists is skipped (only that column-adding statement; everything else runs). Such a
//   column can only be there because the same statement committed once before.

/** The slice of op-sqlite the runner uses. */
export interface MigrationDb {
  execute(sql: string, params?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
  transaction(fn: (tx: MigrationDb) => Promise<void>): Promise<void>;
}

const ADD_COLUMN = /^\s*ALTER\s+TABLE\s+(\w+)\s+ADD\s+COLUMN\s+(\w+)/i;

/** Whether `stmt` adds a column the table already has (the interrupted-upgrade case). */
async function columnAlreadyAdded(tx: MigrationDb, stmt: string): Promise<boolean> {
  const m = ADD_COLUMN.exec(stmt);
  if (!m) return false;
  const info = await tx.execute(`PRAGMA table_info(${m[1]})`);
  return info.rows.some((r) => String(r.name).toLowerCase() === m[2].toLowerCase());
}

export async function runMigrations(db: MigrationDb, migrations: readonly (readonly [number, readonly string[]])[]): Promise<void> {
  const result = await db.execute('PRAGMA user_version');
  let version = Number(result.rows[0]?.user_version ?? 0);
  for (const [n, statements] of migrations) {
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
async function applyMigration(db: MigrationDb, n: number, statements: readonly string[]): Promise<void> {
  await db.execute('PRAGMA foreign_keys = OFF');
  try {
    await db.transaction(async (tx) => {
      for (const stmt of statements) {
        if (await columnAlreadyAdded(tx, stmt)) continue;
        await tx.execute(stmt);
      }
      // With enforcement off, a migration that orphans a row would commit happily
      // and surface much later as corrupt data. Throwing here rolls the transaction
      // back and leaves the DB on the previous `user_version`.
      const check = await tx.execute('PRAGMA foreign_key_check');
      if (check.rows.length > 0) {
        throw new Error(`migration ${n} left ${check.rows.length} foreign key violation(s)`);
      }
      // Fix round 1 (B2): in the same transaction as the schema change (a header write SQLite
      // commits or rolls back with it), so the two can never disagree.
      await tx.execute(`PRAGMA user_version = ${n}`);
    });
  } finally {
    // Restore enforcement whether or not the migration succeeded — this connection
    // lives for the whole app run, and leaving FKs off would silently disable every
    // cascade in the schema.
    await db.execute('PRAGMA foreign_keys = ON');
  }
}
