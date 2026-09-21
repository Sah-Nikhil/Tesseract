-- 0018 — the `transcribe` job type (v0.28, ADR-0043/ADR-0044)
--
-- `sync_jobs.job_type` is not a free string: it carries a CHECK constraint listing
-- every legal value, and `transcribe` was not one of them. The audio slot's enqueue
-- goes through `insert_job`, which is an `INSERT OR IGNORE` — and **`OR IGNORE`
-- swallows a CHECK violation exactly as quietly as it swallows the duplicate it was
-- written for.** The symptom while building this phase was an enqueue that reported
-- the right number of eligible memos and left an empty `sync_jobs` table.
--
-- Nothing else changes. Columns, indexes, existing rows and the FK are carried over
-- verbatim; the only edit is one more value in the CHECK list.
--
-- Rebuild rather than ALTER because SQLite cannot modify a CHECK constraint in
-- place. This is the same operation migration 0007 performed on this table for
-- 'fetch_link_preview', and its note still holds: the rebuild is cheap because
-- nothing references `sync_jobs` — its own `object_id` FK points outward, and no
-- other table points back at it.
--
-- The column list is 0007's plus 0013's two error columns, which is why this cannot
-- just re-run 0007's SQL: a row's `last_error` is the only record of why a job
-- failed (ADR-0030), and dropping it here would blank the rail badge for every job
-- that failed before the upgrade.

CREATE TABLE sync_jobs_new (
  id             TEXT PRIMARY KEY,
  object_id      TEXT REFERENCES objects(id) ON DELETE CASCADE,
  job_type       TEXT NOT NULL CHECK (job_type IN ('embed_text','embed_image','classify','caption','title_summary','suggest_tags','extract_text','insight_scan','mold_transcript','name_cluster','purge_trash','fetch_link_preview','transcribe')),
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
