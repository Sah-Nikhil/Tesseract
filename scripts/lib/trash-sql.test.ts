// v0.45.1 (ADR-0066): a delete made on the phone, run against a real SQLite engine with the phone's own
// schema. What must hold: it hides the Object at once; Undo and the sync can't both win; nothing the
// desktop sends in between brings it back by itself; and nothing goes to the Trash without its text and files.
import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { MIGRATIONS } from "../../apps/mobile/src/db/migrations";
import { RESCUE_OWNER_SQL } from "../../apps/mobile/src/db/phoneCopySql";
import {
  CLAIM_TRASH_SQL,
  DUE_TRASH_SQL,
  FORGET_TRASH_SQL,
  GIVE_BACK_TRASH_SQL,
  HIDE_OBJECT_SQL,
  KEEP_REFUSED_TEXT_SQL,
  PENDING_DELETES_SQL,
  PROMISE_REFUSED_TEXT_SQL,
  PROMISE_TRASH_SQL,
  PULLED_DELETED_AT,
  SETTLE_REFUSED_SQL,
  SHOW_OBJECT_SQL,
  TAKE_BACK_TRASH_SQL,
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
const file = (db: Database, objectId: string, needsPush: 0 | 1) =>
  db
    .query(
      "INSERT INTO attachments (id, object_id, file_path, mime_type, created_at, local_path, needs_push) " +
        "VALUES (?, ?, 'f', 'audio/m4a', 1, 'file:///f', ?)",
    )
    .run(`file-${objectId}`, objectId, needsPush);
const trash = (db: Database, id: string, now: number, wait = 6) => {
  const hidden = db.query(HIDE_OBJECT_SQL).run(now, id).changes > 0;
  if (hidden) db.query(PROMISE_TRASH_SQL).run(id, now + wait, now);
  return hidden;
};
const undo = (db: Database, id: string) => {
  const back = db.query(TAKE_BACK_TRASH_SQL).run(id).changes > 0;
  if (back) db.query(SHOW_OBJECT_SQL).run(id);
  return back;
};
const claim = (db: Database, id: string, sendAfter: number, unsent: 0 | 1 = 0) =>
  db.query(CLAIM_TRASH_SQL).run(id, sendAfter, unsent).changes > 0;
const forget = (db: Database, id: string, sendAfter: number) => db.query(FORGET_TRASH_SQL).run(id, sendAfter).changes > 0;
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
interface Due {
  id: string;
  send_after: number;
  unsent: number;
  files: number;
}
const due = (db: Database, now: number) => db.query(DUE_TRASH_SQL).all(now) as Due[];

describe("v0_45_1 deleting on the phone", () => {
  test("v0_45_1 it is hidden at once and sent only when the time for Undo is over", () => {
    const db = phoneDb();
    add(db, "a");
    add(db, "b", 1);
    expect(trash(db, "a", 100)).toBe(true);
    expect(trash(db, "b", 101)).toBe(true);
    expect(deletedAt(db, "a")).toBe(100);
    expect(due(db, 105)).toEqual([]);
    expect(due(db, 107)).toEqual([
      { id: "a", send_after: 106, unsent: 0, files: 0 },
      { id: "b", send_after: 107, unsent: 1, files: 0 },
    ]);
  });

  test("v0_45_1 a second delete, or one of something already in the Trash, promises nothing new", () => {
    const db = phoneDb();
    add(db, "a");
    trash(db, "a", 100);
    expect(trash(db, "a", 200)).toBe(false);
    expect([deletedAt(db, "a"), due(db, 106).length]).toEqual([100, 1]);
    expect(trash(db, "gone", 1)).toBe(false);
  });

  test("v0_45_1 a recording that is still only here is seen, until it has gone up", () => {
    const db = phoneDb();
    add(db, "a");
    file(db, "a", 1);
    trash(db, "a", 100);
    expect(due(db, 106)[0].files).toBe(1);
    db.run("UPDATE attachments SET needs_push = 0");
    expect(due(db, 106)[0].files).toBe(0);
  });

  test("v0_45_1 Undo brings it back whole", () => {
    const db = phoneDb();
    add(db, "a", 1);
    trash(db, "a", 100);
    expect(undo(db, "a")).toBe(true);
    expect(db.query("SELECT deleted_at, needs_push, modified_at FROM objects").get()).toEqual({
      deleted_at: null,
      needs_push: 1,
      modified_at: 1,
    });
    expect(due(db, 999)).toEqual([]);
  });

  test("v0_45_1 Undo and the sync can't both win: whichever is first settles it", () => {
    const db = phoneDb();
    add(db, "a");
    trash(db, "a", 100);
    const [seen] = due(db, 106);
    expect(undo(db, "a")).toBe(true);
    expect(claim(db, "a", seen.send_after)).toBe(false);

    trash(db, "a", 200);
    expect(claim(db, "a", 206)).toBe(true);
    expect(undo(db, "a")).toBe(false);
    expect(deletedAt(db, "a")).toBe(200);
    // Claimed and never answered (the app was closed): the next sync asks again.
    expect(due(db, 0).map((d) => d.id)).toEqual(["a"]);
  });

  test("v0_45_1 a row that got something new to send since it was read is not claimed", () => {
    const db = phoneDb();
    add(db, "a");
    trash(db, "a", 100);
    db.run("UPDATE objects SET needs_push = 1"); // a transcript just finished
    expect(claim(db, "a", 106)).toBe(false);
  });

  test("v0_45_1 a late answer about one delete doesn't settle the next one of the same card", () => {
    const db = phoneDb();
    add(db, "a");
    trash(db, "a", 100);
    undo(db, "a");
    trash(db, "a", 200);
    expect(claim(db, "a", 106)).toBe(false);
    expect(forget(db, "a", 106)).toBe(false);
    expect(due(db, 206)).toHaveLength(1);
  });

  test("v0_45_1 Undo leaves a delete the desktop made in the meantime alone", () => {
    const db = phoneDb();
    add(db, "a");
    trash(db, "a", 100);
    pull(db, "a", 150);
    expect(undo(db, "a")).toBe(false);
    expect(deletedAt(db, "a")).toBe(150);
  });

  test("v0_45_1 giving up one delete touches neither a later one nor the desktop's own", () => {
    const db = phoneDb();
    const giveBack = (id: string, sendAfter: number) => db.query(GIVE_BACK_TRASH_SQL).run(id, sendAfter).changes > 0;
    add(db, "a");
    trash(db, "a", 100);
    undo(db, "a");
    trash(db, "a", 200);
    expect(giveBack("a", 106)).toBe(false);
    pull(db, "a", 250);
    expect(giveBack("a", 206)).toBe(false);

    // A promise from before step 26 has no `hidden_at`, and must not be stuck for that.
    add(db, "old");
    trash(db, "old", 100);
    db.run("UPDATE pending_trash SET hidden_at = NULL WHERE object_id = 'old'");
    expect(giveBack("old", 106)).toBe(true);
  });

  test("v0_45_1 a row from a desktop that doesn't know yet doesn't bring it back; a restore made there does", () => {
    const db = phoneDb();
    add(db, "a");
    trash(db, "a", 100);
    pull(db, "a", null);
    expect(deletedAt(db, "a")).toBe(100);
    claim(db, "a", 106);
    pull(db, "a", null);
    expect(deletedAt(db, "a")).toBe(100);
    expect(forget(db, "a", 106)).toBe(true);
    pull(db, "a", 150);
    expect(deletedAt(db, "a")).toBe(150);
    pull(db, "a", null); // restored on the desktop
    expect(deletedAt(db, "a")).toBeNull();
    pull(db, "new", 5);
    expect(deletedAt(db, "new")).toBe(5);
  });

  test("v0_45_1 a Note changed on both sides: the phone's text goes to the Trash as its own Note", () => {
    const db = phoneDb();
    add(db, "a", 1);
    trash(db, "a", 100);
    expect(claim(db, "a", 106, 1)).toBe(true);
    db.query(KEEP_REFUSED_TEXT_SQL).run("copy", "a");
    db.query(PROMISE_REFUSED_TEXT_SQL).run("copy", "a");
    db.query(SETTLE_REFUSED_SQL).run("a");
    const row = (id: string) => db.query("SELECT title, content, deleted_at, needs_push FROM objects WHERE id = ?").get(id);
    expect(row("copy")).toEqual({ title: "T", content: "x", deleted_at: 100, needs_push: 1 });
    expect(row("a")).toEqual({ title: "T", content: "x", deleted_at: 100, needs_push: 0 });
    // Neither shows, and the copy waits for its own push before its delete goes.
    expect(
      due(db, 0)
        .map((d) => [d.id, d.unsent])
        .sort(),
    ).toEqual([
      ["a", 0],
      ["copy", 1],
    ]);
  });

  test("v0_45_1 the promise goes with its Object", () => {
    const db = phoneDb();
    add(db, "a");
    trash(db, "a", 100);
    db.run("DELETE FROM objects WHERE id = 'a'");
    expect(db.query("SELECT COUNT(*) AS n FROM pending_trash").get()).toEqual({ n: 0 });
  });

  test("v0_45_1 a waiting delete is counted once, as itself or as the row or file it waits with", () => {
    const db = phoneDb();
    for (const [id, unsent] of [["a", 0], ["b", 1], ["c", 0]] as const) {
      add(db, id, unsent);
      trash(db, id, 100);
    }
    file(db, "c", 1);
    expect(db.query(`SELECT (${PENDING_DELETES_SQL}) AS n`).get()).toEqual({ n: 1 });
  });

  test("v0_45_1 a phone copy stays with a Note that Undo can still bring back", () => {
    const db = phoneDb();
    add(db, "a");
    const trashed = () => (db.query(RESCUE_OWNER_SQL).get("a") as { trashed: number }).trashed;
    trash(db, "a", 100);
    expect(trashed()).toBe(0);
    forget(db, "a", 106);
    expect(trashed()).toBe(1);
  });

  test("v0_45_1 the pull keeps to that rule, and deletes go before it, after the files and the put-off answers", () => {
    const src = (f: string) => readFileSync(join(import.meta.dir, "../../apps/mobile/src", f), "utf8");
    expect(src("db/queries.ts")).toContain("`deleted_at=${PULLED_DELETED_AT}, `");
    expect(src("db/queries.ts")).not.toContain("deleted_at=excluded.deleted_at");
    const sync = src("api/sync.ts");
    const at = (s: string) => {
      expect(sync).toContain(s);
      return sync.indexOf(s);
    };
    const sent = at("await sendTrash(");
    // Step 3b's answers are from before the delete, and would bring the row back after it.
    for (const before of ["await clearAttachmentNeedsPush(", "applyKeptTranscript(db, obj", "takeRefusedRow(db, current"]) {
      expect(at(before)).toBeLessThan(sent);
    }
    expect(sent).toBeLessThan(at("await pullAllPages("));
  });
});
