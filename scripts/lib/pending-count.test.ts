// v0.31.1 — "waiting to upload" counts a photo or memo once.
//
// `apps/mobile/src/db/pendingSql.ts` holds the statements; this runs them against a
// real SQLite engine (bun's), the same way `draft-superseded.test.ts` does, because
// op-sqlite can't load in jest.

import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";

import { PENDING_BREAKDOWN_SQL } from "../../apps/mobile/src/db/pendingSql";

/** The columns these statements touch, as the phone's migrations define them. */
function freshDb(): Database {
  const db = new Database(":memory:");
  db.run("CREATE TABLE objects (id TEXT PRIMARY KEY, needs_push INTEGER NOT NULL DEFAULT 0)");
  db.run(`CREATE TABLE attachments (id TEXT PRIMARY KEY, object_id TEXT NOT NULL,
    needs_push INTEGER NOT NULL DEFAULT 0)`);
  return db;
}

const breakdown = (db: Database) => db.query(PENDING_BREAKDOWN_SQL).get() as { objects: number; attachments: number };

describe("v0_31_1 pending upload counts", () => {
  test("v0_31_1 two notes and a photo read 2 notes and 1 file", () => {
    const db = freshDb();
    db.run("INSERT INTO objects VALUES ('note-a', 1), ('note-b', 1), ('photo', 1)");
    db.run("INSERT INTO attachments VALUES ('photo-file', 'photo', 1)");
    expect(breakdown(db)).toEqual({ objects: 2, attachments: 1 });
  });

  test("v0_31_1 an Object whose file already went up still counts as waiting", () => {
    const db = freshDb();
    // The photo's binary is on the desktop; only its row (say, a rename) is waiting.
    db.run("INSERT INTO objects VALUES ('photo', 1), ('memo', 1), ('synced', 0)");
    db.run("INSERT INTO attachments VALUES ('photo-file', 'photo', 0), ('memo-file', 'memo', 1)");
    expect(breakdown(db)).toEqual({ objects: 1, attachments: 1 });
  });
});
