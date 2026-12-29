// v0.37.1 round 12 (review of round 11, findings 1 and 3): a save the phone reported as done is
// never undone by a sync, and a sync answer never brings back a row the phone no longer has.
//
// The phone has one SQLite connection. op-sqlite queues `transaction(...)` calls, but a plain
// `execute(...)` runs at once, on that connection — inside whatever sync transaction is open.
// The emulator below behaves the same way (one bun:sqlite connection, op-sqlite's transaction
// queue), so these tests run the real phone SQL in the real interleavings.

import { Database } from "bun:sqlite";
import { describe, expect, mock, test } from "bun:test";
import { join } from "node:path";

const MOBILE = join(import.meta.dir, "..", "..", "apps", "mobile", "src");
mock.module("expo-file-system", () => ({ File: class {}, Paths: {}, Directory: class {} }));
mock.module("expo-crypto", () => ({
  getRandomBytes: (n: number) => crypto.getRandomValues(new Uint8Array(n)),
}));
mock.module(join(MOBILE, "db", "index.ts"), () => ({ nowMs: () => Date.now(), getDb: () => null }));
mock.module(join(MOBILE, "ai", "timingLog.ts"), () => ({ recordTiming: () => {} }));

const { MIGRATIONS } = await import("../../apps/mobile/src/db/migrations");
const q = await import("../../apps/mobile/src/db/queries");
const { awaitTransactionCommit, queueTopLevelWrites, runsDirect } = await import("../../apps/mobile/src/db/queuedWrites");
const { wrapPlainText } = await import("../../apps/mobile/src/lib/tiptap");
const { bindToPairing } = await import("../../apps/mobile/src/db/pairingBound");
const { applyVaultSwitch, DATA_VAULT_KEY, SET_DATA_VAULT_SQL } = await import("../../apps/mobile/src/db/vaultSwitchSql");
const { PairingChangedError } = await import("../../apps/mobile/src/lib/reachability");

type Exec = { rows: Record<string, unknown>[]; rowsAffected: number };
type Tx = { execute: (sql: string, params?: unknown[]) => Promise<Exec> };
type CommitTx = Tx & { commit: () => Promise<Exec>; rollback: () => Exec };
type Conn = Tx & { transaction: (fn: (tx: CommitTx) => Promise<void>) => Promise<void> };

/**
 * op-sqlite over bun:sqlite: `execute` runs at once on the one connection; `transaction` waits
 * its turn in a queue (`BEGIN`, the callback, `COMMIT` or `ROLLBACK`), as op-sqlite's own
 * `lock.queue` does. `afterWrite` runs once, right after the first statement matching it.
 */
function opSqlite(db: Database, afterWrite?: { match: RegExp; run: () => void }): Conn {
  let fired = false;
  const execute = async (sql: string, params: unknown[] = []): Promise<Exec> => {
    await Promise.resolve();
    const st = db.prepare(sql);
    let out: Exec;
    if (/^\s*(SELECT|WITH|PRAGMA)/i.test(sql) || /\bRETURNING\b/i.test(sql)) {
      out = { rows: st.all(...(params as never[])) as Record<string, unknown>[], rowsAffected: 0 };
    } else {
      out = { rows: [], rowsAffected: st.run(...(params as never[])).changes };
    }
    if (afterWrite && !fired && afterWrite.match.test(sql)) {
      fired = true;
      afterWrite.run();
    }
    return out;
  };
  const queue: (() => Promise<void>)[] = [];
  let busy = false;
  const pump = () => {
    if (busy) return;
    const next = queue.shift();
    if (!next) return;
    busy = true;
    void next().finally(() => {
      busy = false;
      pump();
    });
  };
  const transaction = (fn: (tx: CommitTx) => Promise<void>) =>
    new Promise<void>((resolve, reject) => {
      queue.push(async () => {
        db.run("BEGIN");
        const finish = (sql: string): Exec => {
          db.run(sql);
          return { rows: [], rowsAffected: 0 };
        };
        try {
          await fn({ execute, commit: async () => finish("COMMIT"), rollback: () => finish("ROLLBACK") });
          if (db.inTransaction) db.run("COMMIT");
          resolve();
        } catch (e) {
          if (db.inTransaction) db.run("ROLLBACK");
          reject(e);
        }
      });
      pump();
    });
  return { execute, transaction };
}

function phone(): Database {
  const db = new Database(":memory:");
  for (const [, statements] of MIGRATIONS) for (const sql of statements) db.run(sql);
  db.run(
    "INSERT INTO objects (id, type, title, content, content_text, source, created_at, modified_at, needs_push) " +
      "VALUES ('n', 'note', 'Old title', ?, 'Old body', 'capture_stream', 100, 1000, 0)",
    [wrapPlainText("Old body")],
  );
  return db;
}

const row = (db: Database, id = "n") =>
  db.query("SELECT title, content_text, needs_push FROM objects WHERE id = ?").get(id) as Record<string, unknown> | null;

const tick = () => new Promise((r) => setTimeout(r, 5));

const desktopNote = (over: Record<string, unknown> = {}) => ({
  id: "n",
  type: "note",
  title: "Desktop title",
  aiTitle: null,
  aiSummary: null,
  content: wrapPlainText("Desktop body"),
  source: "capture_stream",
  createdAt: 100,
  modifiedAt: 2000,
  primaryCollectionId: null,
  pinned: false,
  listPinned: false,
  canvasId: null,
  canvasX: null,
  canvasY: null,
  deletedAt: null,
  aiEnrichedBy: null,
  contentFormat: "tiptap",
  ...over,
});

/** A sync transaction that writes a pulled row, waits, then fails. */
function failingSync(conn: Conn) {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const done = conn
    .transaction(async (tx) => {
      await tx.execute(
        "INSERT INTO objects (id, type, content, content_text, source, created_at, modified_at, needs_push) " +
          "VALUES ('pulled', 'note', ?, 'Pulled', 'capture_stream', 1, 1, 0)",
        [wrapPlainText("Pulled")],
      );
      await gate;
      throw new Error("the pull's next write failed");
    })
    .catch((e: Error) => e);
  return { release, done };
}

describe("v0_37_1 round 12: local writes queue behind a sync transaction (review finding 1)", () => {
  test("v0_37_1 the emulator reproduces the loss: a bare execute joins the sync and rolls back", async () => {
    const db = phone();
    const conn = opSqlite(db);
    const sync = failingSync(conn);
    await tick();
    await q.learnSpelling(conn as never, "अभी", "abhi");
    // The save reported success, and it is visible — inside the sync's transaction.
    expect((await q.pendingOverrides(conn as never)).length).toBe(1);
    sync.release();
    expect(await sync.done).toBeInstanceOf(Error);
    expect(await q.pendingOverrides(conn as never)).toEqual([]);
  });

  test("v0_37_1 a rename, a note body and a learned spelling saved during a failing sync all stay", async () => {
    const db = phone();
    const conn = opSqlite(db);
    const queued = queueTopLevelWrites(conn as never) as never;
    const sync = failingSync(conn);
    await tick();
    const rename = q.patchLocalObject(queued, "n", { title: "Renamed", content: wrapPlainText("New body") });
    const learn = q.learnSpelling(queued, "अभी", "abhi");
    await tick();
    sync.release();
    expect(await sync.done).toBeInstanceOf(Error);
    await rename;
    await learn;
    expect(row(db)).toEqual({ title: "Renamed", content_text: "New body", needs_push: 1 });
    expect(row(db, "pulled")).toBeNull();
    expect((await q.pendingOverrides(queued)).map((o) => o.latin)).toEqual(["abhi"]);
  });

  test("v0_37_1 a bookmark comment saved during a failing sync stays, with its push flag", async () => {
    const db = phone();
    const conn = opSqlite(db);
    const queued = queueTopLevelWrites(conn as never) as never;
    const sync = failingSync(conn);
    await tick();
    const save = q.setBookmarkComment(queued, "n", "Read later");
    await tick();
    sync.release();
    await sync.done;
    await save;
    expect(db.query("SELECT comment FROM object_ext_bookmark WHERE object_id = 'n'").get()).toEqual({ comment: "Read later" });
    expect(row(db)?.needs_push).toBe(1);
  });

  test("v0_37_1 a pull that arrives mid-save never leaves the desktop's body marked as the phone's edit", async () => {
    const db = phone();
    let pull: Promise<boolean> | undefined;
    let queued: never;
    // The pull starts right after the save's body statement, before its push flag is set.
    const conn = opSqlite(db, {
      match: /SET content = \?/,
      run: () => {
        pull = q.upsertFromServer(queued, desktopNote() as never);
      },
    });
    queued = queueTopLevelWrites(conn as never) as never;
    await q.patchLocalObject(queued, "n", { content: wrapPlainText("My body") });
    expect(pull).toBeDefined();
    await pull;
    // The phone's body is what is pending; the desktop's waits for the push to settle it.
    expect(row(db)).toEqual({ title: "Old title", content_text: "My body", needs_push: 1 });
  });

  test("v0_37_1 reads and transaction statements run direct; every other statement is queued", () => {
    expect(runsDirect("SELECT 1")).toBe(true);
    expect(runsDirect("  with x as (select 1) select * from x")).toBe(true);
    expect(runsDirect("PRAGMA foreign_keys = ON")).toBe(true);
    expect(runsDirect("WITH x AS (SELECT 1) UPDATE objects SET title = 'a'")).toBe(false);
    expect(runsDirect("UPDATE objects SET title = 'a'")).toBe(false);
    expect(runsDirect("INSERT INTO t VALUES (1) RETURNING 1")).toBe(false);
    expect(runsDirect("DELETE FROM t")).toBe(false);
  });
});

describe("v0_37_1 round 12: a kept-transcript answer needs its pending row (review finding 3)", () => {
  const memo = (over: Record<string, unknown> = {}) =>
    desktopNote({
      id: "m",
      type: "voice_memo",
      title: null,
      content: wrapPlainText("Desktop words"),
      modifiedAt: 600,
      durationMs: 5000,
      transcriptBy: "desktop",
      ...over,
    });

  test("v0_37_1 the answer for a row Start fresh removed inserts nothing", async () => {
    const db = new Database(":memory:");
    for (const [, statements] of MIGRATIONS) for (const sql of statements) db.run(sql);
    const conn = opSqlite(db);
    expect(await q.applyKeptTranscript(conn as never, memo() as never, 500, true)).toBe(false);
    expect(db.query("SELECT COUNT(*) AS n FROM objects").get()).toEqual({ n: 0 });
  });

  test("v0_37_1 the answer for a row already acknowledged changes nothing", async () => {
    const db = new Database(":memory:");
    for (const [, statements] of MIGRATIONS) for (const sql of statements) db.run(sql);
    db.run(
      "INSERT INTO objects (id, type, content, content_text, source, created_at, modified_at, needs_push, transcript_by) " +
        "VALUES ('m', 'voice_memo', ?, 'Phone draft', 'capture_stream', 100, 500, 0, 'mobile_draft')",
      [wrapPlainText("Phone draft")],
    );
    expect(await q.applyKeptTranscript(opSqlite(db) as never, memo() as never, 500, true)).toBe(false);
    expect(db.query("SELECT content_text, modified_at FROM objects WHERE id = 'm'").get()).toEqual({
      content_text: "Phone draft",
      modified_at: 500,
    });
  });

  test("v0_37_1 a refused row the phone no longer has is not taken back", async () => {
    const db = new Database(":memory:");
    for (const [, statements] of MIGRATIONS) for (const sql of statements) db.run(sql);
    expect(await q.takeRefusedRow(opSqlite(db) as never, memo() as never, 500, true)).toBe(false);
    expect(db.query("SELECT COUNT(*) AS n FROM objects").get()).toEqual({ n: 0 });
  });
});

describe("v0_37_1 round 12: a sync run writes only into its own Vault (review finding 2)", () => {
  /** A phone whose notes belong to Vault A, with one unsent note. */
  function vaultA(): Database {
    const db = phone();
    db.run(SET_DATA_VAULT_SQL, [DATA_VAULT_KEY, "vault-a"]);
    db.run("UPDATE objects SET needs_push = 1 WHERE id = 'n'");
    return db;
  }

  const switchTo = (conn: Conn, vault: string, keepUnsent: boolean) =>
    conn.transaction(async (tx) => {
      await applyVaultSwitch((sql, params) => tx.execute(sql, params) as never, vault, keepUnsent, {
        now: 5000,
        newId: () => "rescued",
      });
    });

  test("v0_37_1 after Start fresh with B, run A's pulled row, cursor and acknowledgement are all refused", async () => {
    const db = vaultA();
    const conn = opSqlite(db);
    let current = true;
    const runA = bindToPairing(queueTopLevelWrites(conn as never) as never, { vaultId: "vault-a", isCurrent: () => current });
    await switchTo(conn, "vault-b", false);
    // The new credential is not saved yet: only the database says the phone moved on.
    await expect(q.upsertFromServer(runA, desktopNote({ id: "from-a" }) as never)).rejects.toBeInstanceOf(PairingChangedError);
    await expect(
      (runA as unknown as Conn).execute("INSERT INTO sync_meta (key, value) VALUES ('tesseract.syncCursor', '9876')"),
    ).rejects.toBeInstanceOf(PairingChangedError);
    expect(db.query("SELECT COUNT(*) AS n FROM objects").get()).toEqual({ n: 0 });
    expect(db.query("SELECT value FROM sync_meta WHERE key = 'tesseract.syncCursor'").get()).toBeNull();
    current = false;
  });

  test("v0_37_1 a note kept for B is not marked sent by run A's late acknowledgement", async () => {
    const db = vaultA();
    const conn = opSqlite(db);
    const runA = bindToPairing(queueTopLevelWrites(conn as never) as never, { vaultId: "vault-a", isCurrent: () => true });
    await switchTo(conn, "vault-b", true);
    await expect(q.clearNeedsPush(runA, "n", 1000)).rejects.toBeInstanceOf(PairingChangedError);
    expect(row(db)?.needs_push).toBe(1);
  });

  test("v0_37_1 a run whose credential changed writes nothing, even into the same Vault", async () => {
    const db = vaultA();
    const runA = bindToPairing(queueTopLevelWrites(opSqlite(db) as never) as never, { vaultId: "vault-a", isCurrent: () => false });
    await expect(q.upsertFromServer(runA, desktopNote({ id: "late" }) as never)).rejects.toBeInstanceOf(PairingChangedError);
    expect(db.query("SELECT COUNT(*) AS n FROM objects WHERE id = 'late'").get()).toEqual({ n: 0 });
  });

  test("history replies from an old credential cannot restore or take a note after a same-Vault remint", async () => {
    const db = vaultA();
    let current = true;
    const run = bindToPairing(queueTopLevelWrites(opSqlite(db) as never) as never, { vaultId: "vault-a", isCurrent: () => current });
    current = false;
    await expect(q.applyRestoredNote(run, desktopNote() as never)).rejects.toBeInstanceOf(PairingChangedError);
    await expect(q.applyDesktopRowOverPending(run, desktopNote() as never)).rejects.toBeInstanceOf(PairingChangedError);
    expect(row(db)?.needs_push).toBe(1);
    expect(db.query("SELECT COUNT(*) AS n FROM sync_meta WHERE key LIKE 'phone_copy%'").get()).toEqual({ n: 0 });
  });

  test("local edits advance revisions despite a clock rollback, so an old acknowledgement cannot clear them", async () => {
    const db = vaultA();
    const conn = queueTopLevelWrites(opSqlite(db) as never) as never;
    const future = Date.now() + 1000000;
    db.run("UPDATE objects SET modified_at = ?, needs_push = 1 WHERE id = 'n'", [future]);
    await q.patchLocalObject(conn, 'n', { title: 'new title' });
    expect(db.query("SELECT modified_at FROM objects WHERE id = 'n'").get()).toEqual({ modified_at: future + 1 });
    await q.setBookmarkComment(conn, 'n', 'new comment');
    expect(db.query("SELECT modified_at FROM objects WHERE id = 'n'").get()).toEqual({ modified_at: future + 2 });
    await q.clearNeedsPush(conn, 'n', future);
    expect(row(db)?.needs_push).toBe(1);
  });

  test("decoded audio and phone drafts advance revisions before an old push acknowledgement", async () => {
    const db = vaultA();
    const conn = queueTopLevelWrites(opSqlite(db) as never) as never;
    const future = Date.now() + 1000000;
    db.run("UPDATE objects SET modified_at = ?, needs_push = 1 WHERE id = 'n'", [future]);
    await q.applyDecodedAudio(conn, 'n', 'file:///audio.wav', 1234);
    await q.clearNeedsPush(conn, 'n', future);
    expect(db.query("SELECT modified_at, duration_ms, needs_push FROM objects WHERE id = 'n'").get()).toEqual({ modified_at: future + 1, duration_ms: 1234, needs_push: 1 });
    await q.applyMoldResult(conn, 'n', { title: 'draft', summary: 'summary', tags: [] });
    await q.clearNeedsPush(conn, 'n', future + 1);
    expect(db.query("SELECT modified_at, ai_title, needs_push FROM objects WHERE id = 'n'").get()).toEqual({ modified_at: future + 2, ai_title: 'draft', needs_push: 1 });
    db.run("UPDATE objects SET ai_enriched_by = 'desktop', needs_push = 0 WHERE id = 'n'");
    await q.applyMoldResult(conn, 'n', { title: 'ignored', summary: 'ignored', tags: [] });
    expect(db.query("SELECT modified_at, ai_title, needs_push FROM objects WHERE id = 'n'").get()).toEqual({ modified_at: future + 2, ai_title: 'draft', needs_push: 0 });
  });

  test("v0_37_1 a run of the Vault the phone holds writes as before", async () => {
    const db = vaultA();
    db.run("UPDATE objects SET needs_push = 0");
    const runA = bindToPairing(queueTopLevelWrites(opSqlite(db) as never) as never, { vaultId: "vault-a", isCurrent: () => true });
    await q.upsertFromServer(runA, desktopNote() as never);
    expect(row(db)).toEqual({ title: "Desktop title", content_text: "Desktop body", needs_push: 0 });
  });

  test("v0_37_1 an old tombstone cannot release the file kept for the new Vault", async () => {
    const db = vaultA();
    const conn = opSqlite(db);
    db.run("INSERT INTO attachments (id, object_id, file_path, local_path, created_at, needs_push) VALUES ('f', 'n', 'a/f', 'file:///memo', 1, 1)");
    const runA = bindToPairing(conn, { vaultId: "vault-a", isCurrent: () => true });
    const switching = switchTo(conn, "vault-b", true);
    const tombstone = q.applyTombstone(runA as never, "n", 2000, () => true).catch((e: unknown) => e);
    await switching;

    expect(await tombstone).toBeInstanceOf(PairingChangedError);
    expect(db.query("SELECT local_path, needs_push FROM attachments WHERE id = 'f'").get()).toEqual({ local_path: "file:///memo", needs_push: 1 });
    expect(row(db)?.needs_push).toBe(1);
    expect(db.query("SELECT COUNT(*) AS n FROM stream_tombstones").get()).toEqual({ n: 0 });
  });

  test("v0_37_1 tombstone releases a cache path after deleting its Object and recording the marker", async () => {
    const db = vaultA();
    db.run("PRAGMA foreign_keys = ON");
    db.run("INSERT INTO attachments (id, object_id, file_path, local_path, created_at) VALUES ('f', 'n', 'a/f', 'file:///memo', 1)");
    const run = bindToPairing(opSqlite(db), { vaultId: "vault-a", isCurrent: () => true });

    // Everything of it had reached the desktop. (Otherwise it stays, below.)
    db.run("UPDATE objects SET needs_push = 0 WHERE id = 'n'");
    expect(await q.applyTombstone(run as never, "n", 2000, () => true)).toEqual(["file:///memo"]);
    expect(row(db)).toBeNull();
    expect(db.query("SELECT purged_at FROM stream_tombstones WHERE object_id = 'n'").get()).toEqual({ purged_at: 2000 });
  });

  test("v0_45_1 a tombstone erases neither the text nor the file the desktop never got", async () => {
    const db = vaultA();
    db.run("PRAGMA foreign_keys = ON");
    const run = bindToPairing(awaitTransactionCommit(opSqlite(db) as never), { vaultId: "vault-a", isCurrent: () => true });
    const kept = () =>
      db.query("SELECT o.id, o.content, o.deleted_at, o.needs_push, a.local_path FROM objects o LEFT JOIN attachments a ON a.object_id = o.id").all();

    // Text: it stays under its own id, which an open editor saves to.
    db.run("UPDATE objects SET needs_push = 1, content = 'mine', deleted_at = 5 WHERE id = 'n'");
    expect(await q.applyTombstone(run as never, "n", 2000, () => true)).toEqual([]);
    expect(kept()).toEqual([{ id: "n", content: "mine", deleted_at: null, needs_push: 1, local_path: null }]);

    // A desktop that doesn't forget a purge lists it again once the text is sent. Not a second purge: the
    // words typed since the text went up are only in the editor, which saves to this row.
    db.run("UPDATE objects SET needs_push = 0 WHERE id = 'n'");
    expect(await q.applyTombstone(run as never, "n", 2000, () => true)).toEqual([]);
    expect(row(db)).not.toBeNull();

    // A file, purged again later, and that listed twice.
    db.run("UPDATE objects SET needs_push = 0 WHERE id = 'n'");
    db.run("INSERT INTO attachments (id, object_id, file_path, local_path, created_at, needs_push) VALUES ('f', 'n', 'a/f', 'file:///memo', 1, 1)");
    for (let i = 0; i < 2; i++) expect(await q.applyTombstone(run as never, "n", 3000, () => true)).toEqual([]);
    expect(kept()).toEqual([{ id: "n", content: "mine", deleted_at: null, needs_push: 1, local_path: "file:///memo" }]);

    // A file that is no longer on the phone is nothing to keep it for.
    db.run("UPDATE objects SET needs_push = 0 WHERE id = 'n'");
    expect(await q.applyTombstone(run as never, "n", 4000, () => false)).toEqual(["file:///memo"]);
    expect(row(db)).toBeNull();
    expect(db.query("SELECT COUNT(*) AS n FROM kept_purges").get()).toEqual({ n: 0 });
  });

  test("v0_45_1 saving to what a purge removed fails, so the editor keeps the words", async () => {
    const db = vaultA();
    const conn = queueTopLevelWrites(awaitTransactionCommit(opSqlite(db) as never) as never) as never;
    db.run("DELETE FROM objects WHERE id = 'n'");
    const { createNoteDrafts } = await import("../../apps/mobile/src/lib/note-drafts");
    const { createNoteAutosave } = await import("../../apps/mobile/src/lib/note-autosave");
    const drafts = createNoteDrafts();
    const errors: unknown[] = [];
    const body = JSON.stringify(wrapPlainText("typed after"));
    drafts.openBody("n", null);
    const autosave = createNoteAutosave({
      noteId: "n",
      drafts,
      debounceMs: 1,
      write: (content) => q.patchLocalObject(conn, "n", { content }),
      onSaveError: (e) => errors.push(e),
    });
    autosave.setRead(async () => body);
    autosave.changed();
    expect(await autosave.flushNow()).toBe(false);
    expect(drafts.unsavedBody("n")?.content).toBe(body);
    expect(errors[0]).toBeInstanceOf(q.ObjectGoneError);
  });

  test("v0_37_1 a bound write reports deferred SQLite constraint failures at commit", async () => {
    const db = vaultA();
    db.run("PRAGMA foreign_keys = ON");
    db.run("CREATE TABLE deferred_child (id TEXT REFERENCES objects(id) DEFERRABLE INITIALLY DEFERRED)");
    const committed = awaitTransactionCommit(opSqlite(db) as never);
    const run = bindToPairing(committed, { vaultId: "vault-a", isCurrent: () => true });

    await expect(run.execute("INSERT INTO deferred_child VALUES ('gone')")).rejects.toThrow("FOREIGN KEY constraint failed");
    expect(db.query("SELECT COUNT(*) AS n FROM deferred_child").get()).toEqual({ n: 0 });
  });
});
