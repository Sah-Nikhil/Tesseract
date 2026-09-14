-- Migration 0017 — a phone reports its own sync state (v0.27, ADR-0042).
-- user_version 16 -> 17.
--
-- ============================================================================
-- Why the desktop stores this instead of working it out
-- ============================================================================
-- Before this migration the only device-facing fact on the desktop was
-- `last_seen_at`, written from the auth middleware and throttled to once a
-- minute. It says "some authenticated request arrived" and nothing more: a
-- pull, a push, an attachment upload and a bare `/health` probe are
-- indistinguishable in it, and none of them can see the phone's own push queue,
-- which is the thing the user is actually asking about when they ask whether
-- the phone is synced.
--
-- Only the phone knows how many rows it still has to send. So the phone sends
-- it, at the end of every sync run, through `POST /devices/me/sync-report`, and
-- these four columns are where it lands.
--
-- ============================================================================
-- NULL is a third thing, and the UI depends on it
-- ============================================================================
-- All four are nullable with no backfill, so a device paired before v0.27 keeps
-- working and simply reports nothing until it next syncs. NULL therefore means
-- **has never reported**, which must render as "never synced" and NOT as a
-- failure -- a phone that has told us nothing has not told us it is broken.
-- `last_sync_status` is 'ok' on a clean run, or the phone's own error string;
-- `record_sync_report` truncates it to 500 chars and floors the two counts at
-- zero, because it is all remote text and remote numbers on their way into the
-- desktop's UI. Those guards live in the writer rather than in the axum handler:
-- the HTTP layer is untested by policy, so a rule written there is a rule with no
-- test.
--
-- Not stored here: whether the phone is connected *right now*. That is the
-- parked long-poll on `GET /devices/me/commands`, which lives in memory in
-- `server::presence` for the same reason `pairing_code` does -- a connection
-- that survived a restart would be a connection to nothing.

ALTER TABLE devices ADD COLUMN last_sync_at INTEGER;
ALTER TABLE devices ADD COLUMN last_sync_status TEXT;
ALTER TABLE devices ADD COLUMN pending_objects INTEGER;
ALTER TABLE devices ADD COLUMN pending_attachments INTEGER;
