-- Migration 0036: what a found Relationship says, for the lines on the Inbox (v0.44).
-- user_version 35 -> 36.
--
-- Four nullable columns, copied from the approved `relationship_suggestion` Insight's payload:
--   strength  'strong' | 'medium' | 'weak'
--   one_way   1: from -> to only; 0: both ways, or the direction isn't known
--   kind      one or two words for the line ("Money", "Led to")
--   reason    one sentence
-- NULL is every existing row and every Relationship made by hand: the desktop then draws it strong,
-- with the word and the direction its `type` has. They stay on the desktop: no route the phone
-- calls sends them (`models::Relationship` has none of them).
--
-- Plain ADD COLUMNs: no rebuild, no backfill.

ALTER TABLE relationships ADD COLUMN strength TEXT CHECK (strength IN ('strong','medium','weak'));
ALTER TABLE relationships ADD COLUMN one_way INTEGER CHECK (one_way IN (0,1));
ALTER TABLE relationships ADD COLUMN kind TEXT;
ALTER TABLE relationships ADD COLUMN reason TEXT;
