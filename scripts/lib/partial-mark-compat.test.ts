// v0.37 (review of 2026-12-09, S4) — a phone with the Incomplete mark paired with a desktop
// older than it.
//
// The older desktop stores `transcript_by = COALESCE(pushed, stored)`, so a mark it was sent is
// never cleared there. Two guards on the phone:
// 1. the mark is sent only to a desktop whose `/health` serves `partialAcceptAfter`
//    (`pushedTranscriptBy`, `desktopTakesPartialMark`; jest covers the pure rules, this file scans
//    the wiring in `api/client.ts` and `api/sync.ts`, which jest cannot load);
// 2. the pull never adopts the mark onto a memo that is no longer Incomplete here
//    (`PULL_TRANSCRIPT_BY_SQL`, run on bun's SQLite).
// The desktop half — a row an older desktop left marked starts the auto-accept clock after the
// upgrade — is the Rust test `v0_37_a_mark_left_by_an_older_desktop_is_accepted_after_the_upgrade`.

import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  ACCEPTED_ELSEWHERE_WAVS_SQL,
  APPLY_INCOMPLETE_TRANSCRIPT_SQL,
  pullTranscriptBySql,
  SUPERSEDE_ACCEPTED_ELSEWHERE_SQL,
} from "../../apps/mobile/src/db/pipelineSql";
import { pushedTranscriptBy } from "../../apps/mobile/src/lib/transcription-mode";

const MOBILE = join(import.meta.dir, "..", "..", "apps", "mobile", "src");

function pull(local: string | null, served: string | null, desktopKnowsMark = true): string | null {
  const db = new Database(":memory:");
  db.run("CREATE TABLE objects (id TEXT PRIMARY KEY, type TEXT, transcript_by TEXT)");
  db.run("INSERT INTO objects (id, transcript_by) VALUES ('m', ?)", [local]);
  db.run(
    `INSERT INTO objects (id, transcript_by) VALUES ('m', ?) ON CONFLICT(id) DO UPDATE SET transcript_by = ${pullTranscriptBySql(desktopKnowsMark)}`,
    [served],
  );
  return (db.query("SELECT transcript_by FROM objects").get() as { transcript_by: string | null }).transcript_by;
}

describe("v0_37 a new phone with an older desktop", () => {
  test("v0_37 the pull never puts the Incomplete mark back on a memo completed or kept here", () => {
    expect(pull(null, "mobile_partial")).toBeNull(); // completed or kept here; the old desktop kept the mark
    expect(pull("user", "mobile_partial")).toBe("user");
    expect(pull("mobile_draft", "mobile_partial")).toBe("mobile_draft");
    // Still Incomplete here: the desktop's echo of the mark changes nothing.
    expect(pull("mobile_partial", "mobile_partial")).toBe("mobile_partial");
    // And a desktop-cleared mark still clears it.
    expect(pull("mobile_partial", null)).toBeNull();
  });

  // Review of 2026-12-09 (round 5), F1: an older desktop was never sent the mark, so its NULL
  // is a plain final transcript, not "accepted". The mark, the kept step and the WAV stay.
  test("v0_37 an older desktop's NULL is not an acceptance: the mark, the kept step and the WAV stay", () => {
    expect(pull("mobile_partial", null, false)).toBe("mobile_partial");
    expect(pull(null, "mobile_partial", false)).toBeNull();
    expect(pull("mobile_draft", null, false)).toBe("mobile_draft");

    // The reviewer's whole repro, on the real statements.
    const db = new Database(":memory:");
    db.run(`CREATE TABLE objects (
      id TEXT PRIMARY KEY, type TEXT, content TEXT, content_text TEXT, transcript_by TEXT, transcript_segments TEXT,
      wav_path TEXT, needs_push INTEGER NOT NULL DEFAULT 0, modified_at INTEGER, pending_pipeline TEXT,
      pipeline_error TEXT, pipeline_next_at INTEGER, pipeline_started_at INTEGER, pipeline_priority INTEGER,
      deleted_at INTEGER)`);
    db.run("INSERT INTO objects (id, wav_path, modified_at, pending_pipeline) VALUES ('m', '/memos/m.wav', 10, 'transcribe')");
    db.run(APPLY_INCOMPLETE_TRANSCRIPT_SQL, ["{half}", "half a sent", null, "stopped early", "m"]);
    // 1. The push to an older desktop carries no mark.
    expect(pushedTranscriptBy("voice_memo", "mobile_partial", false)).toEqual({});
    // 2. The older desktop titles it and serves it back with no transcriptBy.
    db.run("UPDATE objects SET needs_push = 0 WHERE id = 'm'");
    db.run(
      `INSERT INTO objects (id, transcript_by) VALUES ('m', NULL)
       ON CONFLICT(id) DO UPDATE SET transcript_by = ${pullTranscriptBySql(false)}`,
    );
    // 3. The next pipeline pass finds nothing accepted.
    expect(db.query(ACCEPTED_ELSEWHERE_WAVS_SQL).all()).toEqual([]);
    db.run(SUPERSEDE_ACCEPTED_ELSEWHERE_SQL);
    expect(db.query("SELECT transcript_by, pending_pipeline, wav_path FROM objects").get()).toEqual({
      transcript_by: "mobile_partial",
      pending_pipeline: "transcribe:failed",
      wav_path: "/memos/m.wav",
    });
  });

  test("v0_37 every pull write passes whether this desktop knows the mark", () => {
    const sync = readFileSync(join(MOBILE, "api", "sync.ts"), "utf8").split("\r\n").join("\n");
    const calls = sync.match(/upsertFromServer\([^)]*\)\)?/g) ?? [];
    // Four since the 2026-12-10 merge of `main`: a refused push no longer takes the 409 row
    // through `upsertFromServer` but through `takeRefusedRow` (`lib/push-loop.ts`), checked below.
    // Three since round 11: the desktop's kept transcript goes through `applyKeptTranscript`.
    expect(calls.length).toBe(3);
    for (const call of calls) expect(call.includes("partialMarkKnownNow()")).toBe(true);
    // A refused voice memo push takes the desktop's row like a pull, under the same rule; so does
    // a delivered push the desktop answered with its own transcript (round 11).
    for (const fn of ["takeRefusedRow", "applyKeptTranscript"]) {
      const takes = sync.match(new RegExp(`${fn}\\([^)]*\\)\\)?`, "g")) ?? [];
      expect(takes.length).toBe(1);
      for (const call of takes) expect(call.includes("partialMarkKnownNow()")).toBe(true);
    }
    const queries = readFileSync(join(MOBILE, "db", "queries.ts"), "utf8").split("\r\n").join("\n");
    expect(queries.includes("`transcript_by=${pullTranscriptBySql(desktopKnowsMark)}, ` +")).toBe(true);
    // Both pass the rule on to the row write, with the revision they replace (round 11).
    expect(
      queries.split("upsertFromServerInTx(tx, obj, flattenTiptap(obj.content), undefined, desktopKnowsMark, {").length - 1,
    ).toBe(2);
    // A caller that says nothing keeps the mark: the safe side.
    expect(queries.includes("  desktopKnowsMark = false,\n): Promise<boolean> {")).toBe(true);
  });

  test("v0_37 the push sends the mark only after this desktop's /health said it knows it", () => {
    const client = readFileSync(join(MOBILE, "api", "client.ts"), "utf8").split("\r\n").join("\n");
    // v0.37.1 round 10 (review of round 10, finding 1): read from the answer once its route is
    // the one in use and nothing newer about it is known (`adoptProbe`).
    // v0.37.2 round 5 (review round 3, S2): kept with the route it was read for, and believed only
    // for the route in use.
    expect(client.includes("if (a.body) partialMark = { route: key, known: desktopTakesPartialMark(a.body) };")).toBe(true);
    expect(client.includes("partialMark.route === routeKey(cached) && partialMark.known")).toBe(true);
    const fn = client.slice(client.indexOf("export async function desktopTakesPartialMarkNow("));
    expect(fn.slice(0, fn.indexOf("\n}\n")).includes("await resolveBaseUrl(undefined, owner);")).toBe(true);
    const sync = readFileSync(join(MOBILE, "api", "sync.ts"), "utf8").split("\r\n").join("\n");
    expect(
      sync.includes(
        "...pushedTranscriptBy(\n      obj.type,\n      obj.transcriptBy,\n      obj.transcriptBy === 'mobile_partial' && (await desktopTakesPartialMarkNow(owner)),\n    ),",
      ),
    ).toBe(true);
    // The only call: no other push sends the mark unconditionally.
    expect(sync.split("pushedTranscriptBy(").length - 1).toBe(1);
  });
});
