// v0.31.17: the phone's keyword search finds a Bookmark by its comment, as the desktop
// does. The comment lives in `object_ext_bookmark`, indexed by migration 13's
// `fts_bookmark_comments` and kept current by triggers, and `keywordSearchSql` reads it
// beside `fts_objects`. Triggers and FTS5 only show what they do in a real engine, so
// this runs the phone's own migrations in bun:sqlite with foreign keys on.

import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";

import { MIGRATIONS } from "../../apps/mobile/src/db/migrations";
import { ftsMatchQuery, keywordSearchSql } from "../../apps/mobile/src/db/searchQuery";

function phoneDb(upTo = Infinity): Database {
  const db = new Database(":memory:");
  db.run("PRAGMA foreign_keys = OFF");
  for (const [n, statements] of MIGRATIONS) if (n <= upTo) for (const sql of statements) db.run(sql);
  db.run("PRAGMA foreign_keys = ON");
  return db;
}

function object(db: Database, id: string, type: string, title: string | null, contentText: string | null) {
  db.run(
    `INSERT INTO objects (id, type, title, content, source, created_at, modified_at, content_text)
     VALUES (?, ?, ?, ?, 'capture_stream', 1, 1, ?)`,
    [id, type, title, contentText, contentText],
  );
}

/** The comment upsert every writer uses (capture, edit, pull). */
function setComment(db: Database, id: string, comment: string | null) {
  db.run(
    "INSERT INTO object_ext_bookmark (object_id, comment) VALUES (?, ?) ON CONFLICT(object_id) DO UPDATE SET comment = excluded.comment",
    [id, comment],
  );
}

function search(db: Database, words: string): string[] {
  const match = ftsMatchQuery(words);
  return (db.query(keywordSearchSql("o.id")).all(match, match, 100) as { id: string }[]).map((r) => r.id);
}

/** Three notes and a bookmark, the 2026-10-02 run's "chk1002" set. */
function vault(): Database {
  const db = phoneDb();
  object(db, "n1", "note", "chk1002 one", null);
  object(db, "n2", "note", "chk1002 two", null);
  object(db, "n3", "note", null, "body says chk1002");
  object(db, "bm", "bookmark", null, "https://example.com");
  setComment(db, "bm", "remember chk1002 for later");
  return db;
}

describe("v0_31_17 keyword search covers a bookmark's comment", () => {
  test("v0_31_17 a word in the comment finds the bookmark, beside the notes", () => {
    expect(search(vault(), "chk1002").sort()).toEqual(["bm", "n1", "n2", "n3"]);
  });

  test("v0_31_17 a prefix of a comment word finds it too", () => {
    expect(search(vault(), "rememb")).toEqual(["bm"]);
  });

  test("v0_31_17 an Object matched by its title and its comment comes back once", () => {
    const db = vault();
    db.run("UPDATE objects SET title = 'remember this' WHERE id = 'bm'");
    expect(search(db, "remember")).toEqual(["bm"]);
  });

  test("v0_31_17 an edited comment is found by its new words, not its old ones", () => {
    const db = vault();
    setComment(db, "bm", "a different remark");
    expect(search(db, "remark")).toEqual(["bm"]);
    expect(search(db, "remember")).toEqual([]);
  });

  test("v0_31_17 a cleared comment, and the unsent-clear NULL row, find nothing", () => {
    const db = vault();
    setComment(db, "bm", null);
    expect(search(db, "remember")).toEqual([]);
    db.run("DELETE FROM object_ext_bookmark WHERE object_id = 'bm'");
    expect(search(db, "remember")).toEqual([]);
    expect(db.query("INSERT INTO fts_bookmark_comments(fts_bookmark_comments) VALUES('integrity-check')").run()).toBeTruthy();
  });

  test("v0_31_17 a trashed bookmark is not a result; a purged one leaves the index", () => {
    const db = vault();
    db.run("UPDATE objects SET deleted_at = 5 WHERE id = 'bm'");
    expect(search(db, "remember")).toEqual([]);
    db.run("DELETE FROM objects WHERE id = 'bm'"); // the cascade removes the comment row
    expect(db.query("SELECT count(*) AS n FROM fts_bookmark_comments WHERE fts_bookmark_comments MATCH 'remember'").get()).toEqual({ n: 0 });
  });

  test("v0_31_17 the migration indexes comments already on the phone", () => {
    const db = phoneDb(12);
    object(db, "bm", "bookmark", null, "https://example.com");
    setComment(db, "bm", "remember chk1002 for later");
    for (const [n, statements] of MIGRATIONS) if (n === 13) for (const sql of statements) db.run(sql);
    expect(search(db, "chk1002")).toEqual(["bm"]);
  });

  test("v0_31_17 punctuation-only text is still no match, not an error", () => {
    expect(search(vault(), '"-"')).toEqual([]);
  });
});
