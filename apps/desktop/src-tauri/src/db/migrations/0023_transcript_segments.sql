-- Migration 0023 — a memo's transcript timings, and the job that finds them for older memos
-- (v0.31.31, ADR-0054). user_version 22 -> 23.
--
-- Numbered 0023, not 0022: v0.31.30 (branch v0.31.30-phone-tag-browse) adds
-- 0022_tag_links_repull.sql. **Merge v0.31.30 first.** The runner applies a migration only
-- when user_version is below its number, so a Vault this branch already moved to 23 would
-- never get 0022 afterwards. Neither migration depends on the other.
--
-- 1. `objects.transcript_segments`: nullable TEXT holding the transcript's Whisper segments
--    as JSON, `[{"startMs":0,"endMs":2300,"text":"…"}, …]`. Written with the transcript by
--    whichever device made it, cleared by a user edit, filled for older memos by the job
--    below. No backfill here: NULL means "no timings", which is the truth for every
--    existing row until that job has run.
--
-- 2. A new `sync_jobs.job_type`, 'segment_memo' (the timing job). The column has a CHECK
--    listing every legal value, and `insert_job`'s `INSERT OR IGNORE` swallows a CHECK
--    failure silently, so the table is rebuilt with the value added — exactly 0018's
--    rebuild, columns, rows (with `last_error`/`last_failed_at`) and indexes carried over.

ALTER TABLE objects ADD COLUMN transcript_segments TEXT;

CREATE TABLE sync_jobs_new (
  id             TEXT PRIMARY KEY,
  object_id      TEXT REFERENCES objects(id) ON DELETE CASCADE,
  job_type       TEXT NOT NULL CHECK (job_type IN ('embed_text','embed_image','classify','caption','title_summary','suggest_tags','extract_text','insight_scan','mold_transcript','name_cluster','purge_trash','fetch_link_preview','transcribe','segment_memo')),
  status         TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','running','done','failed')),
  attempts       INTEGER NOT NULL DEFAULT 0,
  created_at     INTEGER NOT NULL,
  last_error     TEXT,
  last_failed_at INTEGER
);

INSERT INTO sync_jobs_new (rowid, id, object_id, job_type, status, attempts, created_at, last_error, last_failed_at)
SELECT rowid, id, object_id, job_type, status, attempts, created_at, last_error, last_failed_at FROM sync_jobs;

DROP TABLE sync_jobs;
ALTER TABLE sync_jobs_new RENAME TO sync_jobs;

CREATE UNIQUE INDEX idx_sync_jobs_dedup ON sync_jobs(object_id, job_type) WHERE status = 'pending';
CREATE INDEX idx_sync_jobs_failed ON sync_jobs(last_failed_at DESC) WHERE status = 'failed';
