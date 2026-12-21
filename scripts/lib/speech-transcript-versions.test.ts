// v0.37 (review of 2026-12-08, findings 1 and 2) — the transcribe step's writes against a real
// SQLite engine (bun's), with the actual statements from `apps/mobile/src/db/`:
//
// 1. Both transcript writes move `modified_at` with `needs_push`, so the ack of a push that went
//    up before them (`CLEAR_OBJECT_PUSH_SQL`, keyed on the version it sent) cannot mark the newer
//    words synced. Without it, a partial transcript's push acked after a complete re-run cleared
//    the complete row's flag: the Vault kept the partial text and nothing sent the full one.
// 2. Neither write replaces a desktop-owned transcript, and a speech step on a memo the desktop
//    has already transcribed is ended (`SUPERSEDE_DESKTOP_TRANSCRIBED_SQL`) instead of run.

import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";

import {
  APPLY_INCOMPLETE_TRANSCRIPT_SQL,
  APPLY_TRANSCRIPT_SQL,
  DESKTOP_TRANSCRIBED,
  DESKTOP_TRANSCRIBED_WAVS_SQL,
  SUPERSEDE_DESKTOP_TRANSCRIBED_SQL,
} from "../../apps/mobile/src/db/pipelineSql";
import { CLEAR_OBJECT_PUSH_SQL } from "../../apps/mobile/src/db/pushSql";

function freshDb(): Database {
  const db = new Database(":memory:");
  db.run(`CREATE TABLE objects (
    id TEXT PRIMARY KEY, content TEXT, content_text TEXT, transcript_by TEXT, transcript_segments TEXT,
    wav_path TEXT, needs_push INTEGER NOT NULL DEFAULT 0, modified_at INTEGER, pending_pipeline TEXT,
    pipeline_error TEXT, pipeline_next_at INTEGER, pipeline_started_at INTEGER, pipeline_priority INTEGER,
    ai_enriched_by TEXT, deleted_at INTEGER)`);
  return db;
}

function insert(db: Database, id: string, over: Record<string, string | number | null> = {}) {
  const r = { content_text: null, transcript_by: null, wav_path: `/memos/${id}.wav`, pending_pipeline: "transcribe", modified_at: 10, ...over };
  db.run(
    "INSERT INTO objects (id, content, content_text, transcript_by, transcript_segments, wav_path, pending_pipeline, modified_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    [id, r.content_text, r.content_text, r.transcript_by, r.content_text ? "[desktop]" : null, r.wav_path, r.pending_pipeline, r.modified_at],
  );
}

const row = (db: Database, id = "m") => db.query("SELECT * FROM objects WHERE id = ?").get(id) as Record<string, unknown>;
/** What `listPendingPush` hands the push: the row's version at that moment. */
const snapshot = (db: Database, id = "m") => db.query("SELECT modified_at, content_text FROM objects WHERE id = ? AND needs_push = 1").get(id) as { modified_at: number; content_text: string };
const ack = (db: Database, version: number, id = "m") => db.run(CLEAR_OBJECT_PUSH_SQL, [id, version]);

describe("v0_37 transcript writes are new versions", () => {
  test("v0_37 a partial push acked after a complete re-run leaves the complete words waiting to push", () => {
    const db = freshDb();
    insert(db, "m");
    // The engine stopped early: the partial words are saved and queued for the push.
    db.run(APPLY_INCOMPLETE_TRANSCRIPT_SQL, ["{half}", "half", null, "stopped early", "m"]);
    const sent = snapshot(db); // the push goes out with these words
    expect(sent.content_text).toBe("half");
    // While it is out: retry, and a complete run lands (one version step, never the clock).
    db.run("UPDATE objects SET pending_pipeline = 'transcribe' WHERE id = 'm'");
    db.run(APPLY_TRANSCRIPT_SQL, ["{full}", "the whole sentence", null, null, "m"]);
    // The partial push's ack arrives.
    ack(db, sent.modified_at);
    const r = row(db);
    expect(r.content_text).toBe("the whole sentence");
    expect(r.needs_push).toBe(1);
    expect(r.modified_at as number).toBeGreaterThan(sent.modified_at);
    // The next run sends the complete words, and its ack clears the flag.
    ack(db, snapshot(db).modified_at);
    expect(row(db).needs_push).toBe(0);
  });

  test("v0_37 the same for a draft acked after the partial write, and modified_at never goes back", () => {
    const db = freshDb();
    insert(db, "m", { modified_at: 9000 }); // each write moves exactly one step past the row
    db.run(APPLY_TRANSCRIPT_SQL, ["{d}", "draft", "mobile_draft", null, "m"]);
    expect(row(db).modified_at).toBe(9001);
    const sent = snapshot(db);
    db.run(APPLY_INCOMPLETE_TRANSCRIPT_SQL, ["{p}", "partial", null, "stopped early", "m"]);
    ack(db, sent.modified_at);
    expect(row(db)).toMatchObject({ needs_push: 1, modified_at: 9002, content_text: "partial" });
  });
});

describe("v0_37 the desktop's transcript is never replaced by the phone's step", () => {
  test("v0_37 a late draft or partial keeps the desktop's words, lines, version and push state", () => {
    for (const write of ["draft", "partial"] as const) {
      const db = freshDb();
      insert(db, "m", { transcript_by: "desktop", content_text: "Desktop words." });
      if (write === "draft") db.run(APPLY_TRANSCRIPT_SQL, ["{p}", "Phone words.", "mobile_draft", "[phone]", "m"]);
      else db.run(APPLY_INCOMPLETE_TRANSCRIPT_SQL, ["{p}", "Phone wor", "[phone]", "stopped early", "m"]);
      expect(row(db)).toMatchObject({
        content_text: "Desktop words.",
        transcript_by: "desktop",
        transcript_segments: "[desktop]",
        needs_push: 0,
        modified_at: 10,
        pending_pipeline: "mold",
        pipeline_error: null,
        wav_path: null,
      });
    }
  });

  test("v0_37 a queued speech step on a desktop-transcribed memo is ended, its WAV handed back for deletion", () => {
    const db = freshDb();
    insert(db, "dt", { transcript_by: "desktop", content_text: "Desktop words." });
    insert(db, "dt-failed", { transcript_by: "desktop", content_text: "Desktop words.", pending_pipeline: "transcribe:failed" });
    insert(db, "dt-decode", { transcript_by: "desktop", content_text: "Desktop words.", pending_pipeline: "decode:1" });
    insert(db, "dt-mold", { transcript_by: "desktop", content_text: "Desktop words.", pending_pipeline: "mold", wav_path: null });
    insert(db, "phone", {});
    insert(db, "draft", { transcript_by: "mobile_draft", content_text: "draft" });
    const wavs = (db.query(DESKTOP_TRANSCRIBED_WAVS_SQL).all() as { id: string; wav_path: string }[]).map((w) => w.id).sort();
    expect(wavs).toEqual(["dt", "dt-decode", "dt-failed"]);
    // The queue's read skips such a row even before the cleanup runs.
    const workable = db.query(`SELECT id FROM objects WHERE NOT ${DESKTOP_TRANSCRIBED} ORDER BY id`).all() as { id: string }[];
    expect(workable.map((w) => w.id)).toEqual(["draft", "dt-mold", "phone"]);
    db.run(SUPERSEDE_DESKTOP_TRANSCRIBED_SQL);
    for (const id of ["dt", "dt-failed", "dt-decode"]) {
      expect(row(db, id)).toMatchObject({ pending_pipeline: null, wav_path: null, content_text: "Desktop words." });
    }
    expect(row(db, "dt-mold").pending_pipeline).toBe("mold"); // a title step is DRAFT_SUPERSEDED's business
    expect(row(db, "phone").pending_pipeline).toBe("transcribe");
    expect(row(db, "draft").pending_pipeline).toBe("transcribe");
  });
});
