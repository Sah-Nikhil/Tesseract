//! What a failed call means, in the four classes the phone tells apart (plan D11):
//! unreachable (`Handshake`), revoked (`NotPaired`, like a 401), wrong desktop key
//! (`WrongKey`), and everything after a connection existed (`Connection`).
//!
//! The Kotlin module turns each variant into the `ERR_IROH_*` code JS branches on
//! (`IrohTransportModule.kt`, `index.ts` `IROH_ERRORS`).

use iroh::endpoint::{ConnectError, ConnectingError, ConnectionError};

/// Every failure, flattened to its message on the Kotlin side.
#[derive(Debug, thiserror::Error, uniffi::Error)]
#[uniffi(flat_error)]
pub enum IrohError {
    /// No Device Key has been handed over yet (`configure`), so there is nothing to
    /// bind an endpoint with. Kotlin always configures first; this is a wiring bug.
    #[error("the iroh transport has no device key; call configure() first")]
    NotStarted,
    #[error("invalid input: {0}")]
    InvalidInput(String),
    /// No connection to the pinned desktop key was ever made: no route, no answer, or
    /// a handshake that stopped for a reason other than the two below. Nothing of the
    /// request was sent. JS treats it as "desktop unreachable".
    #[error("handshake failed, no request sent: {0}")]
    Handshake(String),
    /// The peer at a dialled address presented another key than the pinned desktop key
    /// (our TLS verifier refused it). Nothing of the request was sent.
    #[error("the peer is not the paired desktop (wrong key): {0}")]
    WrongKey(String),
    /// The desktop closed the connection with `NOT_PAIRED_CODE`: it does not know this
    /// phone's key, or revoked it (plan D3). JS treats it like a 401.
    #[error("the desktop does not accept this phone (not paired): {0}")]
    NotPaired(String),
    #[error("connection failed: {0}")]
    Connection(String),
    #[error("timed out")]
    Timeout,
    #[error("transfer stalled: no bytes moved for {0} s")]
    Stalled(u64),
    #[error("cancelled")]
    Cancelled,
    #[error("file error: {0}")]
    File(String),
    #[error("internal error: {0}")]
    Internal(String),
}

/// The QUIC application close code the desktop's `EndpointHooks::after_handshake` uses
/// to refuse a key it does not know (`tmp/stageB/contract.md`, plan D3). Its reason is
/// `b"not paired"`, but only the code is compared: the reason is for logs.
pub const NOT_PAIRED_CODE: u64 = 0x7401;

/// QUIC carries a TLS alert as transport error code 0x100 + alert (RFC 9001 § 4.8).
pub fn is_tls_alert(code: u64) -> bool {
    (0x100..0x200).contains(&code)
}

/// The exact signal of a refused peer key, and nothing wider. In iroh 1.3.0 the dialling
/// side checks the server's raw public key in `ServerCertificateVerifier::verify_server_cert`
/// (`iroh-1.3.0/src/tls/verifier.rs`): a key that is not the dialled `EndpointId` returns
/// `rustls::Error::InvalidCertificate(CertificateError::UnknownIssuer)`. rustls 0.23.46
/// sends that as the `unknown_ca` alert (`From<CertificateError> for AlertDescription`,
/// `rustls-0.23.46/src/error.rs`; `UnknownCA => 0x30` in `src/enums.rs`), and noq-proto
/// 1.3.0 turns it into our own `TransportError { code: Code::crypto(alert), reason:
/// e.to_string() }` (`noq-proto-1.3.0/src/crypto/rustls.rs`, `read_handshake`), where the
/// reason is rustls's `Display`: `invalid peer certificate: UnknownIssuer`. Both the code
/// and the reason prefix have to match. A peer's alert (`ConnectionClosed`) is never this:
/// it is the desktop judging us, not us judging the desktop's key.
pub const KEY_REFUSED_CODE: u64 = 0x100 | 0x30;
pub const KEY_REFUSED_REASON: &str = "invalid peer certificate";

/// Whether the desktop closed this connection because it does not accept our key.
pub fn is_not_paired(e: &ConnectionError) -> bool {
    matches!(e, ConnectionError::ApplicationClosed(c) if u64::from(c.error_code) == NOT_PAIRED_CODE)
}

/// Whether our own TLS verifier refused the key the peer presented.
pub fn is_wrong_key(e: &ConnectionError) -> bool {
    matches!(
        e,
        ConnectionError::TransportError(t)
            if u64::from(t.code) == KEY_REFUSED_CODE && t.reason.starts_with(KEY_REFUSED_REASON)
    )
}

/// A connection error from the dial itself (no connection yet, so no request sent).
pub fn from_dial_connection_error(e: &ConnectionError) -> IrohError {
    if is_not_paired(e) {
        IrohError::NotPaired(e.to_string())
    } else if is_wrong_key(e) {
        IrohError::WrongKey(e.to_string())
    } else {
        IrohError::Handshake(e.to_string())
    }
}

/// `Endpoint::connect` failed. Only the QUIC connection error inside says why; every
/// other variant (no address to try, the endpoint closed, a failed handshake finaliser)
/// is "the desktop could not be reached".
pub fn from_connect_error(e: &ConnectError) -> IrohError {
    match e {
        ConnectError::Connection { source, .. } => from_dial_connection_error(source),
        ConnectError::Connecting {
            source: ConnectingError::ConnectionError { source, .. },
            ..
        } => from_dial_connection_error(source),
        other => IrohError::Handshake(other.to_string()),
    }
}

/// A failure once a connection existed (opening a stream, sending, reading). The
/// connection's close reason wins: a desktop that refuses the key may complete the
/// handshake from our side and close a moment later, so the stream error alone would
/// read as a generic network failure.
pub fn from_established(close_reason: Option<&ConnectionError>, detail: String) -> IrohError {
    match close_reason {
        Some(reason) if is_not_paired(reason) => IrohError::NotPaired(reason.to_string()),
        Some(reason) => IrohError::Connection(format!("{detail} (connection: {reason})")),
        None => IrohError::Connection(detail),
    }
}

/// An error and every source under it, joined with `: `, for messages that otherwise
/// say only "connection error".
pub fn chain_text(e: &(dyn std::error::Error + 'static)) -> String {
    let mut text = e.to_string();
    let mut next = e.source();
    while let Some(cause) = next {
        let piece = cause.to_string();
        if !text.contains(&piece) {
            text.push_str(": ");
            text.push_str(&piece);
        }
        next = cause.source();
    }
    text
}

#[cfg(test)]
mod tests {
    use super::*;
    use iroh::endpoint::{ApplicationClose, TransportError, TransportErrorCode, VarInt};

    fn app_close(code: u32, reason: &'static [u8]) -> ConnectionError {
        ConnectionError::ApplicationClosed(ApplicationClose {
            error_code: VarInt::from_u32(code),
            reason: bytes::Bytes::from_static(reason),
        })
    }

    fn tls(alert: u8, reason: &str) -> ConnectionError {
        ConnectionError::TransportError(TransportError::new(
            TransportErrorCode::crypto(alert),
            reason.to_string(),
        ))
    }

    #[test]
    fn v0_32_close_code_0x7401_is_not_paired_at_dial_and_after() {
        let refused = app_close(0x7401, b"not paired");
        assert!(matches!(from_dial_connection_error(&refused), IrohError::NotPaired(_)));
        assert!(matches!(
            from_established(Some(&refused), "reading the response".into()),
            IrohError::NotPaired(_)
        ));
        // Only the code counts, not the reason text.
        let other_reason = app_close(0x7401, b"");
        assert!(is_not_paired(&other_reason));
        // Another application code is an ordinary close.
        let other = app_close(0x7402, b"not paired");
        assert!(!is_not_paired(&other));
        assert!(matches!(from_dial_connection_error(&other), IrohError::Handshake(_)));
        assert!(matches!(from_established(Some(&other), "x".into()), IrohError::Connection(_)));
        assert!(matches!(from_established(None, "x".into()), IrohError::Connection(_)));
    }

    #[test]
    fn v0_32_our_tls_refusing_the_key_is_wrong_key() {
        let wrong = tls(0x30, "invalid peer certificate: UnknownIssuer");
        assert!(matches!(from_dial_connection_error(&wrong), IrohError::WrongKey(_)));
        // Another rustls certificate complaint with the same alert still names the key.
        assert!(is_wrong_key(&tls(0x30, "invalid peer certificate: BadSignature")));
        // Any other alert, or the same alert for another reason, is "unreachable".
        let alpn = tls(0x78, "peer doesn't support any known protocol");
        assert!(matches!(from_dial_connection_error(&alpn), IrohError::Handshake(_)));
        let same_alert_other_reason = tls(0x30, "something else");
        assert!(matches!(from_dial_connection_error(&same_alert_other_reason), IrohError::Handshake(_)));
        // A timeout or reset never reached a key.
        assert!(matches!(from_dial_connection_error(&ConnectionError::TimedOut), IrohError::Handshake(_)));
        assert!(matches!(from_dial_connection_error(&ConnectionError::Reset), IrohError::Handshake(_)));
        assert!(is_tls_alert(0x100 + 42));
        assert!(!is_tls_alert(0x0a));
    }

    #[test]
    fn v0_32_chain_text_names_every_cause_once() {
        #[derive(Debug)]
        struct Outer(std::io::Error);
        impl std::fmt::Display for Outer {
            fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                f.write_str("connection error")
            }
        }
        impl std::error::Error for Outer {
            fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
                Some(&self.0)
            }
        }
        let e = Outer(std::io::Error::other("stream reset by peer: error 0"));
        assert_eq!(chain_text(&e), "connection error: stream reset by peer: error 0");
    }
}
