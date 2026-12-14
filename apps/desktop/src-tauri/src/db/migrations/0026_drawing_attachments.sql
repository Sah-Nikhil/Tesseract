-- Migration 0026 — a Canvas Drawing's picture and its photos (v0.39, ADR-0057).
-- user_version 25 -> 26.
--
-- Two nullable columns on `attachments`, both NULL for every attachment that existed
-- before, and for every attachment that isn't a drawing's:
--
-- - `rendered_from`: set only on a drawing's **picture**, the PNG the desktop renders from
--   the drawing (Excalidraw's export) so the captioning model can read it. It holds the
--   drawing's shape fingerprint (`drawing::drawing_fingerprint`) the picture was made from,
--   so a drawing whose fingerprint differs needs a new picture. The picture's reading (the
--   captioning model's `Words:` / `Shows:` reply) is its `extracted_text`. One per drawing:
--   a new picture replaces the old row and its file (`commands::drawings`).
-- - `drawing_file_id`: set only on a **photo dropped into a drawing**, Excalidraw's
--   `fileId` for it. The drawing's `content` keeps only the `image` element that points at
--   it; the bytes live here, never as base64 inside `content`.
--
-- Both are desktop-only: the phone's pull never carries attachment columns.
--
-- **Merge order.** The unmerged `v0.32-iroh-prototype` branch also has a migration 0025
-- (`0025_device_keys.sql`); whichever merges second renumbers its files to the next free
-- numbers (ADR-0055, Consequences). The one-time drawing pass below is tied to this
-- migration's number in `db::apply_migration` and moves with it.
--
-- Plain ADD COLUMNs and two partial indexes, no rebuild. In the same transaction, after this
-- file, `db::apply_migration` runs `drawings::resummarise_drawings` (Rust): every live drawing's
-- JSON-made `ai_title`/`ai_summary` cleared (with `synced_at` moved) and `title_summary`
-- queued. A failure there rolls the whole migration back, so it runs again at the next open.

ALTER TABLE attachments ADD COLUMN rendered_from TEXT;
ALTER TABLE attachments ADD COLUMN drawing_file_id TEXT;

-- One stored photo per Excalidraw fileId per drawing; a second save of the same id is a no-op.
CREATE UNIQUE INDEX idx_attachments_drawing_file
  ON attachments(object_id, drawing_file_id) WHERE drawing_file_id IS NOT NULL;

-- One picture per drawing.
CREATE UNIQUE INDEX idx_attachments_drawing_picture
  ON attachments(object_id) WHERE rendered_from IS NOT NULL;

-- Fix rounds 2 and 4 (reviews R5, F7): what a drawing's AI title and summary were made from —
-- `reading:<fingerprint>` (a picture's reading, with any typed words), `words` (typed words, no
-- reading) or NULL (the title alone, and every other type). When that source no longer belongs
-- to the drawing as it is now (erased, a different scene, or its typed words gone),
-- `jobs::sync_drawing_summary` clears the machine-made title and summary and queues a new one;
-- an Undo back to a read scene queues one from the reading again. Desktop only, never pulled.
ALTER TABLE objects ADD COLUMN ai_source TEXT;

-- Fix round 3 (review F6, F11): the revision of the work a job's `attempts` were spent on — the
-- hash of an `embed_text`/`title_summary` input, or the picture id of a drawing's `caption`.
-- A claim at a different revision starts a fresh budget (`jobs::begin_attempt`); an attempt
-- whose revision changed before it finished is neither charged nor finished (`jobs::settle`).
-- A rebuild of `sync_jobs` must carry it, like `auto` and `last_error`.
ALTER TABLE sync_jobs ADD COLUMN attempt_rev TEXT;

-- Fix round 3 (review F15): the startup picture list pages live drawings by id. Without this the
-- page query searched `idx_objects_type` and sorted every drawing id in a temp B-tree per page.
CREATE INDEX idx_objects_live_drawings ON objects(id)
  WHERE type = 'canvas_drawing' AND deleted_at IS NULL;
