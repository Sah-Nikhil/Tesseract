// Opening something whose file is still on the desktop: `ensureAttachmentDownloaded` with its real
// statements, on SQLite with the phone's migrations. Only the transfer and the file system are fake.

import { beforeEach, describe, expect, mock, test } from "bun:test";
import { join } from "node:path";

import { DATA_VAULT_KEY } from "../../apps/mobile/src/db/vaultSwitchSql";
import { files, MOBILE, openPhone, stubNativeModules, type DB, type Phone } from "./phone-db.testkit";

const remote = { id: "file", objectId: "memo", filePath: "attachments/file", mimeType: "audio/mp4", extractedText: null, createdAt: 1 };
let list: () => Promise<unknown[]>;
let transfer: () => Promise<void>;
let pairing = { generation: 0, vaultId: "a" };

stubNativeModules();
mock.module(join(MOBILE, "lib", "pairing-store.ts"), () => ({
  getCredentialGeneration: () => pairing.generation,
  isCredentialCurrent: (generation: number) => generation === pairing.generation,
  loadPairing: async () => ({ vaultId: pairing.vaultId }),
}));
mock.module(join(MOBILE, "api", "client.ts"), () => ({
  apiForPairing: () => ({
    listAttachments: () => list(),
    downloadAttachment: async (_id: string, dest: { uri: string }) => {
      files.set(dest.uri, "audio");
      await transfer();
    },
  }),
}));
// By a computed path: the scripts typecheck would otherwise follow the app's module graph.
const { ensureAttachmentDownloaded } = (await import(join(MOBILE, "api", "attachments.ts"))) as {
  ensureAttachmentDownloaded: (db: DB, objectId: string) => Promise<string | null>;
};

let phone: Phone;
const stored = () => phone.one("SELECT file_path, local_path, downloaded, needs_push FROM attachments WHERE id = 'file'");

beforeEach(async () => {
  files.clear();
  pairing = { generation: 0, vaultId: "a" };
  list = async () => [remote];
  transfer = async () => {};
  phone = await openPhone();
  phone.sqlite.run("INSERT INTO objects (id, type, source, created_at, modified_at) VALUES ('memo', 'voice_memo', 'capture_stream', 1, 1)");
});

describe("a file that is still on the desktop", () => {
  test("its first opening stores where it lives and the copy; the next one asks for nothing", async () => {
    const path = await ensureAttachmentDownloaded(phone.db, "memo");
    expect([...files.keys()]).toEqual([path!]);
    expect(stored()).toEqual({ file_path: "attachments/file", local_path: path, downloaded: 1, needs_push: 0 });
    const asked = (): Promise<never> => Promise.reject(new Error("asked again"));
    list = transfer = asked;
    expect(await ensureAttachmentDownloaded(phone.db, "memo")).toBe(path);
  });

  test("a recording of the phone's own that is waiting to go up is never replaced by a late download", async () => {
    transfer = async () => {
      phone.sqlite.run("UPDATE attachments SET local_path = 'file:///memos/mine.m4a', needs_push = 1 WHERE id = 'file'");
    };
    expect(await ensureAttachmentDownloaded(phone.db, "memo")).toBeNull();
    expect(stored()).toMatchObject({ local_path: "file:///memos/mine.m4a", needs_push: 1 });
    expect(files.size).toBe(0);
  });

  test("a copy that could not be recorded is not shown, and the next opening gets it", async () => {
    phone.hooks.before = (sql) => {
      if (sql.startsWith("UPDATE attachments")) throw new Error("disk full");
    };
    expect(await ensureAttachmentDownloaded(phone.db, "memo")).toBeNull();
    expect(stored()).toMatchObject({ local_path: null, downloaded: 0 });
    expect(files.size).toBe(0);
    phone.hooks.before = undefined;
    expect(await ensureAttachmentDownloaded(phone.db, "memo")).not.toBeNull();
  });

  test("a commit that fails may have been kept, so its file stays", async () => {
    phone.hooks.before = (sql) => {
      if (sql === "COMMIT" && files.size > 0) throw new Error("commit failed");
    };
    expect(await ensureAttachmentDownloaded(phone.db, "memo")).toBeNull();
    expect(files.size).toBe(1);
    expect(stored()).toMatchObject({ local_path: null, downloaded: 0 });
  });

  /** The phone is paired with Vault B, keeping this memo, which B then knows under its own path. */
  const pairWithB = () => {
    pairing = { generation: 1, vaultId: "b" };
    phone.sqlite.run("INSERT OR REPLACE INTO sync_meta (key, value) VALUES (?, 'b')", [DATA_VAULT_KEY]);
  };

  test("a late list from the previous Vault stores nothing on a memo kept for the new one", async () => {
    let fetched = false;
    transfer = async () => void (fetched = true);
    list = async () => {
      pairWithB();
      return [remote];
    };
    expect(await ensureAttachmentDownloaded(phone.db, "memo")).toBeNull();
    expect([stored(), fetched]).toEqual([null, false]);
  });

  test("a late file from the previous Vault neither replaces nor removes the new Vault's copy", async () => {
    let fromB: string | null = null;
    transfer = async () => {
      transfer = async () => {};
      pairWithB();
      phone.sqlite.run("UPDATE attachments SET file_path = 'attachments/in-b' WHERE id = 'file'");
      fromB = await ensureAttachmentDownloaded(phone.db, "memo");
    };
    expect(await ensureAttachmentDownloaded(phone.db, "memo")).toBeNull();
    expect(fromB).not.toBeNull();
    expect(stored()).toMatchObject({ file_path: "attachments/in-b", local_path: fromB, downloaded: 1 });
    expect([...files.keys()]).toEqual([fromB!]);
  });
});
