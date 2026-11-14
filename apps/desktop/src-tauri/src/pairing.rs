//! v0.10 D2/D3/D5, rewritten in v0.21 (ADR-0032): pairing-code lifecycle, the device
//! registry and the QR pairing screen's payload. All Settings-screen-facing — no HTTP
//! handlers live here (that's `server::`), though `server::handlers::pair` drives most
//! of what's below.
//!
//! v0.32 (ADR-0055): a device is its token **and** its key. `devices.endpoint_id` is the
//! iroh key the phone paired with, every authenticated request must come from it
//! (`authenticate`), and the QR is v2: the desktop's own key, a relay and address hints.
//!
//! # What changed in v0.21, and why it is not a refactor
//!
//! Until v0.21 the QR carried `config.json`'s `api_token` — the credential itself.
//! Three things followed from that, all of them bad and none of them fixable without
//! the notion of a device:
//!
//!   * **Seeing the pairing screen was equivalent to pairing.** A photo, a
//!     screenshot, a screen share or a glance over a shoulder granted access that
//!     never expired. Scanning was never the gate.
//!   * **The server could not count phones.** No identity means no list, no
//!     last-seen, no cap.
//!   * **Revocation was all-or-nothing.** Rotating the token kicked every device.
//!
//! So the QR now carries a *pairing code*: 16 random bytes that live in memory, last
//! two minutes, work once, and buy nothing on their own — claiming one raises an
//! Approve/Deny prompt on the desktop, and only an Approve mints a token. The token
//! is per-device, stored hashed, and revocable alone.
//!
//! **Vocabulary matters here** (CONTEXT.md): a *Pairing Code* is the short-lived
//! thing in the QR; a *token* is the long-lived credential a Device holds. They are
//! never the same value and the code must never be called a token.

use crate::vault::AppState;
use qrcode::render::svg;
use qrcode::QrCode;
use rand::RngCore;
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, Manager};
use uuid::Uuid;

/// D4: how long a displayed code stays claimable. Two minutes is enough to walk to
/// the phone and long enough to survive a fumbled camera permission prompt; short
/// enough that a photographed QR is worthless by the time it's off the desk.
pub const CODE_TTL_MS: i64 = 120_000;

/// D4: wrong guesses before the code is dead. The code is 128 bits, so this is not
/// what makes guessing hard — it is what stops an unauthenticated route from being
/// an unbounded oracle.
pub const MAX_CODE_ATTEMPTS: u32 = 5;

/// D6: how long `POST /pair` will hold its connection waiting for a human. Past this
/// the phone is told the request timed out rather than left hanging.
pub const APPROVAL_TIMEOUT_SECS: u64 = 90;

/// D10: don't write `last_seen_at` more often than this. The auth middleware runs on
/// every request, and a sync run is many requests; an unthrottled write would put the
/// db lock in the hot path of every page of every pull.
pub const LAST_SEEN_THROTTLE_MS: i64 = 60_000;

fn generate_token() -> String {
    let mut bytes = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut bytes);
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// D3: 16 random bytes, hex. It is scanned and never typed, so there is no reason to
/// trade entropy for readability the way a human-entered code would have to.
fn generate_code() -> String {
    let mut bytes = [0u8; 16];
    rand::thread_rng().fill_bytes(&mut bytes);
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// D9: what `devices.token_hash` stores. The plaintext token is returned to the phone
/// once, at the end of a successful pair, and never written down here — verifying a
/// token is the only thing the server needs to do with one.
///
/// This protects the database at rest. On the wire the token travels inside iroh's
/// encrypted QUIC (v0.32), and alone it no longer authenticates anything: the request
/// must also come from the device's key (`authenticate`).
pub fn hash_token(token: &str) -> String {
    let mut h = Sha256::new();
    h.update(token.as_bytes());
    h.finalize().iter().map(|b| format!("{b:02x}")).collect()
}

// ---------------------------------------------------------------------------
// Pairing codes — the pure half
// ---------------------------------------------------------------------------

/// Why a claim was refused. Each maps to its own HTTP status in
/// `server::handlers::pair`, because "wrong code" and "that code was already used"
/// are different things to the person holding the phone.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ClaimError {
    /// The code passed its TTL. Ask the desktop for a fresh one.
    Expired,
    /// Correct code, but somebody already redeemed it. This is the case that makes a
    /// photographed or shoulder-surfed QR useless.
    AlreadyUsed,
    /// Too many wrong guesses; this code is dead regardless of what arrives next.
    Locked,
    /// Wrong code. Counts against `MAX_CODE_ATTEMPTS`.
    Mismatch,
}

/// D2: the code currently displayed as a QR. Lives in `AppState`, never on disk — a
/// code that survived a restart would be a code nobody is looking at.
///
/// Deliberately a plain struct with an injected clock: this is the whole security
/// policy of the pairing route (TTL, single-use, attempt cap) and it is worth being
/// testable without axum, without Tauri and without sleeping.
#[derive(Debug, Clone)]
pub struct PairingCode {
    pub code: String,
    pub issued_at: i64,
    pub attempts: u32,
    pub claimed: bool,
}

impl PairingCode {
    pub fn issue(now: i64) -> Self {
        Self { code: generate_code(), issued_at: now, attempts: 0, claimed: false }
    }

    pub fn expires_at(&self) -> i64 {
        self.issued_at + CODE_TTL_MS
    }

    /// Why this code can no longer be redeemed by anybody, or `None` if it still can.
    ///
    /// Deliberately the *only* statement of that policy — `claim` is defined in terms
    /// of it. A separate `is_valid` predicate alongside a separate set of checks
    /// inside `claim` is two copies of one rule, and the copy that drifts is the one
    /// that lets a dead code through.
    ///
    /// Order is deliberate: a code that is already used or locked reports that rather
    /// than "expired", because the distinction is the whole point — "someone already
    /// paired with this" is the sentence the user needs to see.
    pub fn blocked_by(&self, now: i64) -> Option<ClaimError> {
        if self.claimed {
            return Some(ClaimError::AlreadyUsed);
        }
        if self.attempts >= MAX_CODE_ATTEMPTS {
            return Some(ClaimError::Locked);
        }
        if now >= self.expires_at() {
            return Some(ClaimError::Expired);
        }
        None
    }

    /// Redeem `presented` against this code, consuming it on success.
    ///
    /// The comparison is a plain `==`. A constant-time compare would be the reflex,
    /// but the attempt cap bounds an attacker to five guesses against 128 bits, and
    /// there is no oracle a timing signal could usefully feed.
    pub fn claim(&mut self, presented: &str, now: i64) -> Result<(), ClaimError> {
        if let Some(reason) = self.blocked_by(now) {
            return Err(reason);
        }
        if presented != self.code {
            self.attempts += 1;
            return Err(ClaimError::Mismatch);
        }
        self.claimed = true;
        Ok(())
    }
}

/// D6/D7: a `POST /pair` parked on the desktop's answer. The handler holds the
/// receiving half and awaits it; Approve/Deny send through `responder`.
///
/// Not `Clone` and not `Serialize` on purpose — the sender must have exactly one
/// owner, and the frontend gets `PairingRequest` (below) instead.
///
/// v0.32 (D5): reserved together with the request id and the key that sent it, in one
/// step (`reserve_pending`), so a second phone can never replace a prompt already on
/// screen. `endpoint_id` is that exact key, and it is what an approval registers.
pub struct PendingPairing {
    pub request_id: String,
    pub device_name: String,
    pub platform: String,
    pub endpoint_id: String,
    pub responder: tokio::sync::oneshot::Sender<bool>,
}

/// What the approval dialog is told. The `pairing-request` event payload.
///
/// v0.32 (D5): `key_short` replaces v0.21's source address. An address says nothing over
/// iroh, and keys are free to mint, so the dialog shows the phone's key as the same eight
/// characters the phone's pairing screen shows, for the user to compare.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PairingRequest {
    pub request_id: String,
    pub device_name: String,
    pub platform: String,
    pub key_short: String,
}

impl PendingPairing {
    fn request(&self) -> PairingRequest {
        PairingRequest {
            request_id: self.request_id.clone(),
            device_name: self.device_name.clone(),
            platform: self.platform.clone(),
            key_short: crate::server::iroh_transport::short_code_of(&self.endpoint_id),
        }
    }
}

/// Why `reserve_pending` refused, before anything was reserved.
#[derive(Debug)]
pub enum ReserveError {
    /// Another phone's prompt is already up. Its code is left untouched.
    Busy,
    /// No code is on screen.
    NoCode,
    Claim(ClaimError),
}

/// v0.32 (D5): claim the code and take the one pending slot as a single step, under the
/// slot's lock.
///
/// Until v0.31 the slot was checked and then filled under separate locks, so two phones
/// could both pass the check and the second would overwrite the first's prompt. Here an
/// occupied slot is never overwritten, and the busy check still runs before the claim so
/// a refusal the user can wait out doesn't burn the code. Lock order: slot, then code.
pub fn reserve_pending(
    slot: &std::sync::Mutex<Option<PendingPairing>>,
    code: &std::sync::Mutex<Option<PairingCode>>,
    presented: &str,
    now: i64,
    pending: PendingPairing,
) -> Result<PairingRequest, ReserveError> {
    let mut slot = slot.lock().unwrap();
    if slot.is_some() {
        return Err(ReserveError::Busy);
    }
    {
        let mut code = code.lock().unwrap();
        let code = code.as_mut().ok_or(ReserveError::NoCode)?;
        code.claim(presented, now).map_err(ReserveError::Claim)?;
    }
    let request = pending.request();
    *slot = Some(pending);
    Ok(request)
}

/// D3: is a Pairing Code on screen and still claimable? While it is, the handshake hook
/// lets an unknown key connect and the outer gate lets it reach `POST /pair` only.
pub fn pairing_window_open(state: &AppState) -> bool {
    let now = crate::commands::objects::now_ms();
    state.pairing_code.lock().unwrap().as_ref().is_some_and(|c| c.blocked_by(now).is_none())
}

// ---------------------------------------------------------------------------
// The device registry
// ---------------------------------------------------------------------------

/// A paired phone, as the Settings list renders it. **No token, hashed or otherwise**
/// — nothing outside this module needs one, and a field that exists gets serialized
/// eventually.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Device {
    pub id: String,
    pub name: String,
    pub platform: String,
    /// First 6 chars of the token, so a row can be told apart from another without
    /// the database holding anything usable.
    pub token_prefix: String,
    pub created_at: i64,
    pub last_seen_at: Option<i64>,
    pub revoked_at: Option<i64>,
    /// v0.27 (ADR-0042): what the phone last said about **itself**. All four are
    /// `None` on a device that has never reported — a phone paired before v0.27, or
    /// one that has not synced since. That is a third state, not a failure: "has told
    /// us nothing" must not render as "told us it is broken".
    pub last_sync_at: Option<i64>,
    /// `"ok"`, or the phone's own error string for its last run, verbatim.
    pub last_sync_status: Option<String>,
    pub pending_objects: Option<i64>,
    pub pending_attachments: Option<i64>,
    /// **Not a column.** Whether this device is holding a long-poll open right now,
    /// filled in from `server::presence`, which is in memory on purpose. It is the
    /// one exact signal here — `last_seen_at` is throttled to a minute and
    /// `last_sync_at` is whenever the phone last finished a run.
    #[serde(default)]
    pub connected: bool,
    /// v0.32 (D5): the first eight characters of the device's key, as its pairing screen
    /// showed them. `None` for a row paired before v0.32 (migration 0025 revoked those).
    pub key_short: Option<String>,
    /// v0.32: how the phone's live connections reach this desktop right now: `"direct"`,
    /// `"relay"` or `"mixed"`. **Not a column**, filled by `list_devices` from the
    /// transport; `None` when the phone has no live connection.
    pub path: Option<&'static str>,
    /// The key itself, for the transport lookups above. Never sent to the UI.
    #[serde(skip)]
    pub endpoint_id: Option<String>,
}

/// **`token_hash` is deliberately absent and must stay absent.** These columns are
/// what `Device` serialises to the frontend, and a field that exists gets rendered
/// eventually — `token_prefix` is enough to tell two rows apart without the list
/// ever holding anything usable.
const DEVICE_COLS: &str = concat!(
    "id, name, platform, token_prefix, created_at, last_seen_at, revoked_at, ",
    "last_sync_at, last_sync_status, pending_objects, pending_attachments, endpoint_id"
);

fn row_to_device(r: &rusqlite::Row) -> rusqlite::Result<Device> {
    Ok(Device {
        id: r.get(0)?,
        name: r.get(1)?,
        platform: r.get(2)?,
        token_prefix: r.get(3)?,
        created_at: r.get(4)?,
        last_seen_at: r.get(5)?,
        revoked_at: r.get(6)?,
        last_sync_at: r.get(7)?,
        last_sync_status: r.get(8)?,
        pending_objects: r.get(9)?,
        pending_attachments: r.get(10)?,
        // Filled by `list_devices` from the presence map; a `*_core` fn holding only
        // a `Connection` has no way to know and must not guess.
        connected: false,
        key_short: r
            .get::<_, Option<String>>(11)?
            .map(|k| crate::server::iroh_transport::short_code_of(&k)),
        path: None,
        endpoint_id: r.get(11)?,
    })
}

/// Newest first, revoked rows included — the list's job is to explain what happened
/// to a phone that stopped syncing, and a row that vanished on revoke explains
/// nothing.
pub fn list_devices_core(conn: &Connection) -> rusqlite::Result<Vec<Device>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT {DEVICE_COLS} FROM devices ORDER BY revoked_at IS NOT NULL, created_at DESC"
    ))?;
    let rows = stmt.query_map([], row_to_device)?;
    rows.collect()
}

/// D11: how many devices currently hold a live credential. Revoked rows don't count
/// against the cap — that is what revoking is for.
pub fn active_device_count(conn: &Connection) -> rusqlite::Result<u32> {
    conn.query_row("SELECT COUNT(*) FROM devices WHERE revoked_at IS NULL", [], |r| {
        r.get::<_, i64>(0).map(|n| n as u32)
    })
}

/// D11: may another device pair right now?
///
/// Lives here rather than inline in `server::handlers::pair` for the same reason
/// `PairingCode` does: the axum layer is deliberately untested (`src-tauri/CLAUDE.md`),
/// so a policy decision written there is a policy decision with no test. The handler
/// is left holding only the HTTP shape of the answer.
pub fn cap_reached(conn: &Connection, max_devices: u32) -> rusqlite::Result<bool> {
    Ok(active_device_count(conn)? >= max_devices.max(1))
}

/// v0.32 (D2): does a live device already hold this key? The partial unique index
/// refuses a second live row with it; `pair` asks first, so the phone gets a sentence
/// instead of a constraint error.
pub fn key_is_paired(conn: &Connection, endpoint_id: &str) -> rusqlite::Result<bool> {
    conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM devices WHERE endpoint_id = ?1 AND revoked_at IS NULL)",
        params![endpoint_id],
        |r| r.get(0),
    )
}

/// v0.32 (D3): every key the handshake hook should let in. Live rows only.
pub fn live_endpoint_ids(conn: &Connection) -> rusqlite::Result<Vec<String>> {
    let mut stmt = conn.prepare(
        "SELECT endpoint_id FROM devices WHERE revoked_at IS NULL AND endpoint_id IS NOT NULL",
    )?;
    let rows = stmt.query_map([], |r| r.get(0))?;
    rows.collect()
}

/// Mint a credential for an approved device. Returns the row and the **plaintext
/// token**, which is the only time it exists outside the phone — the caller hands it
/// straight to the HTTP response and drops it.
///
/// v0.32 (D2): `endpoint_id` is the key the approved `/pair` request came from, as the
/// adapter authenticated it. Every later request must come from the same key.
pub fn register_device_core(
    conn: &Connection,
    name: &str,
    platform: &str,
    endpoint_id: &str,
    now: i64,
) -> rusqlite::Result<(Device, String)> {
    let token = generate_token();
    let id = Uuid::now_v7().to_string();
    let prefix: String = token.chars().take(6).collect();
    let name = {
        let t = name.trim();
        if t.is_empty() { "Unnamed device".to_string() } else { t.to_string() }
    };
    conn.execute(
        "INSERT INTO devices (id, name, platform, token_hash, token_prefix, created_at, endpoint_id) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![id, name, platform, hash_token(&token), prefix, now, endpoint_id],
    )?;
    let device = conn.query_row(
        &format!("SELECT {DEVICE_COLS} FROM devices WHERE id = ?1"),
        params![id],
        row_to_device,
    )?;
    Ok((device, token))
}

/// The token lookup. **The `revoked_at IS NULL` clause is the whole point** — drop it
/// and every device ever revoked authenticates again, silently.
///
/// Returns the device id, its current `last_seen_at` (so the caller can decide whether
/// the throttle window, D10, has elapsed without a second query) and, since v0.32, the
/// key it paired with. **A token alone authenticates nothing**: call `authenticate`,
/// which also compares the key. A test scans the crate for other callers.
pub fn device_for_token(
    conn: &Connection,
    token: &str,
) -> rusqlite::Result<Option<(String, Option<i64>, Option<String>)>> {
    conn.query_row(
        "SELECT id, last_seen_at, endpoint_id FROM devices \
         WHERE token_hash = ?1 AND revoked_at IS NULL",
        params![hash_token(token)],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )
    .optional()
}

/// v0.32 (D2): the three-way check behind every authenticated request — the token's
/// hash matches a row, that row's `endpoint_id` is the key the connection proved, and
/// the row is not revoked. A stolen token is useless without the phone's key, and a
/// stolen key is useless without the token. A row with no key (paired before v0.32)
/// never matches.
pub fn authenticate(
    conn: &Connection,
    token: &str,
    endpoint_id: &str,
) -> rusqlite::Result<Option<(String, Option<i64>)>> {
    Ok(device_for_token(conn, token)?.and_then(|(id, last_seen, key)| {
        (key.as_deref() == Some(endpoint_id)).then_some((id, last_seen))
    }))
}

/// v0.32 (D4): is this device still paired, with this key, right now? Every handler that
/// writes to the Vault on a phone's behalf asks this under the same database lock it
/// commits with, so nothing is written for a device after its revoke returns.
pub fn device_is_live(conn: &Connection, id: &str, endpoint_id: &str) -> rusqlite::Result<bool> {
    conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM devices \
         WHERE id = ?1 AND endpoint_id = ?2 AND revoked_at IS NULL)",
        params![id, endpoint_id],
        |r| r.get(0),
    )
}

/// D10: bump `last_seen_at`, but only if it is already at least
/// `LAST_SEEN_THROTTLE_MS` stale. Returns whether it wrote, which is what the test
/// asserts on — "did not write" is the behaviour, not an implementation detail.
pub fn touch_device_if_stale(
    conn: &Connection,
    id: &str,
    last_seen: Option<i64>,
    now: i64,
) -> rusqlite::Result<bool> {
    if let Some(prev) = last_seen {
        if now - prev < LAST_SEEN_THROTTLE_MS {
            return Ok(false);
        }
    }
    conn.execute("UPDATE devices SET last_seen_at = ?1 WHERE id = ?2", params![now, id])?;
    Ok(true)
}

/// Tombstone, not delete (see the migration header): the row stays so the list can
/// still account for it, and so a re-pair mints a new identity rather than reviving
/// an old one. Re-revoking an already-revoked device keeps the original timestamp.
pub fn revoke_device_core(conn: &Connection, id: &str, now: i64) -> rusqlite::Result<usize> {
    conn.execute(
        "UPDATE devices SET revoked_at = ?1 WHERE id = ?2 AND revoked_at IS NULL",
        params![now, id],
    )
}

/// D7. Long enough for a real stack-less error message, short enough that a
/// pathological one cannot be used to bloat the row or the Inbox pill's popover.
const MAX_SYNC_STATUS_LEN: usize = 500;

/// Clamp a reported status to something the desktop is willing to store and render.
///
/// Truncation is by **character**, not byte: `String::truncate` panics mid-codepoint,
/// and an error message is exactly where a non-ASCII byte turns up.
fn clamp_sync_status(status: &str) -> String {
    status.chars().take(MAX_SYNC_STATUS_LEN).collect()
}

/// v0.27 (ADR-0042) D1: store what the phone said about its own sync run.
///
/// **This function, not the handler, is where a report is made safe to store**, for
/// the same reason `cap_reached` lives here: the axum layer is deliberately untested
/// (`src-tauri/CLAUDE.md`), so a rule written there is a rule with no test. Every
/// argument below arrives from the network.
pub fn record_sync_report(
    conn: &Connection,
    id: &str,
    now: i64,
    status: &str,
    pending_objects: i64,
    pending_attachments: i64,
) -> rusqlite::Result<usize> {
    // A negative count is not a smaller backlog, it is a phone claiming something
    // impossible — and `pending > 0` would read it as "nothing waiting", i.e. as an
    // all-clear. Floor it, so a malformed report can never be quieter than an honest
    // one.
    let pending_objects = pending_objects.max(0);
    let pending_attachments = pending_attachments.max(0);
    // `revoked_at IS NULL` for the same reason every other device lookup carries it:
    // a revoked row must stop accepting writes, not merely stop authenticating.
    conn.execute(
        concat!(
            "UPDATE devices SET last_sync_at = ?1, last_sync_status = ?2, ",
            "pending_objects = ?3, pending_attachments = ?4 ",
            "WHERE id = ?5 AND revoked_at IS NULL"
        ),
        params![now, clamp_sync_status(status), pending_objects, pending_attachments, id],
    )
}

pub fn rename_device_core(conn: &Connection, id: &str, name: &str) -> rusqlite::Result<usize> {
    let name = name.trim();
    if name.is_empty() {
        return Ok(0);
    }
    conn.execute("UPDATE devices SET name = ?1 WHERE id = ?2", params![name, id])
}

// ---------------------------------------------------------------------------
// Tauri commands
// ---------------------------------------------------------------------------

fn with_db<T>(
    app: &AppHandle,
    f: impl FnOnce(&Connection) -> rusqlite::Result<T>,
) -> Result<T, String> {
    let state = app.state::<AppState>();
    let guard = state.db.lock().unwrap();
    let conn = guard.as_ref().ok_or("vault not initialized")?;
    f(conn).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn list_devices(app: AppHandle) -> Result<Vec<Device>, String> {
    let mut devices = with_db(&app, list_devices_core)?;
    // v0.27: the one field that is not in the database. Read once, outside the row
    // loop, so the whole list is a single consistent snapshot of who is parked.
    let connected = app.state::<crate::server::presence::Presence>().connected_ids();
    // v0.32: and how each phone's live connections reach this desktop.
    let transport = crate::server::iroh_transport::current();
    for d in &mut devices {
        d.connected = connected.iter().any(|id| id == &d.id);
        d.path = match (&transport, d.endpoint_id.as_deref()) {
            (Some(t), Some(key)) if d.revoked_at.is_none() => {
                key.parse().ok().and_then(|key| t.shared.path_of(&key))
            }
            _ => None,
        };
    }
    Ok(devices)
}

/// v0.32: async, and the revoke itself runs in `spawn_blocking`. Its last step waits for a
/// phone's write outside the database that a slow Vault drive can hold up
/// (`revoke_gated`), and a sync command runs on the main thread, which would freeze the
/// window for as long as it waited.
#[tauri::command]
pub async fn revoke_device(app: AppHandle, id: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let now = crate::commands::objects::now_ms();
        revoke_gated(
            app.state::<AppState>().inner(),
            |c| revoke_device_core(c, &id, now),
            |_| after_revoke(&app, std::slice::from_ref(&id)),
        )
        .map(|_| ())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// v0.32 (D4): every revoke goes through here; a test scans the crate for a `revoked_at`
/// write that doesn't. In this order:
///
/// 1. `rows` writes `revoked_at` under the database lock. From here no lookup
///    authenticates the device and every `still_paired` check refuses it.
/// 2. `then` trips the device's token and closes its connections (normally
///    `after_revoke`), with the database lock released: the reload takes it itself.
/// 3. The revoke waits on `server::RevokeGate` until no phone write outside the database
///    (`config.json` and its mirror, an upload's rename) is still in flight.
///
/// Step 3 makes D4's "nothing is written on a device's behalf after its revoke returns"
/// hold for those writes, which don't hold the database lock while they write: one that
/// passed its check before step 1 finishes before this returns, and one that checks after
/// step 1 is refused. Steps 1 and 2 don't wait for it, so a write stuck on a hung Vault
/// drive holds up only this function's return, not the revoke taking effect.
///
/// Blocks: call it from `spawn_blocking` or a plain thread, holding no lock (the lock
/// order is at `server::RevokeGate`). `then` must not await and must not revoke.
pub(crate) fn revoke_gated<T>(
    state: &AppState,
    rows: impl FnOnce(&Connection) -> rusqlite::Result<T>,
    then: impl FnOnce(&T),
) -> Result<T, String> {
    let revoked = {
        let guard = state.db.lock().unwrap();
        let conn = guard.as_ref().ok_or("vault not initialized")?;
        rows(conn).map_err(|e| e.to_string())?
    };
    then(&revoked);
    state.revoke_gate.wait_for_phone_writes();
    Ok(revoked)
}

/// v0.32 (D4): what every revoke path does once the row is revoked, in this order. The
/// row goes first (in the caller), so no lookup can authenticate the device again. Then
/// the transport reloads its key set from the database: the handshake hook stops letting
/// the key in, the key's cancellation token trips (work a handler already started
/// re-checks it before committing), and its live connections close, taking the long
/// poll and any upload with them. Then the parked channel is cleared.
///
/// Called with the database lock released: the reload takes it itself. The revoke
/// commands call it from `revoke_gated`'s `then`.
pub(crate) fn after_revoke<B: crate::server::Backend>(backend: &B, ids: &[String]) {
    if let Some(transport) = backend.transport() {
        transport.reload(|| crate::server::iroh_transport::load_paired_keys(backend.app_state()));
    }
    for id in ids {
        backend.cut_presence(id);
    }
}

/// v0.27: cut the live channel too. Leaving it parked would let a revoked phone keep
/// receiving commands until its current long-poll happened to time out — the same
/// class of mistake as an auth lookup forgetting `revoked_at IS NULL`. v0.30.3: shared
/// by every revoke path (this command, "Disconnect all", and the phone's own
/// `DELETE /devices/me`), and it tells the UI, which none of them did before.
pub(crate) fn cut_channel(app: &AppHandle, id: &str) {
    app.state::<crate::server::presence::Presence>().disconnect(id);
    let _ = app.emit("device-presence", id);
}

/// v0.30.3 D6: revoke every live device in one statement, returning the ids it cut.
/// Already-revoked rows are untouched, so their date still says when they were cut off.
pub fn revoke_all_devices_core(conn: &Connection, now: i64) -> rusqlite::Result<Vec<String>> {
    let mut stmt =
        conn.prepare("UPDATE devices SET revoked_at = ?1 WHERE revoked_at IS NULL RETURNING id")?;
    let ids = stmt.query_map(params![now], |r| r.get::<_, String>(0))?;
    ids.collect()
}

/// v0.30.3: Settings' **Disconnect all phones**. One statement rather than a frontend
/// loop over `revoke_device`: a loop that fails halfway leaves some phones cut off and
/// some not, and nothing on screen could say which.
///
/// v0.32: async with the revoke in `spawn_blocking`, for the reason `revoke_device` gives.
#[tauri::command]
pub async fn revoke_all_devices(app: AppHandle) -> Result<usize, String> {
    tauri::async_runtime::spawn_blocking(move || revoke_every_device(&app))
        .await
        .map_err(|e| e.to_string())?
}

/// "Disconnect all phones", and the first step of both identity resets (v0.32 D6).
/// Blocks until the revoke's last step is done (`revoke_gated`): call it off the main
/// thread and off the async runtime.
pub(crate) fn revoke_every_device(app: &AppHandle) -> Result<usize, String> {
    let now = crate::commands::objects::now_ms();
    let ids = revoke_gated(
        app.state::<AppState>().inner(),
        |c| revoke_all_devices_core(c, now),
        |ids| after_revoke(app, ids),
    )?;
    let _ = app.emit("devices-changed", ());
    Ok(ids.len())
}

/// v0.27 (ADR-0042) D6: tell a phone to sync now.
///
/// The refusal when nothing is parked is the feature, not an edge case. The desktop
/// cannot wake a phone whose app is closed — Android suspends the JS thread — so a
/// button that appeared to work would be a button that lies. The UI disables it and
/// says why.
#[tauri::command]
pub fn request_device_sync(app: AppHandle, id: String) -> Result<(), String> {
    app.state::<crate::server::presence::Presence>()
        .send_command(&id, crate::server::presence::DeviceCommand::Sync)
}

#[tauri::command]
pub fn rename_device(app: AppHandle, id: String, name: String) -> Result<(), String> {
    with_db(&app, |c| rename_device_core(c, &id, &name)).map(|_| ())
}

/// What, if anything, is waiting for an answer right now.
///
/// The `pairing-request` event is the normal path; this is the recovery one. The
/// event is emitted immediately after `show_main_window`, and a webview that reloaded
/// (or mounted late) would miss it and leave a phone hanging for the full 90s with no
/// dialog anywhere. The dialog therefore asks on mount as well as listening.
#[tauri::command]
pub fn pending_pairing(app: AppHandle) -> Option<PairingRequest> {
    let state = app.state::<AppState>();
    let slot = state.pending_pair.lock().unwrap();
    slot.as_ref().map(PendingPairing::request)
}

/// Answer the pending pairing. `approved` false is a Deny; either way the pending
/// slot is cleared, so a stale dialog can't answer the *next* request.
///
/// A send failure means the handler already gave up (timed out, or the phone hung up)
/// — not an error worth surfacing, since the outcome is the same either way.
#[tauri::command]
pub fn answer_pairing(app: AppHandle, request_id: String, approved: bool) -> Result<(), String> {
    answer_pending(app.state::<AppState>().inner(), &request_id, approved)
}

pub(crate) fn answer_pending(state: &AppState, request_id: &str, approved: bool) -> Result<(), String> {
    let mut slot = state.pending_pair.lock().unwrap();
    let matches = slot.as_ref().is_some_and(|p| p.request_id == request_id);
    if !matches {
        return Err("that pairing request is no longer waiting".into());
    }
    if let Some(pending) = slot.take() {
        let _ = pending.responder.send(approved);
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// The pairing pane
// ---------------------------------------------------------------------------

/// What Settings' pairing pane is given. The QR itself is `qr_payload` (v2, D8); the
/// other fields are for the pane to show beside it.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PairingInfo {
    /// This machine's Tailscale and LAN addresses as detected now, for display. Each one
    /// that exists is also a hint in `addrs`.
    pub ts_addr: Option<String>,
    pub lan_addr: Option<String>,
    /// The UDP port the endpoint actually bound (D7), which is `serverPort` unless that
    /// was taken.
    pub port: Option<u16>,
    /// The desktop's key (its `EndpointId`), and its short code for the user to compare.
    pub endpoint_id: String,
    pub desktop_key_short: String,
    pub relay_url: Option<String>,
    /// The direct-address hints the QR carries: LAN first, then tailnet.
    pub addrs: Vec<String>,
    pub vault_id: String,
    /// The short-lived Pairing Code. Never a token — see this module's header.
    pub code: String,
    /// Wall-clock ms at which `code` stops being claimable, so the pane can show a
    /// countdown and stop displaying a QR that would only produce an error.
    pub expires_at: i64,
    /// SVG XML for the QR code — the frontend embeds it directly (no JS QR library
    /// needed, D3).
    pub qr_svg: String,
}

/// v0.32 (D8): the QR's address hints, LAN first, then tailnet, each with the port the
/// endpoint really bound. No port means no hints: an address without one is useless.
pub fn direct_hints(lan: Option<&str>, tailnet: Option<&str>, port: Option<u16>) -> Vec<String> {
    let Some(port) = port else { return Vec::new() };
    [lan, tailnet].into_iter().flatten().map(|ip| format!("{ip}:{port}")).collect()
}

/// v0.32 (D8): the QR v2 payload. Exactly these keys, camelCase: the phone refuses a QR
/// without `v === 2` or without a non-empty `endpointId`. The addresses are hints, not
/// trust — the handshake checks the key whatever address answers.
pub fn qr_payload(
    endpoint_id: &str,
    relay_url: Option<&str>,
    addrs: &[String],
    vault_id: &str,
    code: &str,
) -> serde_json::Value {
    serde_json::json!({
        "v": 2,
        "endpointId": endpoint_id,
        "relayUrl": relay_url,
        "addrs": addrs,
        "vaultId": vault_id,
        "code": code,
    })
}

/// Issue a fresh Pairing Code and render its QR. **Every call mints a new code and
/// discards the previous one**, which is why the Settings pane requests this on an
/// explicit "Show pairing code" rather than on mount: a QR left permanently on screen
/// is the thing v0.21 exists to remove.
///
/// v0.32: the QR names the running endpoint's key, so there is nothing to show while
/// Phone sync isn't running. Addresses are re-detected on every call (not cached), since
/// the pane wants them fresh each time it opens.
#[tauri::command]
pub fn pairing_info(app: AppHandle) -> Result<PairingInfo, String> {
    let cfg = crate::vault::read_config(&app).ok_or("vault not initialized")?;
    let vault_id = crate::vault::ensure_vault_id(&app)?;
    let running = crate::server::iroh_transport::current().ok_or(
        "Phone sync isn't running, so there is nothing for a phone to connect to yet. Turn \
         it on (or fix what Settings → Phone sync reports), then show the code again.",
    )?;
    let ts_addr = crate::server::detect_tailscale_addr();
    let lan_addr = crate::server::detect_lan_addr();
    let addrs = direct_hints(lan_addr.as_deref(), ts_addr.as_deref(), running.udp_port);
    let endpoint_id = running.endpoint.id().to_string();
    let relay_url = crate::server::iroh_transport::home_relay(&running.endpoint).or(cfg.relay_url);

    let issued = PairingCode::issue(crate::commands::objects::now_ms());
    let code = issued.code.clone();
    let expires_at = issued.expires_at();
    {
        let state = app.state::<AppState>();
        *state.pairing_code.lock().unwrap() = Some(issued);
    }

    let payload = qr_payload(&endpoint_id, relay_url.as_deref(), &addrs, &vault_id, &code).to_string();
    let qr_svg = QrCode::new(payload.as_bytes())
        .map_err(|e| e.to_string())?
        .render::<svg::Color>()
        .min_dimensions(240, 240)
        .build();

    Ok(PairingInfo {
        ts_addr,
        lan_addr,
        port: running.udp_port,
        desktop_key_short: crate::server::iroh_transport::short_code_of(&endpoint_id),
        endpoint_id,
        relay_url,
        addrs,
        vault_id,
        code,
        expires_at,
        qr_svg,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::TestVault;

    /// A distinct stand-in for a phone's key, so rows never collide on the live-key index.
    fn test_key() -> String {
        iroh::SecretKey::generate().public().to_string()
    }

    #[test]
    fn v0_10_token_format() {
        let token = generate_token();
        assert_eq!(token.len(), 64, "32 random bytes hex-encoded = 64 chars");
        assert!(token.chars().all(|c| c.is_ascii_hexdigit()));

        let token2 = generate_token();
        assert_ne!(token, token2, "tokens should be randomly generated, not fixed");
    }

    #[test]
    fn v0_21_code_format() {
        let a = generate_code();
        assert_eq!(a.len(), 32, "16 random bytes hex-encoded = 32 chars");
        assert!(a.chars().all(|c| c.is_ascii_hexdigit()));
        assert_ne!(a, generate_code());
    }

    /// D9: the same token must always hash the same way (or every device is locked
    /// out after one restart) and two tokens must not collide into one row.
    #[test]
    fn v0_21_hash_token_is_stable_and_distinct() {
        assert_eq!(hash_token("abc"), hash_token("abc"));
        assert_ne!(hash_token("abc"), hash_token("abd"));
        assert_eq!(hash_token("abc").len(), 64);
        assert!(!hash_token("abc").contains("abc"), "the hash must not contain the input");
    }

    /// D4: the TTL is what makes a photographed QR worthless. One millisecond either
    /// side of the boundary, because "expires in two minutes" is the claim.
    #[test]
    fn v0_21_code_expires_after_its_ttl() {
        let mut c = PairingCode::issue(1_000);
        let code = c.code.clone();
        assert!(c.blocked_by(1_000 + CODE_TTL_MS - 1).is_none());
        assert_eq!(c.blocked_by(1_000 + CODE_TTL_MS), Some(ClaimError::Expired));
        assert_eq!(c.claim(&code, 1_000 + CODE_TTL_MS), Err(ClaimError::Expired));
    }

    /// D4, and the one that answers the original question: a second phone scanning
    /// the same still-fresh QR gets nothing.
    #[test]
    fn v0_21_a_code_can_only_be_claimed_once() {
        let mut c = PairingCode::issue(0);
        let code = c.code.clone();
        assert_eq!(c.claim(&code, 1), Ok(()));
        assert_eq!(
            c.claim(&code, 2),
            Err(ClaimError::AlreadyUsed),
            "the second scanner must be refused, not silently paired"
        );
        assert_eq!(c.blocked_by(2), Some(ClaimError::AlreadyUsed));
    }

    /// D4: five wrong guesses kill the code — including for whoever holds the right
    /// one, which is deliberate. A code under attack should be replaced, not raced.
    #[test]
    fn v0_21_wrong_guesses_lock_the_code() {
        let mut c = PairingCode::issue(0);
        let code = c.code.clone();
        for i in 0..MAX_CODE_ATTEMPTS {
            assert_eq!(c.claim("00", 1), Err(ClaimError::Mismatch), "attempt {i}");
        }
        assert_eq!(c.claim("00", 1), Err(ClaimError::Locked));
        assert_eq!(c.claim(&code, 1), Err(ClaimError::Locked), "even the real code");
        assert_eq!(c.blocked_by(1), Some(ClaimError::Locked));
    }

    /// A correct claim after a few misses still works — the cap is a ceiling, not a
    /// one-strike rule, and a mistyped QR scan shouldn't cost a trip to Settings.
    #[test]
    fn v0_21_a_wrong_guess_does_not_burn_the_code() {
        let mut c = PairingCode::issue(0);
        let code = c.code.clone();
        assert_eq!(c.claim("deadbeef", 1), Err(ClaimError::Mismatch));
        assert_eq!(c.claim(&code, 2), Ok(()));
    }

    #[test]
    fn v0_21_register_lists_and_revokes_a_device() {
        let v = TestVault::new();
        let (d1, token1) = register_device_core(&v.conn, "Pixel 8", "android", &test_key(), 100).unwrap();
        let (_d2, token2) = register_device_core(&v.conn, "iPhone", "ios", &test_key(), 200).unwrap();

        assert_eq!(active_device_count(&v.conn).unwrap(), 2);
        assert_ne!(token1, token2, "each device gets its own credential");
        assert_eq!(d1.token_prefix, token1[..6], "the prefix identifies the row, not the token");

        // Both authenticate; neither authenticates as the other.
        assert_eq!(device_for_token(&v.conn, &token1).unwrap().unwrap().0, d1.id);
        assert!(device_for_token(&v.conn, "not-a-token").unwrap().is_none());

        // Revoking one leaves the other syncing — the whole point of the release.
        revoke_device_core(&v.conn, &d1.id, 300).unwrap();
        assert!(device_for_token(&v.conn, &token1).unwrap().is_none());
        assert!(device_for_token(&v.conn, &token2).unwrap().is_some());
        assert_eq!(active_device_count(&v.conn).unwrap(), 1);

        // And the revoked device is still *listed*, so the list can explain it.
        let listed = list_devices_core(&v.conn).unwrap();
        assert_eq!(listed.len(), 2);
        let revoked = listed.iter().find(|d| d.id == d1.id).unwrap();
        assert_eq!(revoked.revoked_at, Some(300));
    }

    /// The token is returned once and never stored. If this ever fails, a database
    /// read hands over live credentials.
    #[test]
    fn v0_21_plaintext_token_is_not_stored() {
        let v = TestVault::new();
        let (_d, token) = register_device_core(&v.conn, "Pixel", "android", &test_key(), 0).unwrap();
        let stored: String = v
            .conn
            .query_row("SELECT token_hash FROM devices", [], |r| r.get(0))
            .unwrap();
        assert_ne!(stored, token);
        assert_eq!(stored, hash_token(&token));
    }

    /// D10: the throttle is the reason the auth middleware can afford to write at
    /// all. First contact always writes; a second request a second later must not.
    #[test]
    fn v0_21_last_seen_is_throttled() {
        let v = TestVault::new();
        let (d, token) = register_device_core(&v.conn, "Pixel", "android", &test_key(), 0).unwrap();

        let (id, last_seen, _) = device_for_token(&v.conn, &token).unwrap().unwrap();
        assert_eq!(last_seen, None, "a never-seen device has no last_seen_at");
        assert!(touch_device_if_stale(&v.conn, &id, last_seen, 1_000).unwrap());

        let (_, last_seen, _) = device_for_token(&v.conn, &token).unwrap().unwrap();
        assert_eq!(last_seen, Some(1_000));
        assert!(
            !touch_device_if_stale(&v.conn, &id, last_seen, 1_500).unwrap(),
            "a request inside the throttle window must not take the write lock"
        );
        assert!(touch_device_if_stale(&v.conn, &id, last_seen, 1_000 + LAST_SEEN_THROTTLE_MS)
            .unwrap());

        let after: Option<i64> = v
            .conn
            .query_row("SELECT last_seen_at FROM devices WHERE id = ?1", params![d.id], |r| r.get(0))
            .unwrap();
        assert_eq!(after, Some(1_000 + LAST_SEEN_THROTTLE_MS));
    }

    /// Revoking twice must not re-date the tombstone — the list is meant to say when
    /// a device was cut off, and a second click shouldn't rewrite that.
    #[test]
    fn v0_21_revoke_is_idempotent() {
        let v = TestVault::new();
        let (d, _t) = register_device_core(&v.conn, "Pixel", "android", &test_key(), 0).unwrap();
        assert_eq!(revoke_device_core(&v.conn, &d.id, 100).unwrap(), 1);
        assert_eq!(revoke_device_core(&v.conn, &d.id, 999).unwrap(), 0);
        let at: Option<i64> = v
            .conn
            .query_row("SELECT revoked_at FROM devices WHERE id = ?1", params![d.id], |r| r.get(0))
            .unwrap();
        assert_eq!(at, Some(100));
    }

    /// v0.30.3 D6: "Disconnect all" cuts every live phone and nothing else. An already
    /// revoked row keeps the date it was cut off (the list's job is to explain it), and
    /// the ids returned are exactly the ones whose channels must be dropped.
    #[test]
    fn v0_30_3_revoke_all_cuts_every_live_device_and_keeps_old_dates() {
        let v = TestVault::new();
        let (old, _t0) = register_device_core(&v.conn, "Old phone", "android", &test_key(), 0).unwrap();
        revoke_device_core(&v.conn, &old.id, 50).unwrap();
        let (a, ta) = register_device_core(&v.conn, "Phone A", "android", &test_key(), 100).unwrap();
        let (b, tb) = register_device_core(&v.conn, "Phone B", "ios", &test_key(), 200).unwrap();

        let mut cut = revoke_all_devices_core(&v.conn, 900).unwrap();
        cut.sort();
        let mut want = vec![a.id.clone(), b.id.clone()];
        want.sort();
        assert_eq!(cut, want, "only the live devices, both of them");

        assert!(device_for_token(&v.conn, &ta).unwrap().is_none());
        assert!(device_for_token(&v.conn, &tb).unwrap().is_none());
        assert_eq!(active_device_count(&v.conn).unwrap(), 0);
        let old_at: Option<i64> = v
            .conn
            .query_row("SELECT revoked_at FROM devices WHERE id = ?1", params![old.id], |r| r.get(0))
            .unwrap();
        assert_eq!(old_at, Some(50), "an earlier revoke keeps its own date");
        assert_eq!(list_devices_core(&v.conn).unwrap().len(), 3, "every row stays listed");
        assert!(revoke_all_devices_core(&v.conn, 999).unwrap().is_empty(), "second press is a no-op");
    }

    #[test]
    fn v0_21_rename_ignores_an_empty_name() {
        let v = TestVault::new();
        let (d, _t) = register_device_core(&v.conn, "Pixel", "android", &test_key(), 0).unwrap();
        assert_eq!(rename_device_core(&v.conn, &d.id, "  Work phone ").unwrap(), 1);
        assert_eq!(rename_device_core(&v.conn, &d.id, "   ").unwrap(), 0);
        let name: String = v
            .conn
            .query_row("SELECT name FROM devices WHERE id = ?1", params![d.id], |r| r.get(0))
            .unwrap();
        assert_eq!(name, "Work phone");
    }

    /// D11: the cap refuses the (n+1)th device and admits again after a revoke. The
    /// second half is the one worth pinning — a cap counting revoked rows would make
    /// "revoke one and pair again" quietly impossible, and the only symptom would be a
    /// phone that keeps being turned away with a message telling it to do the thing it
    /// just did.
    #[test]
    fn v0_21_cap_refuses_the_next_device_and_admits_again_after_a_revoke() {
        let v = TestVault::new();
        assert!(!cap_reached(&v.conn, 2).unwrap(), "an empty vault is never at its cap");

        let (d1, _t) = register_device_core(&v.conn, "Pixel", "android", &test_key(), 100).unwrap();
        assert!(!cap_reached(&v.conn, 2).unwrap());
        register_device_core(&v.conn, "iPhone", "ios", &test_key(), 200).unwrap();
        assert!(cap_reached(&v.conn, 2).unwrap(), "the third device must be refused");

        revoke_device_core(&v.conn, &d1.id, 300).unwrap();
        assert!(
            !cap_reached(&v.conn, 2).unwrap(),
            "revoking must free a slot — the revoked row is still in the table"
        );

        // Lowering the cap below what is already paired refuses the NEXT device and
        // revokes nothing (D11): the two live rows keep working.
        register_device_core(&v.conn, "iPad", "ios", &test_key(), 400).unwrap();
        assert!(cap_reached(&v.conn, 1).unwrap());
        assert_eq!(active_device_count(&v.conn).unwrap(), 2, "lowering the cap revokes nothing");

        // A cap of 0 would lock every phone out permanently; `vault.rs` clamps the
        // setting, and this clamps the decision too so neither alone is load-bearing.
        assert!(cap_reached(&v.conn, 0).unwrap());
        let empty = TestVault::new();
        assert!(!cap_reached(&empty.conn, 0).unwrap(), "a 0 cap still admits the first device");
    }

    /// A phone that reports no name at all still has to be tellable apart from the
    /// next one, so it gets a placeholder rather than an empty row in the list.
    #[test]
    fn v0_21_a_nameless_device_gets_a_placeholder() {
        let v = TestVault::new();
        let (d, _t) = register_device_core(&v.conn, "   ", "ios", &test_key(), 0).unwrap();
        assert_eq!(d.name, "Unnamed device");
    }

    /// v0.27 D1: the four reported columns are the whole point of the phase, and the
    /// state that matters most is the one *before* any report — a device paired under
    /// an older build must read as "has told us nothing", never as a failure.
    #[test]
    fn v0_27_a_device_reports_nothing_until_it_reports() {
        let v = TestVault::new();
        let (d, _t) = register_device_core(&v.conn, "Pixel 8", "android", &test_key(), 100).unwrap();
        assert_eq!(d.last_sync_at, None);
        assert_eq!(d.last_sync_status, None);
        assert_eq!(d.pending_objects, None);
        assert_eq!(d.pending_attachments, None);

        assert_eq!(record_sync_report(&v.conn, &d.id, 5_000, "ok", 3, 1).unwrap(), 1);

        let listed = &list_devices_core(&v.conn).unwrap()[0];
        assert_eq!(listed.last_sync_at, Some(5_000));
        assert_eq!(listed.last_sync_status.as_deref(), Some("ok"));
        assert_eq!(listed.pending_objects, Some(3));
        assert_eq!(listed.pending_attachments, Some(1));
        assert!(!listed.connected, "a `*_core` fn cannot know, so it must not claim");
    }

    /// Same rule as every auth lookup: a revoked row stops being reachable, not just
    /// stops authenticating. A report accepted after revocation would put a cut-off
    /// phone back on the Inbox pill.
    #[test]
    fn v0_27_a_revoked_device_cannot_report() {
        let v = TestVault::new();
        let (d, _t) = register_device_core(&v.conn, "Pixel 8", "android", &test_key(), 100).unwrap();
        revoke_device_core(&v.conn, &d.id, 200).unwrap();

        assert_eq!(
            record_sync_report(&v.conn, &d.id, 5_000, "ok", 0, 0).unwrap(),
            0,
            "the UPDATE must match no row"
        );
        assert_eq!(list_devices_core(&v.conn).unwrap()[0].last_sync_at, None);
    }

    /// D7: the status is remote text on its way into the desktop's UI. It is stored
    /// verbatim because it is the only diagnostic that phone has — but it is bounded,
    /// and the bound must not split a codepoint.
    ///
    /// Asserted through `record_sync_report` rather than against the clamp directly:
    /// the clamp being correct is worth nothing if the writer forgets to call it, and
    /// the writer is the only thing the untested handler reaches.
    #[test]
    fn v0_27_a_reported_status_is_clamped_on_a_character_boundary() {
        let v = TestVault::new();
        let (d, _t) = register_device_core(&v.conn, "Pixel 8", "android", &test_key(), 0).unwrap();
        let stored = |conn: &Connection| -> String {
            conn.query_row(
                "SELECT last_sync_status FROM devices WHERE id = ?1",
                params![d.id],
                |r| r.get(0),
            )
            .unwrap()
        };

        record_sync_report(&v.conn, &d.id, 1, "ok", 0, 0).unwrap();
        assert_eq!(stored(&v.conn), "ok", "a short status is untouched");

        // Multi-byte on purpose: a byte-wise truncate panics here, and an error
        // message is exactly where a non-ASCII character turns up.
        let accented = "é".repeat(MAX_SYNC_STATUS_LEN + 50);
        record_sync_report(&v.conn, &d.id, 2, &accented, 0, 0).unwrap();
        let clamped = stored(&v.conn);
        assert_eq!(clamped.chars().count(), MAX_SYNC_STATUS_LEN);
        assert!(clamped.ends_with('é'), "and it must still be a valid string");
    }

    /// A phone cannot report its way into looking clean. `pending > 0` is what the
    /// desktop paints amber, so a negative count would read as an all-clear.
    #[test]
    fn v0_27_a_negative_pending_count_floors_at_zero_rather_than_reading_as_clean() {
        let v = TestVault::new();
        let (d, _t) = register_device_core(&v.conn, "Pixel 8", "android", &test_key(), 0).unwrap();
        record_sync_report(&v.conn, &d.id, 1, "ok", -5, -1).unwrap();

        let listed = &list_devices_core(&v.conn).unwrap()[0];
        assert_eq!(listed.pending_objects, Some(0));
        assert_eq!(listed.pending_attachments, Some(0));
    }

    /// The failure path stores the phone's words, not a summary of them.
    #[test]
    fn v0_27_a_failed_run_stores_the_phones_own_error() {
        let v = TestVault::new();
        let (d, _t) = register_device_core(&v.conn, "Pixel 8", "android", &test_key(), 100).unwrap();
        record_sync_report(&v.conn, &d.id, 1_000, "ok", 0, 0).unwrap();
        record_sync_report(&v.conn, &d.id, 2_000, "Network request failed", 2, 0).unwrap();

        let listed = &list_devices_core(&v.conn).unwrap()[0];
        assert_eq!(listed.last_sync_status.as_deref(), Some("Network request failed"));
        assert_eq!(listed.last_sync_at, Some(2_000), "the newest report replaces the last");
    }

    // ---- v0.32 (ADR-0055): a device is its token and its key -------------------------

    /// D2: the three-way check. The right token from the wrong key, a revoked row, and a
    /// row with no key (paired before v0.32) all fail; only token + key + live passes.
    #[test]
    fn v0_32_authenticate_needs_the_token_the_key_and_a_live_row() {
        let v = TestVault::new();
        let (key_a, key_b) = (test_key(), test_key());
        let (a, token_a) = register_device_core(&v.conn, "Phone A", "android", &key_a, 1).unwrap();
        let (_b, token_b) = register_device_core(&v.conn, "Phone B", "android", &key_b, 2).unwrap();

        assert_eq!(authenticate(&v.conn, &token_a, &key_a).unwrap().map(|d| d.0), Some(a.id.clone()));
        assert!(authenticate(&v.conn, &token_a, &key_b).unwrap().is_none(), "A's token from B's key");
        assert!(authenticate(&v.conn, &token_b, &key_a).unwrap().is_none(), "B's token from A's key");
        assert!(authenticate(&v.conn, "not-a-token", &key_a).unwrap().is_none());

        revoke_device_core(&v.conn, &a.id, 3).unwrap();
        assert!(authenticate(&v.conn, &token_a, &key_a).unwrap().is_none(), "revoked");
        assert!(!device_is_live(&v.conn, &a.id, &key_a).unwrap());

        // A pre-v0.32 row: a token but no key. It never authenticates, whatever key asks.
        v.conn
            .execute(
                "INSERT INTO devices (id, name, platform, token_hash, token_prefix, created_at) \
                 VALUES ('old', 'Old', 'android', ?1, 'abc123', 0)",
                params![hash_token("old-token")],
            )
            .unwrap();
        assert!(authenticate(&v.conn, "old-token", &key_a).unwrap().is_none());
        assert!(authenticate(&v.conn, "old-token", "").unwrap().is_none());
    }

    /// D4: the pre-commit check names the device **and** its key, live.
    #[test]
    fn v0_32_device_is_live_tracks_the_row_and_its_key() {
        let v = TestVault::new();
        let key = test_key();
        let (d, _t) = register_device_core(&v.conn, "Phone", "android", &key, 1).unwrap();
        assert!(device_is_live(&v.conn, &d.id, &key).unwrap());
        assert!(!device_is_live(&v.conn, &d.id, &test_key()).unwrap(), "same row, another key");
        assert!(key_is_paired(&v.conn, &key).unwrap());
        assert_eq!(live_endpoint_ids(&v.conn).unwrap(), vec![key.clone()]);
        revoke_device_core(&v.conn, &d.id, 2).unwrap();
        assert!(!key_is_paired(&v.conn, &key).unwrap());
        assert!(live_endpoint_ids(&v.conn).unwrap().is_empty(), "a revoked key leaves the hook's set");
    }

    /// D2's partial index: one live row per key, but a revoked phone may pair again with
    /// the same stable key.
    #[test]
    fn v0_32_a_key_has_one_live_row_and_may_pair_again_after_a_revoke() {
        let v = TestVault::new();
        let key = test_key();
        let (first, _t) = register_device_core(&v.conn, "Phone", "android", &key, 1).unwrap();
        assert!(
            register_device_core(&v.conn, "Phone again", "android", &key, 2).is_err(),
            "two live rows with one key are refused"
        );
        revoke_device_core(&v.conn, &first.id, 3).unwrap();
        let (again, token) = register_device_core(&v.conn, "Phone again", "android", &key, 4).unwrap();
        assert_eq!(authenticate(&v.conn, &token, &key).unwrap().map(|d| d.0), Some(again.id));
    }

    /// D5: the reservation is all or nothing. A busy slot is never overwritten and costs
    /// the new code nothing; a wrong code reserves nothing.
    #[test]
    fn v0_32_reserving_the_pending_slot_never_overwrites_a_prompt() {
        let slot = std::sync::Mutex::new(None);
        let issued = PairingCode::issue(0);
        let code_text = issued.code.clone();
        let code = std::sync::Mutex::new(Some(issued));
        let pending = |id: &str, key: &str| PendingPairing {
            request_id: id.into(),
            device_name: "Pixel".into(),
            platform: "android".into(),
            endpoint_id: key.into(),
            responder: tokio::sync::oneshot::channel().0,
        };

        assert!(matches!(
            reserve_pending(&slot, &code, "wrong", 1, pending("x", "kkkk")),
            Err(ReserveError::Claim(ClaimError::Mismatch))
        ));
        assert!(slot.lock().unwrap().is_none(), "a wrong code reserves nothing");

        let first = reserve_pending(&slot, &code, &code_text, 2, pending("one", "abcdef1234")).unwrap();
        assert_eq!((first.request_id.as_str(), first.key_short.as_str()), ("one", "ABCDEF12"));

        let fresh = PairingCode::issue(0);
        let fresh_text = fresh.code.clone();
        *code.lock().unwrap() = Some(fresh);
        assert!(matches!(
            reserve_pending(&slot, &code, &fresh_text, 3, pending("two", "ffff")),
            Err(ReserveError::Busy)
        ));
        let kept = slot.lock().unwrap();
        let kept = kept.as_ref().unwrap();
        assert_eq!((kept.request_id.as_str(), kept.endpoint_id.as_str()), ("one", "abcdef1234"));
        assert!(code.lock().unwrap().as_ref().unwrap().blocked_by(4).is_none(), "the fresh code is unburned");
    }

    /// The desktop identity both apps' tests share (`packages/shared/src/fixtures`).
    fn endpoint_fixture() -> serde_json::Value {
        serde_json::from_str(include_str!("../../../../packages/shared/src/fixtures/iroh-endpoint.json")).unwrap()
    }

    /// The shared fixture is what iroh really produces: the phone's tests parse this key
    /// and compare this short code, so a fixture that drifted from iroh would let them pass
    /// while a real desktop's QR fails on the phone (Stage B review, round 1).
    #[test]
    fn v0_32_shared_endpoint_fixture_matches_iroh() {
        let fixture = endpoint_fixture();
        let byte = u8::try_from(fixture["secretKeyByte"].as_u64().unwrap()).unwrap();
        let id = iroh::SecretKey::from_bytes(&[byte; 32]).public();
        assert_eq!(id.to_string(), fixture["endpointId"].as_str().unwrap());
        assert_eq!(crate::server::iroh_transport::short_code(&id), fixture["shortCode"].as_str().unwrap());
    }

    /// D8: QR v2 carries exactly the contract's keys, camelCase, and `v` is 2. The key is a
    /// real one, in iroh 1.3's Display form (64 lowercase hex), as `pairing_info` puts it.
    #[test]
    fn v0_32_the_qr_is_v2_with_exactly_the_contracts_keys() {
        let fixture = endpoint_fixture();
        let id = iroh::SecretKey::from_bytes(&[7u8; 32]).public().to_string();
        assert_eq!(id, fixture["endpointId"].as_str().unwrap());
        assert!(id.len() == 64 && id.chars().all(|c| matches!(c, '0'..='9' | 'a'..='f')), "{id}");
        let qr = qr_payload(&id, Some("https://relay.example/"), &["192.168.1.5:7414".into()], "vid", "c0de");
        let mut keys: Vec<&str> = qr.as_object().unwrap().keys().map(String::as_str).collect();
        keys.sort_unstable();
        assert_eq!(keys, vec!["addrs", "code", "endpointId", "relayUrl", "v", "vaultId"]);
        assert_eq!(qr["v"], 2);
        assert_eq!(qr["endpointId"], id.as_str());
        assert!(qr_payload(&id, None, &[], "vid", "c0de")["relayUrl"].is_null());
        assert_eq!(direct_hints(Some("10.0.0.2"), None, Some(7414)), vec!["10.0.0.2:7414".to_string()]);
        assert!(direct_hints(Some("10.0.0.2"), Some("100.64.0.1"), None).is_empty(), "no port, no hints");
    }

    /// The device list shows the key's short code, and never the key or a token.
    #[test]
    fn v0_32_the_device_list_shows_the_short_code_only() {
        let v = TestVault::new();
        let key = test_key();
        register_device_core(&v.conn, "Phone", "android", &key, 1).unwrap();
        let listed = list_devices_core(&v.conn).unwrap();
        assert_eq!(listed[0].key_short.as_deref(), Some(key[..8].to_ascii_uppercase().as_str()));
        let json = serde_json::to_string(&listed[0]).unwrap();
        assert!(!json.contains(&key), "the full key stays out of the UI payload: {json}");
        assert!(json.contains("\"keyShort\"") && json.contains("\"path\":null"));
    }

    /// The scan the plan calls a guardrail on top of the `PeerKey` boundary: outside this
    /// file, nothing looks a device up by token except through `authenticate`, which also
    /// checks the key. Test modules and comments are skipped.
    #[test]
    fn v0_32_only_authenticate_looks_a_device_up_by_token() {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let mut offenders = Vec::new();
        for entry in walkdir::WalkDir::new(&root).into_iter().flatten() {
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) != Some("rs") || path.ends_with("pairing.rs") {
                continue;
            }
            let text = std::fs::read_to_string(path).unwrap();
            let live = text.split("#[cfg(test)]").next().unwrap_or("");
            for line in live.lines().filter(|l| !l.trim_start().starts_with("//")) {
                if line.contains("device_for_token(") {
                    offenders.push(format!("{}: {}", path.display(), line.trim()));
                }
            }
        }
        assert!(offenders.is_empty(), "token lookups that skip the key check: {offenders:#?}");
    }

    /// The name of the fn a source line opens, if it opens one.
    fn opens_fn(line: &str) -> Option<&str> {
        let mut rest = line.trim_start();
        for prefix in ["pub(crate) ", "pub ", "async ", "unsafe "] {
            rest = rest.strip_prefix(prefix).unwrap_or(rest);
        }
        let rest = rest.strip_prefix("fn ")?;
        rest.split(['(', '<']).next()
    }

    /// D4 (Stage B review, round 2): every live `revoked_at` write is in one of the two
    /// revoke cores, and every live call of a core is the `rows` of a `revoke_gated`, which
    /// waits out the phone's writes outside the database before the revoke returns. A
    /// revoke written any other way compiles, passes every other test, and lets a mode
    /// write or an upload land after it has returned. Test modules and comments are
    /// skipped; migrations are SQL, run by `db::open` before any server starts.
    #[test]
    fn v0_32_every_revoke_goes_through_the_gate() {
        const CORES: [&str; 2] = ["revoke_device_core", "revoke_all_devices_core"];
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let (mut sql_writes, mut gated, mut offenders) = (Vec::new(), 0, Vec::new());
        for entry in walkdir::WalkDir::new(&root).into_iter().flatten() {
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) != Some("rs") {
                continue;
            }
            let file = path.strip_prefix(&root).unwrap().to_string_lossy().replace('\\', "/");
            let text = std::fs::read_to_string(path).unwrap();
            let live = text.split("#[cfg(test)]").next().unwrap_or("");
            let code: Vec<&str> = live.lines().filter(|l| !l.trim_start().starts_with("//")).collect();
            let mut current = "";
            for (i, line) in code.iter().enumerate() {
                if let Some(name) = opens_fn(line) {
                    current = name;
                    continue;
                }
                if line.contains("SET revoked_at") || line.contains("revoked_at =") {
                    sql_writes.push(format!("{file}::{current}"));
                    if !(file == "pairing.rs" && CORES.contains(&current)) {
                        offenders.push(format!("{file}::{current}: a revoked_at write: {}", line.trim()));
                    }
                }
                if CORES.iter().any(|core| line.contains(&format!("{core}("))) {
                    if code[i.saturating_sub(3)..=i].iter().any(|l| l.contains("revoke_gated(")) {
                        gated += 1;
                    } else {
                        offenders.push(format!("{file}::{current}: an ungated revoke: {}", line.trim()));
                    }
                }
            }
        }
        sql_writes.sort();
        assert_eq!(
            sql_writes,
            vec!["pairing.rs::revoke_all_devices_core", "pairing.rs::revoke_device_core"],
            "the scan should find the two cores' writes"
        );
        assert!(gated >= 3, "the scan should find the revoke paths (found {gated} gated calls)");
        assert!(offenders.is_empty(), "revokes that skip the revoke gate: {offenders:#?}");
    }
}
