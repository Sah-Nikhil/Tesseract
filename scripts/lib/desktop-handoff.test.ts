// An iPhone cannot transcribe, so a memo queued there for the phone's own transcription is left
// to the desktop (`apps/mobile/src/ai/desktopHandoff.ts`). Run against a real SQLite engine
// because the row conditions compare NULLs.

import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";

import { HAND_TO_DESKTOP_SQL, HANDOFF_WAVS_SQL } from "../../apps/mobile/src/ai/desktopHandoffSql";
import { MIGRATIONS } from "../../apps/mobile/src/db/migrations";
import { releaseWavUnlessAudio } from "../../apps/mobile/src/db/wavRelease";

test("v0_48 a memo the app died on before writing its attachment row keeps its only audio", async () => {
  const db = new Database(":memory:");
  for (const [, statements] of MIGRATIONS) for (const sql of statements) db.run(sql);
  const wav = "file:///var/mobile/memos/m.wav";
  db.run(
    `INSERT INTO objects (id, type, source, created_at, modified_at, wav_path, pending_pipeline)
     VALUES ('m', 'voice_memo', 'capture_stream', 1, 7, ?, 'transcribe')`,
    [wav],
  );
  const deleted: string[] = [];
  /** `handQueuedMemosToDesktop`, with the delete written down. */
  const handOver = async () => {
    const rows = db.query(HANDOFF_WAVS_SQL).all() as { id: string; wav_path: string }[];
    db.run(HAND_TO_DESKTOP_SQL, [50]);
    for (const row of rows)
      await releaseWavUnlessAudio(async (sql, params) => db.query(sql).all(...(params as string[])), (path) => deleted.push(path), row.id, row.wav_path);
  };
  const memo = () => db.query("SELECT wav_path, pending_pipeline, transcript_by FROM objects WHERE id = 'm'").get();

  // The next launch, a version that hands memos over, before the recorder has replayed the finish.
  await handOver();
  expect(deleted).toEqual([]);
  expect(memo()).toEqual({ wav_path: wav, pending_pipeline: "transcribe", transcript_by: null });

  // The recorder writes the missing row: the WAV is the memo's audio. Now it goes to the desktop.
  db.run("INSERT INTO attachments (id, object_id, file_path, created_at, local_path) VALUES ('a', 'm', ?, 1, ?)", [wav, wav]);
  await handOver();
  expect(deleted).toEqual([]);
  expect(memo()).toEqual({ wav_path: null, pending_pipeline: null, transcript_by: "desktop_pending" });
});

test("v0_40 only memos with no words, waiting for this phone, are handed to the desktop", () => {
  const db = new Database(":memory:");
  db.run(`CREATE TABLE objects (
    id TEXT PRIMARY KEY, type TEXT, content TEXT, transcript_by TEXT, transcription_mode_at_capture TEXT,
    pending_pipeline TEXT, wav_path TEXT, pipeline_error TEXT, pipeline_next_at INTEGER,
    pipeline_started_at INTEGER, pipeline_priority INTEGER, needs_push INTEGER DEFAULT 0,
    modified_at INTEGER, deleted_at INTEGER)`);
  db.run("CREATE TABLE attachments (id TEXT PRIMARY KEY, object_id TEXT)");
  const add = (id: string, stage: string | null, over: { content?: string; by?: string; deleted?: number } = {}) => {
    db.run("INSERT INTO attachments VALUES (?, ?)", [`a-${id}`, id]);
    db.run(
      `INSERT INTO objects (id, type, content, transcript_by, transcription_mode_at_capture, pending_pipeline, wav_path, modified_at, deleted_at)
       VALUES (?, 'voice_memo', ?, ?, 'phone', ?, ?, 100, ?)`,
      [id, over.content ?? null, over.by ?? null, stage, `/memos/${id}.wav`, over.deleted ?? null],
    );
  };
  add("queued", "transcribe");
  add("failed", "transcribe:failed");
  add("shared", "decode");
  add("has-words", "transcribe", { content: "{}" });
  add("edited", "transcribe", { by: "user" });
  add("titling", "mold");
  add("trashed", "transcribe", { deleted: 5 });

  const wavs = db.query(HANDOFF_WAVS_SQL).all() as { id: string }[];
  expect(wavs.map((r) => r.id).sort()).toEqual(["failed", "queued", "shared"]);

  db.run(HAND_TO_DESKTOP_SQL, [50]);
  const handed = db.query("SELECT * FROM objects WHERE transcript_by = 'desktop_pending' ORDER BY id").all() as Record<string, unknown>[];
  expect(handed.map((r) => r.id)).toEqual(["failed", "queued", "shared"]);
  for (const row of handed) {
    expect(row).toMatchObject({ pending_pipeline: null, wav_path: null, needs_push: 1, transcription_mode_at_capture: "desktop" });
    // A clock behind the row still moves it forward, so the push wins.
    expect(row.modified_at).toBe(101);
  }
});
