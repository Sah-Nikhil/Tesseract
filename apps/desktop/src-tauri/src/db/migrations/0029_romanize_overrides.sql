-- Migration 0029 — personal romanizations (v0.37.1 round 3, ADR-0060 2026-12-12 amendment).
-- user_version 28 -> 29.
--
-- `romanize_overrides`: a Devanagari word (normalised like the romanizer's word list: nukta
-- letters decomposed, joiners dropped) and the Latin spelling the user corrected it to, learned
-- from a hand edit of a derived Latin transcript ("टेलीविजन" -> "television";
-- `ai::romanize::learn_romanizations`). Applied by every derivation on both devices, before the
-- word list and the rules. Synced through the desktop: `GET` / `PUT /romanize-overrides`, the
-- newer `updated_at` (epoch ms) winning per word. The phone has its own copy (mobile
-- MIGRATION_19).

CREATE TABLE romanize_overrides (
  word       TEXT PRIMARY KEY,
  latin      TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
