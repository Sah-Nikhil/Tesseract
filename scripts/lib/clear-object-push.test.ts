// v0.31.16 — clearing a push flag must not swallow what happened while the push was out.
//
// `apps/mobile/src/db/pushSql.ts` holds the statement; this runs it against a real SQLite
// engine (bun's), the same way `pending-count.test.ts` does, because op-sqlite can't load
// in jest.

import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";

import { CLEAR_ATTACHMENT_PUSH_SQL, CLEAR_OBJECT_PUSH_SQL } from "../../apps/mobile/src/db/pushSql";

/** The columns this statement touches, as the phone's migrations define them. */
function freshDb(): Database {
  const db = new Database(":memory:");
  db.run(`CREATE TABLE objects (id TEXT PRIMARY KEY, needs_push INTEGER NOT NULL DEFAULT 0,
    modified_at INTEGER NOT NULL)`);
  return db;
}

const flagOf = (db: Database, id: string) =>
  (db.query("SELECT needs_push FROM objects WHERE id = ?").get(id) as { needs_push: number }).needs_push;

describe("v0_31_16 clearing the push flag names the version that was pushed", () => {
  test("v0_31_16 a row still holding the pushed version is cleared", () => {
    const db = freshDb();
    db.run("INSERT INTO objects VALUES ('note', 1, 1000)");
    db.run(CLEAR_OBJECT_PUSH_SQL, ["note", 1000]);
    expect(flagOf(db, "note")).toBe(0);
  });

  test("v0_31_16 an edit made while the push was out keeps its flag", () => {
    const db = freshDb();
    // The run read this row at modified_at 1000 and sent that text. The user edited it
    // before the clear landed, which bumped modified_at and set the flag again.
    db.run("INSERT INTO objects VALUES ('note', 1, 2000)");
    db.run(CLEAR_OBJECT_PUSH_SQL, ["note", 1000]);
    // Still waiting: the desktop has the old text, and the next run sends the new one.
    expect(flagOf(db, "note")).toBe(1);
  });

  test("v0_31_16 a run the watchdog gave up on cannot clear what a newer run is sending", () => {
    const db = freshDb();
    // v0.31.14 frees the sync slot while the abandoned run keeps going, so this clear can
    // arrive minutes late, after an edit and after a fresh run read the newer version.
    db.run("INSERT INTO objects VALUES ('memo', 1, 5000)");
    db.run(CLEAR_OBJECT_PUSH_SQL, ["memo", 4000]);
    expect(flagOf(db, "memo")).toBe(1);
  });
});

describe("v0_31_16 clearing a file's push flag names the path it read", () => {
  function freshAttachments(): Database {
    const db = new Database(":memory:");
    db.run(`CREATE TABLE attachments (id TEXT PRIMARY KEY, object_id TEXT NOT NULL,
      file_path TEXT NOT NULL, needs_push INTEGER NOT NULL DEFAULT 0, local_path TEXT)`);
    return db;
  }

  const rowOf = (db: Database, id: string) =>
    db.query("SELECT needs_push AS np, file_path AS fp FROM attachments WHERE id = ?").get(id) as {
      np: number;
      fp: string;
    };

  test("v0_31_16 an upload that finished stores the Vault's path and clears the flag", () => {
    const db = freshAttachments();
    db.run("INSERT INTO attachments VALUES ('a', 'o', 'file:///local/photo.jpg', 1, 'file:///local/photo.jpg')");
    db.run(CLEAR_ATTACHMENT_PUSH_SQL, ["attachments/o/photo.jpg", "a", "file:///local/photo.jpg"]);
    expect(rowOf(db, "a")).toEqual({ np: 0, fp: "attachments/o/photo.jpg" });
  });

  test("v0_31_16 a Vault switch during the upload keeps the file waiting", () => {
    const db = freshAttachments();
    // Already sent to the old Vault once, then v0.31.15's switch re-marked it and sent
    // `file_path` back to the local file. The old run's clear arrives now.
    db.run("INSERT INTO attachments VALUES ('a', 'o', 'file:///local/photo.jpg', 1, 'file:///local/photo.jpg')");
    db.run(CLEAR_ATTACHMENT_PUSH_SQL, ["attachments/o/photo.jpg", "a", "attachments/old-vault/photo.jpg"]);
    // Still waiting, and still pointing at the local file, so it uploads to the new Vault.
    expect(rowOf(db, "a")).toEqual({ np: 1, fp: "file:///local/photo.jpg" });
  });
});
