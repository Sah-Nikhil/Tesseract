// An iPhone cannot transcribe, so a memo queued there for the phone's own transcription is left
// to the desktop (`apps/mobile/src/ai/desktopHandoff.ts`). Run against a real SQLite engine
// because the row conditions compare NULLs.

import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";

import { HAND_TO_DESKTOP_SQL, HANDOFF_WAVS_SQL } from "../../apps/mobile/src/ai/desktopHandoffSql";

test("v0_40 only memos with no words, waiting for this phone, are handed to the desktop", () => {
  const db = new Database(":memory:");
  db.run(`CREATE TABLE objects (
    id TEXT PRIMARY KEY, type TEXT, content TEXT, transcript_by TEXT, transcription_mode_at_capture TEXT,
    pending_pipeline TEXT, wav_path TEXT, pipeline_error TEXT, pipeline_next_at INTEGER,
    pipeline_started_at INTEGER, pipeline_priority INTEGER, needs_push INTEGER DEFAULT 0,
    modified_at INTEGER, deleted_at INTEGER)`);
  const add = (id: string, stage: string | null, over: { content?: string; by?: string; deleted?: number } = {}) =>
    db.run(
      `INSERT INTO objects (id, type, content, transcript_by, transcription_mode_at_capture, pending_pipeline, wav_path, modified_at, deleted_at)
       VALUES (?, 'voice_memo', ?, ?, 'phone', ?, ?, 100, ?)`,
      [id, over.content ?? null, over.by ?? null, stage, `/memos/${id}.wav`, over.deleted ?? null],
    );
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
