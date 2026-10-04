-- Migration 0021 — the text the tag pass last asked the model about (v0.31.26, ADR-0052).
-- user_version 20 -> 21.
--
-- Sync's tag pass took every Object with fewer than 2 AI tags, newest first, 40 per Sync: the
-- same 40 every time (about 5½ minutes), older ones never reached, and each re-ask could add or
-- change a tag a Rebuild had just chosen (2026-10-04 re-tag run: a Sync re-tagged 14 Objects
-- the run had just finished). This column holds the `embedded_hash` the pass last asked the
-- model about. Sync skips an Object while the two are equal; an edit re-embeds the Object,
-- which changes `embedded_hash`, so it is asked again. Written whenever the model answered for
-- the Object, whatever it picked (none included); never on a model error. Re-tag jobs ignore
-- it and write it.
--
-- Plain ADD COLUMN, nullable, no backfill on purpose: after the upgrade every sparse Object is
-- asked once more, 40 per Sync, the oldest reached in turn, then left alone. Desktop only: not
-- in `commands::objects::COLS`, the HTTP API or the phone's schema, so nothing reaches the
-- phone. Mobile: none.

ALTER TABLE objects ADD COLUMN ai_tags_seen_hash TEXT;
