//! v0.37.1 round 10 (ADR-0059): phone and desktop sync only when they speak the same sync
//! protocol.
//!
//! Every release so far stayed compatible with older peers by guessing what a missing field
//! meant. Rounds 3–9 of the v0.37.1 review kept finding data a guess could lose (an older
//! phone's push replacing a newer original, a timing fill from an older peer). Before the public
//! release, the user chose to require compatible versions instead: a phone whose protocol is
//! not this desktop's can still reach `/health`, report itself and disconnect, but every route
//! that reads or writes the Vault answers `426 Upgrade Required`, and the phone keeps its
//! unsent work until both sides match.
//!
//! **Why every deployed phone stops here.** No phone before this one sends
//! `x-tesseract-sync-protocol`, so a missing header is an older phone. Every released phone
//! (read at releases 0.9.0, 0.12.0, 0.14.1, 0.15.0, 0.16.1 and 0.17.0) reads a status other than
//! 401, 409 and the restart 503 as a
//! plain error: its push loop keeps `needs_push`, its pull throws before the cursor moves, and
//! nothing unpairs it. 426 is none of those three, on purpose:
//!   * 401 unpairs the phone and deletes its only credential;
//!   * 409 makes a phone take the desktop's row over its own edit;
//!   * a 503 with `x-tesseract-restarted` is sent again once.
//!
//! **Which routes stay open** (`open_to_any_protocol`): the four that are about the phone
//! itself and never touch Vault data, so an older phone keeps reporting and the desktop can
//! name it in Settings → Phone sync. `POST /pair` sits outside the authenticated router and
//! is never gated, so pairing is unchanged.
//!
//! The gate runs **after** authentication (`server::authenticated`): an unknown or revoked
//! token is still a 401, whatever protocol it claims.

use axum::http::Method;

/// The sync protocol this desktop speaks. Mirrors `SYNC_PROTOCOL` in
/// `packages/shared/src/sync-protocol.ts`; `scripts/lib/sync-protocol.test.ts` keeps the two
/// equal. Raise it (in both places) whenever a change to the wire would let an older peer lose
/// or corrupt data, i.e. whenever the old code would have needed a compatibility guess.
pub const SYNC_PROTOCOL: u32 = 1;

/// The request header a phone names its protocol in. Mirrors `SYNC_PROTOCOL_HEADER`.
pub(crate) const SYNC_PROTOCOL_HEADER: &str = "x-tesseract-sync-protocol";

/// The `error` of a 426 body. Mirrors `SYNC_PROTOCOL_REFUSED`.
pub(crate) const SYNC_PROTOCOL_REFUSED: &str = "sync-protocol-mismatch";

/// How a caller's protocol compares with this desktop's.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum PeerCompat {
    Compatible,
    /// An older phone: no header (every release before this protocol), a lower number, or a
    /// header that does not parse (nothing this project ever sent).
    PhoneNeedsUpdate { phone: Option<u32> },
    /// The phone speaks a newer protocol than this desktop.
    DesktopNeedsUpdate { phone: u32 },
}

/// The caller's compatibility from its `x-tesseract-sync-protocol` header. Pure, so the rule
/// has tests; the middleware only reads the header and acts on the answer.
pub(crate) fn peer_compat(header: Option<&str>) -> PeerCompat {
    match header.map(str::trim).and_then(|h| h.parse::<u32>().ok()) {
        Some(n) if n == SYNC_PROTOCOL => PeerCompat::Compatible,
        Some(n) if n > SYNC_PROTOCOL => PeerCompat::DesktopNeedsUpdate { phone: n },
        other => PeerCompat::PhoneNeedsUpdate { phone: other },
    }
}

/// The routes an incompatible phone may still use. None of them reads or writes Vault data:
/// the health probe (where a newer phone learns this desktop's protocol), the phone's report on
/// itself, the parked command channel, and Disconnect. Mirrors `routeOpenToAnyProtocol`.
pub(crate) fn open_to_any_protocol(method: &Method, path: &str) -> bool {
    matches!(
        (method.as_str(), path),
        ("GET", "/health")
            | ("POST", "/devices/me/sync-report")
            | ("GET", "/devices/me/commands")
            | ("DELETE", "/devices/me")
    )
}

/// What Settings → Phone sync shows for an incompatible phone, in place of whatever that phone
/// reported (an older phone can only say "API error 426"). `None` when compatible.
pub(crate) fn device_status(compat: PeerCompat) -> Option<&'static str> {
    match compat {
        PeerCompat::Compatible => None,
        PeerCompat::PhoneNeedsUpdate { .. } => Some(
            "Sync paused: update Tesseract on this phone. It is older than this desktop. \
             Its unsynced changes stay on the phone until it is updated.",
        ),
        PeerCompat::DesktopNeedsUpdate { .. } => Some(
            "Sync paused: update Tesseract on this desktop. This phone runs a newer version. \
             Its unsynced changes stay on the phone until this desktop is updated.",
        ),
    }
}

/// The 426 body: which side needs the update and both protocols, so a phone that knows this
/// protocol pauses and says which device to update. Mirrors `SyncProtocolRefusal`.
pub(crate) fn refusal_body(compat: PeerCompat) -> serde_json::Value {
    let (update, phone) = match compat {
        PeerCompat::Compatible => ("none", Some(SYNC_PROTOCOL)),
        PeerCompat::PhoneNeedsUpdate { phone } => ("phone", phone),
        PeerCompat::DesktopNeedsUpdate { phone } => ("desktop", Some(phone)),
    };
    serde_json::json!({
        "error": SYNC_PROTOCOL_REFUSED,
        "update": update,
        "desktopProtocol": SYNC_PROTOCOL,
        "phoneProtocol": phone,
        "message": device_status(compat),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn v0_37_1_round10_a_missing_or_lower_header_is_a_phone_that_needs_updating() {
        assert_eq!(peer_compat(None), PeerCompat::PhoneNeedsUpdate { phone: None });
        assert_eq!(peer_compat(Some("0")), PeerCompat::PhoneNeedsUpdate { phone: Some(0) });
        assert_eq!(peer_compat(Some("garbage")), PeerCompat::PhoneNeedsUpdate { phone: None });
        assert_eq!(peer_compat(Some("")), PeerCompat::PhoneNeedsUpdate { phone: None });
    }

    #[test]
    fn v0_37_1_round10_the_same_protocol_is_compatible_and_a_higher_one_needs_this_desktop_updated() {
        assert_eq!(peer_compat(Some(&SYNC_PROTOCOL.to_string())), PeerCompat::Compatible);
        assert_eq!(peer_compat(Some(&format!(" {SYNC_PROTOCOL} "))), PeerCompat::Compatible);
        let newer = SYNC_PROTOCOL + 1;
        assert_eq!(peer_compat(Some(&newer.to_string())), PeerCompat::DesktopNeedsUpdate { phone: newer });
    }

    #[test]
    fn v0_37_1_round10_only_routes_about_the_phone_itself_stay_open() {
        for (m, p) in [
            (Method::GET, "/health"),
            (Method::POST, "/devices/me/sync-report"),
            (Method::GET, "/devices/me/commands"),
            (Method::DELETE, "/devices/me"),
        ] {
            assert!(open_to_any_protocol(&m, p), "{m} {p}");
        }
        for (m, p) in [
            (Method::GET, "/objects"),
            (Method::POST, "/objects"),
            (Method::PATCH, "/objects/x"),
            (Method::PUT, "/attachments/x"),
            (Method::GET, "/attachments/x"),
            (Method::GET, "/tombstones"),
            (Method::GET, "/tags"),
            (Method::PUT, "/romanize-overrides"),
            (Method::PUT, "/settings/hindi-script"),
            (Method::PUT, "/settings/transcription-mode"),
            (Method::POST, "/sync/run"),
            (Method::GET, "/search"),
            (Method::POST, "/health"),
            (Method::GET, "/devices/me"),
        ] {
            assert!(!open_to_any_protocol(&m, p), "{m} {p}");
        }
    }

    #[test]
    fn v0_37_1_round10_the_refusal_names_the_device_to_update() {
        let older = refusal_body(PeerCompat::PhoneNeedsUpdate { phone: None });
        assert_eq!(older["error"], SYNC_PROTOCOL_REFUSED);
        assert_eq!(older["update"], "phone");
        assert_eq!(older["desktopProtocol"], SYNC_PROTOCOL);
        assert!(older["phoneProtocol"].is_null());
        let newer = refusal_body(PeerCompat::DesktopNeedsUpdate { phone: SYNC_PROTOCOL + 1 });
        assert_eq!(newer["update"], "desktop");
        assert_eq!(newer["phoneProtocol"], SYNC_PROTOCOL + 1);
        assert!(device_status(PeerCompat::Compatible).is_none());
        assert!(device_status(PeerCompat::PhoneNeedsUpdate { phone: None }).unwrap().contains("on this phone"));
        assert!(device_status(PeerCompat::DesktopNeedsUpdate { phone: 9 }).unwrap().contains("on this desktop"));
    }
}
