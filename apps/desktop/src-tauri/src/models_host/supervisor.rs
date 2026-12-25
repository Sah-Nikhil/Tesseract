//! Shared llama-server process supervision (v0.19.5, ADR-0025).
//!
//! v0.4's `TextEmbedder` and v0.5's `LlamaChat` each grew their own copy of the same
//! `ensure_started`: spawn a llama-server on a **fixed** port, then poll `/health`
//! until something answers `200` and call that "ready". Neither half is safe.
//!
//! * A llama-server orphaned by a previous run still owns the fixed port, so the
//!   child we spawn can never bind it.
//! * That orphan answers `/health` with `200`, so `ensure_started` returns `Ok` and
//!   we spend the rest of the session sending requests to a process we do not own,
//!   cannot restart, and did not configure — while our own child sits dead or hung.
//!
//! Measured in a real vault on 2026-07-29: **twelve** orphaned llama-server
//! processes, the oldest four days old, still holding `127.0.0.1:51737`, and 15
//! `embed_text` jobs `pending` since 07-19 behind them. Sync reported success the
//! whole time. See KNOWN_ISSUES § v0.19.5.
//!
//! Three rules stop it recurring, and every one of them is enforced here rather
//! than in the two callers — a fourth slot added later inherits them for free:
//!
//! 1. **Never spawn onto a port we could not just bind ourselves** (`pick_port`).
//!    The configured port is a *preference*; an occupied one falls back to an
//!    ephemeral port. An orphan can waste RAM but can no longer block a slot.
//! 2. **A health `200` only counts while our own child is alive.** Every poll tick
//!    calls `try_wait()` first, so "something else answered" surfaces as the spawn
//!    failure it is instead of a silent misroute.
//! 3. **Every kill is bounded** (`KILL_TIMEOUT`). An unbounded `kill().await`
//!    holding the child mutex is what wedged the drain loop for ten days.

use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};
use tokio::process::{Child, Command};
use tokio::sync::Mutex;

/// Everything binds loopback — these servers are never reachable off-machine
/// (ADR-0009: the desktop app is the backend, the models are its private detail).
pub const HOST: &str = "127.0.0.1";

/// How many trailing stderr lines a failed spawn reports (v0.28.1). llama.cpp prints
/// the entire model card before it fails, so the useful part is always at the end.
const STDERR_TAIL_LINES: usize = 8;

/// Total characters of captured stderr allowed into an error string. Same reasoning
/// as `ERROR_MAX_CHARS` on `jobs::mark` (v0.20.3): model output is unbounded and this
/// string is stored in `sync_jobs.last_error` and rendered in the Job queue.
const STDERR_TAIL_CHARS: usize = 600;

/// The tail of a child's stderr, drained on a background task (v0.28.1).
///
/// Draining has to be concurrent with the readiness poll, not after it: a pipe whose
/// reader never runs fills its buffer and blocks the *writer*, so a server that logs
/// enough during startup would hang instead of starting. Keeping only the last
/// `STDERR_TAIL_LINES` bounds the memory regardless of how long the child talks for.
struct StderrTail {
    lines: std::sync::Arc<Mutex<std::collections::VecDeque<String>>>,
}

impl StderrTail {
    fn attach(child: &mut Child) -> Self {
        let lines = std::sync::Arc::new(Mutex::new(std::collections::VecDeque::new()));
        if let Some(stderr) = child.stderr.take() {
            let sink = lines.clone();
            tokio::spawn(async move {
                use tokio::io::{AsyncBufReadExt, BufReader};
                let mut reader = BufReader::new(stderr).lines();
                while let Ok(Some(line)) = reader.next_line().await {
                    let mut buf = sink.lock().await;
                    if buf.len() == STDERR_TAIL_LINES {
                        buf.pop_front();
                    }
                    buf.push_back(line);
                }
            });
        }
        Self { lines }
    }

    /// `": <last lines>"`, or an empty string when the child said nothing — so the
    /// caller can append it unconditionally without producing a dangling colon.
    async fn suffix(&self) -> String {
        let buf = self.lines.lock().await;
        let joined = buf
            .iter()
            .map(|l| l.trim())
            .filter(|l| !l.is_empty())
            .collect::<Vec<_>>()
            .join(" / ");
        if joined.is_empty() {
            return String::new();
        }
        format!(": {}", crate::models_host::truncate_chars(&joined, STDERR_TAIL_CHARS))
    }
}

/// How long a `kill()` may take before we stop waiting for it. Exceeding this
/// leaks a process, which is recoverable; blocking forever is not.
const KILL_TIMEOUT: Duration = Duration::from_secs(5);

/// Readiness poll cadence. Tighter than the old 500ms because `try_wait()` is the
/// thing we actually want to notice quickly — a doomed child dies in milliseconds.
const POLL_INTERVAL: Duration = Duration::from_millis(250);

/// Health-probe timeout. Deliberately short and separate from the caller's request
/// client (120s for embeddings, 300s for generation): a probe that takes seconds to
/// fail turns readiness polling into a stall.
const HEALTH_TIMEOUT: Duration = Duration::from_secs(2);

/// A llama-server child **we own**, plus the port it was actually given. Storing the
/// port next to the child is the point: it is the only way a caller can be sure the
/// URL it is about to use belongs to this process and not to whatever else once
/// claimed the configured port.
struct Running {
    child: Child,
    port: u16,
}

/// How to tell that a spawned server has finished starting.
///
/// v0.28 (ADR-0044): this used to be the literal `/health` + `200`, which is
/// llama-server's contract and **not** whisper-server's — `whisper-server --help`
/// lists `--inference-path` and a static `--public` folder and no health route at
/// all, so the old poll would have timed out against a server that was already
/// listening and correct.
///
/// Rule 2 above is unaffected and is the reason this can be loosened safely: the
/// liveness check runs *before* the probe on every tick, so "something answered"
/// can never mean "an orphan answered" — our own child has to be alive for the
/// answer to count at all.
#[derive(Clone, Copy)]
pub struct ReadyProbe {
    /// Path to GET, e.g. `/health` or `/`.
    pub path: &'static str,
    /// When true, *any* HTTP response means ready — including 404.
    ///
    /// For whisper-server this is correct rather than lax: it binds the port only
    /// after the model is loaded, so a reply of any kind proves the load finished,
    /// and the only route it serves by default is a static folder that may not have
    /// been extracted. Demanding `200` there would be asserting something about the
    /// public directory, not about readiness.
    pub accept_any_status: bool,
}

impl ReadyProbe {
    /// llama-server's contract: `/health` flips to `200` once weights are resident.
    pub const HEALTH: ReadyProbe = ReadyProbe {
        path: "/health",
        accept_any_status: false,
    };
}

/// One supervised llama-server slot. Owns the spawn, the port, the readiness
/// handshake and the kill; the caller owns only the HTTP requests it makes against
/// [`LlamaServer::endpoint`].
pub struct LlamaServer {
    bin: PathBuf,
    /// Model-specific arguments — everything *except* `--host`/`--port`, which this
    /// type owns because it owns the port decision.
    args: Vec<String>,
    preferred_port: u16,
    /// Slot name for error messages ("embedding" / "generative" / "captioning").
    label: &'static str,
    ready_timeout: Duration,
    ready: ReadyProbe,
    /// See [`Self::in_the_background`].
    background: bool,
    /// See [`Self::started_in`].
    folder: Option<PathBuf>,
    health: reqwest::Client,
    running: Mutex<Option<Running>>,
    last_used: Mutex<Instant>,
}

impl LlamaServer {
    /// A slot speaking llama-server's protocol, probed on `/health`.
    pub fn new(
        bin: PathBuf,
        args: Vec<String>,
        preferred_port: u16,
        label: &'static str,
        ready_timeout: Duration,
    ) -> Self {
        Self::with_probe(
            bin,
            args,
            preferred_port,
            label,
            ready_timeout,
            ReadyProbe::HEALTH,
        )
    }

    /// v0.28: the same supervision for a server with a different readiness contract.
    pub fn with_probe(
        bin: PathBuf,
        args: Vec<String>,
        preferred_port: u16,
        label: &'static str,
        ready_timeout: Duration,
        ready: ReadyProbe,
    ) -> Self {
        Self {
            bin,
            args,
            preferred_port,
            label,
            ready_timeout,
            ready,
            background: false,
            folder: None,
            health: reqwest::Client::builder()
                .timeout(HEALTH_TIMEOUT)
                .build()
                .expect("reqwest client"),
            running: Mutex::new(None),
            last_used: Mutex::new(Instant::now()),
        }
    }

    /// v0.40: for a server that computes on the processor. It starts below normal priority, so the
    /// programs in use go first: on 4 cores, frames another program drew late fell from 46 % to none,
    /// and the engine took 9 % longer.
    pub fn in_the_background(mut self) -> Self {
        self.background = true;
        self
    }

    /// v0.40: start the server in `folder`, so that its arguments can name a file there without the
    /// folder. For a program that reads its arguments in Windows' own code page (whisper-server), which
    /// turns a folder named in another script into "?".
    pub fn started_in(mut self, folder: &Path) -> Self {
        self.folder = Some(folder.to_path_buf());
        self
    }

    /// The Windows process creation flags.
    #[cfg_attr(not(windows), allow(dead_code))]
    pub(crate) fn creation_flags(&self) -> u32 {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        const BELOW_NORMAL_PRIORITY_CLASS: u32 = 0x4000;
        CREATE_NO_WINDOW | if self.background { BELOW_NORMAL_PRIORITY_CLASS } else { 0 }
    }

    /// Base URL (`http://127.0.0.1:PORT`) of a live server this process owns,
    /// spawning one if needed. The `running` lock is held across the whole spawn on
    /// purpose — the old code released it before the health poll, which let two
    /// concurrent callers each spawn a server and race for the same port.
    pub async fn endpoint(&self) -> Result<String, String> {
        let mut guard = self.running.lock().await;

        if let Some(r) = guard.as_mut() {
            match r.child.try_wait() {
                Ok(None) => return Ok(base_url(r.port)),
                // Exited behind our back (OOM-killed, crashed, killed by hand).
                // Drop the handle and start clean rather than keep answering with a
                // URL nothing is listening on.
                _ => *guard = None,
            }
        }

        let port = pick_port(self.preferred_port)?;
        let mut cmd = Command::new(&self.bin);
        cmd.args(&self.args);
        cmd.args(["--host", HOST, "--port", &port.to_string()]);
        if let Some(folder) = &self.folder {
            cmd.current_dir(folder);
        }
        cmd.kill_on_drop(true);
        cmd.stdout(std::process::Stdio::null());
        // v0.28.1: piped, not null. A server that dies during startup explains itself
        // on stderr and nowhere else, and discarding it left the supervisor with only
        // an exit status to report — which is how a ggml ABI mismatch
        // (`failed to initialize the context: Unsupported ctx type`, then an access
        // violation) reached a user as a guess about port ownership. Only the tail is
        // kept, because llama.cpp prints its whole model card on the way up.
        cmd.stderr(std::process::Stdio::piped());
        // Windows: llama-server.exe is a console-subsystem binary — without
        // CREATE_NO_WINDOW it pops a visible cmd window on every spawn.
        #[cfg(windows)]
        cmd.creation_flags(self.creation_flags());
        let mut child = cmd
            .spawn()
            .map_err(|e| format!("failed to spawn {} ({}): {e}", self.bin_name(), self.label))?;

        let stderr_tail = StderrTail::attach(&mut child);

        let url = base_url(port);
        let health = format!("{url}{}", self.ready.path);
        let deadline = Instant::now() + self.ready_timeout;
        loop {
            // Rule 2. Liveness gates the health check, never the reverse: a dead
            // child means whatever is answering on that port is not ours, however
            // healthy it claims to be.
            match child.try_wait() {
                Ok(Some(status)) => {
                    // v0.28.1: no guess about the port. `pick_port` bound this port
                    // moments ago and only falls back to an ephemeral one when it
                    // could not, so "held by another process" was the one explanation
                    // already ruled out by the code that chose it — and it was the
                    // only explanation offered, for a crash whose real cause was a
                    // mismatched ggml.dll. Say what happened and hand over the child's
                    // own last words.
                    return Err(format!(
                        "{} ({}) exited before becoming ready ({status}) on port {port}{}",
                        self.bin_name(),
                        self.label,
                        stderr_tail.suffix().await
                    ));
                }
                Err(e) => {
                    return Err(format!(
                        "{} ({}) could not be watched: {e}",
                        self.bin_name(),
                        self.label
                    ));
                }
                Ok(None) => {}
            }

            if let Ok(resp) = self.health.get(&health).send().await {
                if self.ready.accept_any_status || resp.status().is_success() {
                    *guard = Some(Running { child, port });
                    return Ok(url);
                }
            }

            if Instant::now() >= deadline {
                let _ = kill_bounded(&mut child).await;
                return Err(format!(
                    "{} ({}) did not become ready within {}s{}",
                    self.bin_name(),
                    self.label,
                    self.ready_timeout.as_secs(),
                    stderr_tail.suffix().await
                ));
            }
            tokio::time::sleep(POLL_INTERVAL).await;
        }
    }

    /// The binary's file name, for error messages. v0.28: these used to say
    /// "llama-server" unconditionally, which became a lie the moment a second
    /// server ran under this supervisor — and an error naming the wrong process is
    /// worse than a vague one, because it sends the reader to the wrong slot.
    fn bin_name(&self) -> String {
        self.bin
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| "model server".to_string())
    }

    /// Mark the slot as used *now* — the idle-unload clock (ADR-0009) reads this.
    pub async fn touch(&self) {
        *self.last_used.lock().await = Instant::now();
    }

    /// Drop the subprocess once it has been idle longer than `idle_after`.
    ///
    /// Uses `try_lock`, not `lock`: a slot that is mid-spawn or mid-request is by
    /// definition not idle, and blocking here is precisely how one slow kill turns
    /// into a stalled background loop.
    pub async fn kill_if_idle(&self, idle_after: Duration) {
        if self.last_used.lock().await.elapsed() <= idle_after {
            return;
        }
        let Ok(mut guard) = self.running.try_lock() else {
            return;
        };
        if let Some(mut r) = guard.take() {
            let _ = kill_bounded(&mut r.child).await;
        }
    }

    pub async fn shutdown(&self) {
        let mut guard = self.running.lock().await;
        if let Some(mut r) = guard.take() {
            let _ = kill_bounded(&mut r.child).await;
        }
    }
}

fn base_url(port: u16) -> String {
    format!("http://{HOST}:{port}")
}

/// Rule 1: the configured port if we can bind it *right now*, else an ephemeral one.
///
/// Binding and immediately dropping a listener leaves a microscopic race against
/// another process claiming the port before llama-server does — acceptable, because
/// `endpoint`'s `try_wait()` check turns losing that race into a clean error instead
/// of a silent misroute. What it buys is that the common case (an orphan sitting on
/// the configured port) stops being fatal at all.
pub fn pick_port(preferred: u16) -> Result<u16, String> {
    if let Ok(l) = TcpListener::bind((HOST, preferred)) {
        drop(l);
        return Ok(preferred);
    }
    let l = TcpListener::bind((HOST, 0))
        .map_err(|e| format!("no local port available for llama-server: {e}"))?;
    let port = l
        .local_addr()
        .map_err(|e| format!("could not read the ephemeral port: {e}"))?
        .port();
    drop(l);
    Ok(port)
}

async fn kill_bounded(child: &mut Child) -> Result<(), String> {
    match tokio::time::timeout(KILL_TIMEOUT, child.kill()).await {
        Ok(r) => r.map_err(|e| e.to_string()),
        Err(_) => Err("kill timed out".to_string()),
    }
}

/// Kill llama-server processes left over from a previous run of this app, matched by
/// **exact executable path** — our own `{ai_root}/bin/llama-server`, never a
/// llama.cpp the user runs from anywhere else.
///
/// `kill_on_drop` only fires when the `Child` is actually dropped, which a crash, a
/// force-quit or a hung kill all skip; ten days of that produced twelve orphans.
/// Rule 1 already makes them harmless, but they still hold hundreds of MB, so sweep
/// them once at startup. Returns how many were killed.
///
/// Caveat: a second instance of Tesseract sharing this vault would have its servers
/// killed here. Single-instance is the normal case for a single-user local app, and
/// the alternative (tracking PIDs in a file) has its own staleness problems.
pub fn sweep_orphans(bin: &Path) -> usize {
    let target = std::fs::canonicalize(bin).unwrap_or_else(|_| bin.to_path_buf());
    let mut sys = sysinfo::System::new();
    sys.refresh_processes_specifics(
        sysinfo::ProcessesToUpdate::All,
        true,
        sysinfo::ProcessRefreshKind::new().with_exe(sysinfo::UpdateKind::Always),
    );
    let me = std::process::id();
    sys.processes()
        .values()
        .filter(|p| p.pid().as_u32() != me)
        .filter(|p| {
            p.exe()
                .map(|e| {
                    std::fs::canonicalize(e).map(|c| c == target).unwrap_or_else(|_| e == target)
                })
                .unwrap_or(false)
        })
        .filter(|p| p.kill())
        .count()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn v0_19_5_pick_port_prefers_the_configured_port_when_it_is_free() {
        // Ask the OS for a port, release it, then confirm `pick_port` takes it.
        let probe = TcpListener::bind((HOST, 0)).unwrap();
        let free = probe.local_addr().unwrap().port();
        drop(probe);
        assert_eq!(pick_port(free).unwrap(), free);
    }

    #[test]
    fn v0_19_5_pick_port_falls_back_when_the_configured_port_is_held() {
        // This is the orphaned-llama-server case: something already owns the port we
        // would like. The old code spawned onto it anyway and then trusted whatever
        // answered /health.
        let squatter = TcpListener::bind((HOST, 0)).unwrap();
        let taken = squatter.local_addr().unwrap().port();

        let got = pick_port(taken).unwrap();
        assert_ne!(got, taken, "must not hand back a port it could not bind");

        // And the fallback must be usable, not merely different.
        let usable = TcpListener::bind((HOST, got));
        assert!(usable.is_ok(), "fallback port {got} was not bindable");
        drop(usable);
        drop(squatter);
    }

    #[tokio::test]
    async fn v0_19_5_endpoint_reports_a_child_that_dies_instead_of_trusting_the_port() {
        // The whole bug in one test: something healthy-looking is listening on the
        // slot's configured port, and the binary we spawn exits immediately. The old
        // ensure_started returned Ok here (a 200 is a 200) and misrouted every later
        // request. The new one must fail.
        let squatter = TcpListener::bind((HOST, 0)).unwrap();
        let taken = squatter.local_addr().unwrap().port();

        // A binary that exits at once, whatever arguments it is handed.
        #[cfg(windows)]
        let (bin, args) = (
            PathBuf::from("cmd"),
            vec!["/C".to_string(), "exit".to_string(), "0".to_string()],
        );
        #[cfg(not(windows))]
        let (bin, args) = (PathBuf::from("true"), Vec::<String>::new());

        let server = LlamaServer::new(bin, args, taken, "test", Duration::from_secs(5));
        let err = server.endpoint().await.unwrap_err();
        assert!(
            err.contains("exited before becoming ready"),
            "expected the dead child to be reported, got: {err}"
        );
        drop(squatter);
    }

    /// The child writes a file under a relative name; it must land in the folder it was started in.
    #[tokio::test]
    async fn v0_40_a_server_starts_in_the_folder_it_is_given() {
        let folder = std::env::temp_dir().join(format!("tesseract-निखिल-{}", uuid::Uuid::now_v7()));
        std::fs::create_dir_all(&folder).unwrap();
        #[cfg(windows)]
        let (bin, args) = (PathBuf::from("cmd"), vec!["/C".to_string(), "echo x>here.txt&rem".to_string()]);
        #[cfg(not(windows))]
        let (bin, args) = (PathBuf::from("sh"), vec!["-c".to_string(), "echo x > here.txt".to_string()]);

        let server = LlamaServer::new(bin, args, 0, "test", Duration::from_secs(5)).started_in(&folder);
        server.endpoint().await.unwrap_err();
        let written = folder.join("here.txt").is_file();
        std::fs::remove_dir_all(&folder).ok();
        assert!(written, "the server did not start in its folder");
    }

    #[test]
    fn v0_19_5_sweep_orphans_ignores_paths_that_are_not_ours() {
        // A path nothing is running from must never match — the sweep is exact-path,
        // so it can't reach a llama.cpp the user runs from their own directory.
        let nowhere = std::env::temp_dir().join("tesseract-no-such-llama-server");
        assert_eq!(sweep_orphans(&nowhere), 0);
    }
}
