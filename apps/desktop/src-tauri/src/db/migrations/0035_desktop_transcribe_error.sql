-- Migration 0035 — why the desktop could not transcribe a memo, for the phone (v0.37.2).
-- user_version 34 -> 35.
--
-- `objects.desktop_transcribe_error`: nullable TEXT, owned by the desktop. For a memo the phone
-- left to the desktop (`transcript_by = 'desktop_pending'`) with no `transcribe` job pending, it
-- holds the reason of the memo's most recently failed `transcribe` job (failed for good: its
-- attempts are spent, or the transcript stayed in the wrong script, which fails at once); NULL
-- otherwise. The rule is `jobs::DESKTOP_TRANSCRIBE_ERROR_RULE`, written out below word for word (a
-- test holds the two equal), and `jobs::refresh_desktop_transcribe_error` keeps it in step with
-- the job queue. Served on the pull and the push answer as `desktopTranscribeError`; a phone's
-- push never writes it.
--
-- `idx_sync_jobs_transcribe` (review S4) serves the rule's two lookups, here and on every live
-- refresh: a memo's pending transcribe job, and its latest failed one. Created before the backfill.
--
-- Backfill: every voice memo the rule gives a reason, trashed ones included (review S3: a memo
-- restored later is published by the restore's `modified_at`, and must carry its reason then).
-- A live one's `synced_at` moves above every watermark and strictly above now (review B1: a pull
-- answered in this same millisecond has `serverTime` = now, and the next pull asks for rows
-- strictly above it), one value per row, as migration 0022 does; a trashed one's stays. The
-- launch retry that runs after the Vault opens re-queues every ordinary failure and so clears
-- those again — the truth, as the desktop is trying again; a wrong-script failure stays.
-- `modified_at` is never touched. Now is ROUNDed, not truncated: `julianday` is whole milliseconds
-- underneath, and truncating its floating-point form can land one millisecond low.

ALTER TABLE objects ADD COLUMN desktop_transcribe_error TEXT;

CREATE INDEX idx_sync_jobs_transcribe ON sync_jobs(object_id, status, last_failed_at, id)
  WHERE job_type = 'transcribe';

WITH reasons AS MATERIALIZED (
  SELECT o.id AS id, o.deleted_at AS deleted_at,
         CASE WHEN o.type = 'voice_memo' AND o.transcript_by IS 'desktop_pending' AND NOT EXISTS (SELECT 1 FROM sync_jobs p WHERE p.job_type = 'transcribe' AND p.object_id = o.id AND p.status = 'pending') THEN (SELECT COALESCE(f.last_error, 'the reason was not recorded') FROM sync_jobs f WHERE f.job_type = 'transcribe' AND f.object_id = o.id AND f.status = 'failed' ORDER BY f.last_failed_at DESC, f.id DESC LIMIT 1) END AS reason
  FROM objects o
  WHERE o.type = 'voice_memo' AND o.transcript_by IS 'desktop_pending'
),
base AS MATERIALIZED (
  SELECT MAX(
           CAST(ROUND((julianday('now') - 2440587.5) * 86400000.0) AS INTEGER) + 1,
           (SELECT IFNULL(MAX(MAX(modified_at, synced_at)), 0) FROM objects) + 1
         ) AS w
),
ranked AS (
  SELECT id, reason, deleted_at, ROW_NUMBER() OVER (ORDER BY id) - 1 AS n
  FROM reasons
  WHERE reason IS NOT NULL
)
UPDATE objects
SET desktop_transcribe_error = ranked.reason,
    synced_at = CASE WHEN ranked.deleted_at IS NULL THEN (SELECT w FROM base) + ranked.n ELSE objects.synced_at END
FROM ranked
WHERE objects.id = ranked.id;
