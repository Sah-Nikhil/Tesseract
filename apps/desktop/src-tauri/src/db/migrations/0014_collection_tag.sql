-- Migration 0014 — A Collection's name becomes a Tag on what it holds (v0.20.6).
-- user_version 13 -> 14. See ADR-0031.
--
-- ============================================================================
-- What this is for
-- ============================================================================
-- Filing an Object into a Collection said nothing to the Tag vocabulary. So a note
-- dragged into the "Formula 1" box was findable by Collection and not by Tag, and
-- every Tag-shaped surface — FilterBar's Tag chip on Search and Timeline, the Tags
-- tab, mobile's tag filters — was blind to a filing decision the user had already
-- made by hand. `Collection Tag` (CONTEXT.md) closes that: filing stamps the
-- Collection's name onto the Object as an ordinary `source='user'` Tag.
--
-- Ordinary is the operative word. There is no new column and no new provenance
-- value: a Collection Tag is indistinguishable from one typed by hand the moment
-- it exists, which is what lets every existing reader — merge, rename, strip,
-- opt-out, the mobile pull — keep working with no knowledge of this feature.
--
-- ============================================================================
-- Part 1 — `insights.kind` gains 'collection_tag'
-- ============================================================================
-- Sync files Objects too, and Sync filing must NOT stamp a Tag directly (ADR-0031):
-- it proposes, via an Insight the user approves or dismisses. That needs a new kind,
-- and SQLite cannot ALTER a CHECK constraint, so `insights` is rebuilt exactly as
-- 0003 rebuilt it. No FK references `insights` and no trigger touches it, so a plain
-- copy/drop/rename is safe — this is the one table in the schema for which that is
-- true, and 0007's implicit-cascade hazard does not apply.
CREATE TABLE insights_new (
  id         TEXT PRIMARY KEY,
  kind       TEXT NOT NULL CHECK (kind IN ('duplicate','relationship_suggestion',
               'collection_suggestion','tag_duplicate','import_placement',
               'collection_tag')),
  payload    TEXT NOT NULL,
  dedupe_key TEXT NOT NULL UNIQUE,
  status     TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','dismissed')),
  created_at INTEGER NOT NULL
);
INSERT INTO insights_new SELECT id, kind, payload, dedupe_key, status, created_at FROM insights;
DROP TABLE insights;
ALTER TABLE insights_new RENAME TO insights;

-- ============================================================================
-- Part 2 — the one-time backfill
-- ============================================================================
-- Without this the feature only helps Objects filed from today onward, and the Vault
-- the user actually has stays unfilterable by the Collections they already built.
--
-- Deliberately scoped to `primary_collection_id IS NOT NULL` regardless of
-- `filed_by_user` — the backfill is a one-time reconciliation of state that already
-- exists, not a re-litigation of who filed it. The user/Sync split (direct stamp vs.
-- Insight) governs what happens from now on; every membership standing at upgrade
-- time is treated as settled, because it is: it survived every Sync pass since it
-- was made.
--
-- Three rules it inherits rather than reinvents:
--   * `object_tag_optouts` wins. A Tag the user removed from an Object is never put
--     back by a filing, and an upgrade is not an exception (ADR-0031).
--   * Names normalize exactly as `commands::tags::normalize` does — trim + lowercase.
--     Spelled here as `lower(trim(...))`; a divergence would create a second tag row
--     differing only in case, which `tags.name UNIQUE` would then reject at runtime.
--   * A Collection whose name normalizes to empty gets no Tag at all.

-- Snapshot the pairs BEFORE writing any of them, so Part 3 can bump exactly the rows
-- that gained something. Reading it back after the INSERT could not distinguish a row
-- this migration tagged from one that already carried the Tag by hand.
CREATE TEMP TABLE collection_tag_backfill AS
SELECT o.id AS object_id, t.id AS tag_id
FROM objects o
JOIN collections c ON c.id = o.primary_collection_id
JOIN tags t ON t.name = lower(trim(c.name))
WHERE o.deleted_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM object_tags ot
                  WHERE ot.object_id = o.id AND ot.tag_id = t.id)
  AND NOT EXISTS (SELECT 1 FROM object_tag_optouts x
                  WHERE x.object_id = o.id AND x.tag_id = t.id);

-- A Collection name that is not yet a Tag needs its `tags` row first. `hex(randomblob(16))`
-- stands in for the UUIDv7 the Rust path uses: nothing reads a tag id as a timestamp,
-- and the column only has to be unique. Restricted to Collections that actually hold
-- something — an empty Collection contributes no Tag, matching the runtime rule that
-- only a filing creates one.
INSERT INTO tags (id, name)
SELECT lower(hex(randomblob(16))), n.name FROM (
  SELECT DISTINCT lower(trim(c.name)) AS name
  FROM collections c
  JOIN objects o ON o.primary_collection_id = c.id AND o.deleted_at IS NULL
) n
WHERE n.name <> ''
  AND NOT EXISTS (SELECT 1 FROM tags t WHERE t.name = n.name);

-- The snapshot above could only see Collection names that were ALREADY Tags, so
-- re-run it now that the missing `tags` rows exist. `INSERT OR IGNORE` into the temp
-- table is not available (no unique index on it), hence the NOT EXISTS against itself.
INSERT INTO collection_tag_backfill (object_id, tag_id)
SELECT o.id, t.id
FROM objects o
JOIN collections c ON c.id = o.primary_collection_id
JOIN tags t ON t.name = lower(trim(c.name))
WHERE o.deleted_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM object_tags ot
                  WHERE ot.object_id = o.id AND ot.tag_id = t.id)
  AND NOT EXISTS (SELECT 1 FROM object_tag_optouts x
                  WHERE x.object_id = o.id AND x.tag_id = t.id)
  AND NOT EXISTS (SELECT 1 FROM collection_tag_backfill b
                  WHERE b.object_id = o.id AND b.tag_id = t.id);

INSERT INTO object_tags (object_id, tag_id, source)
SELECT object_id, tag_id, 'user' FROM collection_tag_backfill;

-- ============================================================================
-- Part 3 — the phone has to hear about it
-- ============================================================================
-- Tags ride the pull: `list_since_core` attaches them to every row it returns. A
-- backfill that wrote Tags without moving a clock would be invisible to the phone
-- forever — the exact failure mode ADR-0028 exists to describe. So this is a
-- `synced_at` bump (mobile-visible state changed, content did not), never
-- `modified_at`, which would re-date these rows in the Timeline, Notes, Recent and
-- Search on first launch after upgrade.
--
-- Each row gets a DISTINCT watermark rather than one shared value. The composite
-- (watermark, id) cursor added in 0012 would survive a tie, but a phone build that
-- sends no `sinceId` still pages on a strictly-exclusive `since`, and a tied group
-- split across a page boundary loses its remainder permanently. The correlated
-- COUNT(*) is O(n^2) over rows-that-gained-a-Tag only, which runs once, on a
-- personal Vault, during an upgrade.
CREATE TEMP TABLE collection_tag_wm AS
SELECT COALESCE(MAX(MAX(modified_at, synced_at)), 0) AS wm FROM objects;

UPDATE objects
SET synced_at = (SELECT wm FROM collection_tag_wm)
  + (SELECT COUNT(*) FROM collection_tag_backfill b WHERE b.object_id <= objects.id)
WHERE id IN (SELECT object_id FROM collection_tag_backfill);

DROP TABLE collection_tag_backfill;
DROP TABLE collection_tag_wm;
