// v0.31.15 (ADR-0051): pairing the phone with another Vault empties it of the old one,
// keeping the unsent captures when the user asks. These statements delete the user's
// notes, so they run here against a real SQLite engine with the phone's own schema (every
// migration in `apps/mobile/src/db/migrations.ts`) and its foreign keys on: a cascade
// that takes too much, or a Collection deleted while an Object still points at it, only
// shows up in a real engine.

import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";

import { MIGRATIONS } from "../../apps/mobile/src/db/migrations";
import {
  DATA_VAULT_KEY,
  droppedFilesSql,
  SET_DATA_VAULT_SQL,
  vaultSwitchStatements,
} from "../../apps/mobile/src/db/vaultSwitchSql";

function phoneDb(): Database {
  const db = new Database(":memory:");
  db.run("PRAGMA foreign_keys = OFF");
  for (const [, statements] of MIGRATIONS) for (const sql of statements) db.run(sql);
  db.run("PRAGMA foreign_keys = ON");
  return db;
}

function object(db: Database, id: string, opts: { needsPush?: number; collection?: string | null; wav?: string | null } = {}) {
  db.run(
    `INSERT INTO objects (id, type, title, content, source, created_at, modified_at, primary_collection_id, needs_push, wav_path, pinned)
     VALUES (?, 'note', ?, '', 'capture_stream', 1, 1, ?, ?, ?, 1)`,
    [id, id, opts.collection ?? null, opts.needsPush ?? 0, opts.wav ?? null],
  );
}

function attachment(db: Database, id: string, objectId: string, localPath: string | null, needsPush: number) {
  db.run(
    `INSERT INTO attachments (id, object_id, file_path, created_at, needs_push, local_path, downloaded) VALUES (?, ?, 'attachments/x', 1, ?, ?, 1)`,
    [id, objectId, needsPush, localPath],
  );
}

/** An old Vault on the phone: a Collection, a tag, synced and unsent Objects, files. */
function oldVault(): Database {
  const db = phoneDb();
  db.run("INSERT INTO collections (id, name, created_by, created_at) VALUES ('c1', 'Old box', 'user', 1)");
  db.run("INSERT INTO tags (id, name) VALUES ('t1', 'old-tag')");
  object(db, "synced", { collection: "c1", wav: "file:///memos/synced.wav" });
  attachment(db, "a-synced", "synced", "file:///attachments/synced.m4a", 0);
  object(db, "unsent-note", { needsPush: 1, collection: "c1" });
  object(db, "unsent-photo"); // its row went up, its file did not
  attachment(db, "a-photo", "unsent-photo", "file:///attachments/photo.jpg", 1);
  object(db, "unsent-remote-file", { needsPush: 1 });
  attachment(db, "a-remote", "unsent-remote-file", null, 0); // known only on the old desktop
  db.run("INSERT INTO object_tags (object_id, tag_id) VALUES ('synced', 't1'), ('unsent-note', 't1')");
  db.run("INSERT INTO sync_meta (key, value) VALUES ('tesseract.syncCursor', '999'), ('tesseract.lastSyncStatus', 'ok'), ('keep.me', 'x')");
  return db;
}

function apply(db: Database, keepUnsent: boolean, vault = "v2"): string[] {
  const files = (db.query(droppedFilesSql(keepUnsent)).all() as { path: string }[]).map((r) => r.path).sort();
  db.transaction(() => {
    for (const sql of vaultSwitchStatements(keepUnsent)) db.run(sql);
    db.run(SET_DATA_VAULT_SQL, [DATA_VAULT_KEY, vault]);
  })();
  return files;
}

const ids = (db: Database, table: string) =>
  (db.query(`SELECT id FROM ${table} ORDER BY id`).all() as { id: string }[]).map((r) => r.id);

describe("v0_31_15 pairing with another Vault", () => {
  test("v0_31_15 bringing the unsent keeps exactly the captures the old Vault never got", () => {
    const db = oldVault();
    const files = apply(db, true);
    expect(ids(db, "objects")).toEqual(["unsent-note", "unsent-photo", "unsent-remote-file"]);
    // The synced Object's files go; the kept photo's file stays on disk.
    expect(files).toEqual(["file:///attachments/synced.m4a", "file:///memos/synced.wav"]);
    expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
  });

  test("v0_31_15 a kept capture loses the old Vault's places and goes out again, file and all", () => {
    const db = oldVault();
    apply(db, true);
    const rows = db.query("SELECT id, primary_collection_id AS c, pinned, needs_push AS np FROM objects ORDER BY id").all();
    expect(rows).toEqual([
      { id: "unsent-note", c: null, pinned: 0, np: 1 },
      { id: "unsent-photo", c: null, pinned: 0, np: 1 },
      { id: "unsent-remote-file", c: null, pinned: 0, np: 1 },
    ]);
    // A file that was never on the phone can't be sent, so its row goes.
    // v0.31.19: `file_path` goes back to the local file. The path it held names a file in
    // the Vault the phone is leaving, and an upload in flight across the switch must not
    // be able to clear the flag this sets (`db/pushSql.ts`).
    expect(db.query("SELECT id, needs_push AS np, file_path AS fp FROM attachments ORDER BY id").all()).toEqual([
      { id: "a-photo", np: 1, fp: "file:///attachments/photo.jpg" },
    ]);
  });

  test("v0_31_15 starting fresh removes everything from the old Vault", () => {
    const db = oldVault();
    const files = apply(db, false);
    expect(ids(db, "objects")).toEqual([]);
    expect(ids(db, "attachments")).toEqual([]);
    expect(files).toEqual(["file:///attachments/photo.jpg", "file:///attachments/synced.m4a", "file:///memos/synced.wav"]);
  });

  test("v0_31_15 the old Vault's vocabulary and sync state go either way; settings stay", () => {
    for (const keep of [true, false]) {
      const db = oldVault();
      apply(db, keep);
      expect(ids(db, "tags")).toEqual([]);
      expect(ids(db, "collections")).toEqual([]);
      expect(db.query("SELECT COUNT(*) AS n FROM object_tags").get()).toEqual({ n: 0 });
      const meta = db.query("SELECT key, value FROM sync_meta ORDER BY key").all();
      expect(meta).toEqual([
        { key: "keep.me", value: "x" },
        { key: DATA_VAULT_KEY, value: "v2" },
      ]);
    }
  });
});
