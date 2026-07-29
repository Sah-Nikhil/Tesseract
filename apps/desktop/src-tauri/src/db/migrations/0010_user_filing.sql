-- Migration 0010 — User filing vs. Sync exclusion (v0.19.4). user_version 9 -> 10.
--
-- Finishes the split 0009 started. 0009 separated a card's POSITION inside a box
-- (`box_placed`) from `pinned`. This one separates a card's MEMBERSHIP from it too,
-- leaving `pinned` with exactly one meaning.
--
-- ============================================================================
-- The bug
-- ============================================================================
-- `pinned` carried two claims at once:
--   (a) "the user owns this Object's Collection — Sync must not re-file it"
--   (b) "Sync is banned from this Object entirely — no re-file, no tag suggestions,
--        no re-layout"
--
-- Every manual gesture set it, so every manual gesture bought (b) when the user
-- only meant (a). Three consequences, all reported:
--
--   1. Dragging a card OUT of a box called `assign_to_collection_core(id, None)`,
--      which set `pinned = 1` with `primary_collection_id = NULL`. The card was now
--      in no box AND invisible to Sync — permanently. "Pin here" became the only
--      state anything could reach, which is what made it useless as a distinct
--      control.
--   2. Adding or removing a single tag set `pinned = 1`. Curating tags — the most
--      ordinary thing a user does — silently opted the Object out of AI filing.
--   3. Neither was reversible except by finding the Object and un-pinning it by
--      hand, which requires knowing it happened.
--
-- ============================================================================
-- The three columns after this migration
-- ============================================================================
--   `pinned`         — the user pressed Pin (right-click / Inspector). Sync ignores
--                      this Object completely: never re-filed, never re-gridded,
--                      excluded from tag-suggestion candidates. The ONLY writer is
--                      `set_pinned`.
--   `filed_by_user`  — the user put this Object in this Collection by hand (drag
--                      into a box, Folders move, File as Collection, import review).
--                      Sync must not change its `primary_collection_id`. Everything
--                      else about Sync still applies: it feeds centroids, it still
--                      gets tag-suggestion Insights, and the box still arranges it.
--                      Cleared the moment the Object leaves that Collection, which
--                      is what hands it back to Sync.
--   `box_placed`     — unchanged from 0009: the user claimed this card's exact spot
--                      inside its box. Written only by `set_pinned`.
--
-- Orthogonal on purpose. `filed_by_user = 1, pinned = 0` is the normal hand-filed
-- card and is precisely the state the old single flag could not express.
--
-- ============================================================================
-- Backfill: `pinned = box_placed` is not a typo
-- ============================================================================
-- Since 0009, `box_placed` has had exactly one writer — `set_pinned` — and
-- `set_pinned` has exactly one caller, the user pressing Pin. So `box_placed = 1`
-- is the only durable record in the schema of "this Object was explicitly pinned by
-- a human", as opposed to pinned as a side effect of filing or tagging. Copying it
-- back over `pinned` reconstructs the new, narrow meaning from existing data:
--
--   * explicitly pinned card      -> box_placed 1 -> stays pinned. Preserved.
--   * card dropped into a box     -> box_placed 0 -> unpinned, filed_by_user 1.
--                                    Still in its box, Sync can't move it out, but
--                                    it is visible to Sync again.
--   * card pinned by a tag edit   -> box_placed 0 -> unpinned. Rejoins Sync.
--   * card dragged out of a box   -> box_placed 0, no collection -> unpinned and
--                                    unfiled. Fully Sync-managed again. This is the
--                                    stuck "pinned-loose" population, and freeing it
--                                    is a deliberate answer to "unpin them", not a
--                                    side effect.
--
-- The one accepted loss: an Object the user explicitly pinned while it sat loose on
-- the Inbox *before* 0009 existed has no `box_placed` record to recover, so it
-- un-pins here. It rejoins Sync and can be re-pinned; nothing is deleted and no card
-- moves canvas position as a result of this migration.
--
-- ============================================================================
-- `object_tag_optouts` — why removals need a record
-- ============================================================================
-- Once a tag edit stops pinning, an Object the user just took `#ferrari` off is a
-- normal Sync candidate again, and the next tag-suggestion pass is free to put
-- `#ferrari` straight back. That loop is worse than the pin it replaces. So a
-- removal is remembered: `remove_tag` writes an opt-out row, and every AI-sourced
-- tag write (`source = 'ai'`) skips a tag the user has removed from that Object.
-- Adding the tag back by hand deletes the opt-out — the user changed their mind,
-- and the AI is allowed an opinion again.
--
-- Scoped per (object, tag), not per tag: removing `#ferrari` from one note says
-- nothing about the next one. Approving a tag Insight also clears the opt-out —
-- that is an explicit user yes, and Insights never write without one (ADR-0003).
--
-- ============================================================================
-- Cheap, like 0008 and 0009
-- ============================================================================
-- ADD COLUMN with a NOT NULL DEFAULT rewrites no rows; CREATE TABLE touches nothing
-- existing. No DROP, so none of 0007's implicit-cascade hazards apply.

ALTER TABLE objects ADD COLUMN filed_by_user INTEGER NOT NULL DEFAULT 0;

-- Every Object currently pinned AND in a Collection was pinned *by* being filed
-- there (that was the only way to get both), so its membership is the user's.
UPDATE objects SET filed_by_user = 1 WHERE pinned = 1 AND primary_collection_id IS NOT NULL;

-- Narrow `pinned` to its new meaning. See "Backfill" above.
UPDATE objects SET pinned = box_placed WHERE pinned <> box_placed;

CREATE TABLE object_tag_optouts (
    object_id  TEXT    NOT NULL REFERENCES objects(id) ON DELETE CASCADE,
    tag_id     TEXT    NOT NULL REFERENCES tags(id)    ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (object_id, tag_id)
);

CREATE INDEX idx_tag_optouts_object ON object_tag_optouts(object_id);

-- ============================================================================
-- `collections.suggest_tags` — the per-box off switch
-- ============================================================================
-- Global default lives in `VaultConfig.suggest_tags_for_filed`; this is the
-- per-Collection override, so one noisy box can be silenced without turning tag
-- suggestions off for the whole Vault. Defaults ON, matching today's behaviour for
-- every Collection that already exists.
--
-- Note this is a narrower control than it looks: `TAG_SPARSE_THRESHOLD = 2` already
-- means only Objects with fewer than 2 tags are ever candidates. Turning this off
-- silences the remaining 0-and-1-tag cases for that box.
ALTER TABLE collections ADD COLUMN suggest_tags INTEGER NOT NULL DEFAULT 1;
