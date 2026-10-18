-- Migration 0025 — a device is its token AND its key (v0.32 D2, ADR-0055).
-- user_version 24 -> 25.
--
-- ============================================================================
-- What changes
-- ============================================================================
-- From v0.32 the phone reaches the desktop only over iroh, and every connection
-- proves an Ed25519 key during the QUIC handshake. `endpoint_id` records the key
-- the phone paired with (the `EndpointId`'s Display form). `auth_middleware`
-- then requires all three of: the token's hash matches, `endpoint_id` equals the
-- connection's key, and `revoked_at IS NULL`. A stolen token is useless without
-- the phone's key, and a stolen key is useless without the token.
--
-- ============================================================================
-- Why a partial index and not a UNIQUE column
-- ============================================================================
-- SQLite can't add a UNIQUE column with ALTER TABLE, and a full unique
-- constraint would stop a revoked phone pairing again with the same stable key
-- (its old row keeps the key as a tombstone). Uniqueness only has to hold among
-- live rows, so the index covers exactly those. **A partial index only covers
-- the rows in its WHERE** (src-tauri/CLAUDE.md): un-revoking a row would have to
-- be written as if the index applied to it.
--
-- ============================================================================
-- Every paired phone must re-pair
-- ============================================================================
-- A row paired before v0.32 has no key, and there is no way to learn the right
-- one: the first key to present the old token could be anybody holding it. So
-- every live row is revoked here, dated now (epoch ms, like every other column
-- in this table). Rows already revoked keep their own date. The phone notices
-- from its stored pairing's shape (v0.32 D12) and explains the re-pair, rather
-- than reporting the desktop unreachable.

ALTER TABLE devices ADD COLUMN endpoint_id TEXT;

CREATE UNIQUE INDEX idx_devices_live_endpoint ON devices(endpoint_id)
  WHERE endpoint_id IS NOT NULL AND revoked_at IS NULL;

UPDATE devices SET revoked_at = CAST(strftime('%s', 'now') AS INTEGER) * 1000
  WHERE revoked_at IS NULL;
