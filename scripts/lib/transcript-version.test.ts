// v0.37 (review of 2026-12-09, N-a) — the newest edit of a memo's words wins, whichever device
// made it, even when a later unrelated write (a rename, a pin) carries older words.
//
// Phone half, on bun's SQLite with the real statements from `apps/mobile/src/db/pipelineSql.ts`
// and the real push/answer rules from `lib/transcription-mode.ts`:
// - an edit stamps `transcript_edited_at` (MIGRATION_17) with the words' version, and a later
//   rename leaves it, so the push sends the version of the words, not of the rename;
// - the pull takes the desktop's `transcriptVersion` (`PULL_TRANSCRIPT_EDITED_AT_SQL`) and an
//   older desktop's silence keeps the local one;
// - a 'user' push answered with other 'user' words is adopted at once.
// The desktop half is the Rust test
// `v0_37_a_phone_rename_never_carries_older_words_over_a_newer_desktop_edit`.

import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { MIGRATIONS } from "../../apps/mobile/src/db/migrations";
import { EDIT_TRANSCRIPT_SQL, PULL_TRANSCRIPT_EDITED_AT_SQL } from "../../apps/mobile/src/db/pipelineSql";
import { desktopKeptItsTranscript, pushedTranscriptVersion } from "../../apps/mobile/src/lib/transcription-mode";

const MOBILE = join(import.meta.dir, "..", "..", "apps", "mobile", "src");

/** The phone's real schema, every migration applied. */
function phoneDb(): Database {
  const db = new Database(":memory:");
  for (const [, statements] of MIGRATIONS) for (const sql of statements) db.run(sql);
  db.run(
    "INSERT INTO objects (id, type, title, content, source, created_at, modified_at, needs_push) VALUES ('m', 'voice_memo', NULL, '{phone}', 'capture_stream', 100, 1000, 0)",
  );
  return db;
}

const row = (db: Database) =>
  db.query("SELECT title, content, transcript_by, modified_at, transcript_edited_at, needs_push FROM objects WHERE id = 'm'").get() as {
    title: string | null;
    content: string;
    transcript_by: string | null;
    modified_at: number;
    transcript_edited_at: number | null;
    needs_push: number;
  };

/** `patchLocalObject`'s rename: the title and the wall clock, nothing about the words. */
const rename = (db: Database, title: string, at: number) =>
  db.run("UPDATE objects SET title = ?, modified_at = ?, needs_push = 1 WHERE id = 'm'", [title, at]);

/** The pull's write of the words and their version (the rest of `upsertFromServerInTx` elided). */
const pull = (db: Database, content: string, by: string | null, version: number | null) =>
  db.run(
    `INSERT INTO objects (id, type, source, created_at, modified_at, content, transcript_by, transcript_edited_at)
     VALUES ('m', 'voice_memo', 'capture_stream', 100, 0, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET content = excluded.content, transcript_by = excluded.transcript_by,
       needs_push = 0, transcript_edited_at = ${PULL_TRANSCRIPT_EDITED_AT_SQL}`,
    [content, by, version],
  );

const pushFragment = (db: Database) => {
  const r = row(db);
  return pushedTranscriptVersion("voice_memo", r.transcript_by as never, r.transcript_edited_at);
};

describe("v0_37 the newest edit of the words wins (phone half)", () => {
  test("v0_37 an edit stamps the words' version; a later rename moves only modified_at", () => {
    const db = phoneDb();
    expect(db.run(EDIT_TRANSCRIPT_SQL, ["{P1 words}", "P1 words", 2000, 2000, "m"]).changes).toBe(1);
    expect(row(db)).toMatchObject({ transcript_by: "user", modified_at: 2000, transcript_edited_at: 2000 });
    rename(db, "Renamed", 4000);
    expect(row(db)).toMatchObject({ title: "Renamed", modified_at: 4000, transcript_edited_at: 2000 });
    // The push carries the version of the words (2000), not of the rename (4000).
    expect(pushFragment(db)).toEqual({ transcriptVersion: 2000 });
  });

  test("v0_37 the exact N-a scenario: offline edit, later desktop edit, phone rename, sync", () => {
    const db = phoneDb();
    // 1. Offline, the user edits the words here at P1 = 2000.
    db.run(EDIT_TRANSCRIPT_SQL, ["{P1 words}", "P1 words", 2000, 2000, "m"]);
    // 2. The user edits the words on the desktop at D = 3000 (the phone does not know yet).
    // 3. Still offline, the user renames the memo here at P2 = 4000.
    rename(db, "Renamed", 4000);
    // 4. Sync: the push carries the P1 words with version 2000, not 4000.
    const sent = { transcriptBy: "user" as const, content: row(db).content, ...pushFragment(db) };
    expect(sent.transcriptVersion).toBe(2000);
    // The desktop keeps its newer words and answers with them, version 3000
    // (the Rust half proves that). The phone adopts the answer at once.
    const answer = { transcriptBy: "user" as const, content: "{D words}", transcriptVersion: 3000 };
    expect(desktopKeptItsTranscript(sent.transcriptBy, answer.transcriptBy, sent.content, answer.content)).toBe(true);
    pull(db, answer.content, answer.transcriptBy, answer.transcriptVersion);
    expect(row(db)).toMatchObject({ content: "{D words}", transcript_by: "user", transcript_edited_at: 3000 });
    // A later rename here now sends the desktop edit's version, which the desktop treats as
    // the same words.
    rename(db, "Renamed again", 5000);
    expect(pushFragment(db)).toEqual({ transcriptVersion: 3000 });
  });

  test("v0_37 an older desktop serves no version: the local one stays; no version is sent without 'user'", () => {
    const db = phoneDb();
    db.run(EDIT_TRANSCRIPT_SQL, ["{P1 words}", "P1 words", 2000, 2000, "m"]);
    pull(db, "{P1 words}", "user", null);
    expect(row(db).transcript_edited_at).toBe(2000);
    expect(pushedTranscriptVersion("voice_memo", null, 2000)).toEqual({});
    expect(pushedTranscriptVersion("voice_memo", "user", null)).toEqual({});
    expect(pushedTranscriptVersion("note", "user", 2000)).toEqual({});
    // A push the desktop applied as sent is not "kept by the desktop".
    expect(desktopKeptItsTranscript("user", "user", "{same}", "{same}")).toBe(false);
  });

  test("v0_37 the wiring: the push reads the column and sends it; the pull writes the served version", () => {
    const sync = readFileSync(join(MOBILE, "api", "sync.ts"), "utf8").split("\r\n").join("\n");
    expect(sync.includes("...pushedTranscriptVersion(obj.type, obj.transcriptBy, obj.transcriptEditedAt),")).toBe(true);
    expect(
      sync.includes("desktopKeptItsTranscript(incoming.transcriptBy, stored.transcriptBy, incoming.content, stored.content)"),
    ).toBe(true);
    const queries = readFileSync(join(MOBILE, "db", "queries.ts"), "utf8").split("\r\n").join("\n");
    expect(queries.includes("speech_languages, transcript_edited_at FROM objects WHERE needs_push = 1")).toBe(true);
    expect(queries.includes("`transcript_edited_at=${PULL_TRANSCRIPT_EDITED_AT_SQL}, ` +")).toBe(true);
    expect(queries.includes("typeof obj.transcriptVersion === 'number' ? obj.transcriptVersion : null,")).toBe(true);
    // v0.37.1 round 10 (review of round 10, finding 2): the words, their version and the kept edit
    // in one statement. Round 11 (review of round 10, finding 1): in a transaction of its own, which
    // op-sqlite queues behind a sync's.
    expect(queries.includes("const res = await tx.execute(EDIT_USER_TRANSCRIPT_SQL, [")).toBe(true);
    expect(queries.includes("      flattenTiptap(contentJson),\n      now,\n      now,\n      id,\n    ]);")).toBe(true);
  });
});
