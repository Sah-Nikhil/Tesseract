// v0.37 (review of 2026-12-09, B1 and S2) — when the phone deletes a memo's WAV, and what a
// hand edit of an Incomplete memo ends.
//
// B1: a recording rescued after an app kill (or an orphan with no AAC copy) has its WAV as its
// only audio: `wav_path` and the attachment's `local_path` are the same file. Every step that is
// done with the WAV releases it through `releaseWav` → `releaseWavUnlessAudio`
// (`apps/mobile/src/db/wavRelease.ts`), which must keep that file. Each path below runs its real
// statement from `apps/mobile/src/db/pipelineSql.ts` on bun's SQLite, then the real release rule
// with a recording delete. The scan at the end checks that no path deletes a WAV another way.
//
// S2: fixing an Incomplete memo's text by hand, on either device, ends its kept step — no
// "Transcribe failed" under the corrected words — and releases its WAV.

import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  ACCEPTED_ELSEWHERE_WAVS_SQL,
  APPLY_INCOMPLETE_TRANSCRIPT_SQL,
  APPLY_TRANSCRIPT_SQL,
  DESKTOP_TRANSCRIBED_WAVS_SQL,
  EDIT_TRANSCRIPT_SQL,
  KEEP_PARTIAL_TRANSCRIPT_SQL,
  PULL_TRANSCRIPT_BY_SQL,
  RECORD_PIPELINE_FAILURE_SQL,
  SUPERSEDE_ACCEPTED_ELSEWHERE_SQL,
  SUPERSEDE_DESKTOP_TRANSCRIBED_SQL,
} from "../../apps/mobile/src/db/pipelineSql";
import { releaseWavUnlessAudio } from "../../apps/mobile/src/db/wavRelease";
import { memoBubbleView } from "../../apps/mobile/src/lib/memo-bubble";

const MOBILE = join(import.meta.dir, "..", "..", "apps", "mobile", "src");
const WAV = "file:///data/files/memos/m.wav";
const M4A = "file:///data/files/memos/m.m4a";

/** A memo with its WAV, and one audio attachment: the WAV itself (rescued) or its AAC copy. */
function freshDb(audio: "wav" | "m4a"): Database {
  const db = new Database(":memory:");
  db.run(`CREATE TABLE objects (
    id TEXT PRIMARY KEY, type TEXT, content TEXT, content_text TEXT, content_format TEXT, transcript_by TEXT,
    transcript_segments TEXT, wav_path TEXT, needs_push INTEGER NOT NULL DEFAULT 0, modified_at INTEGER,
    pending_pipeline TEXT, pipeline_error TEXT, pipeline_next_at INTEGER, pipeline_started_at INTEGER,
    pipeline_priority INTEGER, ai_enriched_by TEXT, deleted_at INTEGER, transcript_edited_at INTEGER)`);
  db.run(`CREATE TABLE attachments (id TEXT PRIMARY KEY, object_id TEXT NOT NULL, file_path TEXT NOT NULL,
    mime_type TEXT, created_at INTEGER NOT NULL, needs_push INTEGER NOT NULL DEFAULT 0, local_path TEXT)`);
  db.run(
    "INSERT INTO objects (id, type, wav_path, modified_at, pending_pipeline) VALUES ('m', 'voice_memo', ?, 10, 'transcribe')",
    [WAV],
  );
  // createLocalAttachment: `file_path` is '' until the upload names the desktop's path.
  db.run(
    "INSERT INTO attachments (id, object_id, file_path, mime_type, created_at, needs_push, local_path) VALUES ('a', 'm', '', ?, 1, 1, ?)",
    [audio === "wav" ? "audio/wav" : "audio/m4a", audio === "wav" ? WAV : M4A],
  );
  return db;
}

const row = (db: Database) => db.query("SELECT * FROM objects WHERE id = 'm'").get() as Record<string, unknown>;

/** The real release rule, on this database, with a delete that records what it was asked. */
async function release(db: Database, wavPath: unknown): Promise<string[]> {
  const deleted: string[] = [];
  await releaseWavUnlessAudio(
    async (sql, params) => db.query(sql).all(...(params as string[])),
    (path) => deleted.push(path),
    "m",
    typeof wavPath === "string" ? wavPath : null,
  );
  return deleted;
}

const incomplete = (db: Database) => db.run(APPLY_INCOMPLETE_TRANSCRIPT_SQL, ["{half}", "half a sent", null, "stopped early", "m"]);

/** Each path: the statement it runs, then the WAV it hands to `releaseWav`. */
const PATHS: Record<string, (db: Database) => unknown> = {
  "a complete transcribe": (db) => {
    const wav = row(db).wav_path;
    db.run(APPLY_TRANSCRIPT_SQL, ["{doc}", "all of it", null, null, "m"]);
    return wav;
  },
  "Keep this text": (db) => {
    incomplete(db);
    const wav = row(db).wav_path;
    expect(db.run(KEEP_PARTIAL_TRANSCRIPT_SQL, ["m"]).changes).toBe(1);
    return wav;
  },
  "the accepted-elsewhere pass": (db) => {
    incomplete(db);
    db.run("UPDATE objects SET transcript_by = NULL WHERE id = 'm'"); // the desktop auto-accepted
    const wavs = db.query(ACCEPTED_ELSEWHERE_WAVS_SQL).all() as { wav_path: string }[];
    db.run(SUPERSEDE_ACCEPTED_ELSEWHERE_SQL);
    return wavs[0]?.wav_path;
  },
  "the desktop-transcribed pass": (db) => {
    db.run("UPDATE objects SET transcript_by = 'desktop', content = '{d}', content_text = 'desktop' WHERE id = 'm'");
    const wavs = db.query(DESKTOP_TRANSCRIBED_WAVS_SQL).all() as { wav_path: string }[];
    db.run(SUPERSEDE_DESKTOP_TRANSCRIBED_SQL);
    return wavs[0]?.wav_path;
  },
  "a hand edit of an Incomplete memo": (db) => {
    incomplete(db);
    const wav = row(db).wav_path;
    expect(db.run(EDIT_TRANSCRIPT_SQL, ["{mine}", "my words", 50, 50, "m"]).changes).toBe(1);
    expect(row(db).wav_path).toBeNull(); // setMemoTranscript releases only when the edit ended the step
    return wav;
  },
};

describe("v0_37 a rescued memo's WAV is its recording", () => {
  for (const [name, run] of Object.entries(PATHS)) {
    test(`v0_37 ${name} never deletes a WAV that is the memo's audio, and still releases an ordinary one`, async () => {
      const rescued = freshDb("wav");
      const wav = run(rescued);
      expect(wav).toBe(WAV); // the path does hand the WAV over …
      expect(await release(rescued, wav)).toEqual([]); // … and the rule keeps it
      expect(row(rescued).wav_path).toBeNull(); // the step is over all the same

      const ordinary = freshDb("m4a");
      expect(await release(ordinary, run(ordinary))).toEqual([WAV]);
    });
  }

  test("v0_37 once uploaded (file_path set), the WAV is still the attachment's local file", async () => {
    const db = freshDb("wav");
    db.run("UPDATE attachments SET file_path = 'attachments/a.wav', needs_push = 0 WHERE id = 'a'");
    expect(await release(db, WAV)).toEqual([]);
  });

  test("v0_48 a memo whose attachment row was never written keeps its WAV, whatever step let go of it", async () => {
    for (const run of Object.values(PATHS)) {
      const db = freshDb("wav");
      db.run("DELETE FROM attachments"); // the app died between the memo's two rows
      expect(await release(db, run(db))).toEqual([]);
    }
  });

  test("v0_37 no step deletes a WAV except through releaseWav", () => {
    const read = (rel: string) => readFileSync(join(MOBILE, rel), "utf8");
    const deletes = (src: string) => src.match(/new File\([^)]*\)\.delete\(\)/g) ?? [];
    // The pipeline never deletes a file itself; every done-with-the-WAV site calls releaseWav.
    const pipeline = read("ai/pipeline.ts");
    expect(deletes(pipeline)).toEqual([]);
    expect(pipeline.split("await releaseWav(db, row.id, wavPath)").length - 1).toBe(2);
    // queries.ts deletes in exactly one place: releaseWav's injected delete.
    const queries = read("db/queries.ts");
    expect(deletes(queries)).toEqual(["new File(path).delete()"]);
    for (const fn of ["keepPartialTranscript", "supersedeAcceptedElsewhere", "supersedeDesktopTranscribed", "setMemoTranscript"]) {
      const at = queries.indexOf(`export async function ${fn}(`);
      expect(at).toBeGreaterThan(0);
      const body = queries.slice(at, queries.indexOf("\n}\n", at));
      expect(body.includes("releaseWav(db, ")).toBe(true);
    }
    // The Stream's one delete is the capture-time discard, behind `shouldDiscardWav`, which
    // refuses a WAV that is the memo's audio file.
    const stream = read("app/(tabs)/index.tsx");
    expect(deletes(stream)).toEqual(["new File(wavPath).delete()"]);
    expect(stream.includes("if (shouldDiscardWav(transcription, wavPath, localAudioPath)) discardWav(wavPath, localAudioPath);")).toBe(true);
  });
});

describe("v0_37 a hand edit ends an Incomplete memo's kept step", () => {
  const bubble = (db: Database) => {
    const r = row(db);
    return memoBubbleView({
      stage: r.pending_pipeline as string | null,
      aiEnrichedBy: null,
      pipelineError: r.pipeline_error as string | null,
      hasTranscript: typeof r.content_text === "string" && r.content_text !== "",
      transcriptBy: r.transcript_by as never,
      whisperReady: true,
      qwenReady: true,
    } as never);
  };

  test("v0_37 an edit on the phone clears the failed step and its reason, so no failure shows under the words", () => {
    const db = freshDb("m4a");
    incomplete(db);
    expect(db.run(EDIT_TRANSCRIPT_SQL, ["{mine}", "my words", 50, 50, "m"]).changes).toBe(1);
    expect(row(db)).toMatchObject({ transcript_by: "user", pending_pipeline: null, pipeline_error: null, wav_path: null });
    expect(JSON.stringify(bubble(db))).not.toContain("failed");
  });

  test("v0_37 an edit made on the desktop and pulled here ends the step on the next pass", () => {
    const db = freshDb("m4a");
    incomplete(db);
    // The pull of the desktop's 'user' row (`PULL_TRANSCRIPT_BY_SQL`).
    db.run(
      `INSERT INTO objects (id, transcript_by, content, content_text) VALUES ('m', 'user', '{d}', 'desk words')
       ON CONFLICT(id) DO UPDATE SET transcript_by = ${PULL_TRANSCRIPT_BY_SQL}, content = excluded.content, content_text = excluded.content_text`,
    );
    expect(row(db).transcript_by).toBe("user");
    const wavs = db.query(ACCEPTED_ELSEWHERE_WAVS_SQL).all() as { wav_path: string }[];
    expect(wavs.map((w) => w.wav_path)).toEqual([WAV]);
    db.run(SUPERSEDE_ACCEPTED_ELSEWHERE_SQL);
    expect(row(db)).toMatchObject({ pending_pipeline: null, pipeline_error: null, wav_path: null, content_text: "desk words" });
    expect(JSON.stringify(bubble(db))).not.toContain("failed");
  });

  test("v0_37 a re-run that failed for another reason, then accepted on the desktop, ends too", () => {
    const db = freshDb("m4a");
    incomplete(db);
    db.run("UPDATE objects SET pending_pipeline = 'transcribe:failed', pipeline_error = 'timed out' WHERE id = 'm'");
    db.run("UPDATE objects SET transcript_by = NULL WHERE id = 'm'"); // the pull of the cleared mark
    db.run(SUPERSEDE_ACCEPTED_ELSEWHERE_SQL);
    expect(row(db)).toMatchObject({ pending_pipeline: null, pipeline_error: null });
  });

  test("v0_37 a memo still marked keeps its step, whatever error the re-run hit", () => {
    const db = freshDb("m4a");
    incomplete(db);
    db.run("UPDATE objects SET pipeline_error = 'timed out' WHERE id = 'm'");
    db.run(SUPERSEDE_ACCEPTED_ELSEWHERE_SQL);
    expect(row(db)).toMatchObject({ pending_pipeline: "transcribe:failed", wav_path: WAV });
  });
});

// Review of 2026-12-09 (round 5), N-b: the user edits an Incomplete memo while its re-run is
// running, and the re-run then fails. The failure is written only over the stage the step
// started from, so no retry and no reason land under the user's words.
describe("v0_37 a hand edit made while the re-run runs", () => {
  test("v0_37 a re-run that fails after the edit writes nothing; an untouched one records its failure", () => {
    const db = freshDb("m4a");
    incomplete(db);
    db.run("UPDATE objects SET pending_pipeline = 'transcribe', pipeline_error = NULL WHERE id = 'm'"); // Transcribe again
    const started = row(db).pending_pipeline as string;
    expect(db.run(EDIT_TRANSCRIPT_SQL, ["{mine}", "my words", 50, 50, "m"]).changes).toBe(1);
    // stageAfterFailure('transcribe') = 'transcribe:1', with a backoff.
    expect(db.run(RECORD_PIPELINE_FAILURE_SQL, ["transcribe:1", "timed out", 99, "m", started]).changes).toBe(0);
    expect(row(db)).toMatchObject({ transcript_by: "user", pending_pipeline: null, pipeline_error: null, pipeline_next_at: null });

    const other = freshDb("m4a");
    expect(other.run(RECORD_PIPELINE_FAILURE_SQL, ["transcribe:1", "timed out", 99, "m", "transcribe"]).changes).toBe(1);
    expect(row(other)).toMatchObject({ pending_pipeline: "transcribe:1", pipeline_error: "timed out", pipeline_next_at: 99 });
  });

  test("v0_37 every failure write in the pipeline names the stage its step started from", () => {
    const pipeline = readFileSync(join(MOBILE, "ai/pipeline.ts"), "utf8").split("\r\n").join("\n");
    const calls = pipeline.match(/recordPipelineFailure\(\s*db,\s*row\.id,\s*[^,]+,/g) ?? [];
    expect(calls.length).toBe(3);
    for (const call of calls) expect(call.replace(/\s+/g, " ").endsWith("row.id, row.stage,")).toBe(true);
    const queries = readFileSync(join(MOBILE, "db/queries.ts"), "utf8");
    expect(queries.includes("await db.execute(RECORD_PIPELINE_FAILURE_SQL, [stage, reason, nextAt, id, fromStage]);")).toBe(true);
  });
});
