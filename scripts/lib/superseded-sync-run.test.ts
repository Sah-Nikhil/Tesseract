// v0.37.2 (review B3) — a sync run the watch gave up on writes nothing after a newer run's.
//
// `watchForStall` (`apps/mobile/src/api/sync.ts`) abandons a run that stops marking progress and
// lets the next trigger start another, but the abandoned run's awaits still finish. Its row
// writes used to be guarded only by `needs_push = 0`, so a page it had already fetched could land
// after the newer run stored newer rows, for every pulled column, and nothing re-pulled them. Run
// writes now carry the run in their pairing binding (`bindToPairing`, `isRunCurrent`), checked
// inside each serialized write. This runs the shipping pull write and push acknowledgement on
// bun's SQLite with every phone migration, behind the real binding.

import type { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { connect, MOBILE, phoneDb as phone, stubNativeModules, type DB } from "./phone-db.testkit";

stubNativeModules();

const q = await import("../../apps/mobile/src/db/queries");
const { bindToPairing, SyncRunSupersededError } = await import("../../apps/mobile/src/db/pairingBound");
const { PairingChangedError } = await import("../../apps/mobile/src/lib/reachability");
const { awaitTransactionCommit, queueTopLevelWrites } = await import("../../apps/mobile/src/db/queuedWrites");
const { recordSyncStatus } = await import("../../apps/mobile/src/db/syncStatusSql");

const adapter = (db: Database) => connect(db) as never;

/** The run numbering `api/sync.ts` keeps (`runGeneration`, `isCurrentRun`), and a run's bound db. */
function runs(db: Database) {
  let current = 0;
  return {
    start: () => ++current,
    abandon: () => {
      current += 1;
    },
    bound: (gen: number, credential = () => true) =>
      bindToPairing(adapter(db), { vaultId: "vault", isCurrent: credential, isRunCurrent: () => gen === current }) as never,
  };
}

const memo = (over: Record<string, unknown>) => ({
  id: "m",
  type: "voice_memo",
  title: null,
  aiTitle: null,
  aiSummary: null,
  content: null,
  source: "capture_stream",
  createdAt: 100,
  modifiedAt: 3000,
  primaryCollectionId: null,
  pinned: false,
  listPinned: false,
  canvasId: null,
  canvasX: null,
  canvasY: null,
  deletedAt: null,
  aiEnrichedBy: null,
  contentFormat: "tiptap",
  durationMs: 5000,
  transcriptBy: "desktop_pending",
  ...over,
});

const row = (db: Database) =>
  db.query("SELECT title, desktop_transcribe_error AS e, needs_push FROM objects WHERE id = 'm'").get() as {
    title: string | null;
    e: string | null;
    needs_push: number;
  };

describe("v0_37_2 an abandoned sync run never writes after a newer run (B3)", () => {
  test("v0_37_2 a deferred old page with the same modified_at does not undo the newer run's clear", async () => {
    const db = phone();
    const r = runs(db);
    const old = r.start();
    await q.upsertFromServer(r.bound(old), memo({}) as never, undefined, true);
    // The old run fetched a page with the desktop's failure, then stalled before storing it.
    const oldPage = memo({ desktopTranscribeError: "invalid audio" });
    r.abandon();
    // The newer run pulls the desktop's clear (the job was re-queued; same modified_at).
    const fresh = r.start();
    await q.upsertFromServer(r.bound(fresh), memo({ desktopTranscribeError: null }) as never, undefined, true);
    // The old run wakes up and tries to store its page.
    await expect(q.upsertFromServer(r.bound(old), oldPage as never, undefined, true)).rejects.toBeInstanceOf(
      SyncRunSupersededError,
    );
    expect(row(db).e).toBeNull();
  });

  test("v0_37_2 the same for any pulled field: an older title never lands over a newer one", async () => {
    const db = phone();
    const r = runs(db);
    const old = r.start();
    const oldPage = memo({ title: "Old title", modifiedAt: 3000 });
    r.abandon();
    const fresh = r.start();
    await q.upsertFromServer(r.bound(fresh), memo({ title: "Renamed on the desktop", modifiedAt: 3100 }) as never, undefined, true);
    await expect(q.upsertFromServer(r.bound(old), oldPage as never, undefined, true)).rejects.toBeInstanceOf(
      SyncRunSupersededError,
    );
    expect(row(db).title).toBe("Renamed on the desktop");
  });

  test("v0_37_2 an abandoned run writes nothing even before the next run starts", async () => {
    const db = phone();
    const r = runs(db);
    const old = r.start();
    r.abandon();
    await expect(q.upsertFromServer(r.bound(old), memo({ title: "Late" }) as never, undefined, true)).rejects.toBeInstanceOf(
      SyncRunSupersededError,
    );
    expect(db.query("SELECT COUNT(*) AS n FROM objects").get()).toEqual({ n: 0 });
  });

  test("v0_37_2 its push acknowledgement is refused, so the row is sent again", async () => {
    const db = phone();
    const r = runs(db);
    const old = r.start();
    await q.upsertFromServer(r.bound(old), memo({}) as never, undefined, true);
    db.run("UPDATE objects SET title = 'Renamed here', modified_at = 3001, needs_push = 1 WHERE id = 'm'");
    r.abandon();
    await expect(q.clearNeedsPush(r.bound(old), "m", 3001, { desktopTranscribeError: "invalid audio" })).rejects.toBeInstanceOf(
      SyncRunSupersededError,
    );
    expect(row(db)).toEqual({ title: "Renamed here", e: null, needs_push: 1 });
    // The newer run's acknowledgement of the same revision lands, with the answer's reason (B2).
    const fresh = r.start();
    await q.clearNeedsPush(r.bound(fresh), "m", 3001, { desktopTranscribeError: "invalid audio" });
    expect(row(db)).toEqual({ title: "Renamed here", e: "invalid audio", needs_push: 0 });
  });

  test("v0_37_2 a re-pair is still a pairing change, not a superseded run", async () => {
    const db = phone();
    const r = runs(db);
    const gen = r.start();
    r.abandon();
    // Both have happened; the credential is checked first, so the error says the pairing changed.
    const e = await q.upsertFromServer(r.bound(gen, () => false), memo({}) as never, undefined, true).catch((err: unknown) => err);
    expect(e).toBeInstanceOf(PairingChangedError);
    expect(e).not.toBeInstanceOf(SyncRunSupersededError);
  });

  test("v0_37_2 the sync run binds its writes to itself and stops sending once superseded", () => {
    const sync = readFileSync(join(MOBILE, "api", "sync.ts"), "utf8");
    expect(sync).toContain("pairingForRun(generation, () => isCurrentRun(gen))");
    expect(sync).toContain("isRunCurrent,");
    const sendAt = sync.indexOf("send: async (row) => {");
    expect(sync.slice(sendAt, sendAt + 200)).toContain("if (!isCurrentRun(gen)) throw new SyncRunSupersededError();");
    const uploadAt = sync.indexOf("for (const att of pendingAttachments) {");
    expect(sync.slice(uploadAt, uploadAt + 200)).toContain("if (!isCurrentRun(gen)) throw new SyncRunSupersededError();");
  });
});

// Review round 2 (should-fix 3): the same guarantees under op-sqlite's transaction queue. Writes
// go through the production wrappers (`queueTopLevelWrites`, `awaitTransactionCommit`, `bindToPairing`).
/** The phone's connection as the app wraps it, plus a run's bound view of it. */
function queued(db: Database, onStatement?: (sql: string) => void) {
  const conn = queueTopLevelWrites(awaitTransactionCommit(connect(db, { before: onStatement })));
  let current = 0;
  return {
    conn,
    start: () => ++current,
    abandon: () => {
      current += 1;
    },
    bound: (gen: number) => bindToPairing(conn, { vaultId: "vault", isCurrent: () => true, isRunCurrent: () => gen === current }) as never,
  };
}

/** A transaction that holds the queue until released. */
function holdQueue(conn: DB) {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let entered!: () => void;
  const inside = new Promise<void>((r) => (entered = r));
  const done = conn.transaction(async () => {
    entered();
    await gate;
  });
  return { inside, release, done };
}

describe("v0_37_2 superseded runs under op-sqlite's transaction queue (review round 2)", () => {
  test("v0_37_2 an old page queued behind another write is refused when its turn comes; the newer run's lands", async () => {
    const db = phone();
    const q2 = queued(db);
    const old = q2.start();
    const held = holdQueue(q2.conn);
    await held.inside;
    // Queued while held: the old run's page, then (after the watch gave up on it) the newer run's.
    const oldWrite = q.upsertFromServer(q2.bound(old), memo({ title: "Old page" }) as never, undefined, true).catch((e: unknown) => e);
    q2.abandon();
    const fresh = q2.start();
    const newWrite = q.upsertFromServer(q2.bound(fresh), memo({ title: "Newer run", modifiedAt: 3100 }) as never, undefined, true);
    held.release();
    await held.done;
    expect(await oldWrite).toBeInstanceOf(SyncRunSupersededError);
    await newWrite;
    expect(row(db).title).toBe("Newer run");
  });

  test("v0_37_2 a run replaced while its write reads the Vault id inside the transaction rolls back", async () => {
    const db = phone();
    let abandonOnRead: (() => void) | null = null;
    const q2 = queued(db, (sql) => {
      if (abandonOnRead && /FROM sync_meta WHERE key/.test(sql)) {
        const run = abandonOnRead;
        abandonOnRead = null;
        run();
      }
    });
    const old = q2.start();
    abandonOnRead = () => q2.abandon();
    await expect(q.upsertFromServer(q2.bound(old), memo({ title: "Old page" }) as never, undefined, true)).rejects.toBeInstanceOf(
      SyncRunSupersededError,
    );
    expect(db.query("SELECT COUNT(*) AS n FROM objects").get()).toEqual({ n: 0 });
  });

  test("v0_37_2 the user's save queued beside a refused stale write still commits", async () => {
    const db = phone();
    const q2 = queued(db);
    const first = q2.start();
    await q.upsertFromServer(q2.bound(first), memo({ title: "Pulled" }) as never, undefined, true);
    const held = holdQueue(q2.conn);
    await held.inside;
    const stale = q.upsertFromServer(q2.bound(first), memo({ title: "Stale page" }) as never, undefined, true).catch((e: unknown) => e);
    // The user renames the memo while the queue is held (a plain top-level write, queued).
    const save = q2.conn.execute("UPDATE objects SET title = 'Typed here', needs_push = 1 WHERE id = 'm'");
    q2.abandon();
    held.release();
    await held.done;
    expect(await stale).toBeInstanceOf(SyncRunSupersededError);
    await save;
    expect(row(db)).toMatchObject({ title: "Typed here", needs_push: 1 });
  });

  test("v0_37_2 a status write held behind another transaction is skipped once its run is replaced", async () => {
    const db = phone();
    const q2 = queued(db);
    const gen = q2.start();
    let current = gen;
    const held = holdQueue(q2.conn);
    await held.inside;
    const write = recordSyncStatus(q2.conn as never, "The notes on this phone belong to a different Vault.", 5, () => current === gen);
    // A newer run starts while the status write waits its turn.
    current = q2.start();
    held.release();
    await held.done;
    expect(await write).toBe(false);
    expect(db.query("SELECT COUNT(*) AS n FROM sync_meta WHERE key = 'tesseract.lastSyncStatus'").get()).toEqual({ n: 0 });
    // Still the current run: written.
    expect(await recordSyncStatus(q2.conn as never, "ok", 6, () => true)).toBe(true);
  });
});

describe("v0_37_2 the status writes and dispatch checks are wired (review round 2)", () => {
  test("v0_37_2 sync.ts checks the run inside the mismatch and stall status writes", () => {
    const sync = readFileSync(join(MOBILE, "api", "sync.ts"), "utf8");
    expect(sync).toContain("recordSyncStatus(db, e.message, Date.now(), () => isCredentialCurrent(generation) && isCurrentRun(gen))");
    expect(sync).toContain("abandonmentStillCurrent(abandonedAt)");
    expect(sync).toContain("void recordAbandoned(String(stalled), pairingGeneration, runGeneration);");
    expect(sync).toContain("await checkCachedRoute(run.owner);");
    expect(sync).toContain("syncCompatibilityNow(run.generation, run.owner)");
    // The push loop's ending on supersession is behaviour-tested in `apps/mobile/src/lib/push-loop.test.ts`.
  });
});

