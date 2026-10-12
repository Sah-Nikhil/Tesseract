-- Migration 0022 — every tagged Object rides the phone's next pull once (v0.31.30, ADR-0053).
-- user_version 21 -> 22.
--
-- Until v0.31.30 no writer of `object_tags` moved a pull clock (Sync's tag pass, re-tag jobs,
-- a hand-added or removed tag, a tag merge), so a paired phone holds each Object's tags as
-- they were when that row was last pulled. From v0.31.30 every such writer moves `synced_at`
-- (ADR-0053), which fixes changes made from now on and nothing already stale. This repairs
-- those: it moves the watermark of every live Object that carries a tag, or that once had one
-- removed by hand (an opt-out row), so every paired phone re-pulls them on its next sync and
-- `upsertFromServer` replaces their links. No phone change: a phone on an older build re-pulls
-- them the same way.
--
-- ADR-0028 D2 kept migration 0012 from backfilling so no phone re-downloads the Vault; this
-- one does so on purpose, for tagged Objects only (ADR-0053 amends that stance for tag links).
-- The cost is one re-pull of those rows: a few hundred on the real Vault, a page or two.
--
-- The value follows `next_watermark`'s rule, so no pull can step over it:
--   * it starts above every watermark in the table and at or above now (the phone's stored
--     cursor is a `serverTime` the desktop handed out, so it is at most now), so every phone
--     sees these rows as new;
--   * each row gets its own value, base + its rank by id, so there is no tie for a pull to
--     page through, even for a phone build that predates the `(watermark, id)` cursor.
-- The values can run a few hundred milliseconds ahead of the clock. That is ADR-0028 D3's safe
-- direction: those rows ride one extra pull. Trashed Objects are left alone; the phone already
-- holds their tombstones. `modified_at` is never touched: nothing is re-dated on the desktop.
--
-- `julianday('now')` is fixed for the whole statement. The base is MATERIALIZED, so it is read
-- once, before any row moves.

WITH base AS MATERIALIZED (
  SELECT MAX(
           CAST((julianday('now') - 2440587.5) * 86400000.0 AS INTEGER),
           (SELECT IFNULL(MAX(MAX(modified_at, synced_at)), 0) FROM objects) + 1
         ) AS w
),
ranked AS (
  SELECT o.id, ROW_NUMBER() OVER (ORDER BY o.id) - 1 AS n
  FROM objects o
  WHERE o.deleted_at IS NULL
    AND (EXISTS (SELECT 1 FROM object_tags ot WHERE ot.object_id = o.id)
         OR EXISTS (SELECT 1 FROM object_tag_optouts x WHERE x.object_id = o.id))
)
UPDATE objects
SET synced_at = (SELECT w FROM base) + ranked.n
FROM ranked
WHERE objects.id = ranked.id;
