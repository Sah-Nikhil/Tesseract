// A phone that updates from an old build keeps everything it has. The app's own opener (`db/index.ts`)
// opens a database filled at an old version, on disk, and every row is compared before and after.

import { Database } from "bun:sqlite";
import { afterAll, describe, expect, mock, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { MIGRATIONS } from "../../apps/mobile/src/db/migrations";
import { runMigrations, type MigrationDb } from "../../apps/mobile/src/db/migrationRunner";
import { connect, MOBILE, type DB, type Hooks } from "./phone-db.testkit";

const dir = mkdtempSync(join(tmpdir(), "phone-upgrade-"));
const sqlite = new Database(join(dir, "tesseract.db"));
const hooks: Hooks = {};
afterAll(() => {
  sqlite.close(true);
  rmSync(dir, { recursive: true, force: true });
});
mock.module("@op-engineering/op-sqlite", () => ({ open: () => connect(sqlite, hooks) }));
/** The opener as one launch of the app has it: it keeps its connection for as long as it lives. */
const launch = async (name: string) => (await import(`${join(MOBILE, "db", "index.ts")}?${name}`)) as { getDb: () => Promise<DB> };

type Row = Record<string, unknown>;
const NEWEST = MIGRATIONS[MIGRATIONS.length - 1][0];
const migrate = (db: Database, to: number) =>
  runMigrations(connect(db) as unknown as MigrationDb, MIGRATIONS.filter(([n]) => n <= to));
const version = (db: Database) => (db.query("PRAGMA user_version").get() as { user_version: number }).user_version;
const columns = (db: Database, table: string) => (db.query(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
/** Full-text search as the app joins it: the index is keyed on `objects.rowid`. */
const found = (db: Database, word: string) =>
  (db.query("SELECT o.id FROM fts_objects f JOIN objects o ON o.rowid = f.rowid WHERE fts_objects MATCH ? ORDER BY o.id").all(word) as { id: string }[]).map(
    (r) => r.id,
  );

/** Every ordinary table's rows, rowids included, read through the columns they have now. */
function snapshot(db: Database): () => Record<string, Row[]> {
  const tables = (db.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'fts_%'").all() as { name: string }[]).map((t) => t.name);
  const reads = tables.map((t) => [t, `SELECT rowid AS _rowid, ${columns(db, t).join(", ")} FROM ${t} ORDER BY _rowid`] as const);
  return () => Object.fromEntries(reads.map(([t, sql]) => [t, db.query(sql).all() as Row[]]));
}

/** A used phone at version 6: gaps in the rowids (deleted captures), and a different value in every column. */
function fillAtVersion6(db: Database) {
  db.run("INSERT INTO collections VALUES ('box', 'Box', 'user', 11, 1.5, 2.5, 3.5, 4.5)");
  db.run("INSERT INTO tags VALUES ('t1', 'garden'), ('t2', 'tools')");
  db.run(
    `INSERT INTO objects (rowid, id, type, title, ai_title, ai_summary, content, source, created_at, modified_at, primary_collection_id,
       pinned, list_pinned, canvas_id, canvas_x, canvas_y, deleted_at, ai_enriched_by, needs_push, content_text, pending_pipeline, wav_path,
       draft_tags, content_format, duration_ms)
     VALUES (7, 'memo', 'voice_memo', 'Seedlings', 'Ai seedlings', 'Summary words', '{"w":1}', 'capture_stream', 21, 22, 'box',
       1, 2, 'board', 5.5, 6.5, NULL, 'mobile_draft', 1, 'water the tomatoes', 'transcribe', 'file:///memos/7.wav', '["garden"]', 'markdown', 1234)`,
  );
  db.run(
    "INSERT INTO objects (rowid, id, type, title, content_text, source, created_at, modified_at, deleted_at) VALUES " +
      "(90, 'note', 'note', 'Spades', 'sharpen blades', 'note_editor', 31, 32, NULL), " +
      "(4000, 'task', 'task', 'Trashed', 'mulch', 'capture_stream', 41, 42, 43), (4100, 'person', 'contact', 'Nobody', NULL, 'capture_stream', 51, 52, NULL)",
  );
  db.run("INSERT INTO object_tags VALUES ('memo', 't1'), ('memo', 't2'), ('note', 't2')");
  db.run("INSERT INTO object_ext_task VALUES ('task', 'in_progress', 99)");
  db.run("INSERT INTO object_ext_contact VALUES ('person', 'x@example.com', '123', '@x')");
  db.run(
    "INSERT INTO attachments VALUES ('unsent', 'memo', 'file:///memos/7.m4a', 'audio/mp4', 'heard', 61, 1, 'file:///memos/7.m4a', 1), " +
      "('remote', 'note', 'attachments/r.jpg', 'image/jpeg', NULL, 62, 0, NULL, 0)",
  );
  db.run("INSERT INTO relationships VALUES ('r', 'memo', 'note', 'related', 'user', 71)");
  db.run("INSERT INTO sync_meta VALUES ('tesseract.syncCursor', '500'), ('tesseract.wifiOnlyDownloads', '0')");
}

describe("updating a phone that is in use", () => {
  test("from version 6: every row, link, file and search survives, even when the first launch is cut short", async () => {
    await migrate(sqlite, 6);
    fillAtVersion6(sqlite);
    const read = snapshot(sqlite);
    const before = read();
    const v6Columns = columns(sqlite, "objects");
    const schema = () => sqlite.query("SELECT name, sql FROM sqlite_master WHERE tbl_name = 'objects' AND type IN ('index', 'trigger') AND sql NOT NULL ORDER BY name").all() as Row[];
    const schemaBefore = schema();
    expect(schemaBefore).toHaveLength(10);

    // The first try fails in the middle of a step. The next one opens the same file again.
    const { getDb } = await launch("first");
    hooks.before = (sql) => {
      if (sql.startsWith("DROP TABLE objects")) throw new Error("disk full");
    };
    await expect(getDb()).rejects.toThrow("disk full");
    expect([version(sqlite), read()]).toEqual([6, before]);
    hooks.before = undefined;
    const db = await getDb();

    expect(version(sqlite)).toBe(NEWEST);
    expect((await db.execute("PRAGMA foreign_keys")).rows).toEqual([{ foreign_keys: 1 }]);
    expect((await db.execute("PRAGMA journal_mode")).rows).toEqual([{ journal_mode: "wal" }]);
    expect(sqlite.query("PRAGMA foreign_key_check").all()).toEqual([]);

    // v0.31.1 asks for everything once more, by forgetting the cursor and nothing else.
    before.sync_meta = before.sync_meta.filter((r) => r.key !== "tesseract.syncCursor");
    expect(read()).toEqual(before);
    expect(schema()).toEqual(expect.arrayContaining(schemaBefore));
    // Nothing is invented for what an old row never recorded.
    const added = columns(sqlite, "objects").filter((c) => !v6Columns.includes(c));
    expect(added.length).toBeGreaterThan(10);
    for (const row of sqlite.query(`SELECT ${added.join(", ")} FROM objects`).all() as Row[]) {
      expect(Object.values(row).filter((v) => v !== null && v !== 0)).toEqual([]);
    }

    // Search finds the right rows, and its index follows later changes.
    expect([found(sqlite, "tomatoes"), found(sqlite, "spades"), found(sqlite, "mulch")]).toEqual([["memo"], ["note"], ["task"]]);
    await db.execute("UPDATE objects SET content_text = 'prune roses' WHERE id = 'memo'");
    await db.execute("INSERT INTO object_ext_bookmark VALUES ('note', 'a comment')");
    await db.execute("DELETE FROM objects WHERE id = 'note'");
    await db.execute("INSERT INTO objects (id, type, title, source, created_at, modified_at) VALUES ('new', 'a_later_type', 'Compost', 'x', 1, 1)");
    expect([found(sqlite, "tomatoes"), found(sqlite, "roses"), found(sqlite, "spades"), found(sqlite, "compost")]).toEqual([[], ["memo"], [], ["new"]]);
    sqlite.run("INSERT INTO fts_objects(fts_objects, rank) VALUES ('integrity-check', 1)");
    // Deleting the note took its tag, its file and its comment with it.
    const owners = ["object_tags", "attachments", "object_ext_bookmark"].map((t) => `SELECT object_id FROM ${t}`).join(" UNION ALL ");
    expect(sqlite.query(owners).all()).toEqual([{ object_id: "memo" }, { object_id: "memo" }, { object_id: "memo" }]);
  });

  test("a launch with nothing to migrate still enforces the links between rows", async () => {
    sqlite.run("PRAGMA foreign_keys = OFF"); // how SQLite gives every new connection
    const db = await (await launch("next")).getDb();
    expect((await db.execute("PRAGMA foreign_keys")).rows).toEqual([{ foreign_keys: 1 }]);
  });

  test("the rebuilt objects table still refuses and fills in what it did before", async () => {
    const insert = "INSERT INTO objects (id, type, source, created_at, modified_at";
    expect(() => sqlite.run(`${insert}, ai_enriched_by) VALUES ('x', 'note', 'x', 1, 1, 'someone')`)).toThrow("CHECK");
    expect(() => sqlite.run(`${insert}, content_format) VALUES ('x', 'note', 'x', 1, 1, 'html')`)).toThrow("CHECK");
    expect(() => sqlite.run(`${insert}, primary_collection_id) VALUES ('x', 'note', 'x', 1, 1, 'nowhere')`)).toThrow("FOREIGN KEY");
    sqlite.run(`${insert}) VALUES ('x', 'note', 'x', 1, 1)`);
    expect(sqlite.query("SELECT content_format, pinned, list_pinned, needs_push FROM objects WHERE id = 'x'").get()).toEqual({
      content_format: "tiptap",
      pinned: 0,
      list_pinned: 0,
      needs_push: 0,
    });
  });

  test("a Deletion Marker holds no words of what was deleted", () => {
    expect(columns(sqlite, "stream_tombstones")).toEqual(["object_id", "type", "created_at", "purged_at"]);
  });

  test("from version 25: a delete that is still waiting to be sent goes on waiting", async () => {
    const db = new Database(":memory:");
    db.run("PRAGMA foreign_keys = ON");
    await migrate(db, 25);
    db.run("INSERT INTO objects (id, type, source, created_at, modified_at, deleted_at) VALUES ('hidden', 'note', 'x', 1, 1, 100), ('here', 'note', 'x', 1, 1, NULL)");
    db.run("INSERT INTO pending_trash VALUES ('hidden', 106)");
    const read = snapshot(db);
    const before = read();
    await migrate(db, NEWEST);
    expect(read()).toEqual(before);
    expect(db.query("SELECT * FROM pending_trash").all()).toEqual([{ object_id: "hidden", send_after: 106, hidden_at: null, claimed: 0 }]);
    db.run("INSERT INTO kept_purges VALUES ('hidden', 7)");
    db.run("DELETE FROM objects WHERE id = 'hidden'");
    expect(db.query("SELECT object_id FROM pending_trash UNION ALL SELECT object_id FROM kept_purges").all()).toEqual([]);
  });
});
