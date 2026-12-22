// v0.37.1 fix round 1 (B2) — the phone's migration runner on bun's SQLite with the real
// migrations: the version is written with the schema in one transaction, and a phone left at
// version 17 with migration 18's column already present (the old runner, killed between its
// commit and its version write) opens again.

import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";

import { MIGRATIONS } from "../../apps/mobile/src/db/migrations";
import { runMigrations, type MigrationDb } from "../../apps/mobile/src/db/migrationRunner";

/** bun:sqlite as op-sqlite's `execute` / `transaction`. `failOutsideTx` makes a statement
 *  matching it throw when run outside a transaction — the app killed between the commit and
 *  a version write made after it. */
function adapter(db: Database, failOutsideTx?: RegExp): MigrationDb {
  let inTx = false;
  const execute = async (sql: string, params: unknown[] = []) => {
    if (!inTx && failOutsideTx?.test(sql)) throw new Error("killed");
    const st = db.prepare(sql);
    if (/^\s*(SELECT|PRAGMA)/i.test(sql) && !/=/.test(sql)) return { rows: st.all(...(params as never[])) as Record<string, unknown>[] };
    st.run(...(params as never[]));
    return { rows: [] };
  };
  const a: MigrationDb = {
    execute,
    transaction: async (fn) => {
      db.run("BEGIN");
      inTx = true;
      try {
        await fn(a);
        db.run("COMMIT");
      } catch (e) {
        db.run("ROLLBACK");
        throw e;
      } finally {
        inTx = false;
      }
    },
  };
  return a;
}

const version = (db: Database) => (db.query("PRAGMA user_version").get() as { user_version: number }).user_version;
const hasColumn = (db: Database, table: string, col: string) =>
  (db.query(`PRAGMA table_info(${table})`).all() as { name: string }[]).some((c) => c.name === col);

describe("v0_37_1 the phone's migration runner (fix round 1, B2)", () => {
  test("v0_37_1 a fresh phone reaches the newest version", async () => {
    const db = new Database(":memory:");
    await runMigrations(adapter(db), MIGRATIONS);
    expect(version(db)).toBe(MIGRATIONS[MIGRATIONS.length - 1][0]);
    expect(hasColumn(db, "objects", "transcript_original")).toBe(true);
  });

  test("v0_37_1 the version is written inside the schema transaction, never after it", async () => {
    const db = new Database(":memory:");
    await runMigrations(adapter(db), MIGRATIONS.filter((m) => m[0] <= 17));
    // An app killed right after a migration's commit could not have written a version outside it.
    await runMigrations(adapter(db, /PRAGMA user_version\s*=/), MIGRATIONS);
    expect(version(db)).toBe(MIGRATIONS[MIGRATIONS.length - 1][0]);
    expect(hasColumn(db, "objects", "transcript_original")).toBe(true);
  });

  test("v0_37_1 a phone stuck at 17 with the column already added opens, and keeps its rows", async () => {
    const db = new Database(":memory:");
    await runMigrations(adapter(db), MIGRATIONS.filter((m) => m[0] <= 17));
    db.run(
      "INSERT INTO objects (id, type, content, source, created_at, modified_at, needs_push) VALUES ('m', 'voice_memo', '{\"w\":1}', 'capture_stream', 1, 2, 0)",
    );
    // What the old runner left: 18's column committed, the version still 17.
    db.run("ALTER TABLE objects ADD COLUMN transcript_original TEXT");
    expect(version(db)).toBe(17);
    await runMigrations(adapter(db), MIGRATIONS);
    expect(version(db)).toBe(MIGRATIONS[MIGRATIONS.length - 1][0]);
    expect(db.query("SELECT content FROM objects WHERE id = 'm'").get()).toEqual({ content: '{"w":1}' });
  });
});
