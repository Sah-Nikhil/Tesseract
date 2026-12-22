// v0.35 round 12: a note whose pending push the desktop refused stays pending, and a
// `sync_meta` row records the refusal for the note screen (`apps/mobile/src/db/pushRefusalSql.ts`).
// The guards that keep that record honest, and the one that lets another type take the
// desktop's row, live in SQL, so they run here against a real SQLite engine with the
// phone's own schema (every migration in `apps/mobile/src/db/migrations.ts`). The jest flows
// in `apps/mobile/src/lib/push-loop.test.ts` assume exactly these rules.

import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";

import { MIGRATIONS } from "../../apps/mobile/src/db/migrations";
import { DROP_SENT_CLEAR_SQL } from "../../apps/mobile/src/db/bookmarkCommentSql";
import { acknowledgeObjectPush, CLEAR_OBJECT_PUSH_SQL } from "../../apps/mobile/src/db/pushSql";
import {
  DELETE_PUSH_REFUSAL_SQL,
  GET_PUSH_REFUSAL_SQL,
  PUT_PUSH_REFUSAL_SQL,
  REFUSED_ROW_UNCHANGED_SQL,
  pushRefusalKey,
} from "../../apps/mobile/src/db/pushRefusalSql";
import { encodePushRefusal, parsePushRefusal } from "../../apps/mobile/src/lib/push-refusal";

function phoneDb(): Database {
  const db = new Database(":memory:");
  db.run("PRAGMA foreign_keys = OFF");
  for (const [, statements] of MIGRATIONS) for (const sql of statements) db.run(sql);
  db.run("PRAGMA foreign_keys = ON");
  return db;
}

function note(db: Database, id: string, modifiedAt: number, needsPush: 0 | 1) {
  db.query(
    "INSERT INTO objects (id, type, title, content, source, created_at, modified_at, needs_push) " +
      "VALUES (?, 'note', 'T', 'phone edit', 'capture_stream', 1, ?, ?)",
  ).run(id, modifiedAt, needsPush);
}

const VALUE = encodePushRefusal({ sentModifiedAt: 100, desktopModifiedAt: 900, at: 7 });

function record(db: Database, id: string, sentModifiedAt: number) {
  db.query(PUT_PUSH_REFUSAL_SQL).run(pushRefusalKey(id), VALUE, id, sentModifiedAt);
}

function read(db: Database, id: string): { refusal: unknown; modifiedAt: number } | null {
  const row = db.query(GET_PUSH_REFUSAL_SQL).get(id, pushRefusalKey(id)) as { value: string; modified_at: number } | null;
  return row ? { refusal: parsePushRefusal(row.value), modifiedAt: row.modified_at } : null;
}

const rawRecord = (db: Database, id: string) =>
  db.query("SELECT value FROM sync_meta WHERE key = ?").get(pushRefusalKey(id)) as { value: string } | null;

describe("v0_35 round 12: the refusal record", () => {
  test("is written while the refused revision is pending, and read back with the row's time", () => {
    const db = phoneDb();
    note(db, "n1", 100, 1);
    record(db, "n1", 100);
    expect(read(db, "n1")).toEqual({ refusal: { sentModifiedAt: 100, desktopModifiedAt: 900, at: 7 }, modifiedAt: 100 });
    // A second refusal of the same note replaces it, never a second row.
    db.query(PUT_PUSH_REFUSAL_SQL).run(
      pushRefusalKey("n1"),
      encodePushRefusal({ sentModifiedAt: 100, desktopModifiedAt: 1200, at: 8 }),
      "n1",
      100,
    );
    expect((read(db, "n1")?.refusal as { desktopModifiedAt: number }).desktopModifiedAt).toBe(1200);
    expect(db.query("SELECT COUNT(*) AS n FROM sync_meta WHERE key LIKE 'tesseract.pushRefused.%'").get()).toEqual({ n: 1 });
  });

  test("is not written for a revision the phone no longer holds (an edit landed while the push was out)", () => {
    const db = phoneDb();
    note(db, "n1", 1500, 1);
    record(db, "n1", 100);
    expect(rawRecord(db, "n1")).toBeNull();
  });

  test("is not written once the note is no longer pending (a take, or a clear, got there first)", () => {
    const db = phoneDb();
    note(db, "n1", 100, 0);
    record(db, "n1", 100);
    expect(rawRecord(db, "n1")).toBeNull();
  });

  test("is not written for a note that is gone (a tombstone got there first)", () => {
    const db = phoneDb();
    record(db, "n1", 100);
    expect(rawRecord(db, "n1")).toBeNull();
  });

  test("reads as nothing once the note is no longer pending or is gone, even if left behind", () => {
    const db = phoneDb();
    note(db, "n1", 100, 1);
    record(db, "n1", 100);
    db.run("UPDATE objects SET needs_push = 0 WHERE id = 'n1'");
    expect(read(db, "n1")).toBeNull();
    db.run("DELETE FROM objects WHERE id = 'n1'");
    expect(read(db, "n1")).toBeNull();
  });

  test("an old acknowledgement preserves the newer comment clear and refusal", async () => {
    const db = phoneDb();
    note(db, "n1", 200, 1);
    db.run("INSERT INTO object_ext_bookmark (object_id, comment) VALUES ('n1', NULL)");
    record(db, "n1", 200);
    const execute = async (sql: string, params: (string | number)[]) => {
      const result = db.query(sql).run(...params);
      return { rowsAffected: result.changes };
    };
    await acknowledgeObjectPush(execute, "n1", 100);
    expect(db.query("SELECT object_id FROM object_ext_bookmark WHERE object_id = 'n1'").get()).not.toBeNull();
    expect(rawRecord(db, "n1")).not.toBeNull();
    expect(db.query("SELECT needs_push FROM objects WHERE id = 'n1'").get()).toEqual({ needs_push: 1 });
    await acknowledgeObjectPush(execute, "n1", 200);
    expect(db.query("SELECT object_id FROM object_ext_bookmark WHERE object_id = 'n1'").get()).toBeNull();
    expect(rawRecord(db, "n1")).toBeNull();
  });

  test("ends with the clear of a delivered push, in the same transaction, and with nothing else", () => {
    const db = phoneDb();
    note(db, "n1", 100, 1);
    note(db, "n2", 100, 1);
    record(db, "n1", 100);
    record(db, "n2", 100);
    // `clearNeedsPush`, as `db/queries.ts` runs it.
    db.transaction(() => {
      db.query(CLEAR_OBJECT_PUSH_SQL).run("n1", 100);
      db.query(DROP_SENT_CLEAR_SQL).run("n1");
      db.query(DELETE_PUSH_REFUSAL_SQL).run(pushRefusalKey("n1"));
    })();
    expect(rawRecord(db, "n1")).toBeNull();
    // A key for "n1" must never reach another note's record.
    expect(rawRecord(db, "n2")).not.toBeNull();
    // Something else in sync_meta is untouched.
    db.run("INSERT INTO sync_meta (key, value) VALUES ('tesseract.syncCursor', '5')");
    db.query(DELETE_PUSH_REFUSAL_SQL).run(pushRefusalKey("n2"));
    expect(db.query("SELECT value FROM sync_meta WHERE key = 'tesseract.syncCursor'").get()).toEqual({ value: "5" });
  });
});

describe("v0_35 round 12: another type takes the desktop row only while it is unchanged", () => {
  test("the refused revision, still pending, may be taken", () => {
    const db = phoneDb();
    note(db, "m1", 100, 1);
    expect(db.query(REFUSED_ROW_UNCHANGED_SQL).all("m1", 100)).toHaveLength(1);
  });

  test("an edit made since, a row no longer pending, or a row that is gone may not", () => {
    const db = phoneDb();
    note(db, "edited", 1500, 1);
    note(db, "sent", 100, 0);
    expect(db.query(REFUSED_ROW_UNCHANGED_SQL).all("edited", 100)).toHaveLength(0);
    expect(db.query(REFUSED_ROW_UNCHANGED_SQL).all("sent", 100)).toHaveLength(0);
    expect(db.query(REFUSED_ROW_UNCHANGED_SQL).all("gone", 100)).toHaveLength(0);
  });
});
