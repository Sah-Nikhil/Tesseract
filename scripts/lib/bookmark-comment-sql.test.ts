// v0.31.17: a link's comment cleared on the phone must reach the desktop as a clear, so the
// phone keeps a marker (a NULL `object_ext_bookmark` row) until the push. Run against the
// phone's real schema (every migration in `apps/mobile/src/db/migrations.ts`), the same way
// as `vault-switch-sql.test.ts`: whether a NULL row survives an upsert, and whether the push
// query can tell it from no row, only shows in a real engine.

import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";

import { MIGRATIONS } from "../../apps/mobile/src/db/migrations";
import {
  CLEAR_COMMENT_SQL,
  COMMENT_CLEARED_COL,
  DROP_SENT_CLEAR_SQL,
  SET_COMMENT_SQL,
} from "../../apps/mobile/src/db/bookmarkCommentSql";

function phoneDb(): Database {
  const db = new Database(":memory:");
  db.run("PRAGMA foreign_keys = OFF");
  for (const [, statements] of MIGRATIONS) for (const sql of statements) db.run(sql);
  db.run("PRAGMA foreign_keys = ON");
  return db;
}

function bookmark(db: Database, id: string) {
  db.run(
    `INSERT INTO objects (id, type, title, content, source, created_at, modified_at, needs_push)
     VALUES (?, 'bookmark', NULL, 'https://example.com', 'capture_stream', 1, 1, 1)`,
    [id],
  );
}

const pushRows = (db: Database) =>
  db
    .query(
      `SELECT id, (SELECT b.comment FROM object_ext_bookmark b WHERE b.object_id = objects.id) AS comment, ${COMMENT_CLEARED_COL}
       FROM objects WHERE needs_push = 1 ORDER BY id`,
    )
    .all() as { id: string; comment: string | null; comment_cleared: number }[];

describe("bookmark comment SQL", () => {
  test("v0_31_17 a cleared comment is marked for the push; one never written is not", () => {
    const db = phoneDb();
    bookmark(db, "cleared");
    bookmark(db, "never");
    bookmark(db, "kept");
    db.run(SET_COMMENT_SQL, ["cleared", "worth a reread"]);
    db.run(CLEAR_COMMENT_SQL, ["cleared"]);
    db.run(SET_COMMENT_SQL, ["kept", "still here"]);

    expect(pushRows(db)).toEqual([
      { id: "cleared", comment: null, comment_cleared: 1 },
      { id: "kept", comment: "still here", comment_cleared: 0 },
      { id: "never", comment: null, comment_cleared: 0 },
    ]);
  });

  test("v0_31_17 the marker goes once the clear is sent, and a comment is never dropped", () => {
    const db = phoneDb();
    bookmark(db, "cleared");
    bookmark(db, "kept");
    db.run(CLEAR_COMMENT_SQL, ["cleared"]);
    db.run(SET_COMMENT_SQL, ["kept", "still here"]);

    db.run(DROP_SENT_CLEAR_SQL, ["cleared"]);
    db.run(DROP_SENT_CLEAR_SQL, ["kept"]);

    const rows = db.query("SELECT object_id, comment FROM object_ext_bookmark ORDER BY object_id").all();
    expect(rows).toEqual([{ object_id: "kept", comment: "still here" }]);
  });

  test("v0_31_17 writing a comment again replaces the marker", () => {
    const db = phoneDb();
    bookmark(db, "b");
    db.run(CLEAR_COMMENT_SQL, ["b"]);
    db.run(SET_COMMENT_SQL, ["b", "changed my mind"]);
    expect(pushRows(db)).toEqual([{ id: "b", comment: "changed my mind", comment_cleared: 0 }]);
  });
});
