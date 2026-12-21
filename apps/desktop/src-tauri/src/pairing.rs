//! v0.10 D2/D3/D5, rewritten in v0.21 (ADR-0032): pairing-code lifecycle, the device
//! registry, the QR pairing screen's payload, and the mDNS LAN-discovery
//! advertisement. All Settings-screen-facing — no HTTP handlers live here (that's
//! `server::`), though `server::handlers::pair` drives most of what's below.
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

const SERVICE_TYPE: &str = "_tesseract._tcp.local.";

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
/// This protects the database at rest. It does **nothing** for the wire, where the
/// token still travels in cleartext on the local-network fallback until v0.22.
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
pub struct PendingPairing {
    pub request_id: String,
    pub device_name: String,
    pub platform: String,
    pub remote_addr: String,
    pub responder: tokio::sync::oneshot::Sender<bool>,
}

/// What the approval dialog is told. The `pairing-request` event payload.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PairingRequest {
    pub request_id: String,
    pub device_name: String,
    pub platform: String,
    pub remote_addr: String,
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
}

/// **`token_hash` is deliberately absent and must stay absent.** These columns are
/// what `Device` serialises to the frontend, and a field that exists gets rendered
/// eventually — `token_prefix` is enough to tell two rows apart without the list
/// ever holding anything usable.
const DEVICE_COLS: &str = concat!(
    "id, name, platform, token_prefix, created_at, last_seen_at, revoked_at, ",
    "last_sync_at, last_sync_status, pending_objects, pending_attachments"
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

/// Mint a credential for an approved device. Returns the row and the **plaintext
/// token**, which is the only time it exists outside the phone — the caller hands it
/// straight to the HTTP response and drops it.
pub fn register_device_core(
    conn: &Connection,
    name: &str,
    platform: &str,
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
        "INSERT INTO devices (id, name, platform, token_hash, token_prefix, created_at) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![id, name, platform, hash_token(&token), prefix, now],
    )?;
    let device = conn.query_row(
        &format!("SELECT {DEVICE_COLS} FROM devices WHERE id = ?1"),
        params![id],
        row_to_device,
    )?;
    Ok((device, token))
}

/// The auth lookup. **The `revoked_at IS NULL` clause is the whole point** — drop it
/// and every device ever revoked authenticates again, silently.
///
/// Returns the device id and its current `last_seen_at`, so the caller can decide
/// whether the throttle window (D10) has elapsed without a second query.
pub fn device_for_token(
    conn: &Connection,
    token: &str,
) -> rusqlite::Result<Option<(String, Option<i64>)>> {
    conn.query_row(
        "SELECT id, last_seen_at FROM devices WHERE token_hash = ?1 AND revoked_at IS NULL",
        params![hash_token(token)],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )
    .optional()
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

/// v0.37.1 round 10 (ADR-0059): the sync protocol gate refused this device. Its row says which
/// device needs the update (`server::compat::device_status`), so Settings → Phone sync can name
/// it even for a phone too old to report anything but "API error 426". The counts are left as
/// the phone last reported them. Written only when the status changes, so a refused sync run's
/// dozen requests cost one write; `revoked_at IS NULL` like every device write.
pub fn record_incompatible_peer(conn: &Connection, id: &str, now: i64, status: &str) -> rusqlite::Result<usize> {
    let status = clamp_sync_status(status);
    conn.execute(
        "UPDATE devices SET last_sync_at = ?1, last_sync_status = ?2 \
         WHERE id = ?3 AND revoked_at IS NULL AND last_sync_status IS NOT ?2",
        params![now, status, id],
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
    for d in &mut devices {
        d.connected = connected.iter().any(|id| id == &d.id);
    }
    Ok(devices)
}

#[tauri::command]
pub fn revoke_device(app: AppHandle, id: String) -> Result<(), String> {
    let now = crate::commands::objects::now_ms();
    with_db(&app, |c| revoke_device_core(c, &id, now))?;
    cut_channel(&app, &id);
    Ok(())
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
#[tauri::command]
pub fn revoke_all_devices(app: AppHandle) -> Result<usize, String> {
    let now = crate::commands::objects::now_ms();
    let ids = with_db(&app, |c| revoke_all_devices_core(c, now))?;
    for id in &ids {
        cut_channel(&app, id);
    }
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

/// Answer the pending pairing. `approved` false is a Deny; either way the pending
/// slot is cleared, so a stale dialog can't answer the *next* request.
///
/// A send failure means the handler already gave up (timed out, or the phone hung up)
/// — not an error worth surfacing, since the outcome is the same either way.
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
    slot.as_ref().map(|p| PairingRequest {
        request_id: p.request_id.clone(),
        device_name: p.device_name.clone(),
        platform: p.platform.clone(),
        remote_addr: p.remote_addr.clone(),
    })
}

#[tauri::command]
pub fn answer_pairing(app: AppHandle, request_id: String, approved: bool) -> Result<(), String> {
    let state = app.state::<AppState>();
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

/// D3, as amended by v0.21: `{ tsAddr, lanAddr, port, vaultId, code }`. One scan
/// bootstraps both transports, a Vault-identity sanity check, and a claim on a code —
/// **not** a credential. Addresses are re-detected on every call (not cached), since
/// the pairing pane wants them fresh each time it opens.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PairingInfo {
    pub ts_addr: Option<String>,
    pub lan_addr: Option<String>,
    pub port: u16,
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

/// Issue a fresh Pairing Code and render its QR. **Every call mints a new code and
/// discards the previous one**, which is why the Settings pane requests this on an
/// explicit "Show pairing code" rather than on mount: a QR left permanently on screen
/// is the thing v0.21 exists to remove.
#[tauri::command]
pub fn pairing_info(app: AppHandle) -> Result<PairingInfo, String> {
    let cfg = crate::vault::read_config(&app).ok_or("vault not initialized")?;
    let vault_id = crate::vault::ensure_vault_id(&app)?;
    let ts_addr = crate::server::detect_tailscale_addr();
    let lan_addr = crate::server::detect_lan_addr();

    let issued = PairingCode::issue(crate::commands::objects::now_ms());
    let code = issued.code.clone();
    let expires_at = issued.expires_at();
    {
        let state = app.state::<AppState>();
        *state.pairing_code.lock().unwrap() = Some(issued);
    }

    // v0.21 D14: a pane that is about to be scanned should advertise the address the
    // server is actually listening on. With the LAN fallback off there is no LAN
    // address to offer, and sending one would have the phone probe an address that
    // refuses it before falling through to Tailscale.
    let lan_addr = if cfg.allow_lan_fallback { lan_addr } else { None };

    let payload = serde_json::json!({
        "tsAddr": ts_addr,
        "lanAddr": lan_addr,
        "port": cfg.server_port,
        "vaultId": vault_id,
        "code": code,
    })
    .to_string();
    let qr_svg = QrCode::new(payload.as_bytes())
        .map_err(|e| e.to_string())?
        .render::<svg::Color>()
        .min_dimensions(240, 240)
        .build();

    Ok(PairingInfo {
        ts_addr,
        lan_addr,
        port: cfg.server_port,
        vault_id,
        code,
        expires_at,
        qr_svg,
    })
}

/// D5: advertise `_tesseract._tcp.local` with `{vaultId, port}` TXT records while the
/// server runs — the LAN-discovery fallback for when the phone's stored `lanAddr`
/// has gone stale (router reassigned it a new IP). Best-effort: mDNS is a nice-to-
/// have fallback, not load-bearing, so failures are logged and swallowed rather than
/// blocking the server from starting.
///
/// v0.21 D14: `server::start` only calls this when the LAN fallback is on. Announcing
/// a service to a network the server is not listening on would be disclosure with no
/// upside.
pub fn start_mdns(app: &AppHandle, port: u16) {
    let Some(vault_id) = crate::vault::read_config(app).and_then(|c| c.vault_id) else { return };
    let Some(lan_ip) = crate::server::detect_lan_addr() else { return };
    let Ok(daemon) = mdns_sd::ServiceDaemon::new() else { return };
    let host_name = "tesseract.local.";
    let port_str = port.to_string();
    let properties = [("vaultId", vault_id.as_str()), ("port", port_str.as_str())];
    let Ok(service) = mdns_sd::ServiceInfo::new(
        SERVICE_TYPE,
        &vault_id,
        host_name,
        lan_ip.as_str(),
        port,
        &properties[..],
    ) else {
        return;
    };
    if daemon.register(service).is_err() {
        return;
    }
    let state = app.state::<AppState>();
    *state.mdns_daemon.lock().unwrap() = Some(daemon);
}

pub fn stop_mdns(app: &AppHandle) {
    let state = app.state::<AppState>();
    let taken = state.mdns_daemon.lock().unwrap().take();
    if let Some(daemon) = taken {
        let _ = daemon.shutdown();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::TestVault;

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
        let (d1, token1) = register_device_core(&v.conn, "Pixel 8", "android", 100).unwrap();
        let (_d2, token2) = register_device_core(&v.conn, "iPhone", "ios", 200).unwrap();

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
        let (_d, token) = register_device_core(&v.conn, "Pixel", "android", 0).unwrap();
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
        let (d, token) = register_device_core(&v.conn, "Pixel", "android", 0).unwrap();

        let (id, last_seen) = device_for_token(&v.conn, &token).unwrap().unwrap();
        assert_eq!(last_seen, None, "a never-seen device has no last_seen_at");
        assert!(touch_device_if_stale(&v.conn, &id, last_seen, 1_000).unwrap());

        let (_, last_seen) = device_for_token(&v.conn, &token).unwrap().unwrap();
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
        let (d, _t) = register_device_core(&v.conn, "Pixel", "android", 0).unwrap();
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
        let (old, _t0) = register_device_core(&v.conn, "Old phone", "android", 0).unwrap();
        revoke_device_core(&v.conn, &old.id, 50).unwrap();
        let (a, ta) = register_device_core(&v.conn, "Phone A", "android", 100).unwrap();
        let (b, tb) = register_device_core(&v.conn, "Phone B", "ios", 200).unwrap();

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
        let (d, _t) = register_device_core(&v.conn, "Pixel", "android", 0).unwrap();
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

        let (d1, _t) = register_device_core(&v.conn, "Pixel", "android", 100).unwrap();
        assert!(!cap_reached(&v.conn, 2).unwrap());
        register_device_core(&v.conn, "iPhone", "ios", 200).unwrap();
        assert!(cap_reached(&v.conn, 2).unwrap(), "the third device must be refused");

        revoke_device_core(&v.conn, &d1.id, 300).unwrap();
        assert!(
            !cap_reached(&v.conn, 2).unwrap(),
            "revoking must free a slot — the revoked row is still in the table"
        );

        // Lowering the cap below what is already paired refuses the NEXT device and
        // revokes nothing (D11): the two live rows keep working.
        register_device_core(&v.conn, "iPad", "ios", 400).unwrap();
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
        let (d, _t) = register_device_core(&v.conn, "   ", "ios", 0).unwrap();
        assert_eq!(d.name, "Unnamed device");
    }

    /// v0.27 D1: the four reported columns are the whole point of the phase, and the
    /// state that matters most is the one *before* any report — a device paired under
    /// an older build must read as "has told us nothing", never as a failure.
    #[test]
    fn v0_27_a_device_reports_nothing_until_it_reports() {
        let v = TestVault::new();
        let (d, _t) = register_device_core(&v.conn, "Pixel 8", "android", 100).unwrap();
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
        let (d, _t) = register_device_core(&v.conn, "Pixel 8", "android", 100).unwrap();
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
        let (d, _t) = register_device_core(&v.conn, "Pixel 8", "android", 0).unwrap();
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
        let (d, _t) = register_device_core(&v.conn, "Pixel 8", "android", 0).unwrap();
        record_sync_report(&v.conn, &d.id, 1, "ok", -5, -1).unwrap();

        let listed = &list_devices_core(&v.conn).unwrap()[0];
        assert_eq!(listed.pending_objects, Some(0));
        assert_eq!(listed.pending_attachments, Some(0));
    }

    /// The failure path stores the phone's words, not a summary of them.
    #[test]
    fn v0_27_a_failed_run_stores_the_phones_own_error() {
        let v = TestVault::new();
        let (d, _t) = register_device_core(&v.conn, "Pixel 8", "android", 100).unwrap();
        record_sync_report(&v.conn, &d.id, 1_000, "ok", 0, 0).unwrap();
        record_sync_report(&v.conn, &d.id, 2_000, "Network request failed", 2, 0).unwrap();

        let listed = &list_devices_core(&v.conn).unwrap()[0];
        assert_eq!(listed.last_sync_status.as_deref(), Some("Network request failed"));
        assert_eq!(listed.last_sync_at, Some(2_000), "the newest report replaces the last");
    }

    /// v0.37.1 round 10 (ADR-0059): the gate's record names the device to update, writes once per
    /// change (a refused run is a dozen requests), keeps the reported counts, and never touches a
    /// revoked row.
    #[test]
    fn v0_37_1_round10_an_incompatible_peer_is_recorded_once_per_change() {
        let v = TestVault::new();
        let (d, _t) = register_device_core(&v.conn, "Pixel", "android", 1_000).unwrap();
        record_sync_report(&v.conn, &d.id, 1_000, "ok", 3, 1).unwrap();
        assert_eq!(record_incompatible_peer(&v.conn, &d.id, 2_000, "update the phone").unwrap(), 1);
        assert_eq!(record_incompatible_peer(&v.conn, &d.id, 3_000, "update the phone").unwrap(), 0);
        let listed = list_devices_core(&v.conn).unwrap().into_iter().find(|x| x.id == d.id).unwrap();
        assert_eq!(listed.last_sync_status.as_deref(), Some("update the phone"));
        assert_eq!((listed.last_sync_at, listed.pending_objects, listed.pending_attachments), (Some(2_000), Some(3), Some(1)));
        assert_eq!(record_incompatible_peer(&v.conn, &d.id, 4_000, "update the desktop").unwrap(), 1);
        revoke_device_core(&v.conn, &d.id, 5_000).unwrap();
        assert_eq!(record_incompatible_peer(&v.conn, &d.id, 6_000, "update the phone").unwrap(), 0);
    }
}
