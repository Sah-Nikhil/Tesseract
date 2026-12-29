// v0.45.1 (reviews of ADR-0066): a purge on the desktop must not erase what the desktop never got. Run
// against a real SQLite engine with the phone's own schema (`apps/mobile/src/db/tombstoneSql.ts`); the real
// `applyTombstone` runs in `sync-write-queue.test.ts`.
import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";

import { MIGRATIONS } from "../../apps/mobile/src/db/migrations";
import {
  KEEP_PURGED_OBJECT_SQL,
  SEND_FILES_AGAIN_SQL,
  UNSENT_FILES_SQL,
  UNSENT_NOTE_SQL,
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
    .query("INSERT INTO objects (id, type, source, created_at, modified_at, needs_push, deleted_at) VALUES (?, ?, 'capture_stream', 1, 1, ?, ?)")
    .run(id, type, needsPush, deletedAt);
const file = (db: Database, id: string, objectId: string, needsPush: 0 | 1, path: string | null = `file:///${id}`) =>
  db
    .query("INSERT INTO attachments (id, object_id, file_path, mime_type, created_at, local_path, needs_push) VALUES (?, ?, 'f', 'audio/m4a', 1, ?, ?)")
    .run(id, objectId, path, needsPush);
const holds = (db: Database, id: string) => ({
  text: db.query(UNSENT_NOTE_SQL).get(id) !== null,
  files: (db.query(UNSENT_FILES_SQL).all(id) as { path: string }[]).map((f) => f.path),
});
const keep = (db: Database, id: string) => {
  db.query(KEEP_PURGED_OBJECT_SQL).run(id);
  db.query(SEND_FILES_AGAIN_SQL).run(id);
};

describe("v0_45_1 a purge on the desktop", () => {
  test("v0_45_1 what counts as never sent: a Note's text and files that are on this phone", () => {
    const db = phoneDb();
    add(db, "edited", "note", 1);
    add(db, "sent", "note", 0);
    add(db, "memo", "voice_memo", 0);
    file(db, "waiting", "memo", 1);
    file(db, "up", "memo", 0);
    add(db, "transcribed", "voice_memo", 1); // only its transcript is news; the desktop had the audio
    file(db, "audio", "transcribed", 0);
    add(db, "photo", "image", 0);
    file(db, "elsewhere", "photo", 1, null);
    expect(holds(db, "edited")).toEqual({ text: true, files: [] });
    expect(holds(db, "sent")).toEqual({ text: false, files: [] });
    expect(holds(db, "memo")).toEqual({ text: false, files: ["file:///waiting"] });
    expect(holds(db, "transcribed")).toEqual({ text: false, files: [] });
    expect(holds(db, "photo")).toEqual({ text: false, files: [] });
  });

  test("v0_45_1 what is kept shows again and is sent whole, files the desktop purged included", () => {
    const db = phoneDb();
    add(db, "memo", "voice_memo", 0);
    file(db, "waiting", "memo", 1);
    file(db, "up", "memo", 0);
    file(db, "elsewhere", "memo", 0, null);
    keep(db, "memo");
    expect(db.query("SELECT needs_push, deleted_at FROM objects").get()).toEqual({ needs_push: 1, deleted_at: null });
    expect(db.query("SELECT id, needs_push FROM attachments ORDER BY id").all()).toEqual([
      { id: "elsewhere", needs_push: 0 },
      { id: "up", needs_push: 1 },
      { id: "waiting", needs_push: 1 },
    ]);
  });

  test("v0_45_1 one this phone deleted stays deleted, and its delete goes on", () => {
    const db = phoneDb();
    add(db, "memo", "voice_memo", 0, null);
    file(db, "waiting", "memo", 1);
    db.query(HIDE_OBJECT_SQL).run(100, "memo");
    db.query(PROMISE_TRASH_SQL).run("memo", 106, 100);
    keep(db, "memo");
    expect(db.query("SELECT deleted_at FROM objects").get()).toEqual({ deleted_at: 100 });
    expect(db.query("SELECT object_id FROM pending_trash").all()).toEqual([{ object_id: "memo" }]);
  });
});
