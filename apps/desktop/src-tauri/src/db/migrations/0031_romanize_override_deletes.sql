-- Migration 0031 — deleting a learned spelling (v0.37.1 round 6, ADR-0060 2026-12-13 amendment).
-- user_version 30 -> 31.
--
-- `deleted = 1` marks a spelling the user deleted in Settings (either device). It stays as a
-- tombstone so the delete syncs: `GET` / `PUT /romanize-overrides` carry it, and per word the
-- newer `updated_at` wins whether it is a spelling or a delete. Derivations read only rows with
-- `deleted = 0`. The phone has its own copy (mobile MIGRATION_21).

ALTER TABLE romanize_overrides ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0;
