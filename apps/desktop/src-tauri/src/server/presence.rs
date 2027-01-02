//! v0.27 (ADR-0042) — which phones are holding a channel open right now, and the
//! wire the desktop uses to tell one of them to sync.
//!
//! **In memory on purpose**, exactly like `pairing_code` and `pending_pair`
//! (`vault.rs`): a connection that survived a restart would be a connection to
//! nothing. Everything durable about a device lives on its `devices` row.
//!
//! Three properties this module exists to keep:
//!
//!   * **Registration is RAII.** `Registration`'s `Drop` removes the entry, so a
//!     handler that returns early, errors, or is cancelled when the phone walks out
//!     of Wi-Fi range cannot leave a ghost marked connected. A ghost is the failure
//!     that makes the desktop's "Sync now" button lie — it stays enabled against a
//!     phone that is gone, and the sync it promises never happens.
//!   * **One parked request per device** (D5). A second `register` displaces the
//!     first, whose receiver then resolves to an error and returns an empty command
//!     list. That bounds the resource without a rate limiter, and mirrors
//!     `pending_pair`'s "at most one at a time, refuse rather than queue".
//!   * **A revoked device is dropped from the map.** Same rule as every auth lookup
//!     filtering `revoked_at IS NULL`: a credential that is cut off must stop being
//!     reachable everywhere, not just at the door.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use crate::AppHandle;
use tauri::{Emitter, Manager};

/// What the desktop can ask a phone to do. One variant today; an enum because the
/// wire format should not have to change to gain a second.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DeviceCommand {
    /// Run a sync now. The phone's `runSync` already coalesces overlapping triggers,
    /// so this is safe to send while one is in flight.
    Sync,
}

/// The frontend's view of who is connected. Emitted as `device-presence` so the
/// Inbox pill updates the moment a phone arrives or leaves, rather than on its 30s
/// fallback poll.
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PresenceEvent {
    pub device_id: String,
    pub connected: bool,
}

/// One parked long-poll.
struct Parked {
    /// Distinguishes this parked request from a later one for the same device. A
    /// `Drop` that arrives after it has been displaced must not remove the
    /// *replacement's* entry, or one phone reconnecting would mark itself offline.
    seq: u64,
    tx: tokio::sync::oneshot::Sender<DeviceCommand>,
}

#[derive(Default)]
pub struct Presence {
    parked: Mutex<HashMap<String, Parked>>,
    next_seq: AtomicU64,
}

/// Held for as long as a phone's long-poll is parked. Dropping it deregisters.
///
/// It holds an `AppHandle` so the disconnect event fires from `Drop` too — a
/// connection that ends because the socket died must be as visible as one that ends
/// because the handler returned.
pub struct Registration {
    app: AppHandle,
    device_id: String,
    seq: u64,
}

impl Drop for Registration {
    fn drop(&mut self) {
        let state = self.app.state::<Presence>();
        if state.release(&self.device_id, self.seq) {
            emit_presence(&self.app, &self.device_id, false);
        }
    }
}

impl Presence {
    pub fn new() -> Self {
        Self::default()
    }

    /// Whether `device_id` is holding a channel open right now. Production reads the
    /// whole set at once through `connected_ids`, so this exists for the tests that
    /// assert on one device.
    #[cfg(test)]
    pub fn is_connected(&self, device_id: &str) -> bool {
        self.parked.lock().unwrap().contains_key(device_id)
    }

    /// Every currently-connected device id.
    pub fn connected_ids(&self) -> Vec<String> {
        self.parked.lock().unwrap().keys().cloned().collect()
    }

    /// Hand a command to a parked phone, consuming the parked slot.
    ///
    /// `Err` is the honest answer when nobody is parked, and the desktop UI turns it
    /// into "not connected — open the app on the phone" rather than a spinner that
    /// resolves into nothing (D6).
    pub fn send_command(&self, device_id: &str, cmd: DeviceCommand) -> Result<(), String> {
        let parked = self.parked.lock().unwrap().remove(device_id);
        match parked {
            // `send` fails only when the receiver is already gone, which is the same
            // situation as never having been parked: the phone is not reachable.
            Some(p) => p.tx.send(cmd).map_err(|_| NOT_CONNECTED.to_string()),
            None => Err(NOT_CONNECTED.to_string()),
        }
    }

    /// Drop a device's slot without sending anything — used on revoke, and by
    /// `Registration::drop`. Returns whether a slot was actually freed.
    pub fn disconnect(&self, device_id: &str) -> bool {
        self.parked.lock().unwrap().remove(device_id).is_some()
    }

    /// Forget everyone — the server has stopped, so nothing is reachable.
    ///
    /// Needed because aborting the accept loop does not cancel the per-connection
    /// tasks hyper already spawned: without this, a phone parked when Phone sync was
    /// switched off stays marked connected until its request times out.
    pub fn clear(&self) {
        self.parked.lock().unwrap().clear();
    }

    /// Park a request, displacing whatever was parked for this device before (D5).
    fn park(&self, device_id: &str) -> (tokio::sync::oneshot::Receiver<DeviceCommand>, u64) {
        let (tx, rx) = tokio::sync::oneshot::channel();
        let seq = self.next_seq.fetch_add(1, Ordering::SeqCst);
        // The displaced sender is dropped here, which resolves the older handler's
        // receiver with an error and sends it home with an empty command list.
        self.parked.lock().unwrap().insert(device_id.to_string(), Parked { seq, tx });
        (rx, seq)
    }

    /// Free the slot only if it is still the one `seq` created.
    fn release(&self, device_id: &str, seq: u64) -> bool {
        let mut map = self.parked.lock().unwrap();
        match map.get(device_id) {
            Some(p) if p.seq == seq => {
                map.remove(device_id);
                true
            }
            _ => false,
        }
    }
}

/// The one refusal string, so the handler, the command and the tests cannot drift.
pub const NOT_CONNECTED: &str = "device is not connected";

/// Park `device_id` and hand back the receiver the handler awaits plus the guard that
/// must stay alive for as long as it does.
pub fn register(
    app: &AppHandle,
    device_id: &str,
) -> (tokio::sync::oneshot::Receiver<DeviceCommand>, Registration) {
    let (rx, seq) = {
        let state = app.state::<Presence>();
        state.park(device_id)
    };
    emit_presence(app, device_id, true);
    (rx, Registration { app: app.clone(), device_id: device_id.to_string(), seq })
}

fn emit_presence(app: &AppHandle, device_id: &str, connected: bool) {
    let _ = app.emit(
        "device-presence",
        PresenceEvent { device_id: device_id.to_string(), connected },
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The guard's whole job, exercised through the same `release` the `Drop` impl
    /// calls. A handler that returns early must not leave the device marked
    /// connected — that is the state in which "Sync now" is enabled against a phone
    /// that is gone.
    #[test]
    fn v0_27_releasing_a_registration_frees_the_slot() {
        let p = Presence::new();
        let (_rx, seq) = p.park("d1");
        assert!(p.is_connected("d1"));

        assert!(p.release("d1", seq));
        assert!(!p.is_connected("d1"), "a released registration must free the slot");
    }

    /// D6: the refusal is the feature. A command sent to nobody must be an error the
    /// UI can render, never a silent success.
    #[test]
    fn v0_27_sending_a_command_to_an_unconnected_device_is_an_error() {
        let p = Presence::new();
        assert_eq!(p.send_command("ghost", DeviceCommand::Sync), Err(NOT_CONNECTED.to_string()));
    }

    #[test]
    fn v0_27_a_parked_device_receives_the_command_and_frees_its_slot() {
        let p = Presence::new();
        let (rx, _seq) = p.park("d1");

        assert!(p.send_command("d1", DeviceCommand::Sync).is_ok());
        assert_eq!(rx.blocking_recv().unwrap(), DeviceCommand::Sync);
        assert!(!p.is_connected("d1"), "delivering a command consumes the parked slot");
    }

    /// D5: a second park displaces the first rather than queueing beside it, so one
    /// device can never hold two held requests.
    #[test]
    fn v0_27_a_second_park_displaces_the_first() {
        let p = Presence::new();
        let (rx1, _seq1) = p.park("d1");
        let (_rx2, _seq2) = p.park("d1");

        assert_eq!(p.parked.lock().unwrap().len(), 1, "one slot per device");
        // The displaced sender was dropped, so the older handler's await resolves
        // with an error and it returns an empty command list.
        assert!(rx1.blocking_recv().is_err());
    }

    /// The late-`Drop` case the `seq` exists for: a phone that reconnects before the
    /// old handler has finished unwinding must stay connected.
    #[test]
    fn v0_27_a_late_release_does_not_disconnect_the_replacement() {
        let p = Presence::new();
        let (_rx1, seq1) = p.park("d1");
        let (_rx2, _seq2) = p.park("d1");

        assert!(!p.release("d1", seq1), "the displaced registration owns nothing");
        assert!(p.is_connected("d1"), "the replacement is still parked");
    }

    /// Stopping the server must forget everyone. Aborting the accept loop leaves
    /// hyper's per-connection tasks running, so without this a phone parked at the
    /// moment Phone sync was switched off stays "connected" for up to 25 seconds.
    #[test]
    fn v0_27_clearing_the_map_sends_every_parked_handler_home() {
        let p = Presence::new();
        let (rx_a, _) = p.park("a");
        let (rx_b, _) = p.park("b");

        p.clear();

        assert!(p.connected_ids().is_empty());
        assert!(rx_a.blocking_recv().is_err());
        assert!(rx_b.blocking_recv().is_err());
    }

    /// Revoking a phone must cut the live channel too, not only the next auth lookup.
    #[test]
    fn v0_27_revoking_a_device_drops_its_parked_channel() {
        let p = Presence::new();
        let (rx, _seq) = p.park("d1");

        assert!(p.disconnect("d1"));

        assert!(!p.is_connected("d1"));
        assert!(rx.blocking_recv().is_err(), "the parked handler is sent home");
    }
}
