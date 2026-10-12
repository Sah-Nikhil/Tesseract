// v0.31.30: tapping a Tag in the phone's Browse opens its Objects, the list the desktop's
// Tags tab shows for a selected Tag (`list_tag_members_core`: live Objects only, newest
// edit first), and the Tags list gives each Tag the desktop's count. The reads are
// `apps/mobile/src/db/tagSql.ts`; they run here on the phone's own schema (every
// migration in `apps/mobile/src/db/migrations.ts`) with foreign keys on.

import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";

import { MIGRATIONS } from "../../apps/mobile/src/db/migrations";
import { TAGS_WITH_COUNTS_SQL, tagMembersSql } from "../../apps/mobile/src/db/tagSql";

function phoneDb(): Database {
  const db = new Database(":memory:");
  db.run("PRAGMA foreign_keys = OFF");
  for (const [, statements] of MIGRATIONS) for (const sql of statements) db.run(sql);
  db.run("PRAGMA foreign_keys = ON");
  return db;
}

function object(db: Database, id: string, modifiedAt: number, deletedAt: number | null = null) {
  db.run(
    `INSERT INTO objects (id, type, title, content, source, created_at, modified_at, deleted_at)
     VALUES (?, 'note', ?, '', 'capture_stream', 1, ?, ?)`,
    [id, id, modifiedAt, deletedAt],
  );
}

function tag(db: Database, id: string, name: string, objectIds: string[]) {
  db.run("INSERT INTO tags (id, name) VALUES (?, ?)", [id, name]);
  for (const o of objectIds) db.run("INSERT INTO object_tags (object_id, tag_id) VALUES (?, ?)", [o, id]);
}

/** Five Objects, one of them trashed, under four Tags. */
function vault(): Database {
  const db = phoneDb();
  object(db, "old", 100);
  object(db, "new", 300);
  object(db, "mid", 200);
  object(db, "trashed", 400, 450);
  object(db, "untagged", 500);
  tag(db, "t-work", "work", ["old", "new", "mid", "trashed"]);
  tag(db, "t-alpha", "alpha", ["mid"]);
  tag(db, "t-gone", "gone", ["trashed"]);
  tag(db, "t-bare", "bare", []); // no links at all, e.g. one the desktop swept
  return db;
}

// Unqualified on purpose, like the app's `OBJECT_COLS`: a join to `tags` added to the query would
// make `id` ambiguous and fail here (the desktop's v0.31.1 bug, with `source`).
const COLS = "id, title, modified_at, deleted_at";

function members(db: Database, tagId: string): string[] {
  return (db.query(tagMembersSql(COLS)).all(tagId) as { id: string }[]).map((r) => r.id);
}

describe("v0_31_30 a Tag in Browse opens its Objects", () => {
  test("v0_31_30 a Tag lists its live Objects, newest edit first", () => {
    expect(members(vault(), "t-work")).toEqual(["new", "mid", "old"]);
  });

  test("v0_31_30 a trashed Object and an untagged one are not listed", () => {
    const db = vault();
    expect(members(db, "t-gone")).toEqual([]);
    expect(members(db, "t-work")).not.toContain("untagged");
    expect(members(db, "t-work")).not.toContain("trashed");
  });

  test("v0_31_30 the Tags list counts live Objects, by name, and keeps a Tag with none", () => {
    const rows = vault().query(TAGS_WITH_COUNTS_SQL).all() as { id: string; name: string; count: number }[];
    expect(rows).toEqual([
      { id: "t-alpha", name: "alpha", count: 1 },
      { id: "t-bare", name: "bare", count: 0 },
      { id: "t-gone", name: "gone", count: 0 },
      { id: "t-work", name: "work", count: 3 },
    ]);
  });

  test("v0_31_30 a Tag's count equals the length of the list it opens", () => {
    const db = vault();
    const rows = db.query(TAGS_WITH_COUNTS_SQL).all() as { id: string; count: number }[];
    for (const r of rows) expect(members(db, r.id).length).toBe(r.count);
  });
});
