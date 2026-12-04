-- Migration 0025 — note version history (v0.35, ADR-0055). user_version 24 -> 25.
--
-- Every `note` Object keeps earlier versions of its content here, written by the Rust
-- core (`commands::versions`), never by the UI. The phone stores none and reads them over
-- `GET /objects/:id/versions` while paired (contract in `packages/shared/src/api.ts`).
--
-- `ON DELETE CASCADE`: purging a Note from the Trash takes its history with it. Moving it
-- to the Trash (`deleted_at`) keeps it. The cascade only fires while `PRAGMA foreign_keys`
-- is on, which `db::open` sets on every connection.
--
-- **Merge order.** The unmerged `v0.32-iroh-prototype` branch also has a migration 0025
-- (`0025_device_keys.sql`). Whichever branch merges second renumbers its file to the next
-- free number first (ADR-0055, Consequences).
--
-- A new table, no rebuild: nothing existing changes.

CREATE TABLE object_versions (
  id             TEXT PRIMARY KEY,          -- UUIDv7
  object_id      TEXT NOT NULL REFERENCES objects(id) ON DELETE CASCADE,
  title          TEXT,
  content        TEXT NOT NULL,
  content_format TEXT NOT NULL CHECK (content_format IN ('tiptap','markdown')),
  source         TEXT NOT NULL CHECK (source IN ('desktop','phone','restore')),
  byte_len       INTEGER NOT NULL,
  created_at     INTEGER NOT NULL,          -- Unix ms
  -- v0.36 (ADR-0055 Amendment 5): 1 = desktop typing a refused save couldn't write, kept so
  -- nothing is lost; never the note's stored body. Duplicate checks and the 5-minute window
  -- skip these rows; History labels them "Unsaved typing". (`versions::ensure_draft_column`
  -- adds it to a Vault copy that ran this migration before the column existed.)
  is_draft       INTEGER NOT NULL DEFAULT 0 CHECK (is_draft IN (0, 1))
);

CREATE INDEX idx_object_versions_object ON object_versions(object_id, created_at DESC);

-- v0.35 review: who wrote a Note's current `content` — 'desktop' or 'phone' — so a
-- checkpoint taken when the user leaves the Note labels the version by its writer (a phone
-- edit that arrived inside the 5-minute window is not "Desktop" just because the desktop
-- recorded it). Set by every Note content writer; NULL on rows written before v0.35, read as
-- 'desktop'. Desktop only: never sent to or stored on the phone. A plain ADD COLUMN.
ALTER TABLE objects ADD COLUMN content_source TEXT CHECK (content_source IN ('desktop','phone'));

-- v0.35 Amendment 3 (ADR-0055, 2026-11-18): markdown Notes whose wikilink edges still need
-- reconciling with the editor's own parser, which only the desktop UI has. Rust writes a row
-- in the same transaction as a body change it can't reconcile itself (a restore of a
-- markdown version, a phone edit of a markdown Note); the desktop drains the list and deletes
-- a row only after a reconcile that matched the Note's current body
-- (`relationships::reconcile_pending_links`). Purging the Note takes its row.
CREATE TABLE pending_link_reconciles (
  object_id TEXT PRIMARY KEY REFERENCES objects(id) ON DELETE CASCADE,
  queued_at INTEGER NOT NULL   -- Unix ms, the latest body change that queued it
);
