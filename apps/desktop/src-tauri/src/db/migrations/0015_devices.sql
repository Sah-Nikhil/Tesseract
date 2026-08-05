-- Migration 0015 — A paired phone is a row, not a shared secret (v0.21).
-- user_version 14 -> 15. See ADR-0032.
--
-- ============================================================================
-- What this is for
-- ============================================================================
-- Until now "is this request allowed?" was one string compared against one string:
-- `config.json`'s `api_token`, minted once and handed out inside the pairing QR.
-- The server therefore had no notion of a device at all. It could not count phones,
-- name them, tell two apart, or revoke one without revoking every one — and because
-- the QR carried the token itself, *seeing* the pairing screen was equivalent to
-- scanning it, permanently.
--
-- This table is the identity that all of that was missing. One row per phone that
-- has been approved on the desktop; the credential it presents is per-row and
-- individually revocable.
--
-- ============================================================================
-- Why the token is stored hashed
-- ============================================================================
-- `token_hash` is the sha256 of the bearer token, hex-encoded, and the plaintext is
-- returned to the phone exactly once — at the end of `POST /pair` — and never stored
-- here. Being able to *verify* a token is all the server needs; being able to *read*
-- one back is a capability with no caller, so it isn't kept.
--
-- Be clear about what that does and does not buy, because it is easy to over-read:
-- it protects the database at rest. It does nothing for the wire, where the token
-- still travels in cleartext on the local-network fallback (v0.22 closes that; see
-- `docs/plans/v0.21-device-pairing.md` § Follow-on). `token_prefix` exists only so
-- the Settings list can show which credential a row refers to without holding it.
--
-- ============================================================================
-- Notes for whoever adds the next column
-- ============================================================================
--   * `revoked_at` is a tombstone, not a delete. The row survives revocation so the
--     device list can still explain what happened to a phone that stopped syncing,
--     and so a re-pair mints a genuinely new identity instead of resurrecting one.
--     Every auth lookup must therefore carry `revoked_at IS NULL` — a query that
--     forgets it silently un-revokes every device ever removed.
--   * `last_seen_at` is written from the auth middleware, i.e. on the hot path of
--     every sync page, and is throttled to at most one write per minute per device
--     (`commands`/`pairing` side, not enforceable here). Treat it as approximate.
--   * There are no FKs into or out of this table, and nothing is rebuilt, so 0007's
--     implicit-cascade hazard does not apply. It still runs through the same
--     `run_migrations_to` guard as every other migration.
--   * `config.json`'s `api_token` is NOT dropped here — it is a file, not a table.
--     The field leaves `VaultConfig` in the same release, so the stale key is ignored
--     on the next read and gone from disk on the next write. Every phone paired
--     before this release stops authenticating at that moment, deliberately.
CREATE TABLE devices (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  platform      TEXT NOT NULL,
  token_hash    TEXT NOT NULL UNIQUE,
  token_prefix  TEXT NOT NULL,
  created_at    INTEGER NOT NULL,
  last_seen_at  INTEGER,
  revoked_at    INTEGER
);

-- Every authenticated request is a lookup by this column.
CREATE INDEX idx_devices_token_hash ON devices(token_hash);
