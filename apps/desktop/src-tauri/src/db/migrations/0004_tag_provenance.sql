-- v0.14: tag provenance for the per-Collection re-tag action (D7).
-- Plain ADD COLUMN (constant default + CHECK allowed); no rebuild — unlike
-- 0003, no existing CHECK changes. Pre-v0.14 rows default 'user' deliberately:
-- indistinguishable provenance is treated as human-owned, never stripped.
ALTER TABLE object_tags ADD COLUMN source TEXT NOT NULL DEFAULT 'user'
  CHECK (source IN ('user','import','ai'));
