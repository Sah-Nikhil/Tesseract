//! v0.10 D2/D3/D5: pairing-token lifecycle, the QR pairing screen's payload, and the
//! mDNS LAN-discovery advertisement — all Settings-screen-facing, no HTTP handlers
//! live here (that's `server::`).

use crate::vault::AppState;
use qrcode::render::svg;
use qrcode::QrCode;
use rand::RngCore;
use serde::Serialize;
use tauri::{AppHandle, Manager};

const SERVICE_TYPE: &str = "_tesseract._tcp.local.";

fn generate_token() -> String {
    let mut bytes = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut bytes);
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// D2: 32-byte random token, generated at first enable, stored in config. Idempotent
/// — returns the existing token if one is already set.
pub fn ensure_token(app: &AppHandle) -> Result<String, String> {
    let mut cfg = crate::vault::read_config(app).ok_or("vault not initialized")?;
    if let Some(t) = &cfg.api_token {
        return Ok(t.clone());
    }
    let token = generate_token();
    cfg.api_token = Some(token.clone());
    crate::vault::write_config(app, &cfg)?;
    Ok(token)
}

/// D2: "Re-pair" — rotates the token, invalidating the old one (rotation *is*
/// revocation; no token DB, no expiry machinery).
#[tauri::command]
pub fn rotate_token(app: AppHandle) -> Result<String, String> {
    let mut cfg = crate::vault::read_config(&app).ok_or("vault not initialized")?;
    let token = generate_token();
    cfg.api_token = Some(token.clone());
    crate::vault::write_config(&app, &cfg)?;
    Ok(token)
}

/// D3: `{ tsAddr, lanAddr, port, token, vaultId }` — one scan bootstraps auth + both
/// transports + a Vault-identity sanity check. Addresses are re-detected on every
/// call (not cached), since the pairing pane wants them fresh each time it opens.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PairingInfo {
    pub ts_addr: Option<String>,
    pub lan_addr: Option<String>,
    pub port: u16,
    pub token: String,
    pub vault_id: String,
    /// SVG XML for the QR code — the frontend embeds it directly (no JS QR library
    /// needed, D3).
    pub qr_svg: String,
}

#[tauri::command]
pub fn pairing_info(app: AppHandle) -> Result<PairingInfo, String> {
    let cfg = crate::vault::read_config(&app).ok_or("vault not initialized")?;
    let vault_id = crate::vault::ensure_vault_id(&app)?;
    let token = ensure_token(&app)?;
    let ts_addr = crate::server::detect_tailscale_addr();
    let lan_addr = crate::server::detect_lan_addr();

    let payload = serde_json::json!({
        "tsAddr": ts_addr,
        "lanAddr": lan_addr,
        "port": cfg.server_port,
        "token": token,
        "vaultId": vault_id,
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
        token,
        vault_id,
        qr_svg,
    })
}

/// D5: advertise `_tesseract._tcp.local` with `{vaultId, port}` TXT records while the
/// server runs — the LAN-discovery fallback for when the phone's stored `lanAddr`
/// has gone stale (router reassigned it a new IP). Best-effort: mDNS is a nice-to-
/// have fallback, not load-bearing, so failures are logged and swallowed rather than
/// blocking the server from starting.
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

    #[test]
    fn v0_10_token_format() {
        let token = generate_token();
        assert_eq!(token.len(), 64, "32 random bytes hex-encoded = 64 chars");
        assert!(token.chars().all(|c| c.is_ascii_hexdigit()));

        let token2 = generate_token();
        assert_ne!(token, token2, "tokens should be randomly generated, not fixed");
    }
}
