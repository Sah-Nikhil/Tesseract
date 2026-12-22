// v0.37 (review of 2026-12-10) — deleting the previous speech model: the parts jest cannot reach.
//
// - B1: `APPLY_TRANSCRIPT_SQL` reports, from the row it left, whether the phone's words were
//   written. Run on bun's real SQLite: a memo whose transcript is the user's or the desktop's
//   (pulled while the step ran) keeps it and reports 0; a missing memo reports no row. Only a
//   reported write may prove the model (`ai/pipeline.ts` needs `applied`).
// - The wiring in files with native imports (`ai/pipeline.ts`, `db/queries.ts`, `installer.ts`):
//   the delete is never queued in the model gate as a whole (S1: its storage write must not hold
//   up inference); the drain decides again when it ends (S5); both retries take the speech-queue
//   lock the final check holds (B3).

import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { APPLY_TRANSCRIPT_SQL } from "../../apps/mobile/src/db/pipelineSql";

const ROOT = join(import.meta.dir, "../..");
const src = (p: string) => readFileSync(join(ROOT, "apps/mobile/src", p), "utf8").replace(/\r\n/g, "\n");

function freshDb(): Database {
  const db = new Database(":memory:");
  db.run(`CREATE TABLE objects (
    id TEXT PRIMARY KEY, content TEXT, content_text TEXT, transcript_by TEXT, transcript_segments TEXT,
    wav_path TEXT, pending_pipeline TEXT, needs_push INTEGER NOT NULL DEFAULT 0, pipeline_error TEXT,
    pipeline_next_at INTEGER, pipeline_started_at INTEGER, modified_at INTEGER NOT NULL DEFAULT 100)`);
  return db;
}

function insert(db: Database, id: string, by: string | null) {
  db.run(
    "INSERT INTO objects (id, content, content_text, transcript_by, wav_path, pending_pipeline) VALUES (?, ?, ?, ?, '/x.wav', 'transcribe')",
    [id, by ? "kept words" : null, by ? "kept words" : null, by],
  );
}

function apply(db: Database, id: string, by: "mobile_draft" | null): { applied: number }[] {
  return db.query(APPLY_TRANSCRIPT_SQL).all("{phone}", "phone words", by, null, id) as { applied: number }[];
}

describe("v0_37 the transcript write says whether the phone's words landed (B1)", () => {
  test("v0_37 a fresh memo, a desktop-pending one and a draft report applied = 1", () => {
    const db = freshDb();
    insert(db, "fresh", null);
    insert(db, "pending", "desktop_pending");
    insert(db, "partial", "mobile_partial");
    expect(apply(db, "fresh", null)).toEqual([{ applied: 1 }]);
    expect(apply(db, "pending", "mobile_draft")).toEqual([{ applied: 1 }]);
    expect(apply(db, "partial", null)).toEqual([{ applied: 1 }]);
    const r = db.query("SELECT content_text, transcript_by FROM objects WHERE id = 'pending'").get() as Record<string, unknown>;
    expect(r).toEqual({ content_text: "phone words", transcript_by: "mobile_draft" });
  });

  test("v0_37 the user's or the desktop's transcript is kept and reports applied = 0", () => {
    const db = freshDb();
    insert(db, "user", "user");
    insert(db, "desktop", "desktop");
    expect(apply(db, "user", null)).toEqual([{ applied: 0 }]);
    expect(apply(db, "desktop", "mobile_draft")).toEqual([{ applied: 0 }]);
    for (const id of ["user", "desktop"]) {
      const r = db.query("SELECT content_text, transcript_by, pending_pipeline, modified_at FROM objects WHERE id = ?").get(id) as Record<string, unknown>;
      // Words, owner and version kept; the step still moves on.
      expect(r).toEqual({ content_text: "kept words", transcript_by: id, pending_pipeline: "mold", modified_at: 100 });
    }
  });

  test("v0_37 a memo that is gone reports nothing", () => {
    expect(apply(freshDb(), "missing", null)).toEqual([]);
  });
});

describe("v0_37 the previous model's deletion is wired as reviewed", () => {
  const pipeline = src("ai/pipeline.ts");
  const queries = src("db/queries.ts");
  const installer = src("ai/setup/installer.ts");

  test("v0_37 only a reported write proves the model (B1)", () => {
    expect(pipeline).toMatch(/const applied = await applyTranscript\(/);
    expect(pipeline).toMatch(/if \(!incomplete && applied\) savedTranscriptBy = modelId/);
    // v0.37.1: read inside the transaction that also writes the original, then returned.
    expect(queries).toMatch(/applied = Number\(r\.rows\[0\]\?\.applied \?\? 0\) === 1;/);
  });

  test("v0_37 the deletion is never queued in the model gate as a whole (S1)", () => {
    expect(pipeline).not.toMatch(/modelGate\.run\(\s*\(\)\s*=>\s*settlePreviousSpeechModel/);
    const calls = pipeline.match(/settlePreviousSpeechModel\(modelGate\)/g) ?? [];
    // Drain start, after a saved transcript, drain end.
    expect(calls).toHaveLength(3);
  });

  test("v0_37 every drain decides again as it ends (S5)", () => {
    const end = pipeline.indexOf("running = false\n    currentMemoId = null");
    expect(end).toBeGreaterThan(0);
    const tail = pipeline.slice(end, pipeline.indexOf("if (rerunRequested && !cancelled)", end));
    expect(tail).toContain("void settlePreviousSpeechModel(modelGate)");
  });

  test("v0_37 both retries take the speech-queue lock the final check holds (B3)", () => {
    for (const fn of ["retryPipelineStage", "retryAllStuckPipeline"]) {
      const start = queries.indexOf(`export async function ${fn}(`);
      expect(start).toBeGreaterThan(0);
      const body = queries.slice(start, queries.indexOf("\n}\n", start));
      expect(body).toContain("speechQueueLock.run(");
      expect(body.indexOf("speechQueueLock.run(")).toBeLessThan(body.indexOf("UPDATE objects SET pending_pipeline"));
    }
    expect(installer).toMatch(/inQueueLock: \(work\) => speechQueueLock\.run\(work\)/);
  });

  test("v0_37 a model file is deleted only through the runner's injected remove (S2) and Settings", () => {
    // The strict remove: both the final file and the staged partial, throwing on failure.
    expect(installer).toMatch(/for \(const f of \[artifactFile\(a\), stagingFile\(a\)\]\) if \(f\.exists\) f\.delete\(\);/);
    expect(installer).not.toMatch(/function finishRetire/);
  });
});
