-- Migration 0011 — Quick Open (v0.20). user_version 10 -> 11.
--
-- Adds a user-ordered shelf of Collections to the Folder view's root state.
--
-- ============================================================================
-- Why this is NOT called `favorite`
-- ============================================================================
-- CONTEXT.md already spends three terms on "the user made a claim about this
-- thing": Pinning (Sync, leave this Object alone entirely), Filing (the user
-- chose this Object's Primary Collection) and Tag opt-out (never re-apply this
-- Tag to this Object). ADR-0024 exists precisely because two of those were the
-- same flag and shouldn't have been.
--
-- A fourth claim-word would read like a fifth thing Sync has to respect. Quick
-- Open is not a claim at all — it is about *access*: which Collections the user
-- wants one click away. It says nothing about Sync, and it is scoped to a
-- Collection, whereas all three terms above are scoped to an Object.
--
-- ============================================================================
-- The column
-- ============================================================================
-- NULL          = not on the shelf (the default for every existing row, and for
--                 every Collection Sync ever creates)
-- 0, 1, 2, ...  = position on the shelf, DENSE and 0-based
--
-- Dense is an invariant, not a convenience. `set_collection_quick_open(.., false)`,
-- `delete_collection_core` and `merge_collections_core` all remove a row from the
-- middle of the sequence, and each one re-densifies the survivors
-- (`commands::canvas::densified`). A sparse rank would still *sort* correctly, so
-- nothing would look broken — which is exactly why the invariant is asserted in
-- tests rather than trusted: the drag-reorder path rewrites 0..n wholesale and
-- would quietly paper over a gap on the next drag.
--
-- Plain ADD COLUMN: no table rebuild, so the implicit-DELETE/ON DELETE CASCADE
-- trap documented in 0007_custom_canvas.sql's header does not apply here.
--
-- Mobile deliberately does not get this. apps/mobile/src/db/index.ts has no
-- `collections` table at all — Quick Open is a desktop Folder-view affordance.

ALTER TABLE collections ADD COLUMN quick_open_rank INTEGER;

-- Sorting the shelf is the only read: `WHERE quick_open_rank IS NOT NULL
-- ORDER BY quick_open_rank`. Partial so the index holds only shelf members
-- (a handful) rather than one entry per Collection.
CREATE INDEX IF NOT EXISTS idx_collections_quick_open
  ON collections(quick_open_rank)
  WHERE quick_open_rank IS NOT NULL;
