// v0.31.15 (ADR-0051): pairing the phone with another Vault empties it of the old one,
// keeping the unsent captures when the user asks. These statements delete the user's
// notes, so they run here against a real SQLite engine with the phone's own schema (every
// migration in `apps/mobile/src/db/migrations.ts`) and its foreign keys on: a cascade
// that takes too much, or a Collection deleted while an Object still points at it, only
// shows up in a real engine.

import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";

import { MIGRATIONS } from "../../apps/mobile/src/db/migrations";
import { PUT_PHONE_COPY_SQL, phoneCopyKey, phoneCopyRescueKey } from "../../apps/mobile/src/db/phoneCopySql";
import { pushRefusalKey } from "../../apps/mobile/src/db/pushRefusalSql";
import { applyVaultIdChange, applyVaultPairing, COMMITTED_PAIRING_KEY, DATA_VAULT_KEY, readLocalVaultIdentity, unsentVaultSnapshot, VaultContentsChangedError, type VaultPairingChoiceSnapshot } from "../../apps/mobile/src/db/vaultSwitchSql";
import { encodePhoneCopy, type PhoneCopy } from "../../apps/mobile/src/lib/phone-copy";
import { encodePhoneCopyRescue, parsePhoneCopyRescue, type SqlExec } from "../../apps/mobile/src/lib/phone-copy-rescue";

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

function execOf(db: Database): SqlExec {
  return async (sql, params = []) => ({ rows: db.query(sql).all(...(params as never[])) as Record<string, unknown>[] });
}

/** Run the same pairing statements as the phone, within one SQLite transaction. */
async function apply(
  db: Database, keepUnsent: boolean | null, vault = "v2", newId: () => string = () => "new-note",
  confirmedChoice?: VaultPairingChoiceSnapshot,
): Promise<string[]> {
  const exec = execOf(db);
  const confirmed = confirmedChoice ?? { ...(await readLocalVaultIdentity(exec)), unsent: await unsentVaultSnapshot(exec) };
  db.run("BEGIN");
  try {
    const files = await applyVaultPairing(exec, vault, keepUnsent, { deviceId: "next-device", now: 8_000, newId, confirmed });
    db.run("COMMIT");
    return files.sort();
  } catch (e) {
    db.run("ROLLBACK");
    throw e;
  }
}

const ids = (db: Database, table: string) =>
  (db.query(`SELECT id FROM ${table} ORDER BY id`).all() as { id: string }[]).map((r) => r.id);

describe("v0_31_15 pairing with another Vault", () => {
  test("v0_31_15 bringing the unsent keeps exactly the captures the old Vault never got", async () => {
    const db = oldVault();
    const files = await apply(db, true);
    expect(ids(db, "objects")).toEqual(["unsent-note", "unsent-photo", "unsent-remote-file"]);
    // The synced Object's files go; the kept photo's file stays on disk.
    expect(files).toEqual(["file:///attachments/synced.m4a", "file:///memos/synced.wav"]);
    expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
  });

  test("v0_31_15 a kept capture loses the old Vault's places and goes out again, file and all", async () => {
    const db = oldVault();
    await apply(db, true);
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

  test("v0_31_15 starting fresh removes everything from the old Vault", async () => {
    const db = oldVault();
    const files = await apply(db, false);
    expect(ids(db, "objects")).toEqual([]);
    expect(ids(db, "attachments")).toEqual([]);
    expect(files).toEqual(["file:///attachments/photo.jpg", "file:///attachments/synced.m4a", "file:///memos/synced.wav"]);
  });

  test("v0_31_15 the old Vault's vocabulary and sync state go either way; settings stay", async () => {
    for (const keep of [true, false]) {
      const db = oldVault();
      await apply(db, keep);
      expect(ids(db, "tags")).toEqual([]);
      expect(ids(db, "collections")).toEqual([]);
      expect(db.query("SELECT COUNT(*) AS n FROM object_tags").get()).toEqual({ n: 0 });
      const meta = db.query("SELECT key, value FROM sync_meta ORDER BY key").all();
      expect(meta).toEqual([
        { key: "keep.me", value: "x" },
        { key: COMMITTED_PAIRING_KEY, value: "next-device" },
        { key: DATA_VAULT_KEY, value: "v2" },
      ]);
    }
  });
});

describe("v0_37_1 the credential receipt and Vault switch commit together", () => {
  test("v0_37_1 a receipt failure rolls back the Vault ID, object remaps, and dropped attachments", async () => {
    const db = oldVault();
    db.run("INSERT INTO sync_meta (key, value) VALUES (?, ?), (?, ?)", [
      DATA_VAULT_KEY, "v1", COMMITTED_PAIRING_KEY, "old-device",
    ]);
    db.run(`CREATE TRIGGER fail_receipt BEFORE UPDATE ON sync_meta WHEN NEW.key = '${COMMITTED_PAIRING_KEY}'
      BEGIN SELECT RAISE(ABORT, 'receipt write failed'); END`);

    await expect(apply(db, true)).rejects.toThrow("receipt write failed");
    expect(db.query("SELECT value FROM sync_meta WHERE key = ?").get(COMMITTED_PAIRING_KEY)).toEqual({ value: "old-device" });
    expect(db.query("SELECT value FROM sync_meta WHERE key = ?").get(DATA_VAULT_KEY)).toEqual({ value: "v1" });
    expect(db.query("SELECT primary_collection_id, pinned FROM objects WHERE id = 'unsent-note'").get()).toEqual({
      primary_collection_id: "c1", pinned: 1,
    });
    expect(ids(db, "attachments")).toEqual(["a-photo", "a-remote", "a-synced"]);
  });

  test("v0_37_1 an empty phone clears the old Vault's cursor and overrides without a choice", async () => {
    const db = oldVault();
    db.run("DELETE FROM objects");
    db.run("INSERT INTO romanize_overrides (word, latin, updated_at, needs_push) VALUES ('पूजा', 'Pooja', 6, 1)");

    await apply(db, null);
    expect(db.query("SELECT COUNT(*) AS n FROM romanize_overrides").get()).toEqual({ n: 0 });
    expect(db.query("SELECT value FROM sync_meta WHERE key = 'tesseract.syncCursor'").get()).toBeNull();
    expect(db.query("SELECT value FROM sync_meta WHERE key = ?").get(DATA_VAULT_KEY)).toEqual({ value: "v2" });
  });

  test("v0_37_1 a capture added while the phone awaited approval needs a choice before a Vault switch", async () => {
    const db = phoneDb();
    object(db, "new-note", { needsPush: 1 });

    await expect(apply(db, null)).rejects.toBeInstanceOf(VaultContentsChangedError);
    expect(ids(db, "objects")).toEqual(["new-note"]);
    expect(db.query("SELECT value FROM sync_meta WHERE key = ?").get(COMMITTED_PAIRING_KEY)).toBeNull();
  });

  test("v0_37_1 Continue cannot discard a capture added after the user saw zero unsent items", async () => {
    const db = phoneDb();
    object(db, "synced");
    const confirmed = { ...(await readLocalVaultIdentity(execOf(db))), unsent: await unsentVaultSnapshot(execOf(db)) };
    object(db, "arrived-during-approval", { needsPush: 1 });

    await expect(apply(db, false, "v2", undefined, confirmed)).rejects.toBeInstanceOf(VaultContentsChangedError);
    expect(ids(db, "objects")).toEqual(["arrived-during-approval", "synced"]);
  });

  test("v0_37_1 Start fresh cannot discard a newer edit of an item the user agreed to discard", async () => {
    const db = oldVault();
    const confirmed = { ...(await readLocalVaultIdentity(execOf(db))), unsent: await unsentVaultSnapshot(execOf(db)) };
    db.run("UPDATE objects SET title = 'new edit', modified_at = 10 WHERE id = 'unsent-note'");

    await expect(apply(db, false, "v2", undefined, confirmed)).rejects.toBeInstanceOf(VaultContentsChangedError);
    expect(db.query("SELECT title FROM objects WHERE id = 'unsent-note'").get()).toEqual({ title: "new edit" });
  });

  test("v0_37_1 Bring the unsent cannot move a capture added after the choice", async () => {
    const db = oldVault();
    const exec = execOf(db);
    const confirmed = { ...(await readLocalVaultIdentity(exec)), unsent: await unsentVaultSnapshot(exec) };
    object(db, "captured-during-approval", { needsPush: 1 });

    await expect(apply(db, true, "v2", undefined, confirmed)).rejects.toBeInstanceOf(VaultContentsChangedError);
    expect(db.query("SELECT needs_push FROM objects WHERE id = 'captured-during-approval'").get()).toEqual({ needs_push: 1 });
  });

  test("v0_37_1 a second Vault switch cannot reuse a choice made before an intervening pairing", async () => {
    const db = oldVault();
    const exec = execOf(db);
    const confirmed = { ...(await readLocalVaultIdentity(exec)), unsent: await unsentVaultSnapshot(exec) };
    await apply(db, true, "v2");

    await expect(apply(db, false, "v3", undefined, confirmed)).rejects.toBeInstanceOf(VaultContentsChangedError);
    expect(db.query("SELECT value FROM sync_meta WHERE key = ?").get(DATA_VAULT_KEY)).toEqual({ value: "v2" });
  });

  test("v0_37_1 re-minting moves the marker and pairing receipt without touching notes or sync state", async () => {
    const db = oldVault();
    db.run("INSERT INTO sync_meta (key, value) VALUES (?, ?), (?, ?)", [
      DATA_VAULT_KEY, "v1", COMMITTED_PAIRING_KEY, "old-receipt",
    ]);
    const exec = execOf(db);
    await applyVaultIdChange(exec, "v1", "v2", "new-receipt");

    expect(db.query("SELECT value FROM sync_meta WHERE key = ?").get(COMMITTED_PAIRING_KEY)).toEqual({ value: "new-receipt" });
    expect(db.query("SELECT value FROM sync_meta WHERE key = ?").get(DATA_VAULT_KEY)).toEqual({ value: "v2" });
    expect(db.query("SELECT value FROM sync_meta WHERE key = 'tesseract.syncCursor'").get()).toEqual({ value: "999" });
    expect(ids(db, "attachments")).toEqual(["a-photo", "a-remote", "a-synced"]);
    await expect(applyVaultIdChange(exec, "v1", "v3", "stale")).rejects.toThrow("different Vault");
  });
});

// v0.37.1 round 6 (review S-1): learned spellings belong to a Vault.
describe("v0_37_1 learned spellings and a Vault switch", () => {
  test("v0_37_1 the old Vault's learned spellings go either way, sent or not, so none is pushed into the new Vault", async () => {
    for (const keep of [true, false]) {
      const db = oldVault();
      db.run("INSERT INTO romanize_overrides (word, latin, updated_at, needs_push) VALUES ('कूपन', 'coupon', 5, 0), ('पूजा', 'Pooja', 6, 1)");
      await apply(db, keep);
      expect(db.query("SELECT COUNT(*) AS n FROM romanize_overrides").get()).toEqual({ n: 0 });
    }
  });
});

// v0.35 round 13: phone copies (`apps/mobile/src/lib/phone-copy.ts`) are text the old desktop
// never got. "Bring the unsent" removed the already-synced note a copy belonged to and left
// the copy with no screen to reach it; "Start fresh" left every copy behind as hidden text.

function putCopy(db: Database, noteId: string, copy: PhoneCopy) {
  db.query(PUT_PHONE_COPY_SQL).run(phoneCopyKey(noteId, copy.setAsideAt), encodePhoneCopy(copy));
}

/** The old Vault plus a copy on the synced note, a copy on the unsent note, a refusal
 *  record, and an older rescued note (synced) with its marker. */
function oldVaultWithCopies(): Database {
  const db = oldVault();
  db.run("UPDATE objects SET content = ? WHERE id = 'synced'", [
    '{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"desktop body"}]}]}',
  ]);
  putCopy(db, "synced", { setAsideAt: 1_000, desktopModifiedAt: 900, title: { value: "Phone title of synced" } });
  putCopy(db, "unsent-note", { setAsideAt: 2_000, desktopModifiedAt: 900, body: { content: "phone body", format: "tiptap" } });
  db.run("INSERT INTO sync_meta (key, value) VALUES (?, '{}')", [pushRefusalKey("unsent-note")]);
  db.run(
    "INSERT INTO objects (id, type, title, content, source, created_at, modified_at, needs_push) VALUES ('old-rescue', 'note', 'r', '', 'note_editor', 1, 1, 0)",
  );
  db.run("INSERT INTO sync_meta (key, value) VALUES (?, ?)", [
    phoneCopyRescueKey("old-rescue"),
    encodePhoneCopyRescue({ fromNoteId: "x", reason: "deleted", at: 1 }),
  ]);
  return db;
}

const metaKeys = (db: Database) =>
  (db.query("SELECT key FROM sync_meta WHERE key NOT IN ('keep.me', ?, ?) ORDER BY key").all(DATA_VAULT_KEY, COMMITTED_PAIRING_KEY) as { key: string }[]).map(
    (r) => r.key,
  );

describe("v0_35 round 13: pairing with another Vault and the phone's copies", () => {
  test("v0_35 bringing the unsent turns a synced note's copy into a pending note and keeps an unsent note's copy with it", async () => {
    const db = oldVaultWithCopies();
    await apply(db, true);

    // The synced note is gone, but its copy (title only) is a note now, with the body the
    // note had, waiting to go to the new Vault.
    expect(ids(db, "objects")).toEqual(["new-note", "unsent-note", "unsent-photo", "unsent-remote-file"]);
    expect(
      db
        .query("SELECT title, content_text AS text, needs_push AS np, primary_collection_id AS c, source FROM objects WHERE id = 'new-note'")
        .get(),
    ).toEqual({ title: "Phone title of synced", text: "desktop body", np: 1, c: null, source: "note_editor" });
    const marker = db.query("SELECT value FROM sync_meta WHERE key = ?").get(phoneCopyRescueKey("new-note")) as { value: string };
    expect(parsePhoneCopyRescue(marker.value)).toEqual({ fromNoteId: "synced", reason: "vault-switch", at: 8_000 });
    // The unsent note's copy goes with it; the old desktop's refusal and the old rescued
    // note's marker (its note was synced, so it went) do not.
    expect(metaKeys(db)).toEqual([phoneCopyKey("unsent-note", 2_000), phoneCopyRescueKey("new-note")]);
    expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
  });

  test("v0_35 starting fresh leaves no copy, marker or refusal of the old Vault on the phone", async () => {
    const db = oldVaultWithCopies();
    await apply(db, false);
    expect(ids(db, "objects")).toEqual([]);
    expect(metaKeys(db)).toEqual([]);
  });

  test("v0_35 a copy whose note was already gone is kept as a note when bringing the unsent", async () => {
    const db = phoneDb();
    putCopy(db, "purged", { setAsideAt: 1_000, desktopModifiedAt: 900, title: { value: "T" }, body: { content: "words", format: "tiptap" } });
    await apply(db, true);
    expect(db.query("SELECT id, title, content, needs_push AS np FROM objects").all()).toEqual([
      { id: "new-note", title: "T", content: "words", np: 1 },
    ]);
    expect(metaKeys(db)).toEqual([phoneCopyRescueKey("new-note")]);
  });
});
