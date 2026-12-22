// v0.30.6 — the phone's drafting step ends when the desktop has already titled the memo.
//
// `apps/mobile/src/db/pipelineSql.ts` holds the three statements that decide it, and
// this runs them against a real SQLite engine (bun's), because the one mistake worth
// catching is a NULL one that no amount of reading the string reliably spots:
// `ai_enriched_by` is NULL on every fresh memo, and a `= 'desktop'` inside `NOT (…)`
// silently removes all of them from the queue. The phone's own SQLite is op-sqlite,
// which jest can't load; this is the same engine family and the same semantics.

import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";

import {
  APPLY_MOLD_SQL,
  DRAFT_SUPERSEDED,
  SUPERSEDE_DRAFTS_SQL,
  SYNCED_TAG_NAMES_COL,
  parseSyncedTagNames,
} from "../../apps/mobile/src/db/pipelineSql";

/** The columns these statements touch, as the phone's migrations define them. */
function freshDb(): Database {
  const db = new Database(":memory:");
  db.run(`CREATE TABLE objects (
    id TEXT PRIMARY KEY, ai_title TEXT, ai_summary TEXT, ai_enriched_by TEXT,
    needs_push INTEGER NOT NULL DEFAULT 0, modified_at INTEGER NOT NULL DEFAULT 0, pending_pipeline TEXT, draft_tags TEXT,
    pipeline_error TEXT, pipeline_next_at INTEGER, pipeline_started_at INTEGER,
    pipeline_priority INTEGER, deleted_at INTEGER)`);
  db.run("CREATE TABLE tags (id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE)");
  db.run("CREATE TABLE object_tags (object_id TEXT NOT NULL, tag_id TEXT NOT NULL)");
  return db;
}

function insert(db: Database, id: string, stage: string | null, enrichedBy: string | null, title: string | null = null) {
  db.run(
    "INSERT INTO objects (id, pending_pipeline, ai_enriched_by, ai_title, draft_tags, pipeline_error) VALUES (?, ?, ?, ?, ?, ?)",
    [id, stage, enrichedBy, title, '["old"]', "an old reason"],
  );
}

describe("v0_30_6 draft superseded by the desktop", () => {
  test("v0_30_6 a fresh memo (ai_enriched_by NULL) stays in the queue", () => {
    const db = freshDb();
    insert(db, "fresh-mold", "mold", null);
    insert(db, "fresh-transcribe", "transcribe", null);
    insert(db, "draft", "mold:1", "mobile_draft");
    insert(db, "desktop-titled", "mold", "desktop");
    insert(db, "desktop-titled-failed", "mold:failed", "desktop");
    insert(db, "transcribe-desktop", "transcribe", "desktop");
    const rows = db
      .query(`SELECT id FROM objects WHERE pending_pipeline IS NOT NULL AND NOT ${DRAFT_SUPERSEDED} ORDER BY id`)
      .all() as { id: string }[];
    expect(rows.map((r) => r.id)).toEqual(["draft", "fresh-mold", "fresh-transcribe", "transcribe-desktop"]);
  });

  test("v0_30_6 superseding clears only drafting steps the desktop has titled, and keeps its title", () => {
    const db = freshDb();
    insert(db, "desktop-titled", "mold:failed", "desktop", "Desktop title");
    insert(db, "fresh-mold", "mold", null);
    insert(db, "transcribe-desktop", "transcribe", "desktop");
    db.run(SUPERSEDE_DRAFTS_SQL);
    const get = (id: string) =>
      db.query("SELECT * FROM objects WHERE id = ?").get(id) as Record<string, unknown>;
    expect(get("desktop-titled")).toMatchObject({
      pending_pipeline: null,
      draft_tags: null,
      pipeline_error: null,
      ai_title: "Desktop title",
      ai_enriched_by: "desktop",
    });
    expect(get("fresh-mold").pending_pipeline).toBe("mold");
    expect(get("transcribe-desktop").pending_pipeline).toBe("transcribe");
  });

  test("v0_30_6 a draft that finishes after the desktop's title does not replace it", () => {
    const db = freshDb();
    insert(db, "m", "mold", "desktop", "Desktop title");
    db.run(APPLY_MOLD_SQL, ["Phone draft", "Phone summary", '["test","memo"]', 1000, "m"]);
    expect(db.query("SELECT * FROM objects WHERE id = 'm'").get()).toMatchObject({
      ai_title: "Desktop title",
      ai_enriched_by: "desktop",
      draft_tags: null,
      needs_push: 0,
      pending_pipeline: null,
    });
  });

  test("v0_30_6 a draft that finishes first is written as a mobile draft, as before", () => {
    const db = freshDb();
    insert(db, "m", "mold", null);
    db.run(APPLY_MOLD_SQL, ["Phone draft", "Phone summary", '["test","memo"]', 1000, "m"]);
    expect(db.query("SELECT * FROM objects WHERE id = 'm'").get()).toMatchObject({
      ai_title: "Phone draft",
      ai_summary: "Phone summary",
      ai_enriched_by: "mobile_draft",
      draft_tags: '["test","memo"]',
      needs_push: 1,
      pending_pipeline: null,
      pipeline_error: null,
    });
  });

  test("v0_30_6 a Stream row carries the Vault's tag names, sorted", () => {
    const db = freshDb();
    insert(db, "m", null, "desktop");
    db.run("INSERT INTO tags VALUES ('t1', 'voice-memo'), ('t2', 'custom-canvas-notes')");
    db.run("INSERT INTO object_tags VALUES ('m', 't1'), ('m', 't2')");
    insert(db, "none", null, null);
    const row = (id: string) =>
      db.query(`SELECT ${SYNCED_TAG_NAMES_COL} FROM objects WHERE id = ?`).get(id) as { synced_tag_names: unknown };
    expect(parseSyncedTagNames(row("m").synced_tag_names)).toEqual(["custom-canvas-notes", "voice-memo"]);
    expect(parseSyncedTagNames(row("none").synced_tag_names)).toEqual([]);
  });
});
