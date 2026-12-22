// v0.37 — a Both-mode memo no phone model can transcribe is handed to the desktop.
//
// `apps/mobile/src/db/pipelineSql.ts` holds the statement; this runs it against a real SQLite
// engine (bun's), as `draft-superseded.test.ts` does, because the guard that matters is a NULL
// one: only a memo with no transcript and no owner, still on a speech step, may change.

import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";

import { HAND_TO_DESKTOP_SQL } from "../../apps/mobile/src/db/pipelineSql";

function freshDb(): Database {
  const db = new Database(":memory:");
  db.run(`CREATE TABLE objects (
    id TEXT PRIMARY KEY, transcript_by TEXT, needs_push INTEGER NOT NULL DEFAULT 0, modified_at INTEGER,
    pending_pipeline TEXT, pipeline_error TEXT, pipeline_next_at INTEGER, pipeline_started_at INTEGER,
    pipeline_priority INTEGER, content_text TEXT, deleted_at INTEGER)`);
  return db;
}

function insert(db: Database, id: string, over: Record<string, string | number | null> = {}) {
  const row = { pending_pipeline: "transcribe", transcript_by: null, content_text: null, deleted_at: null, ...over };
  db.run(
    "INSERT INTO objects (id, pending_pipeline, transcript_by, content_text, deleted_at, modified_at, pipeline_error, pipeline_next_at) VALUES (?, ?, ?, ?, ?, 1, 'old', 99)",
    [id, row.pending_pipeline, row.transcript_by, row.content_text, row.deleted_at],
  );
}

function hand(db: Database, id: string): number {
  return db.run(HAND_TO_DESKTOP_SQL, [5000, id]).changes;
}

describe("v0_37 hand a memo to the desktop", () => {
  test("v0_37 a waiting speech step becomes desktop_pending, pushed again, off the queue", () => {
    const db = freshDb();
    insert(db, "t");
    insert(db, "d", { pending_pipeline: "decode:1" });
    expect(hand(db, "t")).toBe(1);
    expect(hand(db, "d")).toBe(1);
    const row = db.query("SELECT * FROM objects WHERE id = 't'").get() as Record<string, unknown>;
    expect(row).toMatchObject({
      transcript_by: "desktop_pending",
      needs_push: 1,
      modified_at: 5000,
      pending_pipeline: null,
      pipeline_error: null,
      pipeline_next_at: null,
    });
  });

  test("v0_37 never touches a transcript, a titling step, an owned or a deleted memo", () => {
    const db = freshDb();
    insert(db, "text", { content_text: "hello" });
    insert(db, "mold", { pending_pipeline: "mold" });
    insert(db, "draft", { transcript_by: "mobile_draft" });
    insert(db, "gone", { deleted_at: 7 });
    insert(db, "failed", { pending_pipeline: "transcribe:failed" });
    for (const id of ["text", "mold", "draft", "gone"]) expect(hand(db, id)).toBe(0);
    // A failed transcribe row is still a memo the phone never transcribed: it may go too.
    expect(hand(db, "failed")).toBe(1);
  });
});
