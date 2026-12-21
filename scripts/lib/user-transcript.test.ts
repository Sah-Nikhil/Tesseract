// v0.31.31 — the phone's transcript statements, run against a real SQLite engine (bun's),
// as `draft-superseded.test.ts` runs its siblings: the phone's own op-sqlite can't load
// under jest, and the mistakes worth catching are NULL ones — `transcript_by` is NULL on
// most memos, and `= 'user'` in a CASE would read NULL as "not the user's" only by luck.
//
// - `APPLY_TRANSCRIPT_SQL`: the transcribe step never writes over a transcript the user
//   edited (ADR-0049), its words or its timings (ADR-0054).
// - `EDIT_TRANSCRIPT_SQL`: the phone's own edit (1a) writes the words, never the title,
//   marks them the user's, clears the timings and queues the push.

import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";

import { APPLY_TRANSCRIPT_SQL, EDIT_TRANSCRIPT_SQL } from "../../apps/mobile/src/db/pipelineSql";

function freshDb(): Database {
  const db = new Database(":memory:");
  db.run(`CREATE TABLE objects (
    id TEXT PRIMARY KEY, type TEXT NOT NULL DEFAULT 'voice_memo', title TEXT, content TEXT,
    content_text TEXT, content_format TEXT DEFAULT 'tiptap', transcript_by TEXT,
    transcript_segments TEXT, wav_path TEXT, pending_pipeline TEXT,
    needs_push INTEGER NOT NULL DEFAULT 0, pipeline_error TEXT, pipeline_next_at INTEGER,
    pipeline_started_at INTEGER, modified_at INTEGER NOT NULL DEFAULT 100, deleted_at INTEGER, transcript_edited_at INTEGER)`);
  return db;
}

type Row = {
  title: string | null;
  content: string | null;
  content_text: string | null;
  transcript_by: string | null;
  transcript_segments: string | null;
  wav_path: string | null;
  pending_pipeline: string | null;
  pipeline_error: string | null;
  needs_push: number;
  modified_at: number;
};

function insert(db: Database, id: string, content: string | null, by: string | null, segments: string | null = null) {
  db.run(
    "INSERT INTO objects (id, title, content, content_text, transcript_by, transcript_segments, wav_path, pending_pipeline, pipeline_error) " +
      "VALUES (?, 'Fern reminder', ?, ?, ?, ?, '/tmp/x.wav', 'transcribe', 'an old reason')",
    [id, content, content, by, segments],
  );
}

function row(db: Database, id: string): Row {
  return db.query("SELECT * FROM objects WHERE id = ?").get(id) as Row;
}

const SEGS = '[{"startMs":0,"endMs":900,"text":"Phone words."}]';

describe("v0_31_31 the phone's transcript never replaces the user's", () => {
  test("v0_31_31 a memo the user edited keeps its words and has no timings; the step still moves on", () => {
    const db = freshDb();
    insert(db, "edited", "Water the fern.", "user");
    db.run(APPLY_TRANSCRIPT_SQL, ["Water the firm.", "Water the firm.", "mobile_draft", SEGS, "edited"]);
    const r = row(db, "edited");
    expect(r.content).toBe("Water the fern.");
    expect(r.content_text).toBe("Water the fern.");
    expect(r.transcript_by).toBe("user");
    expect(r.transcript_segments).toBeNull();
    expect(r.wav_path).toBeNull();
    expect(r.pending_pipeline).toBe("mold");
    expect(r.pipeline_error).toBeNull();
  });

  test("v0_31_31 every other memo takes the phone's transcript and its timings as before", () => {
    const db = freshDb();
    insert(db, "fresh", null, null);
    insert(db, "waiting", null, "desktop_pending");
    // v0.37: a desktop-owned transcript is kept too (`speech-transcript-versions.test.ts`).
    for (const id of ["fresh", "waiting"]) {
      db.run(APPLY_TRANSCRIPT_SQL, ["Phone words.", "Phone words.", "mobile_draft", SEGS, id]);
      const r = row(db, id);
      expect(r.content).toBe("Phone words.");
      expect(r.transcript_by).toBe("mobile_draft");
      expect(r.transcript_segments).toBe(SEGS);
      expect(r.pending_pipeline).toBe("mold");
    }
    db.run(APPLY_TRANSCRIPT_SQL, ["Final words.", "Final words.", null, null, "fresh"]);
    expect(row(db, "fresh").transcript_by).toBeNull();
    expect(row(db, "fresh").transcript_segments).toBeNull();
  });
});

describe("v0_31_31 an edit made on the phone", () => {
  test("v0_31_31 writes the words, never the title, marks them the user's and clears the timings", () => {
    const db = freshDb();
    insert(db, "m", "I'm going to go.", "mobile_draft", SEGS);
    db.run(EDIT_TRANSCRIPT_SQL, ['{"type":"doc"}', "Water the fern.", 50, 50, "m"]);
    const r = row(db, "m");
    expect(r.content).toBe('{"type":"doc"}');
    expect(r.content_text).toBe("Water the fern.");
    expect(r.title).toBe("Fern reminder");
    expect(r.transcript_by).toBe("user");
    expect(r.transcript_segments).toBeNull();
    expect(r.needs_push).toBe(1);
    expect(r.modified_at).toBe(101); // newer than it was, even with a clock behind it
  });

  test("v0_31_31 touches nothing that isn't a live memo with a transcript", () => {
    const db = freshDb();
    insert(db, "empty", null, null);
    insert(db, "trashed", "words", null);
    db.run("UPDATE objects SET deleted_at = 5 WHERE id = 'trashed'");
    insert(db, "note", "words", null);
    db.run("UPDATE objects SET type = 'note' WHERE id = 'note'");
    for (const id of ["empty", "trashed", "note"]) {
      const res = db.run(EDIT_TRANSCRIPT_SQL, ["{}", "x", 50, 50, id]);
      expect(res.changes).toBe(0);
      expect(row(db, id).transcript_by).toBeNull();
    }
  });
});
