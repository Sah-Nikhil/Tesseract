// The phone's database for tests: op-sqlite's connection over bun:sqlite, behind the wrappers the
// app puts on it. `connect` follows op-sqlite 17's `src/functions.ts` and `cpp/bridge.cpp`:
// - `execute` runs at once on the one connection, inside whatever transaction is open;
// - `transaction` calls wait their turn, each starting in a `setImmediate`; a finalized one refuses more;
// - a statement with result columns (`RETURNING` included) gives rows, and `rowsAffected` is always
//   `sqlite3_changes`, so after a read it is still the last write's count.

import { Database } from "bun:sqlite";
import { mock } from "bun:test";
import { join } from "node:path";

import { MIGRATIONS } from "../../apps/mobile/src/db/migrations";
import { runMigrations, type MigrationDb } from "../../apps/mobile/src/db/migrationRunner";
import { awaitTransactionCommit, queueTopLevelWrites } from "../../apps/mobile/src/db/queuedWrites";

export const MOBILE = join(import.meta.dir, "..", "..", "apps", "mobile", "src");

/** op-sqlite's connection type, by way of the app: `scripts/` has no such dependency. */
export type DB = ReturnType<typeof awaitTransactionCommit>;
type Row = Record<string, unknown>;
type Result = { rows: Row[]; rowsAffected: number };
type Tx = {
  execute: (sql: string, params?: unknown[]) => Promise<Result>;
  commit: () => Promise<Result>;
  rollback: () => Result;
};

/** Run around each statement, an explicit or final `COMMIT` included. Throw in `before` to make one fail. */
export interface Hooks {
  before?: (sql: string, params: unknown[]) => void | Promise<void>;
  after?: (sql: string, params: unknown[]) => void | Promise<void>;
}

/** One op-sqlite connection over `sqlite`. `hooks` is read at every statement, so a test may change it. */
export function connect(sqlite: Database, hooks: Hooks = {}): DB {
  const runSync = (sql: string, params: unknown[] = []): Result => {
    const statement = sqlite.prepare(sql);
    let rows: Row[] = [];
    if (statement.columnNames.length > 0) rows = statement.all(...(params as never[])) as Row[];
    else statement.run(...(params as never[]));
    return { rows, rowsAffected: (sqlite.query("SELECT changes() AS n").get() as { n: number }).n };
  };
  const execute = async (sql: string, params: unknown[] = []): Promise<Result> => {
    await Promise.resolve();
    await hooks.before?.(sql, params);
    const result = runSync(sql, params);
    await hooks.after?.(sql, params);
    return result;
  };

  const queue: (() => Promise<void>)[] = [];
  let busy = false;
  const startNext = () => {
    if (busy) return;
    const next = queue.shift();
    if (!next) return;
    busy = true;
    setImmediate(() => void next());
  };
  const transaction = (write: (tx: Tx) => Promise<void>) =>
    new Promise<void>((resolve, reject) => {
      queue.push(async () => {
        let finalized = false;
        const refuseFinalized = () => {
          if (finalized) throw new Error("Cannot execute query on finalized transaction");
        };
        const rollback = () => {
          refuseFinalized();
          const result = runSync("ROLLBACK");
          finalized = true;
          return result;
        };
        const commit = async () => {
          refuseFinalized();
          await hooks.before?.("COMMIT", []);
          const result = runSync("COMMIT");
          finalized = true;
          await hooks.after?.("COMMIT", []);
          return result;
        };
        try {
          runSync("BEGIN TRANSACTION");
          await write({
            execute: async (sql, params) => {
              refuseFinalized();
              return execute(sql, params);
            },
            commit,
            rollback,
          });
          if (!finalized) await commit();
          resolve();
        } catch (e) {
          if (!finalized) rollback();
          reject(e);
        } finally {
          busy = false;
          startNext();
        }
      });
      startNext();
    });
  return { execute, transaction } as unknown as DB;
}

/** A database with the phone's schema up to `upTo` and foreign keys on, for tests that run statements
 *  on it directly. `openPhone` is the one that goes through the app's own migration runner. */
export function phoneDb(upTo = Number.MAX_SAFE_INTEGER): Database {
  const db = new Database(":memory:");
  db.run("PRAGMA foreign_keys = OFF");
  for (const [n, statements] of MIGRATIONS) if (n <= upTo) for (const sql of statements) db.run(sql);
  db.run("PRAGMA foreign_keys = ON");
  return db;
}

export interface Phone {
  /** The connection as the app's own code gets it from `getDb()`. */
  db: DB;
  /** The same database, for seeding and for reading what was really stored. */
  sqlite: Database;
  hooks: Hooks;
  all: (sql: string, ...params: (string | number | null)[]) => Row[];
  one: (sql: string, ...params: (string | number | null)[]) => Row | null;
}

/** A phone whose database went through the real migrations, up to `version`, with foreign keys on. */
export async function openPhone(version = Number.MAX_SAFE_INTEGER): Promise<Phone> {
  const sqlite = new Database(":memory:");
  sqlite.run("PRAGMA foreign_keys = ON");
  const hooks: Hooks = {};
  const connection = connect(sqlite, hooks);
  await runMigrations(connection as unknown as MigrationDb, MIGRATIONS.filter(([n]) => n <= version));
  return {
    db: queueTopLevelWrites(awaitTransactionCommit(connection)),
    sqlite,
    hooks,
    all: (sql, ...params) => sqlite.query(sql).all(...params) as Row[],
    one: (sql, ...params) => sqlite.query(sql).get(...params) as Row | null,
  };
}

/** Files that exist on the fake phone, by URI. */
export const files = new Map<string, string>();

const uriOf = (parts: unknown[]): string => parts.map((p) => (typeof p === "string" ? p : (p as { uri: string }).uri)).join("/");

class FakeFile {
  readonly uri: string;
  constructor(...parts: unknown[]) {
    this.uri = uriOf(parts);
  }
  get exists() {
    return files.has(this.uri);
  }
  delete() {
    if (!files.delete(this.uri)) throw new Error(`missing: ${this.uri}`);
  }
}

class FakeDirectory {
  readonly uri: string;
  constructor(...parts: unknown[]) {
    this.uri = uriOf(parts);
  }
  create() {}
}

/**
 * Replaces the native modules `db/queries.ts` and `api/` reach. Call it before importing any of
 * them (with `await import`). `getDb` is what the app's own modules then open.
 */
export function stubNativeModules(getDb: () => DB | null = () => null): void {
  mock.module("expo-file-system", () => ({ File: FakeFile, Directory: FakeDirectory, Paths: { document: { uri: "file:///phone" } } }));
  mock.module("expo-crypto", () => ({ getRandomBytes: (n: number) => crypto.getRandomValues(new Uint8Array(n)) }));
  mock.module("@modules/share-intent", () => ({ shareLog: () => {} }));
  mock.module(join(MOBILE, "db", "index.ts"), () => ({ nowMs: () => Date.now(), getDb: async () => getDb() }));
  mock.module(join(MOBILE, "ai", "timingLog.ts"), () => ({ recordTiming: () => {} }));
}
