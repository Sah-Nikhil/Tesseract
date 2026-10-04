// v0.31 — a shared voice note joins the pipeline queue only once its audio is attached.
//
// Found on the phone (2026-09-28): two voice notes shared at once with "Open in
// Tesseract", and the first failed for good as "The shared audio file is no longer on
// this device." The drain created the capture already queued, then moved the file and
// inserted the attachment; the pipeline pass the app starts at launch read the memo in
// between. Now the drain creates it unqueued and queues it last with
// `QUEUE_SHARED_CAPTURE_SQL`, run here against a real SQLite engine (bun's), because
// the part worth pinning is which rows that UPDATE must leave alone when a killed drain
// runs it a second time.

import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { QUEUE_SHARED_CAPTURE_SQL } from "../../apps/mobile/src/db/pipelineSql";

function freshDb(): Database {
  const db = new Database(":memory:");
  db.run(`CREATE TABLE objects (
    id TEXT PRIMARY KEY, content TEXT, pending_pipeline TEXT, deleted_at INTEGER)`);
  return db;
}

function stageOf(db: Database, id: string): string | null {
  return (db.query("SELECT pending_pipeline FROM objects WHERE id = ?").get(id) as { pending_pipeline: string | null })
    .pending_pipeline;
}

describe("v0_31 shared voice notes queue after their audio", () => {
  test("v0_31 an unqueued, untranscribed memo is queued", () => {
    const db = freshDb();
    db.run("INSERT INTO objects (id) VALUES ('memo')");
    db.run(QUEUE_SHARED_CAPTURE_SQL, ["decode", "memo"]);
    expect(stageOf(db, "memo")).toBe("decode");
  });

  test("v0_31 a second drain changes nothing the pipeline has already done", () => {
    const db = freshDb();
    db.run("INSERT INTO objects (id, pending_pipeline) VALUES ('decoding', 'decode')");
    db.run("INSERT INTO objects (id, pending_pipeline) VALUES ('transcribing', 'transcribe')");
    db.run("INSERT INTO objects (id, pending_pipeline) VALUES ('failed', 'decode:failed')");
    db.run("INSERT INTO objects (id, content) VALUES ('done', '{\"type\":\"doc\"}')");
    db.run("INSERT INTO objects (id, deleted_at) VALUES ('trashed', 1)");
    for (const id of ["decoding", "transcribing", "failed", "done", "trashed"]) {
      db.run(QUEUE_SHARED_CAPTURE_SQL, ["decode", id]);
    }
    expect(stageOf(db, "decoding")).toBe("decode");
    expect(stageOf(db, "transcribing")).toBe("transcribe");
    expect(stageOf(db, "failed")).toBe("decode:failed");
    expect(stageOf(db, "done")).toBeNull();
    expect(stageOf(db, "trashed")).toBeNull();
  });

  test("v0_31 the drain creates the capture unqueued and queues it after the attachment", () => {
    const drain = readFileSync(join(import.meta.dir, "../../apps/mobile/src/lib/share-drain.ts"), "utf8");
    const body = drain.slice(drain.indexOf("async function applyPlan"), drain.indexOf("async function moveIntoAttachments"));
    const create = body.slice(body.indexOf("createCapture("), body.indexOf("});", body.indexOf("createCapture(")));
    expect(create).not.toContain("pendingPipeline");
    const attach = body.indexOf("createLocalAttachment(");
    const queue = body.indexOf("queueSharedCapture(");
    expect(attach).toBeGreaterThan(0);
    expect(queue).toBeGreaterThan(attach);
  });
});
