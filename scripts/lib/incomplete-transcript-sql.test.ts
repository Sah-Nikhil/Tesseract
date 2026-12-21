// v0.37 — a Phone-mode transcript the engine cut short is saved with a mark, its WAV kept.
//
// `apps/mobile/src/db/pipelineSql.ts` holds the statements; this runs them against a real SQLite
// engine (bun's), as `hand-to-desktop-sql.test.ts` does. The pipeline wiring that chooses them is
// scanned in `speech-engine-wiring.test.ts`; versions, push acks and desktop ownership are in
// `speech-transcript-versions.test.ts`.

import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";

import {
  ACCEPTED_ELSEWHERE_WAVS_SQL,
  APPLY_INCOMPLETE_TRANSCRIPT_SQL,
  APPLY_TRANSCRIPT_SQL,
  KEEP_PARTIAL_TRANSCRIPT_SQL,
  PULL_TRANSCRIPT_BY_SQL,
  SUPERSEDE_ACCEPTED_ELSEWHERE_SQL,
} from "../../apps/mobile/src/db/pipelineSql";

const REASON = "stopped early";

function freshDb(): Database {
  const db = new Database(":memory:");
  db.run(`CREATE TABLE objects (
    id TEXT PRIMARY KEY, content TEXT, content_text TEXT, transcript_by TEXT, transcript_segments TEXT,
    wav_path TEXT, needs_push INTEGER NOT NULL DEFAULT 0, modified_at INTEGER, pending_pipeline TEXT, pipeline_error TEXT,
    pipeline_next_at INTEGER, pipeline_started_at INTEGER, pipeline_priority INTEGER, deleted_at INTEGER)`);
  db.run(
    "INSERT INTO objects (id, wav_path, modified_at, pending_pipeline, pipeline_next_at, pipeline_started_at) VALUES ('m', '/memos/m.wav', 10, 'transcribe', 9, 9)",
  );
  return db;
}

const row = (db: Database) => db.query("SELECT * FROM objects WHERE id = 'm'").get() as Record<string, unknown>;
const incomplete = (db: Database, text = "half") => db.run(APPLY_INCOMPLETE_TRANSCRIPT_SQL, ["{doc}", text, null, REASON, "m"]);

describe("v0_37 incomplete transcript", () => {
  test("v0_37 the text and lines are saved and pushed, the WAV kept, the step a terminal failure with the mark", () => {
    const db = freshDb();
    db.run(APPLY_INCOMPLETE_TRANSCRIPT_SQL, ["{doc}", "half a sent", '[{"startMs":0}]', REASON, "m"]);
    expect(row(db)).toMatchObject({
      content: "{doc}",
      content_text: "half a sent",
      transcript_segments: '[{"startMs":0}]',
      transcript_by: "mobile_partial",
      wav_path: "/memos/m.wav",
      needs_push: 1,
      modified_at: 11,
      pending_pipeline: "transcribe:failed",
      pipeline_error: REASON,
      pipeline_next_at: null,
      pipeline_started_at: null,
    });
  });

  test("v0_37 never writes over the user's edit; the step then ends like a complete run", () => {
    const db = freshDb();
    db.run("UPDATE objects SET content = 'mine', content_text = 'mine', transcript_by = 'user' WHERE id = 'm'");
    incomplete(db);
    expect(row(db)).toMatchObject({
      content: "mine",
      content_text: "mine",
      transcript_by: "user",
      wav_path: null,
      pending_pipeline: "mold",
      pipeline_error: null,
      needs_push: 0,
      modified_at: 10,
    });
  });

  test("v0_37 a re-run that fails for another reason keeps the Incomplete mark beside its own error", () => {
    const db = freshDb();
    incomplete(db);
    db.run("UPDATE objects SET pending_pipeline = 'transcribe' WHERE id = 'm'"); // retryPipelineStage
    // recordPipelineFailure, after the queue's last attempt
    db.run("UPDATE objects SET pending_pipeline = 'transcribe:failed', pipeline_error = 'timed out' WHERE id = 'm'");
    expect(row(db)).toMatchObject({ transcript_by: "mobile_partial", pipeline_error: "timed out", content_text: "half" });
  });

  test("v0_37 a complete re-run replaces the text and clears the mark", () => {
    const db = freshDb();
    incomplete(db);
    db.run("UPDATE objects SET pending_pipeline = 'transcribe' WHERE id = 'm'"); // retryPipelineStage
    db.run(APPLY_TRANSCRIPT_SQL, ["{full}", "the whole sentence", null, null, "m"]);
    expect(row(db)).toMatchObject({
      content_text: "the whole sentence",
      transcript_by: null,
      pipeline_error: null,
      pending_pipeline: "mold",
      wav_path: null,
    });
  });
});

describe("v0_37 Keep this text, and a mark the desktop cleared", () => {
  test("v0_37 Keep clears the mark, queues the push one version on, releases the WAV and drafts the title", () => {
    const db = freshDb();
    incomplete(db);
    const v = row(db).modified_at as number;
    expect(db.run(KEEP_PARTIAL_TRANSCRIPT_SQL, ["m"]).changes).toBe(1);
    expect(row(db)).toMatchObject({
      transcript_by: null,
      content_text: "half",
      needs_push: 1,
      modified_at: v + 1,
      pending_pipeline: "mold",
      pipeline_error: null,
      wav_path: null,
    });
    // Only a memo still marked: a second Keep (or a memo completed meanwhile) changes nothing.
    expect(db.run(KEEP_PARTIAL_TRANSCRIPT_SQL, ["m"]).changes).toBe(0);
  });

  test("v0_37 the pull clears the mark when the desktop serves none, and keeps every other owner", () => {
    const db = new Database(":memory:");
    db.run("CREATE TABLE objects (id TEXT PRIMARY KEY, type TEXT, transcript_by TEXT)");
    const pull = (local: string | null, served: string | null) => {
      db.run("DELETE FROM objects");
      db.run("INSERT INTO objects (id, transcript_by) VALUES ('m', ?)", [local]);
      db.run(
        `INSERT INTO objects (id, transcript_by) VALUES ('m', ?) ON CONFLICT(id) DO UPDATE SET transcript_by = ${PULL_TRANSCRIPT_BY_SQL}`,
        [served],
      );
      return (db.query("SELECT transcript_by FROM objects").get() as { transcript_by: string | null }).transcript_by;
    };
    expect(pull("mobile_partial", null)).toBeNull(); // auto-accepted (or kept) on the desktop
    expect(pull("mobile_partial", "mobile_partial")).toBe("mobile_partial"); // still flagged there
    expect(pull("mobile_partial", "desktop")).toBe("desktop"); // the desktop transcribed it again
    expect(pull("mobile_draft", null)).toBe("mobile_draft"); // an older desktop: the draft stays labelled
  });

  test("v0_37 a memo whose mark the desktop cleared ends its kept step and hands back its WAV", () => {
    const db = freshDb();
    incomplete(db);
    db.run("UPDATE objects SET transcript_by = NULL WHERE id = 'm'"); // the pull of the cleared mark
    const wavs = db.query(ACCEPTED_ELSEWHERE_WAVS_SQL).all() as { wav_path: string }[];
    expect(wavs.map((w) => w.wav_path)).toEqual(["/memos/m.wav"]);
    db.run(SUPERSEDE_ACCEPTED_ELSEWHERE_SQL);
    expect(row(db)).toMatchObject({ pending_pipeline: null, wav_path: null, pipeline_error: null, content_text: "half" });
    // A memo still marked, or one failed for another reason, is left alone.
    const other = freshDb();
    incomplete(other);
    other.run(SUPERSEDE_ACCEPTED_ELSEWHERE_SQL);
    expect(row(other).pending_pipeline).toBe("transcribe:failed");
  });
});
