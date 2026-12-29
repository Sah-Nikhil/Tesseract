// v0.45.1 (ADR-0066): a delete made on the phone, run against a real SQLite engine with the phone's own
// schema. What must hold: it hides the Object at once, Undo brings it back only while the desktop hasn't
// been told, and nothing the desktop sends in between brings it back by itself.
import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { MIGRATIONS } from "../../apps/mobile/src/db/migrations";
import {
  DUE_TRASH_SQL,
  FORGET_TRASH_SQL,
  HIDE_OBJECT_SQL,
  PROMISE_TRASH_SQL,
  PULLED_DELETED_AT,
  SHOW_OBJECT_SQL,
} from "../../apps/mobile/src/db/trashSql";

function phoneDb(): Database {
  const db = new Database(":memory:");
  db.run("PRAGMA foreign_keys = OFF");
  for (const [, statements] of MIGRATIONS) for (const sql of statements) db.run(sql);
  db.run("PRAGMA foreign_keys = ON");
  return db;
}
const add = (db: Database, id: string, needsPush = 0) =>
  db
    .query(
      "INSERT INTO objects (id, type, title, content, source, created_at, modified_at, needs_push) " +
        "VALUES (?, 'note', 'T', 'x', 'capture_stream', 1, 1, ?)",
    )
    .run(id, needsPush);
const trash = (db: Database, id: string, now: number, sendAfter: number) => {
  const hidden = db.query(HIDE_OBJECT_SQL).run(now, id).changes > 0;
  if (hidden) db.query(PROMISE_TRASH_SQL).run(id, sendAfter);
  return hidden;
};
const undo = (db: Database, id: string) => {
  const back = db.query(FORGET_TRASH_SQL).run(id).changes > 0;
  if (back) db.query(SHOW_OBJECT_SQL).run(id);
  return back;
};
/** The pull's write, reduced to the column in question. */
const pull = (db: Database, id: string, deletedAt: number | null) =>
  db
    .query(
      "INSERT INTO objects (id, type, source, created_at, modified_at, deleted_at) VALUES (?, 'note', 'capture_stream', 1, 2, ?) " +
        `ON CONFLICT(id) DO UPDATE SET modified_at = excluded.modified_at, deleted_at = ${PULLED_DELETED_AT}`,
    )
    .run(id, deletedAt);
const deletedAt = (db: Database, id: string) =>
  (db.query("SELECT deleted_at FROM objects WHERE id = ?").get(id) as { deleted_at: number | null } | null)?.deleted_at;
const due = (db: Database, now: number) => db.query(DUE_TRASH_SQL).all(now) as { id: string; unsent: number }[];

describe("v0_45_1 deleting on the phone", () => {
  test("v0_45_1 it is hidden at once and sent only when the time for Undo is over", () => {
    const db = phoneDb();
    add(db, "a");
    add(db, "b", 1);
    expect(trash(db, "a", 100, 106)).toBe(true);
    expect(trash(db, "b", 101, 107)).toBe(true);
    expect(deletedAt(db, "a")).toBe(100);
    expect(due(db, 105)).toEqual([]);
    expect(due(db, 107)).toEqual([
      { id: "a", unsent: 0 },
      { id: "b", unsent: 1 },
    ]);
  });

  test("v0_45_1 a second delete, or one of something already in the Trash, promises nothing new", () => {
    const db = phoneDb();
    add(db, "a");
    trash(db, "a", 100, 106);
    expect(trash(db, "a", 200, 206)).toBe(false);
    expect([deletedAt(db, "a"), due(db, 106).length]).toEqual([100, 1]);
    expect(trash(db, "gone", 1, 2)).toBe(false);
  });

  test("v0_45_1 Undo brings it back whole, but not once the desktop was told", () => {
    const db = phoneDb();
    add(db, "a", 1);
    trash(db, "a", 100, 106);
    expect(undo(db, "a")).toBe(true);
    expect(db.query("SELECT deleted_at, needs_push, modified_at FROM objects").get()).toEqual({ deleted_at: null, needs_push: 1, modified_at: 1 });
    expect(due(db, 999)).toEqual([]);

    trash(db, "a", 100, 106);
    db.query(FORGET_TRASH_SQL).run("a"); // sent
    expect(undo(db, "a")).toBe(false);
    expect(deletedAt(db, "a")).toBe(100);
  });

  test("v0_45_1 a row from a desktop that doesn't know yet doesn't bring it back; a restore made there does", () => {
    const db = phoneDb();
    add(db, "a");
    trash(db, "a", 100, 106);
    pull(db, "a", null);
    expect(deletedAt(db, "a")).toBe(100);
    db.query(FORGET_TRASH_SQL).run("a"); // sent
    pull(db, "a", 150);
    expect(deletedAt(db, "a")).toBe(150);
    pull(db, "a", null); // restored on the desktop
    expect(deletedAt(db, "a")).toBeNull();
    pull(db, "new", 5);
    expect(deletedAt(db, "new")).toBe(5);
  });

  test("v0_45_1 the promise goes with its Object", () => {
    const db = phoneDb();
    add(db, "a");
    trash(db, "a", 100, 106);
    db.run("DELETE FROM objects WHERE id = 'a'");
    expect(db.query("SELECT COUNT(*) AS n FROM pending_trash").get()).toEqual({ n: 0 });
  });

  test("v0_45_1 the pull writes deleted_at by that rule, and deletes are sent before it, after the files", () => {
    const src = (f: string) => readFileSync(join(import.meta.dir, "../../apps/mobile/src", f), "utf8");
    expect(src("db/queries.ts")).toContain("`deleted_at=${PULLED_DELETED_AT}, `");
    expect(src("db/queries.ts")).not.toContain("deleted_at=excluded.deleted_at");
    const sync = src("api/sync.ts");
    const at = (s: string) => {
      expect(sync).toContain(s);
      return sync.indexOf(s);
    };
    expect(at("await clearAttachmentNeedsPush(")).toBeLessThan(at("await sendTrash("));
    expect(at("await sendTrash(")).toBeLessThan(at("await pullAllPages("));
  });
});
