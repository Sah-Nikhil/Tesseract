-- Migration 0008 — Bookmark comments (v0.18.2). user_version 7 -> 8.
--
-- A Bookmark's comment is the user's own observation about the link ("the pit-stop
-- maths in §3 is the interesting bit"). It is NOT the title, and v0.18.1 storing it
-- in `objects.title` was wrong: a title is a name, a comment is a remark about the
-- thing, and the two must be able to coexist and be displayed side by side.
--
-- `objects.content` was never available for it either — for a Bookmark that column
-- IS the URL, which `openUrl` depends on in both apps.
--
-- ============================================================================
-- Why this one is cheap, unlike 0007
-- ============================================================================
-- 0007 was expensive because it REBUILT `objects` — a 22-column table with 8 FK
-- dependants, 4 indexes and 3 triggers feeding a rowid-keyed external-content FTS
-- index — which is what made `DROP TABLE`'s implicit cascade so dangerous (see that
-- file's header, and the runner fix it forced).
--
-- This migration only CREATEs a new table. No rebuild, no cascade risk, no FTS
-- interaction, no trigger recreation. The runner's `foreign_keys = OFF` + a
-- `foreign_key_check` gate still wrap it, but there is nothing here for them to
-- catch. A future `og:description` (deferred in v0.17.2 / ADR-0022) is likewise a
-- one-line `ALTER TABLE ... ADD COLUMN` on this table, not another rebuild — which
-- is exactly why it is a table rather than a column on `objects`.
--
-- Follows the established per-type extension-table pattern: `object_ext_task`,
-- `object_ext_contact`, `object_ext_canvas`. Same `object_id PRIMARY KEY` +
-- `ON DELETE CASCADE` shape, so Trash-purge (`purge_one`'s `DELETE FROM objects`)
-- cleans it up with no new code, and a restore keeps the comment.

CREATE TABLE IF NOT EXISTS object_ext_bookmark (
  object_id  TEXT PRIMARY KEY REFERENCES objects(id) ON DELETE CASCADE,
  -- User-authored. Deliberately NOT populated by any AI or fetch pass: the link
  -- preview job (v0.17.2) writes `ai_title` and never touches this row, so a
  -- refresh can never overwrite something you wrote.
  comment    TEXT
);
