//! v0.36 fix round 9 (review r8, P2-1): whether a desktop restore has run.
//!
//! The desktop's restore engine (`apps/desktop/src/lib/noteRestore.ts`) gives up waiting
//! after a while, but a restore it gave up on may still be on its way — queued behind the
//! database lock. Guessing from a re-read of the row was wrong (the row could already hold the
//! restored text before the command ran). So each restore carries an id the frontend makes up
//! (`opId`), and this registry is the authority on what happened to it:
//!
//! - a command with an `opId` marks it **running** when it starts and **done** (with its
//!   answer) or **failed** when it ends — also if it panics (`OpGuard`'s drop);
//! - `cancel_note_op` stops it from ever running: an id not yet seen (the command hasn't
//!   arrived) is recorded as **cancelled**, and a command that later arrives with it writes
//!   nothing and fails with `NOTE_OP_CANCELLED`; an id already running, done or failed is
//!   left alone and its state returned;
//! - every `cancel_note_op` call also reads the state, so the engine keeps asking it until it
//!   knows.
//!
//! Fix round 10 (review r9, scoped by the plan's § Failure model): only restores use it now —
//! a save's answer always arrives, so the engine just waits for it. Lost WebView↔Rust messages
//! and a WebView reload mid-restore are out of scope (KNOWN_ISSUES § v0.36).
//!
//! Entries live in memory only. A finished or cancelled entry expires `OP_TTL` after it was
//! last asked about or changed (asking keeps it alive; running ones never expire), and at most
//! `MAX_ENTRIES` are kept (the oldest finished ones go first). A cancelled id is fenced for at
//! least `OP_TTL`; a restore delayed longer than that is not normal use. A restart empties the
//! registry — and also ends every command the old process had in flight.

use serde::Serialize;
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

/// A command that found its `opId` cancelled: it wrote nothing. Mirrored in `lib/api.ts`.
pub const NOTE_OP_CANCELLED: &str = "note-op-cancelled";

/// How long a finished or cancelled entry is kept after it was last asked about or changed.
/// Far longer than any IPC delay.
pub const OP_TTL: Duration = Duration::from_secs(60 * 60);
/// Past this many entries, finished ones already handed to the frontend are dropped, oldest
/// first (one entry per restore, so far more than a session makes). Fix round 11 (review r10,
/// P3-1): the cap never drops an entry whose meaning someone may still need — a running op, a
/// finished one not yet handed over by `cancel` (the engine is still asking), or a cancelled
/// fence (a late command must still find it) — so the count can exceed this; only `OP_TTL`
/// ends those.
pub const MAX_ENTRIES: usize = 1024;

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum OpState {
    Running,
    Done { result: serde_json::Value },
    Failed { error: String },
    Cancelled,
    /// Never seen (not arrived yet, expired, or from before a restart). Only the test-only
    /// `status` reads it: `cancel` records an unseen id as cancelled instead.
    #[cfg(test)]
    Unknown,
}

struct Entry {
    state: OpState,
    at: Instant,
    /// A finished state `cancel` has returned at least once (the engine stops asking then).
    delivered: bool,
}

#[derive(Default)]
pub struct NoteOps {
    inner: Mutex<HashMap<String, Entry>>,
}

impl NoteOps {
    fn prune(map: &mut HashMap<String, Entry>, now: Instant) {
        map.retain(|_, e| e.state == OpState::Running || now.duration_since(e.at) < OP_TTL);
        if map.len() > MAX_ENTRIES {
            let mut finished: Vec<(Instant, String)> = map
                .iter()
                .filter(|(_, e)| e.delivered && matches!(e.state, OpState::Done { .. } | OpState::Failed { .. }))
                .map(|(k, e)| (e.at, k.clone()))
                .collect();
            finished.sort();
            let excess = (map.len() - MAX_ENTRIES).min(finished.len());
            for (_, k) in finished.into_iter().take(excess) {
                map.remove(&k);
            }
        }
    }

    /// Asking about an op keeps it alive (review r9, P3-1).
    fn touch(map: &mut HashMap<String, Entry>, op: &str, now: Instant) {
        if let Some(e) = map.get_mut(op) {
            e.at = now;
        }
    }

    /// The command with `op` starts. `Err(NOTE_OP_CANCELLED)` if it was cancelled (or the id
    /// was already used): the caller must write nothing.
    pub fn begin(&self, op: &str) -> Result<OpGuard<'_>, String> {
        let mut map = self.inner.lock().unwrap();
        let now = Instant::now();
        Self::prune(&mut map, now);
        if map.contains_key(op) {
            return Err(NOTE_OP_CANCELLED.to_string());
        }
        map.insert(op.to_string(), Entry { state: OpState::Running, at: now, delivered: false });
        Ok(OpGuard { ops: self, op: op.to_string(), finished: false })
    }

    /// Stop `op` from running if it hasn't started; its state either way.
    pub fn cancel(&self, op: &str) -> OpState {
        let mut map = self.inner.lock().unwrap();
        let now = Instant::now();
        Self::prune(&mut map, now);
        Self::touch(&mut map, op, now);
        let entry = map.entry(op.to_string()).or_insert(Entry { state: OpState::Cancelled, at: now, delivered: false });
        if matches!(entry.state, OpState::Done { .. } | OpState::Failed { .. }) {
            entry.delivered = true;
        }
        entry.state.clone()
    }

    #[cfg(test)]
    pub fn status(&self, op: &str) -> OpState {
        let mut map = self.inner.lock().unwrap();
        let now = Instant::now();
        Self::prune(&mut map, now);
        Self::touch(&mut map, op, now);
        map.get(op).map(|e| e.state.clone()).unwrap_or(OpState::Unknown)
    }

    fn set(&self, op: &str, state: OpState) {
        let mut map = self.inner.lock().unwrap();
        map.insert(op.to_string(), Entry { state, at: Instant::now(), delivered: false });
    }

    /// For tests: age every entry past `OP_TTL`.
    #[cfg(test)]
    fn age_all(&self) {
        self.age_by(OP_TTL + Duration::from_secs(1));
    }

    /// For tests: make every entry `by` older.
    #[cfg(test)]
    fn age_by(&self, by: Duration) {
        let mut map = self.inner.lock().unwrap();
        for e in map.values_mut() {
            e.at = e.at.checked_sub(by).unwrap();
        }
    }

    #[cfg(test)]
    fn len(&self) -> usize {
        self.inner.lock().unwrap().len()
    }
}

/// A running op; `finish` records its outcome. Dropped without `finish` (a panic): failed.
pub struct OpGuard<'a> {
    ops: &'a NoteOps,
    op: String,
    finished: bool,
}

impl OpGuard<'_> {
    pub fn finish(mut self, outcome: Result<serde_json::Value, String>) {
        self.finished = true;
        let state = match outcome {
            Ok(result) => OpState::Done { result },
            Err(error) => OpState::Failed { error },
        };
        self.ops.set(&self.op, state);
    }
}

impl Drop for OpGuard<'_> {
    fn drop(&mut self) {
        if !self.finished {
            self.ops.set(&self.op, OpState::Failed { error: "the command stopped before it finished".to_string() });
        }
    }
}

/// The app's registry.
pub fn ops() -> &'static NoteOps {
    static OPS: OnceLock<NoteOps> = OnceLock::new();
    OPS.get_or_init(NoteOps::default)
}

/// Run a note write under `op` (when the frontend sent one), recording its outcome.
pub fn run_op<T: Serialize>(registry: &NoteOps, op: Option<&str>, write: impl FnOnce() -> Result<T, String>) -> Result<T, String> {
    let Some(op) = op else { return write() };
    let guard = registry.begin(op)?;
    let out = write();
    guard.finish(match &out {
        Ok(v) => Ok(serde_json::to_value(v).unwrap_or(serde_json::Value::Null)),
        Err(e) => Err(e.clone()),
    });
    out
}

#[tauri::command]
pub fn cancel_note_op(op_id: String) -> OpState {
    ops().cancel(&op_id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Barrier};

    #[test]
    fn v0_36_a_cancelled_op_never_runs() {
        let ops = NoteOps::default();
        assert_eq!(ops.cancel("a"), OpState::Cancelled, "not arrived yet: cancelled");
        let mut ran = false;
        let out: Result<(), String> = run_op(&ops, Some("a"), || {
            ran = true;
            Ok(())
        });
        assert_eq!(out.unwrap_err(), NOTE_OP_CANCELLED);
        assert!(!ran, "a command arriving after the cancel writes nothing");
        assert_eq!(ops.status("a"), OpState::Cancelled);
    }

    #[test]
    fn v0_36_cancel_leaves_a_started_or_finished_op_alone() {
        let ops = NoteOps::default();
        let out = run_op(&ops, Some("done"), || Ok(7)).unwrap();
        assert_eq!(out, 7);
        assert_eq!(ops.cancel("done"), OpState::Done { result: serde_json::json!(7) });
        let _: Result<(), String> = run_op(&ops, Some("failed"), || Err("disk full".to_string()));
        assert_eq!(ops.cancel("failed"), OpState::Failed { error: "disk full".to_string() });
        let guard = ops.begin("running").unwrap();
        assert_eq!(ops.cancel("running"), OpState::Running, "running can't be cancelled");
        guard.finish(Ok(serde_json::Value::Null));
        assert_eq!(ops.status("running"), OpState::Done { result: serde_json::Value::Null });
        assert_eq!(ops.status("never"), OpState::Unknown);
    }

    #[test]
    fn v0_36_an_op_that_panics_is_failed_not_running_forever() {
        let ops = NoteOps::default();
        {
            let _guard = ops.begin("p").unwrap();
        }
        assert!(matches!(ops.status("p"), OpState::Failed { .. }));
    }

    /// Cancel and begin racing from two threads: exactly one wins, and the states agree.
    #[test]
    fn v0_36_cancel_and_start_racing_agree_on_one_outcome() {
        for i in 0..200 {
            let ops = Arc::new(NoteOps::default());
            let op = format!("race-{i}");
            let barrier = Arc::new(Barrier::new(2));
            let (o1, b1, id1) = (ops.clone(), barrier.clone(), op.clone());
            let writer = std::thread::spawn(move || {
                b1.wait();
                run_op(&o1, Some(&id1), || Ok(1)).is_ok()
            });
            barrier.wait();
            let cancelled = ops.cancel(&op);
            let wrote = writer.join().unwrap();
            match cancelled {
                OpState::Cancelled => assert!(!wrote, "cancelled but the write ran"),
                OpState::Running | OpState::Done { .. } => assert!(wrote, "reported started but nothing ran"),
                other => panic!("unexpected {other:?}"),
            }
        }
    }

    /// Entries expire; a new registry (a restart) knows none of the old ids.
    #[test]
    fn v0_36_op_entries_expire_and_a_restart_starts_empty() {
        let ops = NoteOps::default();
        let _: Result<i32, String> = run_op(&ops, Some("old"), || Ok(1));
        ops.cancel("tomb");
        let running = ops.begin("busy").unwrap();
        ops.age_all();
        assert_eq!(ops.status("old"), OpState::Unknown);
        assert_eq!(ops.status("tomb"), OpState::Unknown);
        assert_eq!(ops.status("busy"), OpState::Running, "a running op never expires");
        running.finish(Ok(serde_json::Value::Null));
        let restarted = NoteOps::default();
        assert_eq!(restarted.status("busy"), OpState::Unknown);
        // Without an op id, writes are not tracked at all (the old behaviour).
        assert_eq!(run_op(&restarted, None, || Ok(3)).unwrap(), 3);
    }

    /// Review r9 (P3-1): an op still being asked about doesn't expire; one left alone does.
    #[test]
    fn v0_36_asking_about_an_op_keeps_it_and_its_fence_alive() {
        let ops = NoteOps::default();
        ops.cancel("fence");
        let _: Result<i32, String> = run_op(&ops, Some("ran"), || Ok(1));
        ops.age_by(OP_TTL - Duration::from_secs(10));
        assert_eq!(ops.cancel("fence"), OpState::Cancelled); // asked: kept alive
        assert_eq!(ops.status("ran"), OpState::Done { result: serde_json::json!(1) });
        ops.age_by(Duration::from_secs(20)); // past the TTL since creation, not since asked
        assert_eq!(ops.status("ran"), OpState::Done { result: serde_json::json!(1) });
        let late: Result<i32, String> = run_op(&ops, Some("fence"), || Ok(2));
        assert_eq!(late.unwrap_err(), NOTE_OP_CANCELLED, "the fence still holds");
    }

    /// Review r10 (P3-1): under cap pressure, a finished restore the engine hasn't been told about
    /// yet, and a cancelled fence, keep their meaning.
    #[test]
    fn v0_36_the_cap_never_drops_a_polled_result_or_a_fence() {
        let ops = NoteOps::default();
        let _: Result<i32, String> = run_op(&ops, Some("awaited"), || Ok(7)); // finished, not yet asked
        ops.cancel("fence");
        for i in 0..(MAX_ENTRIES + 50) {
            let id = format!("churn-{i}");
            let _: Result<i32, String> = run_op(&ops, Some(&id), || Ok(1));
            ops.cancel(&id);
        }
        assert_eq!(ops.cancel("awaited"), OpState::Done { result: serde_json::json!(7) }, "not reported as never started");
        let late: Result<i32, String> = run_op(&ops, Some("fence"), || Ok(2));
        assert_eq!(late.unwrap_err(), NOTE_OP_CANCELLED, "the fence still holds");
    }

    /// Review r9 (P3-2): the registry is bounded; the oldest finished entries go first,
    /// running ones never.
    #[test]
    fn v0_36_the_op_registry_is_bounded() {
        let ops = NoteOps::default();
        let running = ops.begin("busy").unwrap();
        for i in 0..(MAX_ENTRIES + 100) {
            let id = format!("op-{i}");
            let _: Result<String, String> = run_op(&ops, Some(&id), || Ok("x".repeat(1000)));
            ops.cancel(&id); // handed to the frontend: evictable
        }
        ops.status("probe");
        assert!(ops.len() <= MAX_ENTRIES, "{} entries", ops.len());
        assert_eq!(ops.status("busy"), OpState::Running);
        assert_eq!(ops.status("op-0"), OpState::Unknown, "the oldest went first");
        assert!(matches!(ops.status(&format!("op-{}", MAX_ENTRIES + 99)), OpState::Done { .. }));
        running.finish(Ok(serde_json::Value::Null));
    }
}
