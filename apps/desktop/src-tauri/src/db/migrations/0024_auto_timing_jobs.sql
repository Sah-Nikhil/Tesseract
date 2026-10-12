-- Migration 0024 — which memo-timing jobs the app queued itself (v0.31.33, ADR-0054
-- amended 2026-10-12). user_version 23 -> 24.
--
-- From v0.31.33 the desktop transcribes with timestamps off again and queues one
-- `segment_memo` job after each successful transcription, for that memo's timings. Those
-- jobs are not part of a run the user started from Settings: the run's progress bar must
-- not count them and its Cancel must not delete them. `sync_jobs.auto` says which they
-- are: 1 for a job queued after a desktop transcript, 0 for everything else (every
-- existing row, and every other job type).
--
-- A plain ADD COLUMN, no rebuild. **A later migration that rebuilds `sync_jobs` must carry
-- this column**, like `last_error` and `last_failed_at`.

ALTER TABLE sync_jobs ADD COLUMN auto INTEGER NOT NULL DEFAULT 0 CHECK (auto IN (0, 1));
