// v0.37.2 (device run 2026-12-22) — a memo permanently deleted on the desktop takes all of its
// files off the phone. Its attachments' files went; the WAV kept for transcription did not, so the
// audio of a memo whose transcription had failed for good stayed in `files/memos`. Runs the
// phone's real schema and statement on bun's SQLite.

import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { MIGRATIONS } from "../../apps/mobile/src/db/migrations";
import { DELETED_OBJECT_FILES_SQL } from "../../apps/mobile/src/db/wavRelease";

const WAV = "file:///data/files/memos/m.wav";
const M4A = "file:///data/files/memos/m.m4a";

function phoneDb(): Database {
  const db = new Database(":memory:");
  db.run("PRAGMA foreign_keys = OFF");
  for (const [, statements] of MIGRATIONS) for (const sql of statements) db.run(sql);
  return db;
}

function memo(db: Database, id: string, wav: string | null, audio: string | null) {
  db.run(
    "INSERT INTO objects (id, type, content, source, created_at, modified_at, wav_path) VALUES (?, 'voice_memo', '', 'capture_stream', 1, 1, ?)",
    [id, wav],
  );
  db.run("INSERT INTO attachments (id, object_id, file_path, created_at, local_path) VALUES (?, ?, '', 1, ?)", [`a-${id}`, id, audio]);
}

const files = (db: Database, id: string) =>
  (db.query(DELETED_OBJECT_FILES_SQL).all(id, id, id, id) as { path: string }[]).map((r) => r.path).sort();

describe("v0_37_2 the files a permanently deleted memo leaves", () => {
  test("v0_37_2 the WAV kept for transcription goes with the attachment's file", () => {
    const db = phoneDb();
    memo(db, "m", WAV, M4A);
    expect(files(db, "m")).toEqual([M4A, WAV]);
  });

  test("v0_37_2 a WAV that is also the attachment is listed once; a memo with no files lists none", () => {
    const db = phoneDb();
    memo(db, "m", WAV, WAV);
    memo(db, "bare", null, null);
    memo(db, "empty", "", null);
    expect(files(db, "m")).toEqual([WAV]);
    expect(files(db, "bare")).toEqual([]);
    expect(files(db, "empty")).toEqual([]);
  });

  test("v0_37_2 a file another memo still uses is kept, whichever way it uses it", () => {
    const db = phoneDb();
    memo(db, "m", WAV, M4A);
    memo(db, "same-audio", null, M4A);
    memo(db, "same-wav", WAV, null);
    expect(files(db, "m")).toEqual([]);
    const other = phoneDb();
    memo(other, "m", WAV, null);
    memo(other, "audio-is-that-wav", null, WAV);
    expect(files(other, "m")).toEqual([]);
  });

  test("v0_37_2 the tombstone reads the files with this statement, before the row goes", () => {
    const src = readFileSync(join(import.meta.dir, "../../apps/mobile/src/db/queries.ts"), "utf8");
    const body = src.slice(src.indexOf("export async function applyTombstone("));
    const read = body.indexOf("DELETED_OBJECT_FILES_SQL, [id, id, id, id]");
    expect(read).toBeGreaterThan(-1);
    expect(read).toBeLessThan(body.indexOf("deleteObjectKeepingCopies("));
  });
});
