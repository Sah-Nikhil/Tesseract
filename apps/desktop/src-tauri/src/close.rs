//! v0.36 fix round 4 (device run 2026-11-19): closing the window or quitting no longer
//! loses typing.
//!
//! Before, ✕ (with close-to-tray off) let the window close at once and the note editor's
//! last keystrokes rode a `beforeunload` save whose IPC raced the process exit: a word
//! typed 11 ms or 300 ms before ✕ was gone after relaunch (1.5 s was kept, the 600 ms
//! autosave had run). The close path was the same at `4c55085`, before v0.36. With
//! "Changed on your phone" up, the typing was lost too (ADR-0055 Amendment 5a wants it kept).
//!
//! Now every close — ✕ that quits, ✕ that hides to the tray, the tray's Quit and the updater's
//! restart — goes through here: the close is held (`prevent_close`), the frontend hears
//! [`CLOSE_REQUESTED_EVENT`], saves what the editors hold, and calls [`finish_close`].
//!
//! - A **Hide** keeps a fallback: if the frontend hasn't finished it after
//!   [`CLOSE_FALLBACK_MS`], it is carried out anyway (nothing is lost by hiding: the app keeps
//!   running).
//! - A **Close, Quit or Restart** is acknowledged by the frontend at once ([`close_ack`]); from
//!   then on the fallback never forces it (fix round 11, the user's decision of 2026-11-22:
//!   quitting waits for saves, with a way out). The frontend waits for every save, shows
//!   "Saving your notes before quitting…", and if a save fails or takes over ~10 s asks Try
//!   again / Copy text and quit / Don't quit. "Don't quit" is [`cancel_close`]. Only a close
//!   the frontend never acknowledged is forced.
//!
//! Fix round 13 (the user's decision of 2026-11-22, plan § "closes run one at a time"): one close
//! runs at a time. A request that arrives while another runs is queued, and starts — with its own
//! seq, event, wait and prompt — only once the running one has fully ended (hidden, cancelled by
//! "Don't quit", or cancelled because the window was shown again). Nothing is joined and no
//! request changes another's mode. Once a close that ends the app is carried out, everything
//! queued is moot and dropped. Every answer (`finish_close`, `cancel_close`, `close_ack`, the
//! fallback) names the request's `seq`; one for a request that isn't running is ignored.
//!
//! Every way out of the app is `app.exit(0)` (or `request_restart` for the updater, which goes
//! through the same `RunEvent::Exit`), so the model servers are stopped (`lib.rs`).

use serde::Serialize;
use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};

/// Mirrored as `CLOSE_REQUESTED_EVENT` in `apps/desktop/src/lib/api.ts`.
pub(crate) const CLOSE_REQUESTED_EVENT: &str = "close-requested";

/// v0.36 (ADR-0055 Amendment 6): `tray::show_main_window` showed the window again. Mirrored
/// as `WINDOW_SHOWN_EVENT` in `apps/desktop/src/lib/api.ts`.
pub(crate) const WINDOW_SHOWN_EVENT: &str = "window-shown";

/// How long a close waits for the frontend to answer before it goes ahead: for a Hide, its
/// whole flush (the frontend gives its saves less than this, `lib/closeFlush.ts`); for a Close,
/// Quit or Restart, only until the frontend acknowledges the event (fix round 11).
pub(crate) const CLOSE_FALLBACK_MS: u64 = 2500;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CloseMode {
    /// ✕ with close-to-tray on: hide the window; the app keeps running.
    Hide,
    /// ✕ with close-to-tray off: the window goes, and with it the app.
    Close,
    /// The tray's Quit.
    Quit,
    /// Fix round 13: the updater's restart after an update was downloaded
    /// (`apps/desktop/src/lib/updater.ts`, [`request_restart`]).
    Restart,
}

impl CloseMode {
    /// Carrying it out ends the app (everything queued behind it is moot).
    pub(crate) fn ends_app(self) -> bool {
        self != CloseMode::Hide
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub(crate) struct CloseRequest {
    pub(crate) seq: u64,
    pub(crate) mode: CloseMode,
}

/// What an answer did: the close to carry out now (if any), and the queued request that starts
/// now (if any) — announce it to the frontend and arm its fallback.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub(crate) struct Step {
    pub(crate) carry_out: Option<CloseMode>,
    pub(crate) start: Option<CloseRequest>,
    /// Fix round 14 (review r13, P3-2): how many times the window had been shown when this step
    /// was decided. A hide is carried out only if the window hasn't been shown since
    /// ([`CloseQueue::may_hide`]).
    pub(crate) shown: u64,
}

#[derive(Debug, Clone)]
struct Running {
    req: CloseRequest,
    /// The frontend acknowledged it (fix round 11): no fallback for it.
    acked: bool,
}

/// One close at a time, the rest in arrival order (fix round 13). Plain data, so it has tests.
#[derive(Debug)]
pub(crate) struct CloseQueue {
    next: u64,
    running: Option<Running>,
    queued: VecDeque<CloseMode>,
    /// A close that ends the app was carried out: nothing starts after it.
    exiting: bool,
    /// Fix round 14: bumped by every [`CloseQueue::window_shown`].
    shown: u64,
}

impl CloseQueue {
    pub(crate) const fn new() -> Self {
        CloseQueue { next: 0, running: None, queued: VecDeque::new(), exiting: false, shown: 0 }
    }

    /// A new ✕, tray Quit or updater restart. Starts at once when nothing runs; otherwise it
    /// waits its turn. A mode already waiting isn't queued twice (a second ✕ click while the
    /// quit question is up is the same request, not a second one).
    pub(crate) fn request(&mut self, mode: CloseMode) -> Option<CloseRequest> {
        if self.exiting {
            return None;
        }
        if self.running.is_some() {
            if !self.queued.contains(&mode) {
                self.queued.push_back(mode);
            }
            return None;
        }
        Some(self.begin(mode))
    }

    fn begin(&mut self, mode: CloseMode) -> CloseRequest {
        self.next += 1;
        let req = CloseRequest { seq: self.next, mode };
        self.running = Some(Running { req: req.clone(), acked: false });
        req
    }

    fn is_running(&self, seq: u64) -> bool {
        self.running.as_ref().is_some_and(|r| r.req.seq == seq)
    }

    /// The running request has ended without ending the app: the next queued one starts.
    fn advance(&mut self) -> Option<CloseRequest> {
        self.running = None;
        if self.exiting {
            return None;
        }
        self.queued.pop_front().map(|mode| self.begin(mode))
    }

    /// Carry out the running request `seq`. An app-ending one drops the queue.
    fn take(&mut self, seq: u64) -> Step {
        if !self.is_running(seq) {
            return Step::default();
        }
        let mode = self.running.as_ref().map(|r| r.req.mode).expect("running");
        if mode.ends_app() {
            self.exiting = true;
            self.running = None;
            self.queued.clear();
            return Step { carry_out: Some(mode), start: None, shown: self.shown };
        }
        let start = self.advance();
        Step { carry_out: Some(mode), start, shown: self.shown }
    }

    /// Fix round 14 (review r13, P3-2): a hide decided at `shown` may still happen — the window
    /// hasn't been shown again between the decision and the hide itself.
    pub(crate) fn may_hide(&self, shown: u64) -> bool {
        self.shown == shown
    }

    /// Fix round 16 (full pass C, P2-1): the close `seq` is the running one and ends the app, so
    /// its wait or question may bring the window back ([`reveal_for_close`]).
    pub(crate) fn may_reveal(&self, seq: u64) -> bool {
        self.running.as_ref().is_some_and(|r| r.req.seq == seq && r.req.mode.ends_app())
    }

    /// Fix round 11: the frontend has the close `seq` and will finish (or cancel) it itself.
    pub(crate) fn ack(&mut self, seq: u64) -> bool {
        match &mut self.running {
            Some(r) if r.req.seq == seq => {
                r.acked = true;
                true
            }
            _ => false,
        }
    }

    /// The frontend saved what it holds (or the user chose Copy text and quit): finish `seq`.
    pub(crate) fn finish(&mut self, seq: u64) -> Step {
        self.take(seq)
    }

    /// "Don't quit": the running `seq` ends without closing anything; the next one starts.
    pub(crate) fn cancel(&mut self, seq: u64) -> Step {
        if !self.is_running(seq) {
            return Step::default();
        }
        Step { carry_out: None, start: self.advance(), shown: self.shown }
    }

    /// The fallback for `seq`, `CLOSE_FALLBACK_MS` after it started: carried out only when it is
    /// still the running request and the frontend never acknowledged it.
    pub(crate) fn force(&mut self, seq: u64) -> Step {
        match &self.running {
            Some(r) if r.req.seq == seq && !r.acked => self.take(seq),
            _ => Step::default(),
        }
    }

    /// Review r4 (P3-3): the window is being shown again (tray Open, a second launch). A
    /// running Hide ends without hiding, and queued Hides are dropped (they were asked before
    /// the window came back); a Close, Quit or Restart is left alone.
    /// Fix round 14: it also fences every hide already decided but not yet carried out.
    pub(crate) fn window_shown(&mut self) -> Step {
        self.shown += 1;
        self.queued.retain(|m| *m != CloseMode::Hide);
        match &self.running {
            Some(r) if r.req.mode == CloseMode::Hide => Step { carry_out: None, start: self.advance(), shown: self.shown },
            _ => Step { shown: self.shown, ..Step::default() },
        }
    }
}

static QUEUE: Mutex<CloseQueue> = Mutex::new(CloseQueue::new());
static FALLBACKS: AtomicU64 = AtomicU64::new(0);
/// Review r4 (P3-2): set once `App.tsx` listens for `close-requested`
/// (`close_listener_ready`). Until then nobody would answer, so a close goes at once
/// instead of waiting out the fallback (a ✕ during the first paint or the vault picker).
static LISTENER_READY: AtomicBool = AtomicBool::new(false);

/// Whether a quit can be held for the editors' saves: the frontend listens, and no close that
/// ends the app has been carried out yet.
#[cfg(target_os = "macos")]
pub(crate) fn can_wait_for_saves() -> bool {
    LISTENER_READY.load(Ordering::SeqCst) && !QUEUE.lock().unwrap().exiting
}

/// Hold a close and ask the frontend to save first — now, or when the running close has ended.
pub(crate) fn request(app: &AppHandle, mode: CloseMode) {
    if !LISTENER_READY.load(Ordering::SeqCst) {
        let shown = QUEUE.lock().unwrap().shown;
        carry_out(app, mode, shown);
        return;
    }
    let started = QUEUE.lock().unwrap().request(mode);
    if let Some(req) = started {
        announce(app, req);
    }
}

/// Tell the frontend about the close that just started, and arm its fallback.
fn announce(app: &AppHandle, req: CloseRequest) {
    let _ = app.emit(CLOSE_REQUESTED_EVENT, req.clone());
    let handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(CLOSE_FALLBACK_MS));
        let step = QUEUE.lock().unwrap().force(req.seq);
        if step.carry_out.is_some() {
            FALLBACKS.fetch_add(1, Ordering::Relaxed);
            eprintln!("[tesseract] closed without the frontend's answer (seq {})", req.seq);
        }
        apply(&handle, step);
    });
}

/// Carry out what an answer decided (outside the queue's lock), then announce the next close.
fn apply(app: &AppHandle, step: Step) {
    if let Some(mode) = step.carry_out {
        carry_out(app, mode, step.shown);
    }
    if let Some(req) = step.start {
        announce(app, req);
    }
}

/// Fix round 14 (review r13, P3-2): hide only if the window hasn't been shown since the hide was
/// decided at `shown`. Checked under the queue's lock; the caller runs it on the main thread,
/// where `tray::show_main_window` (tray clicks, a second launch) runs too, so a show can't slip
/// between this check and the hide. Returns whether it hid.
pub(crate) fn hide_unless_shown(queue: &Mutex<CloseQueue>, shown: u64, hide: impl FnOnce()) -> bool {
    if !queue.lock().unwrap().may_hide(shown) {
        return false;
    }
    hide();
    true
}

fn carry_out(app: &AppHandle, mode: CloseMode, shown: u64) {
    match mode {
        CloseMode::Hide => {
            let handle = app.clone();
            let _ = app.run_on_main_thread(move || {
                let hid = hide_unless_shown(&QUEUE, shown, || {
                    if let Some(w) = handle.get_webview_window("main") {
                        let _ = w.hide();
                    }
                });
                // D4, after the hide: the window is gone, so this has to be an OS notification.
                if hid {
                    crate::tray::maybe_notify_hidden(&handle);
                }
            });
        }
        // Fix round 12 (review r11, P3-2): ✕ that quits and tray Quit leave through the one exit
        // path (`apps/desktop/CLAUDE.md`), `app.exit(0)`, whose `RunEvent::Exit` stops the model
        // servers. (Before, ✕ destroyed the window and relied on the last window closing.)
        CloseMode::Close | CloseMode::Quit => {
            // macOS port: a quit AppKit asked for is waiting inside `terminate:`, where
            // `app.exit(0)` can't end the event loop. Answering it ends in `RunEvent::Exit` too.
            #[cfg(target_os = "macos")]
            if crate::macos::answer_quit(app, true) {
                return;
            }
            app.exit(0);
        }
        // Fix round 13: the same `RunEvent::Exit`, then a fresh start.
        CloseMode::Restart => app.request_restart(),
    }
}

/// Review r4 (P3-3): called by `tray::show_main_window` before it shows the window.
pub(crate) fn window_shown(app: &AppHandle) {
    let step = QUEUE.lock().unwrap().window_shown();
    apply(app, step);
}

/// The frontend listens for `close-requested` from now on (review r4, P3-2).
#[tauri::command]
pub fn close_listener_ready() {
    LISTENER_READY.store(true, Ordering::SeqCst);
}

/// Fix round 11: the frontend has the Close/Quit/Restart `seq` and waits for its saves itself;
/// the fallback won't force it.
#[tauri::command]
pub fn close_ack(seq: u64) -> bool {
    QUEUE.lock().unwrap().ack(seq)
}

/// Fix round 11: "Don't quit". The running close `seq` is dropped; the window stays, and the
/// next queued close (fix round 13) starts.
#[tauri::command]
pub fn cancel_close(app: AppHandle, seq: u64) -> bool {
    let mut q = QUEUE.lock().unwrap();
    let running = q.is_running(seq);
    let step = q.cancel(seq);
    drop(q);
    // "Don't quit" also calls off the quit (or log out) macOS is waiting on.
    #[cfg(target_os = "macos")]
    if running {
        crate::macos::answer_quit(&app, false);
    }
    apply(&app, step);
    running
}

/// The frontend has saved what it holds (or the user chose to quit anyway): carry out the close
/// `seq`. `false` when `seq` isn't the running close (stale: already forced, cancelled by the
/// window being shown, or never started) — nothing happens then.
#[tauri::command]
pub fn finish_close(app: AppHandle, seq: u64) -> bool {
    let step = QUEUE.lock().unwrap().finish(seq);
    let done = step.carry_out.is_some();
    apply(&app, step);
    done
}

/// Fix round 16 (full pass C, P2-1): a close, quit or restart is still waiting for saves (over
/// ~1 s) or asks Try again / Copy text and quit / Don't quit, and the window may be hidden (tray
/// Quit after ✕-to-tray, or a Quit queued behind a hide): bring it back and focus it, as tray
/// Open does — `tray::show_main_window`, which also fences any hide already decided (the show
/// count) and drops queued hides. On the main thread, like every other show and hide. Only for the
/// running app-ending close `seq`; a visible, unminimized window is left alone. Returns whether
/// `seq` qualified.
#[tauri::command]
pub fn reveal_for_close(app: AppHandle, seq: u64) -> bool {
    if !QUEUE.lock().unwrap().may_reveal(seq) {
        return false;
    }
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        if !QUEUE.lock().unwrap().may_reveal(seq) {
            return;
        }
        let Some(w) = handle.get_webview_window("main") else { return };
        let hidden = !w.is_visible().unwrap_or(true) || w.is_minimized().unwrap_or(false);
        if hidden {
            crate::tray::show_main_window(&handle);
        }
    });
    true
}

/// Fix round 13: the updater downloaded an update and wants to restart. It queues like any
/// other close (the editors save first; "Don't quit" leaves the update for the next start).
#[tauri::command]
pub fn request_restart(app: AppHandle) {
    request(&app, CloseMode::Restart);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn started(q: &mut CloseQueue, mode: CloseMode) -> CloseRequest {
        q.request(mode).unwrap_or_else(|| panic!("expected {mode:?} to start at once"))
    }

    #[test]
    fn v0_36_a_close_is_finished_once_whoever_answers_first() {
        let mut q = CloseQueue::new();
        let hide = started(&mut q, CloseMode::Hide);
        assert_eq!(q.finish(hide.seq).carry_out, Some(CloseMode::Hide), "the frontend's answer");
        assert_eq!(q.force(hide.seq), Step::default(), "the fallback then does nothing");
        let next = started(&mut q, CloseMode::Hide);
        assert!(next.seq > hide.seq, "the next close is a new one");
    }

    /// Fix round 13: hide, then Quit while the hide is still saving. The Quit waits; the hide
    /// finishes as a hide; only then does the Quit start, fresh, with its own seq.
    #[test]
    fn v0_36_hide_then_quit_runs_the_quit_after_the_hide() {
        let mut q = CloseQueue::new();
        let hide = started(&mut q, CloseMode::Hide);
        assert_eq!(q.request(CloseMode::Quit), None, "queued, not joined");
        let step = q.finish(hide.seq);
        assert_eq!(step.carry_out, Some(CloseMode::Hide), "the hide is still a hide");
        let quit = step.start.expect("the quit starts once the hide has ended");
        assert_eq!(quit.mode, CloseMode::Quit);
        assert!(quit.seq > hide.seq);
        assert!(q.ack(quit.seq));
        assert_eq!(q.force(quit.seq), Step::default(), "acknowledged: never forced");
        assert_eq!(q.finish(quit.seq).carry_out, Some(CloseMode::Quit));
    }

    /// Fix round 13 (review r12, P2-2): a hide's fallback can't carry out a quit — the quit is a
    /// different seq, and the hide's fallback only ever names the hide's.
    #[test]
    fn v0_36_a_hide_fallback_never_carries_out_the_quit_behind_it() {
        let mut q = CloseQueue::new();
        let hide = started(&mut q, CloseMode::Hide);
        assert_eq!(q.request(CloseMode::Quit), None);
        let step = q.force(hide.seq);
        assert_eq!(step.carry_out, Some(CloseMode::Hide), "the hide's fallback hides");
        let quit = step.start.expect("then the quit starts");
        assert!(q.ack(quit.seq));
        assert_eq!(q.force(hide.seq), Step::default(), "the hide's seq names nothing now");
        assert_eq!(q.finish(hide.seq), Step::default(), "a stale finish is ignored");
        assert_eq!(q.force(quit.seq), Step::default(), "the acknowledged quit is never forced");
    }

    /// Fix round 13: Quit, then ✕ (hide) during the quit's wait. If the quit ends the app, the
    /// hide is moot; after "Don't quit" it runs as a hide.
    #[test]
    fn v0_36_quit_then_hide_is_moot_after_exit_and_runs_after_dont_quit() {
        let mut q = CloseQueue::new();
        let quit = started(&mut q, CloseMode::Quit);
        assert_eq!(q.request(CloseMode::Hide), None);
        let exit = q.finish(quit.seq);
        assert_eq!((exit.carry_out, exit.start), (Some(CloseMode::Quit), None), "exit: nothing after it");
        assert_eq!(q.request(CloseMode::Close), None, "nothing starts once the app is exiting");

        let mut q = CloseQueue::new();
        let quit = started(&mut q, CloseMode::Quit);
        assert_eq!(q.request(CloseMode::Hide), None);
        let step = q.cancel(quit.seq);
        assert_eq!(step.carry_out, None, "Don't quit closes nothing");
        assert_eq!(step.start.map(|r| r.mode), Some(CloseMode::Hide), "the hide starts fresh");
    }

    /// Fix round 13: the updater's restart while a quit asks. After "Don't quit" the restart
    /// starts fresh (its own seq: its own wait and question); after an exit it is moot.
    #[test]
    fn v0_36_an_updater_restart_during_a_quit_waits_its_turn() {
        let mut q = CloseQueue::new();
        let quit = started(&mut q, CloseMode::Quit);
        assert!(q.ack(quit.seq));
        assert_eq!(q.request(CloseMode::Restart), None);
        let restart = q.cancel(quit.seq).start.expect("the restart starts after Don't quit");
        assert_eq!(restart.mode, CloseMode::Restart);
        assert!(restart.seq > quit.seq);
        assert!(!q.ack(quit.seq), "the cancelled quit's seq is stale");
        assert_eq!(q.cancel(quit.seq), Step::default(), "a second Don't quit for it does nothing");
        assert_eq!(q.finish(restart.seq).carry_out, Some(CloseMode::Restart));

        let mut q = CloseQueue::new();
        let quit = started(&mut q, CloseMode::Quit);
        assert_eq!(q.request(CloseMode::Restart), None);
        assert_eq!(q.finish(quit.seq).start, None, "the quit exited: the restart is moot");
    }

    /// Fix round 13: "Don't quit", then a new ✕ — a fresh close, not a revival of the old one.
    #[test]
    fn v0_36_dont_quit_then_a_new_close_starts_fresh() {
        let mut q = CloseQueue::new();
        let first = started(&mut q, CloseMode::Close);
        assert!(q.ack(first.seq));
        assert_eq!(q.cancel(first.seq), Step::default(), "nothing queued, nothing carried out");
        let second = started(&mut q, CloseMode::Close);
        assert!(second.seq > first.seq);
        assert!(!q.ack(first.seq));
        assert_eq!(q.force(second.seq).carry_out, Some(CloseMode::Close), "unacknowledged: forced");
    }

    /// Fix round 13: requests queue in arrival order, a mode already waiting isn't queued twice,
    /// and an unanswered close/quit is still forced (only an acknowledged one is left to the
    /// frontend).
    #[test]
    fn v0_36_queued_closes_run_in_order_once_each() {
        let mut q = CloseQueue::new();
        let hide = started(&mut q, CloseMode::Hide);
        assert_eq!(q.request(CloseMode::Close), None);
        assert_eq!(q.request(CloseMode::Hide), None);
        assert_eq!(q.request(CloseMode::Close), None, "already waiting");
        let close = q.finish(hide.seq).start.expect("the close");
        assert_eq!(close.mode, CloseMode::Close);
        let hide2 = q.cancel(close.seq).start.expect("then the hide");
        assert_eq!(hide2.mode, CloseMode::Hide);
        assert_eq!(q.finish(hide2.seq).start, None, "nothing else waited");
    }

    /// Review r4 (P3-3): showing the window ends a running Hide (its late answer hides nothing)
    /// and drops queued Hides; a Close or Quit stays.
    #[test]
    fn v0_36_showing_the_window_cancels_hides_only() {
        let mut q = CloseQueue::new();
        let hide = started(&mut q, CloseMode::Hide);
        assert_eq!(q.request(CloseMode::Quit), None);
        assert_eq!(q.request(CloseMode::Hide), None);
        let step = q.window_shown();
        assert_eq!(step.carry_out, None);
        let quit = step.start.expect("the quit starts");
        assert_eq!(q.finish(hide.seq), Step::default(), "the hide's late answer hides nothing");
        let again = q.window_shown();
        assert_eq!((again.carry_out, again.start), (None, None), "a running quit stays");
        assert!(q.cancel(quit.seq).start.is_none(), "the queued hide was dropped");
    }

    /// Fix round 14 (review r13, P3-2): a hide decided before the window was shown again never
    /// hides it — whichever thread decided it and however late its effect runs — while a hide
    /// decided after the show does. Real threads: the hide's decision, a show from another
    /// thread, then the hide's effect.
    #[test]
    fn v0_36_a_show_between_a_hide_and_its_effect_wins() {
        use std::sync::atomic::AtomicUsize;
        use std::sync::Arc;
        let queue = Arc::new(Mutex::new(CloseQueue::new()));
        let hides = Arc::new(AtomicUsize::new(0));
        let hide_req = queue.lock().unwrap().request(CloseMode::Hide).expect("starts");
        let step = queue.lock().unwrap().finish(hide_req.seq); // decided, not yet carried out
        assert_eq!(step.carry_out, Some(CloseMode::Hide));
        let q2 = Arc::clone(&queue);
        std::thread::spawn(move || {
            let shown = q2.lock().unwrap().window_shown(); // tray Open, on another thread
            assert_eq!((shown.carry_out, shown.start), (None, None));
        })
        .join()
        .unwrap();
        let h = Arc::clone(&hides);
        let hid = hide_unless_shown(&queue, step.shown, || {
            h.fetch_add(1, Ordering::SeqCst);
        });
        assert!(!hid, "the show came after the decision: no hide");
        assert_eq!(hides.load(Ordering::SeqCst), 0);
        // A hide decided after that show still hides.
        let next = queue.lock().unwrap().request(CloseMode::Hide).expect("starts");
        let step = queue.lock().unwrap().finish(next.seq);
        let h = Arc::clone(&hides);
        assert!(hide_unless_shown(&queue, step.shown, || {
            h.fetch_add(1, Ordering::SeqCst);
        }));
        assert_eq!(hides.load(Ordering::SeqCst), 1);
        // The physical hide runs on the main thread (where `show_main_window` runs too), through
        // the fence.
        let src = include_str!("close.rs").replace("\r\n", "\n");
        let body = &src[src.find("fn carry_out(").unwrap()..];
        let body = &body[..body.find("\n}\n").unwrap()];
        assert!(body.contains("app.run_on_main_thread(move ||"));
        assert!(body.contains("hide_unless_shown(&QUEUE, shown,"));
    }

    /// Fix round 16 (full pass C, P2-1): only the running app-ending close may bring the window
    /// back for its question; once it has (a show), a hide decided before it can't re-hide it.
    #[test]
    fn v0_36_only_a_running_quit_reveals_the_window_and_its_show_fences_earlier_hides() {
        let mut q = CloseQueue::new();
        let hide = started(&mut q, CloseMode::Hide);
        assert!(!q.may_reveal(hide.seq), "a hide never reveals");
        assert_eq!(q.request(CloseMode::Quit), None, "queued behind the hide");
        let step = q.finish(hide.seq);
        let quit = step.start.clone().expect("the quit starts");
        assert!(!q.may_reveal(hide.seq), "a stale seq doesn't");
        assert!(q.may_reveal(quit.seq), "the running quit does");
        // The quit's reveal is a show (`show_main_window` → `window_shown`): the hide decided
        // before it no longer hides.
        let _ = q.window_shown();
        assert!(!q.may_hide(step.shown), "the earlier hide is fenced");
        assert!(q.may_reveal(quit.seq), "the show leaves the running quit alone");
        let _ = q.cancel(quit.seq);
        assert!(!q.may_reveal(quit.seq), "Don't quit: nothing to reveal for");
        let src = include_str!("close.rs").replace("\r\n", "\n");
        let cmd = &src[src.find("pub fn reveal_for_close(").unwrap()..];
        let cmd = &cmd[..cmd.find("\n}\n").unwrap()];
        assert!(cmd.contains("app.run_on_main_thread(move ||"));
        assert!(cmd.contains("crate::tray::show_main_window(&handle);"));
        assert!(include_str!("lib.rs").contains("close::reveal_for_close,"));
    }

    /// Fix round 12 (review r11, P3-2): ✕-to-quit and Quit share the one exit path; the restart
    /// goes through the same `RunEvent::Exit` (fix round 13).
    #[test]
    fn v0_36_window_close_and_quit_both_exit_through_app_exit() {
        let src = include_str!("close.rs").replace("\r\n", "\n");
        let body = &src[src.find("fn carry_out(").unwrap()..];
        let body = &body[..body.find("\n}\n").unwrap()];
        let arm = &body[body.find("CloseMode::Close | CloseMode::Quit => {").unwrap()..];
        let arm = &arm[..arm.find("\n        }\n").unwrap()];
        assert!(arm.trim_end().ends_with("app.exit(0);"));
        // The only way past it: a quit macOS is already waiting on, compiled on a Mac alone.
        assert_eq!(arm.matches("return;").count(), 1);
        assert!(arm.contains("#[cfg(target_os = \"macos\")]\n            if crate::macos::answer_quit(app, true) {\n                return;"));
        assert!(body.contains("CloseMode::Restart => app.request_restart(),"));
        assert!(!body.contains(&["des", "troy()"].concat()), "no second exit path");
    }

    #[test]
    fn v0_36_the_request_names_its_mode_for_the_frontend() {
        let mut q = CloseQueue::new();
        let req = started(&mut q, CloseMode::Hide);
        let json = serde_json::to_value(&req).unwrap();
        assert_eq!(json, serde_json::json!({ "seq": req.seq, "mode": "hide" }));
        assert_eq!(serde_json::to_value(CloseMode::Restart).unwrap(), serde_json::json!("restart"));
    }

    /// Every close goes through `request`: the window's ✕ handler, the tray's Quit and the
    /// updater's restart; the window is hidden only with a tray (`tray_ok`); showing it cancels
    /// a waiting Hide.
    #[test]
    fn v0_36_every_close_path_saves_first() {
        let lib = include_str!("lib.rs").replace("\r\n", "\n");
        let tray = include_str!("tray.rs").replace("\r\n", "\n");
        let at = lib.find("WindowEvent::CloseRequested").expect("the ✕ handler");
        // Up to the end of the handler's `close::request(…)` call — by match, not by byte
        // count (review r4, P3-5: a byte slice can split a multi-byte character).
        let end = at + lib[at..].find("close::request(&close_handle, mode);").expect("the handler asks to close")
            + "close::request(&close_handle, mode);".len();
        let handler = &lib[at..end];
        assert!(handler.contains("api.prevent_close();"), "✕ is always held");
        assert!(
            handler.contains("tray_ok && tray::should_hide_on_close(&close_handle)"),
            "the window is hidden only when there is a tray to bring it back"
        );
        assert!(tray.contains("\"tray_quit\" => crate::close::request(app, crate::close::CloseMode::Quit)"));
        assert!(!tray.contains("\"tray_quit\" => app.exit(0)"), "Quit doesn't skip the save");
        let show = &tray[tray.find("pub fn show_main_window(").expect("show_main_window")..];
        assert!(show[..show.find("\n}\n").unwrap()].contains("crate::close::window_shown(app)"));
        for cmd in ["close_listener_ready", "close_ack", "cancel_close", "finish_close", "request_restart"] {
            assert!(lib.contains(&format!("close::{cmd},")), "{cmd} is registered");
        }
    }
}
