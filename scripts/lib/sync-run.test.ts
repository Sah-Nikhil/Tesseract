// A whole sync run as the phone wires it: `runSync` with the real push and pull steps, queries,
// pairing store and Vault switch, on SQLite with the phone's migrations. The desktop is scripted at
// `api/client.ts`, which deliberately does not refuse late answers itself: what a replaced run or an
// old pairing may still write is decided here by the run, not by the transport.

import { afterEach, beforeEach, describe, expect, mock, setSystemTime, spyOn, test } from "bun:test";
import { join } from "node:path";
import type { IncomingObject, TesseractObject } from "@tesseract/shared";

import { MIGRATIONS } from "../../apps/mobile/src/db/migrations";
import { runMigrations } from "../../apps/mobile/src/db/migrationRunner";
import { files, MOBILE, openPhone, stubNativeModules, type Phone } from "./phone-db.testkit";

let phone: Phone;
const secure = new Map<string, string>();
const traces: string[] = [];
let onTrace: (line: string) => void = () => {};

/** The scripted desktop. Each test replaces the routes it is about. */
const calm = {
  pushObject: async (obj: IncomingObject): Promise<unknown> => obj,
  putAttachment: async (id: string): Promise<{ filePath: string }> => ({ filePath: `attachments/${id}` }),
  listTags: async (): Promise<{ id: string; name: string }[]> => [],
  listCollections: async (): Promise<unknown[]> => [],
  listRomanizeOverrides: async () => ({ overrides: [] }),
  putRomanizeOverrides: async () => ({ overrides: [] }),
  listObjectsSince: async (_since: number, _sinceId: string): Promise<unknown> => page([]),
  listTombstonesSince: async (_since: number): Promise<{ objectId: string; purgedAt: number }[]> => [],
  trashObject: async (_id: string): Promise<unknown> => ({}),
  sendSyncReport: async () => {},
};
let desktop = { ...calm };

class ApiError extends Error {
  constructor(public status: number) {
    super(`API error ${status}`);
  }
}
class ConflictError extends ApiError {
  constructor(public current: TesseractObject) {
    super(409);
  }
}

stubNativeModules(() => phone.db);
mock.module("@modules/share-intent", () => ({
  shareLog: (line: string) => {
    traces.push(line);
    onTrace(line);
  },
}));
mock.module("expo-secure-store", () => ({
  getItemAsync: async (key: string) => secure.get(key) ?? null,
  setItemAsync: async (key: string, value: string) => void secure.set(key, value),
  deleteItemAsync: async (key: string) => void secure.delete(key),
}));
mock.module("@react-native-async-storage/async-storage", () => ({
  default: { getItem: async () => null, setItem: async () => {}, removeItem: async () => {} },
}));
mock.module(join(MOBILE, "api", "client.ts"), () => ({
  api: {},
  ApiError,
  ConflictError,
  apiForPairing: () =>
    new Proxy({}, { get: (_t, route: keyof typeof desktop) => (...args: never[]) => (desktop[route] as (...a: never[]) => unknown)(...args) }),
  checkCachedRoute: async () => {},
  desktopTakesPartialMarkNow: async () => true,
  isMissingRoute: (e: unknown) => e instanceof ApiError && (e.status === 404 || e.status === 405),
  partialMarkKnownNow: () => true,
  syncCompatibilityNow: async () => ({ ok: true }),
}));

// By computed paths: the scripts typecheck would otherwise follow the app's whole module graph.
const { runSync } = (await import(join(MOBILE, "api", "sync.ts"))) as {
  runSync: () => Promise<{ pulled: number; pushed: number; attachmentsPushed: number; tombstonesApplied: number; errors: string[] }>;
};
const pairing = (await import(join(MOBILE, "lib", "pairing-store.ts"))) as {
  savePairing: (info: object, keepUnsent?: boolean | null, confirmed?: unknown) => Promise<void>;
};
const { localDataSummary } = (await import(join(MOBILE, "db", "vault-switch.ts"))) as {
  localDataSummary: () => Promise<{ choiceSnapshot: unknown }>;
};
const q = await import("../../apps/mobile/src/db/queries");
const { wrapPlainText } = await import("../../apps/mobile/src/lib/tiptap");
const { PairingChangedError } = await import("../../apps/mobile/src/lib/reachability");
const { SYNC_STALL_MS, SYNC_WATCH_INTERVAL_MS, SyncStalledError } = await import("../../apps/mobile/src/lib/sync-watchdog");

const paired = (vault: string) => ({
  tsAddr: "100.64.0.1",
  lanAddr: null,
  port: 7414,
  vaultId: vault,
  token: `token-${vault}`,
  deviceId: `device-${vault}`,
  desktopName: null,
});

const served = (id: string, over: Partial<TesseractObject> = {}) => ({
  id,
  type: "note",
  title: `Desktop ${id}`,
  aiTitle: null,
  aiSummary: null,
  content: wrapPlainText(`Body ${id}`),
  source: "capture_stream",
  createdAt: 100,
  modifiedAt: 600,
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
const page = (objects: unknown[], serverTime = 900) => ({ objects, serverTime, nextCursor: null, nextCursorId: null });

const CURSOR = "tesseract.syncCursor";
const REPAIR = "tesseract.repullFrom";
const meta = (key: string) => phone.one("SELECT value FROM sync_meta WHERE key = ?", key)?.value ?? null;
const ids = () => phone.all("SELECT id FROM objects ORDER BY id").map((r) => r.id);
const note = (id: string) => phone.one("SELECT title, needs_push FROM objects WHERE id = ?", id);

/** An unsent note, as a capture leaves it. */
const capture = (id: string) => q.createCapture(phone.db, { id, type: "note", title: `Phone ${id}`, content: wrapPlainText("Typed here") });

/** A route whose next answer waits: `asked` resolves when the run is there, `answer` lets it go on. */
function held<T>(value: () => T) {
  const asked = Promise.withResolvers<void>();
  const answer = Promise.withResolvers<void>();
  return {
    asked: asked.promise,
    answer: answer.resolve,
    route: async () => {
      asked.resolve();
      await answer.promise;
      return value();
    },
  };
}

beforeEach(async () => {
  secure.clear();
  files.clear();
  traces.length = 0;
  onTrace = () => {};
  desktop = { ...calm };
  phone = await openPhone();
  await pairing.savePairing(paired("a"));
  phone.sqlite.run("INSERT INTO sync_meta (key, value) VALUES (?, '500')", [CURSOR]);
});

describe("a sync run end to end", () => {
  test("sends rows before their files, stores the page, applies deletes and moves the cursor", async () => {
    const order: string[] = [];
    await capture("photo");
    await q.createLocalAttachment(phone.db, { id: "file", objectId: "photo", localPath: "file:///memos/p.jpg", mimeType: "image/jpeg" });
    await q.upsertFromServer(phone.db, served("gone") as never);
    phone.sqlite.run(
      "INSERT INTO attachments (id, object_id, file_path, created_at, local_path, downloaded) VALUES ('old', 'gone', 'x', 1, 'file:///phone/old.jpg', 1)",
    );
    files.set("file:///memos/p.jpg", "photo");
    files.set("file:///phone/old.jpg", "old");
    desktop.pushObject = async (obj) => (order.push(`row ${obj.id}`), obj);
    desktop.putAttachment = async (id) => (order.push(`file ${id}`), { filePath: `attachments/${id}` });
    desktop.listObjectsSince = async (since) => (order.push(`page ${since}`), page([served("new")]));
    desktop.listTombstonesSince = async (since) => (order.push(`deletes ${since}`), [{ objectId: "gone", purgedAt: 700 }]);

    expect(await runSync()).toEqual({ pulled: 1, pushed: 1, attachmentsPushed: 1, tombstonesApplied: 1, errors: [] });

    expect(order).toEqual(["row photo", "file file", "page 500", "deletes 500"]);
    expect(ids()).toEqual(["new", "photo"]);
    expect(note("photo")).toMatchObject({ needs_push: 0 });
    expect(phone.one("SELECT needs_push, file_path FROM attachments WHERE id = 'file'")).toEqual({ needs_push: 0, file_path: "attachments/file" });
    expect([...files.keys()]).toEqual(["file:///memos/p.jpg"]);
    expect([meta(CURSOR), meta(REPAIR), meta("tesseract.lastSyncStatus")]).toEqual(["900", null, "ok"]);
  });

  test("a row that can't be stored leaves the cursor, so the next run gets the whole page again", async () => {
    const asked: number[] = [];
    desktop.listObjectsSince = async (since) => (asked.push(since), page([served("a"), served("b"), served("c")]));
    phone.hooks.before = (sql, params) => {
      if (sql.startsWith("INSERT INTO objects") && params[0] === "b") throw new Error("disk full");
    };

    await expect(runSync()).rejects.toThrow("disk full");
    expect(ids()).toEqual(["a"]);
    expect(meta(CURSOR)).toBe("500");
    expect(meta("tesseract.lastSyncStatus")).toContain("disk full");

    phone.hooks.before = undefined;
    await runSync();
    expect(asked).toEqual([500, 500]);
    expect(ids()).toEqual(["a", "b", "c"]);
    expect(meta(CURSOR)).toBe("900");
  });

  test("a row whose tag and Collection aren't here yet is asked for again, and gets them", async () => {
    const asked: number[] = [];
    const filed = served("n", { primaryCollectionId: "box", tags: [{ id: "t", name: "garden" }] } as never);
    desktop.listObjectsSince = async (since) => (asked.push(since), page([filed]));
    desktop.listTags = desktop.listCollections = async () => {
      throw new ApiError(500);
    };
    const links = () =>
      phone.one("SELECT primary_collection_id AS box, (SELECT COUNT(*) FROM object_tags WHERE object_id = 'n' AND tag_id = 't') AS tags FROM objects WHERE id = 'n'");

    // The app ends while the run records where it got to: the cursor must not be ahead of the repair point.
    phone.hooks.before = (sql, params) => {
      if (sql.startsWith("INSERT INTO sync_meta") && params[0] === REPAIR) throw new Error("killed");
    };
    await expect(runSync()).rejects.toThrow("killed");
    expect(meta(CURSOR)).toBe("500");
    phone.hooks.before = undefined;

    const dropped = await runSync();
    expect(dropped.errors).toEqual(["tags: Error: API error 500", "collections: Error: API error 500"]);
    expect(links()).toEqual({ box: null, tags: 0 });
    expect([meta(CURSOR), meta(REPAIR)]).toEqual(["900", "500"]);

    desktop.listTags = async () => [{ id: "t", name: "garden" }];
    desktop.listCollections = async () => [{ id: "box", name: "Box", createdBy: "user", createdAt: 1, canvasBox: null }];
    await runSync();
    expect(asked).toEqual([500, 500, 500]);
    expect(links()).toEqual({ box: "box", tags: 1 });
    expect([meta(CURSOR), meta(REPAIR)]).toEqual(["900", null]);
  });

  test("the first sync after the update puts notes back under the tags an older version had mixed up", async () => {
    const asked: string[] = [];
    phone = await openPhone(27);
    await pairing.savePairing(paired("a"));
    phone.sqlite.run("INSERT INTO sync_meta (key, value) VALUES (?, '500')", [CURSOR]);
    // What was left of a rename: the note is under the tag that took the old name.
    phone.sqlite.run("INSERT INTO tags VALUES ('new', 'garden')");
    await q.upsertFromServer(phone.db, served("n", { tags: [{ id: "new", name: "garden" }] } as never) as never);
    await q.upsertFromServer(phone.db, served("edited", { tags: [{ id: "new", name: "garden" }] } as never) as never);
    await q.patchLocalObject(phone.db, "edited", { title: "Typed here" });
    await runMigrations(phone.db as never, MIGRATIONS);

    const tags = [{ id: "old", name: "renamed" }, { id: "new", name: "garden" }];
    desktop.listTags = async () => tags;
    desktop.pushObject = async () => Promise.reject(new ApiError(500));
    desktop.listObjectsSince = async (since) => (asked.push(`page ${since}`), page(["n", "edited"].map((id) => served(id, { tags: [tags[0]] } as never))));
    desktop.listTombstonesSince = async (since) => (asked.push(`deletes ${since}`), []);
    await runSync();
    expect(phone.all("SELECT object_id, tag_id FROM object_tags WHERE object_id = 'n'")).toEqual([{ object_id: "n", tag_id: "old" }]);
    expect(note("edited")).toEqual({ title: "Typed here", needs_push: 1 });

    await runSync();
    expect(asked).toEqual(["page 0", "deletes 500", "page 900", "deletes 900"]);
  });

  test("a delete made here goes once its row is settled and its file is up, and before the page", async () => {
    const order: string[] = [];
    // The desktop refuses the photo's rename and answers the memo with its own transcript. Both
    // answers are from before the delete, so applying them must not bring either back.
    await capture("photo");
    phone.sqlite.run("UPDATE objects SET type = 'image' WHERE id = 'photo'");
    await q.createCapture(phone.db, {
      id: "memo",
      type: "voice_memo",
      title: null,
      content: null,
      transcriptBy: "desktop_pending",
      speechLanguages: ["en"],
    });
    await q.createLocalAttachment(phone.db, { id: "file", objectId: "memo", localPath: "file:///memos/m.m4a", mimeType: "audio/mp4" });
    for (const id of ["photo", "memo"]) expect(await q.trashObjectHere(phone.db, id, -1)).toBe(true);
    const renamed = served("photo", { type: "image", modifiedAt: Date.now() + 60_000 });
    const transcribed = (sent: IncomingObject) =>
      served("memo", { type: "voice_memo", modifiedAt: sent.modifiedAt, transcriptBy: "desktop", title: null } as never);
    desktop.pushObject = async (obj) => {
      if (obj.id === "photo") throw new ConflictError(renamed as never);
      return transcribed(obj);
    };
    desktop.putAttachment = async (id) => (order.push(`file ${id}`), { filePath: `attachments/${id}` });
    desktop.trashObject = async (id) => order.push(`trash ${id}`);
    desktop.listObjectsSince = async () => (order.push("page"), page([]));

    expect((await runSync()).errors).toEqual([]);
    expect([order[0], order.slice(1, 3).sort(), order[3]]).toEqual(["file file", ["trash memo", "trash photo"], "page"]);
    expect(phone.all("SELECT id FROM objects WHERE deleted_at IS NULL")).toEqual([]);
    expect(phone.all("SELECT * FROM pending_trash")).toEqual([]);
  });

  test("an edit made while its own push is out stays unsent, and goes next time", async () => {
    await capture("n");
    const sent: (string | null)[] = [];
    desktop.pushObject = async (obj) => {
      sent.push(obj.title);
      if (sent.length === 1) await q.patchLocalObject(phone.db, "n", { title: "Edited meanwhile" });
      return obj;
    };
    await runSync();
    expect(note("n")).toEqual({ title: "Edited meanwhile", needs_push: 1 });
    await runSync();
    expect(sent).toEqual(["Phone n", "Edited meanwhile"]);
    expect(note("n")).toEqual({ title: "Edited meanwhile", needs_push: 0 });
  });
});

describe("a run that no longer owns the phone", () => {
  let watch: () => void;
  let interval: ReturnType<typeof spyOn>;
  beforeEach(() => {
    const real = globalThis.setInterval;
    interval = spyOn(globalThis, "setInterval").mockImplementation(((run: () => void, ms: number) => {
      if (ms === SYNC_WATCH_INTERVAL_MS) watch = run;
      return real(() => {}, 1 << 30);
    }) as never);
  });
  afterEach(() => {
    interval.mockRestore();
    setSystemTime();
  });

  /** The stall watch gives up on the run in flight. */
  async function abandon(run: Promise<unknown>) {
    setSystemTime(new Date(Date.now() + SYNC_STALL_MS + 1));
    watch();
    await expect(run).rejects.toBeInstanceOf(SyncStalledError);
  }
  /** Resolves when a run says it was replaced, or goes on to ask for something it must not. */
  const settledOrWentOn = (route: "listTags" | "listTombstonesSince") =>
    new Promise<string>((resolve) => {
      onTrace = (line) => line.includes("superseded") && resolve("stopped");
      desktop[route] = (async () => (resolve("went on"), [])) as never;
    });

  test("a replaced run's late push answer doesn't mark the note sent", async () => {
    await capture("n");
    const push = held(() => served("n", { modifiedAt: 1 }));
    desktop.pushObject = push.route;
    const old = runSync();
    await push.asked;
    await abandon(old);
    desktop.pushObject = async () => {
      throw new ApiError(500);
    };
    await runSync();

    const ended = settledOrWentOn("listTags");
    push.answer();
    expect(await ended).toBe("stopped");
    expect(note("n")).toEqual({ title: "Phone n", needs_push: 1 });
  });

  test("a replaced run's late page changes neither the newer rows nor the cursor", async () => {
    const old = held(() => page([served("n", { title: "Older" })], 700));
    desktop.listObjectsSince = old.route;
    const first = runSync();
    await old.asked;
    await abandon(first);
    desktop.listObjectsSince = async () => page([served("n", { title: "Newer" })]);
    await runSync();

    const ended = settledOrWentOn("listTombstonesSince");
    old.answer();
    expect(await ended).toBe("stopped");
    expect(note("n")?.title).toBe("Newer");
    expect(meta(CURSOR)).toBe("900");
  });
});

describe("the phone is paired with another Vault while a run is out", () => {
  for (const route of ["pushObject", "listObjectsSince"] as const) {
    test(`the old Vault's late ${route} answer reaches nothing`, async () => {
      await capture("mine");
      const late = held(() => (route === "pushObject" ? served("mine", { modifiedAt: 1 }) : page([served("theirs")])));
      if (route === "listObjectsSince") desktop.pushObject = async () => Promise.reject(new ApiError(500));
      desktop[route] = late.route as never;
      const run = runSync();
      await late.asked;
      await pairing.savePairing(paired("b"), true, (await localDataSummary()).choiceSnapshot);
      late.answer();

      await expect(run).rejects.toBeInstanceOf(PairingChangedError);
      expect(ids()).toEqual(["mine"]);
      expect(note("mine")).toMatchObject({ needs_push: 1 });
      expect([meta(CURSOR), meta("tesseract.lastSyncStatus"), meta("tesseract.dataVaultId")]).toEqual([null, null, "b"]);

      // The new Vault's first run starts from the beginning and gets the kept note.
      const pushed: string[] = [];
      const asked: number[] = [];
      desktop = { ...calm };
      desktop.pushObject = async (obj) => (pushed.push(obj.id), obj);
      desktop.listObjectsSince = async (since) => (asked.push(since), page([]));
      await runSync();
      expect([pushed, asked]).toEqual([["mine"], [0]]);
    });
  }
});
