// v0.35 round 13: a phone copy (text the desktop never got, kept after "Take the desktop's
// version") must outlive its note. A desktop purge's tombstone hard-deletes the note, and
// round 12 left the copy behind with no screen that could reach it. Now the copy becomes a
// note of its own inside the delete's transaction (`apps/mobile/src/lib/phone-copy-rescue.ts`).
// The code that runs on the phone is driven here, unchanged, against a real SQLite engine
// with the phone's schema (every migration) and its foreign keys on, through the same
// executor shape op-sqlite's `tx.execute` has.

import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";

import { MIGRATIONS } from "../../apps/mobile/src/db/migrations";
import {
  COUNT_PHONE_COPIES_SQL,
  PUT_PHONE_COPY_SQL,
  phoneCopyKey,
  phoneCopyRescueKey,
} from "../../apps/mobile/src/db/phoneCopySql";
import { pushRefusalKey } from "../../apps/mobile/src/db/pushRefusalSql";
import { encodePhoneCopy, type PhoneCopy } from "../../apps/mobile/src/lib/phone-copy";
import {
  deleteObjectKeepingCopies,
  parsePhoneCopyRescue,
  rescuePhoneCopies,
  type SqlExec,
} from "../../apps/mobile/src/lib/phone-copy-rescue";

function phoneDb(): Database {
  const db = new Database(":memory:");
  db.run("PRAGMA foreign_keys = OFF");
  for (const [, statements] of MIGRATIONS) for (const sql of statements) db.run(sql);
  db.run("PRAGMA foreign_keys = ON");
  return db;
}

function execOf(db: Database): SqlExec {
  return async (sql, params = []) => ({ rows: db.query(sql).all(...(params as never[])) as Record<string, unknown>[] });
}

/** The caller's transaction, as `db.transaction` gives it on the phone. */
async function inTx<T>(db: Database, work: () => Promise<T>): Promise<T> {
  db.run("BEGIN");
  try {
    const out = await work();
    db.run("COMMIT");
    return out;
  } catch (e) {
    db.run("ROLLBACK");
    throw e;
  }
}

function doc(text: string): string {
  return JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] });
}

function note(db: Database, id: string, title: string | null, content: string | null, opts: { needsPush?: number; format?: string } = {}) {
  db.run(
    `INSERT INTO objects (id, type, title, content, content_format, source, created_at, modified_at, needs_push)
     VALUES (?, 'note', ?, ?, ?, 'note_editor', 1, 900, ?)`,
    [id, title, content, opts.format ?? "tiptap", opts.needsPush ?? 0],
  );
}

function putCopy(db: Database, noteId: string, copy: PhoneCopy) {
  db.query(PUT_PHONE_COPY_SQL).run(phoneCopyKey(noteId, copy.setAsideAt), encodePhoneCopy(copy));
}

function ids(): () => string {
  let n = 0;
  return () => `rescued-${++n}`;
}

const metaKeys = (db: Database) =>
  (db.query("SELECT key FROM sync_meta ORDER BY key").all() as { key: string }[]).map((r) => r.key);

type Row = { id: string; type: string; title: string | null; content: string | null; content_format: string; source: string; needs_push: number; content_text: string | null; created_at: number; modified_at: number };
const row = (db: Database, id: string) =>
  db
    .query("SELECT id, type, title, content, content_format, source, needs_push, content_text, created_at, modified_at FROM objects WHERE id = ?")
    .get(id) as Row | null;

async function purge(db: Database, id: string, newId = ids()) {
  return inTx(db, () => deleteObjectKeepingCopies(execOf(db), id, { now: 5_000, newId }));
}

describe("v0_35 round 13: a tombstone keeps the phone's copy as a note", () => {
  test("v0_35 the phone's title and body survive the purge as a new pending note, with its marker", async () => {
    const db = phoneDb();
    note(db, "n1", "Desktop title", doc("desktop words"));
    putCopy(db, "n1", { setAsideAt: 1_000, desktopModifiedAt: 900, title: { value: "Phone title" }, body: { content: doc("phone words"), format: "tiptap" } });
    db.run("INSERT INTO sync_meta (key, value) VALUES (?, '{}')", [pushRefusalKey("n1")]);

    expect(await purge(db, "n1")).toEqual(["rescued-1"]);

    expect(row(db, "n1")).toBeNull();
    expect(row(db, "rescued-1")).toEqual({
      id: "rescued-1",
      type: "note",
      title: "Phone title",
      content: doc("phone words"),
      content_format: "tiptap",
      source: "note_editor",
      needs_push: 1,
      content_text: "phone words",
      created_at: 5_000,
      modified_at: 5_000,
    });
    // The copy and the refusal are gone; only the marker naming where the note came from stays.
    expect(metaKeys(db)).toEqual([phoneCopyRescueKey("rescued-1")]);
    const marker = db.query("SELECT value FROM sync_meta WHERE key = ?").get(phoneCopyRescueKey("rescued-1")) as { value: string };
    expect(parsePhoneCopyRescue(marker.value)).toEqual({ fromNoteId: "n1", reason: "deleted", at: 5_000 });
  });

  test("v0_35 a title-only copy takes the body the note had; a body-only copy takes its title", async () => {
    const db = phoneDb();
    note(db, "t", "Desktop title", doc("same words"));
    putCopy(db, "t", { setAsideAt: 1_000, desktopModifiedAt: 900, title: { value: "Phone title" } });
    note(db, "b", "Shared title", "# desktop markdown", { format: "markdown" });
    putCopy(db, "b", { setAsideAt: 1_000, desktopModifiedAt: 900, body: { content: doc("phone body"), format: "tiptap" } });

    await purge(db, "t", () => "from-title");
    await purge(db, "b", () => "from-body");

    expect(row(db, "from-title")).toMatchObject({ title: "Phone title", content: doc("same words"), content_format: "tiptap" });
    expect(row(db, "from-body")).toMatchObject({ title: "Shared title", content: doc("phone body"), content_format: "tiptap", content_text: "phone body" });
  });

  test("v0_35 every copy of the note becomes its own note; other notes' copies stay", async () => {
    const db = phoneDb();
    note(db, "n1", "Desktop", doc("d"));
    note(db, "n10", "Other", doc("o"));
    putCopy(db, "n1", { setAsideAt: 1_000, desktopModifiedAt: 900, body: { content: doc("first"), format: "tiptap" } });
    putCopy(db, "n1", { setAsideAt: 2_000, desktopModifiedAt: 950, body: { content: doc("second"), format: "tiptap" } });
    putCopy(db, "n10", { setAsideAt: 3_000, desktopModifiedAt: 900, body: { content: doc("not this one"), format: "tiptap" } });

    const made = await purge(db, "n1");

    expect(made).toHaveLength(2);
    const bodies = made.map((id) => row(db, id)?.content_text).sort();
    expect(bodies).toEqual(["first", "second"]);
    expect(metaKeys(db)).toContain(phoneCopyKey("n10", 3_000));
    expect(row(db, "n10")).not.toBeNull();
  });

  test("v0_35 a failed delete rolls back: the note and its copy are both still there, no new note", async () => {
    const db = phoneDb();
    note(db, "n1", "Desktop", doc("d"));
    putCopy(db, "n1", { setAsideAt: 1_000, desktopModifiedAt: 900, body: { content: doc("phone"), format: "tiptap" } });
    const exec = execOf(db);
    const dying: SqlExec = async (sql, params) => {
      if (sql.startsWith("DELETE FROM objects")) throw new Error("process died");
      return exec(sql, params);
    };
    await expect(inTx(db, () => deleteObjectKeepingCopies(dying, "n1", { now: 5_000, newId: () => "x" }))).rejects.toThrow("process died");
    expect(row(db, "n1")).not.toBeNull();
    expect(row(db, "x")).toBeNull();
    expect(metaKeys(db)).toEqual([phoneCopyKey("n1", 1_000)]);
  });

  test("v0_35 a replayed tombstone is a no-op; an unreadable copy is left in place, never deleted unseen", async () => {
    const db = phoneDb();
    note(db, "n1", "Desktop", doc("d"));
    db.run("INSERT INTO sync_meta (key, value) VALUES (?, 'not json')", [phoneCopyKey("n1", 1_000)]);
    expect(await purge(db, "n1")).toEqual([]);
    expect(await purge(db, "n1")).toEqual([]);
    expect(metaKeys(db)).toEqual([phoneCopyKey("n1", 1_000)]);
  });

  test("v0_35 a rescued note deleted in turn takes its marker with it", async () => {
    const db = phoneDb();
    note(db, "n1", "Desktop", doc("d"));
    putCopy(db, "n1", { setAsideAt: 1_000, desktopModifiedAt: 900, title: { value: "Phone" } });
    await purge(db, "n1", () => "r");
    await purge(db, "r");
    expect(row(db, "r")).toBeNull();
    expect(metaKeys(db)).toEqual([]);
  });
});

describe("v0_35 round 13: copies left with no note", () => {
  test("v0_35 the sweep keeps only copies whose note is gone, from what the copy holds", async () => {
    const db = phoneDb();
    note(db, "alive", "Alive", doc("a"));
    putCopy(db, "alive", { setAsideAt: 1_000, desktopModifiedAt: 900, body: { content: doc("stays with its note"), format: "tiptap" } });
    putCopy(db, "gone", { setAsideAt: 2_000, desktopModifiedAt: 900, title: { value: "Orphan title" }, body: { content: doc("orphan body"), format: "tiptap" } });

    const made = await inTx(db, () => rescuePhoneCopies(execOf(db), { kind: "orphans" }, { reason: "deleted", now: 7_000, newId: () => "o" }));

    expect(made).toEqual(["o"]);
    expect(row(db, "o")).toMatchObject({ title: "Orphan title", content: doc("orphan body"), needs_push: 1 });
    expect(metaKeys(db).sort()).toEqual([phoneCopyKey("alive", 1_000), phoneCopyRescueKey("o")].sort());
  });

  // v0.36 review (P2): the phone has no Trash screen, so a copy whose note the desktop
  // trashed (soft-deleted, the row still here with `deleted_at`) was out of reach.
  test("v0_36 a copy of a note in the desktop's Trash becomes a note too", async () => {
    const db = phoneDb();
    note(db, "trashed", "Desktop title", doc("desktop body"));
    db.run("UPDATE objects SET deleted_at = 950 WHERE id = 'trashed'");
    note(db, "alive", "Alive", doc("a"));
    putCopy(db, "trashed", { setAsideAt: 1_000, desktopModifiedAt: 900, body: { content: doc("phone body"), format: "tiptap" } });
    putCopy(db, "alive", { setAsideAt: 2_000, desktopModifiedAt: 900, body: { content: doc("stays"), format: "tiptap" } });

    const made = await inTx(db, () => rescuePhoneCopies(execOf(db), { kind: "orphans" }, { reason: "deleted", now: 7_000, newId: () => "t" }));

    expect(made).toEqual(["t"]);
    // The body is the phone's; the title the copy left out is the (trashed) note's own.
    expect(row(db, "t")).toMatchObject({ title: "Desktop title", content: doc("phone body"), needs_push: 1 });
    const marker = db.query("SELECT value FROM sync_meta WHERE key = ?").get(phoneCopyRescueKey("t")) as { value: string };
    expect(parsePhoneCopyRescue(marker.value)).toMatchObject({ fromNoteId: "trashed" });
    expect(metaKeys(db).sort()).toEqual([phoneCopyKey("alive", 2_000), phoneCopyRescueKey("t")].sort());
    // The trashed note itself is left alone: restoring it on the desktop still works.
    expect(row(db, "trashed")).toMatchObject({ title: "Desktop title" });
  });

  test("v0_35 the copy count names copies, not markers or other rows", () => {
    const db = phoneDb();
    putCopy(db, "a", { setAsideAt: 1, desktopModifiedAt: 1, title: { value: "x" } });
    putCopy(db, "b", { setAsideAt: 2, desktopModifiedAt: 1, title: { value: "y" } });
    db.run("INSERT INTO sync_meta (key, value) VALUES (?, '{}'), ('tesseract.syncCursor', '5')", [phoneCopyRescueKey("r")]);
    expect(db.query(COUNT_PHONE_COPIES_SQL).get()).toEqual({ n: 2 });
  });
});
