// v0.45.1 (second review of ADR-0066): a purge on the desktop must not erase what the desktop never got.
// Run against a real SQLite engine with the phone's own schema (`apps/mobile/src/db/tombstoneSql.ts`).
import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";

import { MIGRATIONS } from "../../apps/mobile/src/db/migrations";
import {
  DEFER_KEYS_SQL,
  HOLDS_UNSENT_SQL,
  MOVE_OBJECT_SQL,
  OBJECT_CHILD_TABLES,
  SEND_FILES_AGAIN_SQL,
} from "../../apps/mobile/src/db/tombstoneSql";
import { HIDE_OBJECT_SQL, PROMISE_TRASH_SQL } from "../../apps/mobile/src/db/trashSql";

function phoneDb(): Database {
  const db = new Database(":memory:");
  db.run("PRAGMA foreign_keys = OFF");
  for (const [, statements] of MIGRATIONS) for (const sql of statements) db.run(sql);
  db.run("PRAGMA foreign_keys = ON");
  return db;
}
const add = (db: Database, id: string, type: string, needsPush: 0 | 1, deletedAt: number | null = 50) =>
  db
    .query(
      "INSERT INTO objects (id, type, title, content, content_text, source, created_at, modified_at, needs_push, deleted_at) " +
        "VALUES (?, ?, 'Shelf', 'x', 'ninety two centimetres', 'capture_stream', 1, 1, ?, ?)",
    )
    .run(id, type, needsPush, deletedAt);
const file = (db: Database, id: string, objectId: string, needsPush: 0 | 1, path: string | null = "file:///f") =>
  db
    .query("INSERT INTO attachments (id, object_id, file_path, mime_type, created_at, local_path, needs_push) VALUES (?, ?, 'f', 'audio/m4a', 1, ?, ?)")
    .run(id, objectId, path, needsPush);
const holds = (db: Database, id: string) => db.query(HOLDS_UNSENT_SQL).get(id) !== null;
/** As `applyTombstone` does it, the delete that follows included. */
const purge = (db: Database, id: string) =>
  db.transaction(() => {
    if (holds(db, id)) {
      db.run(DEFER_KEYS_SQL);
      for (const sql of MOVE_OBJECT_SQL) db.query(sql).run("new", id);
      db.query(SEND_FILES_AGAIN_SQL).run("new");
    }
    db.query("DELETE FROM objects WHERE id = ?").run(id);
  })();
const row = (db: Database, id: string) => db.query("SELECT type, content, needs_push, deleted_at FROM objects WHERE id = ?").get(id);

describe("v0_45_1 a purge on the desktop", () => {
  test("v0_45_1 a recording that never went up goes on under a new id, with every file to be sent", () => {
    const db = phoneDb();
    add(db, "a", "voice_memo", 0);
    file(db, "f1", "a", 1);
    file(db, "f2", "a", 0);
    purge(db, "a");
    expect(row(db, "a")).toBeNull();
    expect(row(db, "new")).toEqual({ type: "voice_memo", content: "x", needs_push: 1, deleted_at: null });
    expect(db.query("SELECT id, object_id, needs_push FROM attachments ORDER BY id").all()).toEqual([
      { id: "f1", object_id: "new", needs_push: 1 },
      { id: "f2", object_id: "new", needs_push: 1 },
    ]);
    // Still found by search, and no key points at nothing.
    expect(db.query("SELECT COUNT(*) AS n FROM fts_objects WHERE fts_objects MATCH 'centimetres'").get()).toEqual({ n: 1 });
    expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
  });

  test("v0_45_1 so does a Note with an edit the desktop never took", () => {
    const db = phoneDb();
    add(db, "a", "note", 1);
    db.run("INSERT INTO tags (id, name) VALUES ('t', 'house')");
    db.run("INSERT INTO object_tags (object_id, tag_id) VALUES ('a', 't')");
    purge(db, "a");
    expect(row(db, "new")).toMatchObject({ content: "x", deleted_at: null });
    expect(db.query("SELECT object_id FROM object_tags").all()).toEqual([{ object_id: "new" }]);
  });

  test("v0_45_1 one this phone deleted stays deleted, and its delete goes on", () => {
    const db = phoneDb();
    add(db, "a", "voice_memo", 0, null);
    file(db, "f1", "a", 1);
    db.query(HIDE_OBJECT_SQL).run(100, "a");
    db.query(PROMISE_TRASH_SQL).run("a", 106, 100);
    purge(db, "a");
    expect(row(db, "new")).toMatchObject({ deleted_at: 100 });
    expect(db.query("SELECT object_id FROM pending_trash").all()).toEqual([{ object_id: "new" }]);
  });

  test("v0_45_1 everything the desktop had is erased as before", () => {
    const db = phoneDb();
    add(db, "note", "note", 0);
    add(db, "memo", "voice_memo", 1); // only its transcript is news; the desktop had the audio
    file(db, "f1", "memo", 0);
    add(db, "photo", "image", 0);
    file(db, "f2", "photo", 1, null); // never on this phone
    for (const id of ["note", "memo", "photo"]) purge(db, id);
    expect(db.query("SELECT COUNT(*) AS n FROM objects").get()).toEqual({ n: 0 });
  });

  test("v0_45_1 every table that belongs to an Object moves with it", () => {
    const db = phoneDb();
    const tables = (db.query("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[])
      .map((t) => t.name)
      .filter((t) => (db.query(`PRAGMA foreign_key_list('${t}')`).all() as { table: string }[]).some((k) => k.table === "objects"));
    expect(tables.sort()).toEqual([...OBJECT_CHILD_TABLES].sort());
  });
});
