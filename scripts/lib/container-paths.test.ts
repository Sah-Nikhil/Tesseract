// iPhone: stored file paths follow the app's folder when iOS renames it on an update
// (`apps/mobile/src/db/containerPathsSql.ts`), run on the real schema.

import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";

import { containerRoot, rebaseContainerPaths } from "../../apps/mobile/src/db/containerPathsSql";
import { MIGRATIONS } from "../../apps/mobile/src/db/migrations";
import { WAV_IS_MEMO_AUDIO_SQL } from "../../apps/mobile/src/db/pipelineSql";

const BASE = "file:///var/mobile/Containers/Data/Application/";
const OLD = `${BASE}11111111-2222-3333-4444-555555555555/`;
const NOW = `${BASE}AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE/`;

function phone(): Database {
  const db = new Database(":memory:");
  for (const [, statements] of MIGRATIONS) for (const sql of statements) db.run(sql);
  return db;
}
const add = (db: Database, id: string, wav: string | null, file: string, local: string | null) => {
  db.run("INSERT INTO objects (id, type, source, created_at, modified_at, wav_path) VALUES (?, 'voice_memo', 'capture_stream', 1, 7, ?)", [id, wav]);
  db.run("INSERT INTO attachments (id, object_id, file_path, created_at, local_path) VALUES (?, ?, ?, 1, ?)", [`a-${id}`, id, file, local]);
};
const paths = (db: Database, id: string) =>
  db.query("SELECT o.wav_path, a.file_path, a.local_path FROM objects o JOIN attachments a ON a.object_id = o.id WHERE o.id = ?").values(id)[0] as (string | null)[];
const run = (db: Database, documents: string) =>
  rebaseContainerPaths(async (sql, params) => db.run(sql, params), documents);

describe("ios stored paths follow the app's folder", () => {
  test("ios every stored path moves, in Documents and in Caches", async () => {
    const db = phone();
    add(db, "memo", `${OLD}Documents/memos/1.wav`, `${OLD}Documents/memos/1.m4a`, `${OLD}Documents/memos/1.m4a`);
    add(db, "photo", null, "attachments/p.jpg", `${OLD}Library/Caches/ImagePicker/p%20q.jpg`);
    await run(db, `${NOW}Documents/`);
    expect(paths(db, "memo")).toEqual([`${NOW}Documents/memos/1.wav`, `${NOW}Documents/memos/1.m4a`, `${NOW}Documents/memos/1.m4a`]);
    // The desktop's own path is not this phone's.
    expect(paths(db, "photo")).toEqual([null, "attachments/p.jpg", `${NOW}Library/Caches/ImagePicker/p%20q.jpg`]);
    expect(db.query("SELECT modified_at FROM objects WHERE id = 'memo'").values()).toEqual([[7]]);
  });

  test("ios a WAV that is the memo's only audio is still recognised, so it is never deleted", async () => {
    const db = phone();
    const wav = `${OLD}Documents/memos/2.wav`;
    add(db, "memo", wav, wav, wav);
    await run(db, `${NOW}Documents`);
    const moved = paths(db, "memo")[0] as string;
    expect(moved).toBe(`${NOW}Documents/memos/2.wav`);
    expect(db.query(WAV_IS_MEMO_AUDIO_SQL).all("memo", moved, moved)).toHaveLength(1);
  });

  test("ios nothing is written when the folder is the same, or for any other path", async () => {
    const db = phone();
    add(db, "same", null, "x", `${NOW}Documents/a.jpg`);
    add(db, "other", "file:///data/user/0/com.v3sper.tesseract/files/a.wav", "C:/vault/a.jpg", null);
    const before = db.query("SELECT total_changes()").values();
    await run(db, `${NOW}Documents/`);
    await run(db, "file:///data/user/0/com.v3sper.tesseract/files/");
    expect(db.query("SELECT total_changes()").values()).toEqual(before);
  });

  test("ios the folder is read from a device's and a simulator's URI", () => {
    expect(containerRoot(`${NOW}Documents/`)).toBe(NOW);
    const sim = "file:///Users/x/Library/Developer/CoreSimulator/Devices/D/data/Containers/Data/Application/AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE/";
    expect(containerRoot(`${sim}Documents`)).toBe(sim);
    expect(containerRoot("file:///data/user/0/app/files/")).toBeNull();
  });
});
