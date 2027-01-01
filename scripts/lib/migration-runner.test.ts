// v0.37.1 fix round 1 (B2) — the phone's migration runner on bun's SQLite with the real
// migrations: the version is written with the schema in one transaction, and a phone left at
// version 17 with migration 18's column already present (the old runner, killed between its
// commit and its version write) opens again.

import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";

import { MIGRATIONS } from "../../apps/mobile/src/db/migrations";
import { runMigrations, type MigrationDb } from "../../apps/mobile/src/db/migrationRunner";
import { connect, type Hooks } from "./phone-db.testkit";

const adapter = (db: Database, hooks?: Hooks) => connect(db, hooks) as unknown as MigrationDb;

const version = (db: Database) => (db.query("PRAGMA user_version").get() as { user_version: number }).user_version;
const hasColumn = (db: Database, table: string, col: string) =>
  (db.query(`PRAGMA table_info(${table})`).all() as { name: string }[]).some((c) => c.name === col);

describe("v0_37_1 the phone's migration runner (fix round 1, B2)", () => {
  // A reused or misplaced number would be skipped for good on a phone that is already past it.
  test("the versions run 1, 2, 3 … with none twice, missing or out of order", () => {
    expect(MIGRATIONS.map(([n]) => n)).toEqual(MIGRATIONS.map((_, i) => i + 1));
  });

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
    const before = (sql: string) => {
      if (/PRAGMA user_version\s*=/.test(sql) && !db.inTransaction) throw new Error("killed");
    };
    await runMigrations(adapter(db, { before }), MIGRATIONS);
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
