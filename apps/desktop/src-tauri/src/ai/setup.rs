//! One-tap AI setup for Windows and Apple Silicon Macs (2026-12-05): the desktop's model bundle installed
//! by one action, from first run or Settings.
//!
//! This is Settings' old "Download recommended" loop moved out of the screen. That
//! loop lived in a React component, so leaving the pane, or FirstRun unmounting the
//! moment the Vault was created, ended the batch. Here the run is an app-lifetime
//! task: the window can go anywhere, and both screens show the same status.
//!
//! * **What it installs** is `ai::catalog`: the missing runtimes first (every slot
//!   needs one), then each slot's recommended model in catalog order. Nothing already
//!   installed is fetched again — a model counts as installed by its files, a runtime
//!   by resolving (`models_host::*_server_path`), exactly as the rest of the app reads
//!   them.
//! * **A language's own speech model** (v0.40, SraVaani for Hindi) comes after them when the
//!   user speaks that language and this build can run it (`ai::speech_models`).
//! * **Size** is exact: pinned bytes for every file, minus what each `.part` already
//!   holds, plus the runtime archive this machine's GPU selects.
//! * **Stop** keeps partial files; **Retry**/**Resume** is a new run that skips
//!   verified files and resumes the rest. The only persisted state is the `.part`
//!   files themselves — the contract downloads already had — so a relaunch shows
//!   "Resume" with the right size and nothing else needs migrating.
//! * **One item failing does not stop the rest.** A failed item is reported with its
//!   reason and the run carries on; a Stop (including a row's own Stop) ends the run.
//! * Each finished file wakes only the jobs that were waiting for it
//!   (`jobs::wake_ready_jobs`, called by the shared install functions).

use crate::ai::catalog;
use crate::ai::download::{self, OnCancel, Progress};
use crate::ai::slots::{self, ModelSpec, Slot};
use crate::ai::speech_models::{self, Specialist};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

pub const SETUP_EVENT: &str = "ai-setup-status";

/// The machines `ai::catalog` pins engines for.
pub const SUPPORTED: bool = cfg!(any(windows, all(target_os = "macos", target_arch = "aarch64")));

#[derive(Serialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum ItemKind {
    Runtime,
    Model,
}

#[derive(Serialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum ItemState {
    /// Present before this run started; never fetched.
    Installed,
    Waiting,
    Downloading,
    Verifying,
    Done,
    Failed,
    Stopped,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SetupItem {
    /// The progress-channel key, `"{slot}:{id}"` — `"server:llama-server"`,
    /// `"text:embeddinggemma-300m-q8"`.
    pub key: String,
    pub kind: ItemKind,
    pub slot: String,
    pub id: String,
    pub label: String,
    /// Full size of what this item downloads.
    pub bytes: u64,
    /// Still to download (0 once installed).
    pub remaining: u64,
    pub state: ItemState,
    pub error: Option<String>,
}

#[derive(Serialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum Phase {
    Idle,
    Running,
    Stopping,
    Done,
    Failed,
    Stopped,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SetupStatus {
    /// False where no engines are pinned for the machine ([`SUPPORTED`]).
    pub supported: bool,
    pub phase: Phase,
    pub items: Vec<SetupItem>,
    /// What is left to download, every item together.
    pub remaining_bytes: u64,
    /// Remaining plus room to unpack the runtimes, with headroom — the space check.
    pub needed_bytes: u64,
    /// Free space where the models go; `None` when it cannot be read.
    pub free_bytes: Option<u64>,
    /// Bytes fetched by this run so far, the current file included.
    pub run_downloaded: u64,
    /// What this run set out to fetch.
    pub run_total: u64,
    pub current: Option<String>,
    pub error: Option<String>,
}

impl SetupStatus {
    pub fn idle() -> Self {
        Self {
            supported: SUPPORTED,
            phase: Phase::Idle,
            items: Vec::new(),
            remaining_bytes: 0,
            needed_bytes: 0,
            free_bytes: None,
            run_downloaded: 0,
            run_total: 0,
            current: None,
            error: None,
        }
    }

    fn running(&self) -> bool {
        matches!(self.phase, Phase::Running | Phase::Stopping)
    }
}

/// What the plan needs to know about the disk, so the arithmetic is testable without
/// an `AppHandle`.
pub(crate) struct RuntimeView {
    pub runtime: &'static str,
    pub label: &'static str,
    pub present: bool,
    pub asset_bytes: u64,
    pub partial: u64,
}

pub(crate) struct ModelView {
    pub slot: Slot,
    pub spec: &'static ModelSpec,
    pub installed: bool,
    pub remaining: u64,
}

/// Room a runtime needs beyond its archive: what it unpacks to (measured under 3×).
const UNPACK_FACTOR: u64 = 3;

pub(crate) fn build_items(runtimes: &[RuntimeView], models: &[ModelView]) -> Vec<SetupItem> {
    let mut items = Vec::new();
    for r in runtimes {
        items.push(SetupItem {
            key: format!("{}:{}", download::SERVER_SLOT, r.runtime),
            kind: ItemKind::Runtime,
            slot: download::SERVER_SLOT.to_string(),
            id: r.runtime.to_string(),
            label: r.label.to_string(),
            bytes: r.asset_bytes,
            remaining: if r.present { 0 } else { download::remaining_bytes(r.asset_bytes, r.partial) },
            state: if r.present { ItemState::Installed } else { ItemState::Waiting },
            error: None,
        });
    }
    for m in models {
        let bytes: u64 = m.spec.files.iter().map(|f| f.bytes.unwrap_or(0)).sum();
        items.push(SetupItem {
            key: format!("{}:{}", m.slot.dir_name(), m.spec.id),
            kind: ItemKind::Model,
            slot: m.slot.dir_name().to_string(),
            id: m.spec.id.to_string(),
            label: m.spec.label.trim_end_matches(" — default").to_string(),
            bytes: if bytes > 0 { bytes } else { m.spec.size_mb * 1_000_000 },
            remaining: if m.installed { 0 } else { m.remaining },
            state: if m.installed { ItemState::Installed } else { ItemState::Waiting },
            error: None,
        });
    }
    items
}

/// Bytes to download, and the free space that needs (runtimes unpack beside their
/// archive; 5% headroom, the AI-folder move's margin).
pub(crate) fn space_needed(items: &[SetupItem]) -> (u64, u64) {
    let remaining: u64 = items.iter().map(|i| i.remaining).sum();
    let unpack: u64 = items
        .iter()
        .filter(|i| i.kind == ItemKind::Runtime && i.state != ItemState::Installed)
        .map(|i| i.bytes * UNPACK_FACTOR)
        .sum();
    let needed = ((remaining + unpack) as f64 * 1.05) as u64;
    (remaining, needed)
}

/// The models of the plan, in install order: every slot's recommended one, then the speech models
/// the user's languages call for (v0.40).
pub(crate) fn planned_models(speech: &[&Specialist]) -> Vec<(Slot, &'static ModelSpec)> {
    let mut models = catalog::recommended_models();
    models.extend(speech.iter().filter_map(|s| Some((s.slot, slots::models_for(s.slot).first()?))));
    models
}

fn runtime_label(runtime: &str) -> &'static str {
    match runtime {
        catalog::LLAMA_RUNTIME => "AI engine",
        _ => "Transcription engine",
    }
}

/// Read the disk and build the current plan.
fn current_plan(app: &AppHandle) -> Result<Vec<SetupItem>, String> {
    plan_in(app, &crate::vault::ai_root(app)?, &speech_models::needed(app))
}

/// The plan for the AI folder `root`, which need not exist.
fn plan_in(app: &AppHandle, root: &Path, speech: &[&Specialist]) -> Result<Vec<SetupItem>, String> {
    let mut runtimes = Vec::new();
    for runtime in [catalog::LLAMA_RUNTIME, catalog::WHISPER_RUNTIME] {
        // No archive is the macOS transcription engine, which the app carries: normally
        // present, with nothing to download. A build without it fails that one item, with
        // the reason, and the rest of the setup goes on.
        let (asset_bytes, partial) = match download::runtime_asset_for_machine(runtime) {
            Ok(asset) => (asset.bytes, download::file_len(&download::runtime_part_path_in(root, asset))),
            Err(_) => (0, 0),
        };
        runtimes.push(RuntimeView {
            runtime,
            label: runtime_label(runtime),
            present: download::runtime_present_in(app, root, runtime),
            asset_bytes,
            partial,
        });
    }
    let mut models = Vec::new();
    for (slot, spec) in planned_models(speech) {
        let dir = crate::ai::slot_dir_in(root, slot);
        models.push(ModelView {
            slot,
            spec,
            installed: spec.files.iter().all(|f| dir.join(f.filename).exists()),
            remaining: download::model_remaining(&dir, spec),
        });
    }
    Ok(build_items(&runtimes, &models))
}

fn fill_space(app: &AppHandle, st: &mut SetupStatus) {
    let (remaining, needed) = space_needed(&st.items);
    st.remaining_bytes = remaining;
    st.needed_bytes = needed;
    st.free_bytes = crate::vault::ai_root(app).ok().and_then(|root| free_space(&root));
}

/// Free space where `root` is or will be; `None` when it cannot be read.
fn free_space(root: &Path) -> Option<u64> {
    // The folder may not exist yet on a fresh install; measure its nearest parent.
    let probe = root.ancestors().find(|p| p.exists())?;
    match download::free_space_bytes(probe) {
        u64::MAX => None,
        n => Some(n),
    }
}

/// What one-tap setup would download into a folder, before there is a Vault to configure it.
#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SetupEstimate {
    /// Something is not installed yet. Not the same as bytes to download: a complete `.part` still
    /// has to be checked and moved into place, which only a run does.
    pub pending: bool,
    pub remaining_bytes: u64,
    pub needed_bytes: u64,
    pub free_bytes: Option<u64>,
}

/// v0.43: the size first run shows beside its download switch. [`ai_setup_status`] can't say, because
/// it finds the folder and the languages through the config that choosing the Vault writes.
/// `ai_dir: None` is the app data folder. `null` where one-tap setup is not available. Reads only,
/// and off the main thread, because the folder can be on a slow or missing drive.
#[tauri::command]
pub async fn ai_setup_estimate(app: AppHandle, ai_dir: Option<String>, languages: Vec<String>) -> Result<Option<SetupEstimate>, String> {
    if !cfg!(windows) {
        return Ok(None);
    }
    tauri::async_runtime::spawn_blocking(move || estimate(&app, ai_dir, &languages))
        .await
        .map_err(|e| e.to_string())?
        .map(Some)
}

fn estimate(app: &AppHandle, ai_dir: Option<String>, languages: &[String]) -> Result<SetupEstimate, String> {
    let root = match ai_dir {
        Some(dir) => PathBuf::from(dir),
        None => app.path().app_data_dir().map_err(|e| e.to_string())?,
    };
    let spoken = speech_models::spoken_languages(Some(&speech_models::parse_choice(languages)?), None);
    let speech = speech_models::models_for_languages(&spoken, |slot| speech_models::runs_here(app, slot));
    Ok(estimate_of(&plan_in(app, &root, &speech)?, free_space(&root)))
}

fn estimate_of(items: &[SetupItem], free_bytes: Option<u64>) -> SetupEstimate {
    let (remaining_bytes, needed_bytes) = space_needed(items);
    SetupEstimate { pending: !all_installed(items), remaining_bytes, needed_bytes, free_bytes }
}

fn publish(app: &AppHandle, st: &SetupStatus) {
    let _ = app.emit(SETUP_EVENT, st.clone());
}

fn with_status<R>(app: &AppHandle, f: impl FnOnce(&mut SetupStatus) -> R) -> R {
    let state = app.state::<crate::vault::AppState>();
    let mut g = state.ai_setup.lock().unwrap();
    let out = f(&mut g);
    publish(app, &g);
    out
}

/// The installer's status. While a run is going this is its live state; otherwise the
/// plan read fresh from disk (so it reflects per-row downloads and deletions), with
/// the last run's outcome kept.
#[tauri::command]
pub fn ai_setup_status(app: AppHandle) -> Result<SetupStatus, String> {
    let state = app.state::<crate::vault::AppState>();
    let mut g = state.ai_setup.lock().unwrap();
    if !g.supported || g.running() {
        return Ok(g.clone());
    }
    let mut items = current_plan(&app)?;
    // Keep the last run's failures beside a fresh plan, so the reason stays readable.
    for it in &mut items {
        if let Some(prev) = g.items.iter().find(|p| p.key == it.key) {
            if matches!(prev.state, ItemState::Failed | ItemState::Stopped) && it.state != ItemState::Installed {
                it.state = prev.state;
                it.error = prev.error.clone();
            }
        }
    }
    g.items = items;
    fill_space(&app, &mut g);
    Ok(g.clone())
}

/// Start (or resume, or retry) the bundle install. Returns at once; progress arrives
/// on `ai-setup-status`. Starting while a run is going is a no-op that returns it.
#[tauri::command]
pub fn start_ai_setup(app: AppHandle) -> Result<SetupStatus, String> {
    if !SUPPORTED {
        return Err("one-tap AI setup is available on Windows and Apple Silicon Macs only".into());
    }
    let state = app.state::<crate::vault::AppState>();
    let run_claim = {
        let mut g = state.ai_setup.lock().unwrap();
        if g.running() {
            return Ok(g.clone());
        }
        let items = current_plan(&app)?;
        let mut next = SetupStatus { items, ..SetupStatus::idle() };
        fill_space(&app, &mut next);
        if let Some(free) = next.free_bytes {
            if free < next.needed_bytes {
                return Err(format!(
                    "not enough disk space in the AI folder: need ~{} MB free, have {} MB",
                    next.needed_bytes / 1_048_576,
                    free / 1_048_576
                ));
            }
        }
        // Held for the whole run: no AI-folder move between two downloads.
        let claim = download::claim_download(&app, download::SETUP_RUN_KEY)?;
        // Done only when every item is installed. Nothing left to download is not the
        // same thing: a complete `.part` from a stopped run still has to be verified
        // and moved into place, which only a run does.
        next.phase = if all_installed(&next.items) { Phase::Done } else { Phase::Running };
        next.run_total = next.remaining_bytes;
        state.ai_setup_stop.store(false, Ordering::SeqCst);
        *g = next;
        publish(&app, &g);
        if g.phase == Phase::Done {
            return Ok(g.clone());
        }
        claim
    };
    let bg = app.clone();
    tauri::async_runtime::spawn(async move {
        let _claim = run_claim;
        run(&bg).await;
    });
    let now = state.ai_setup.lock().unwrap().clone();
    Ok(now)
}

/// Every item was on disk before the run (or a run finished it) — nothing to do.
pub(crate) fn all_installed(items: &[SetupItem]) -> bool {
    items.iter().all(|i| matches!(i.state, ItemState::Installed | ItemState::Done))
}

/// The status half of a Stop, done under the status lock by the caller: a run that is
/// going becomes `Stopping` and the item in flight is returned so its download can be
/// cancelled; anything else — idle, or a run that already ended — is left exactly as
/// it is, so a late Stop can never overwrite `Done` or `Stopped`.
pub(crate) fn request_stop(st: &mut SetupStatus) -> Option<Option<String>> {
    if !st.running() {
        return None;
    }
    st.phase = Phase::Stopping;
    Some(st.current.clone())
}

/// Stop the run: the file in flight stops within a second and keeps its partial, and
/// nothing after it starts.
///
/// The check that a run is going, the stop flag, the `Stopping` transition and reading
/// the current item all happen under one hold of the status lock. `run` names its next
/// item under the same lock and then reads the flag, so a Stop either lands before that
/// (the flag stops the item before it starts) or after (its key is the one cancelled).
#[tauri::command]
pub fn stop_ai_setup(app: AppHandle) -> Result<SetupStatus, String> {
    let state = app.state::<crate::vault::AppState>();
    let (snapshot, cancel) = {
        let mut g = state.ai_setup.lock().unwrap();
        match request_stop(&mut g) {
            None => return Ok(g.clone()),
            Some(current) => {
                state.ai_setup_stop.store(true, Ordering::SeqCst);
                publish(&app, &g);
                (g.clone(), current)
            }
        }
    };
    if let Some(key) = cancel {
        state.cancel_downloads.lock().unwrap().insert(key);
    }
    Ok(snapshot)
}

fn stop_requested(app: &AppHandle) -> bool {
    app.state::<crate::vault::AppState>().ai_setup_stop.load(Ordering::SeqCst)
}

fn set_item(app: &AppHandle, key: &str, state: ItemState, error: Option<String>) {
    with_status(app, |st| {
        if let Some(it) = st.items.iter_mut().find(|i| i.key == key) {
            it.state = state;
            it.error = error;
            if state == ItemState::Done {
                it.remaining = 0;
            }
        }
    });
}

async fn run(app: &AppHandle) {
    let queue: Vec<SetupItem> = {
        let state = app.state::<crate::vault::AppState>();
        let g = state.ai_setup.lock().unwrap();
        g.items.iter().filter(|i| i.state == ItemState::Waiting).cloned().collect()
    };
    let mut done_bytes = 0u64; // bytes fetched by finished items of this run
    let mut stopped = false;
    let mut failed = false;

    for item in queue {
        if stop_requested(app) {
            stopped = true;
            break;
        }
        // A per-row download of this very item may be running; let it finish rather
        // than fight it for the file, then see whether anything is left to do.
        while download::is_downloading(app, &item.key) {
            if stop_requested(app) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(500)).await;
        }
        if stop_requested(app) {
            stopped = true;
            break;
        }
        // Clear a stale abort flag, then name the item: `stop_ai_setup` sets the stop
        // flag before it reads `current`, so a Stop from here on either is seen by
        // the check below or cancels this item by its key.
        download::clear_cancel(app, &item.key);
        with_status(app, |st| st.current = Some(item.key.clone()));
        if stop_requested(app) {
            stopped = true;
            break;
        }
        set_item(app, &item.key, ItemState::Downloading, None);

        let base = done_bytes;
        let already = item.bytes.saturating_sub(item.remaining); // resumed from a partial
        let key = item.key.clone();
        let app2 = app.clone();
        let last = std::sync::Mutex::new(Instant::now() - Duration::from_secs(1));
        let progress = move |p: Progress| match p {
            Progress::Bytes { downloaded, .. } => {
                let mut l = last.lock().unwrap();
                if l.elapsed() < Duration::from_millis(250) {
                    return;
                }
                *l = Instant::now();
                let fetched = downloaded.saturating_sub(already);
                with_status(&app2, |st| st.run_downloaded = base + fetched);
            }
            Progress::Verifying => set_item(&app2, &key, ItemState::Verifying, None),
        };

        let outcome = match item.kind {
            ItemKind::Runtime => {
                let runtime: &'static str = if item.id == catalog::LLAMA_RUNTIME {
                    catalog::LLAMA_RUNTIME
                } else {
                    catalog::WHISPER_RUNTIME
                };
                download::install_runtime(app, runtime, OnCancel::Keep, &progress).await
            }
            ItemKind::Model => {
                let found = Slot::from_str(&item.slot)
                    .and_then(|s| slots::find_model(s, &item.id).map(|m| (s, m)));
                match found {
                    Some((slot, spec)) => download::install_model(app, slot, spec, OnCancel::Keep, &progress).await,
                    None => Err(format!("unknown model {}", item.key)),
                }
            }
        };

        match outcome {
            Ok(()) => {
                done_bytes += item.remaining;
                set_item(app, &item.key, ItemState::Done, None);
                with_status(app, |st| st.run_downloaded = done_bytes);
            }
            Err(e) if stop_requested(app) || download::is_aborted(&e) => {
                set_item(app, &item.key, ItemState::Stopped, None);
                stopped = true;
                break;
            }
            Err(e) => {
                failed = true;
                set_item(app, &item.key, ItemState::Failed, Some(e));
            }
        }
    }

    with_status(app, |st| {
        st.current = None;
        if stopped {
            for it in st.items.iter_mut().filter(|i| i.state == ItemState::Waiting) {
                it.state = ItemState::Stopped;
            }
        }
        st.phase = if stopped {
            Phase::Stopped
        } else if failed {
            Phase::Failed
        } else {
            Phase::Done
        };
        st.error = failed.then(|| {
            let n = st.items.iter().filter(|i| i.state == ItemState::Failed).count();
            format!("{n} item{} could not be installed", if n == 1 { "" } else { "s" })
        });
    });
    // A fresh plan for the remaining figures (partials kept by a Stop count now).
    if let Ok(items) = current_plan(app) {
        with_status(app, |st| {
            for it in items {
                if let Some(cur) = st.items.iter_mut().find(|i| i.key == it.key) {
                    cur.remaining = it.remaining;
                }
            }
            fill_space(app, st);
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spec(slot: Slot) -> &'static ModelSpec {
        &slots::models_for(slot)[0]
    }

    fn rt(runtime: &'static str, present: bool, bytes: u64, partial: u64) -> RuntimeView {
        RuntimeView { runtime, label: runtime_label(runtime), present, asset_bytes: bytes, partial }
    }

    /// The displayed size includes missing runtimes, and only missing ones.
    #[test]
    fn v0_37_size_includes_missing_runtimes_only() {
        let text = spec(Slot::Text);
        let text_bytes: u64 = text.files.iter().map(|f| f.bytes.unwrap()).sum();
        let models = [ModelView { slot: Slot::Text, spec: text, installed: false, remaining: text_bytes }];

        let both_missing = build_items(
            &[rt(catalog::LLAMA_RUNTIME, false, 33_077_827, 0), rt(catalog::WHISPER_RUNTIME, false, 8_573_270, 0)],
            &models,
        );
        let (remaining, needed) = space_needed(&both_missing);
        assert_eq!(remaining, 33_077_827 + 8_573_270 + text_bytes);
        assert!(needed > remaining, "unpacking the runtimes needs room too");

        let llama_present = build_items(
            &[rt(catalog::LLAMA_RUNTIME, true, 33_077_827, 0), rt(catalog::WHISPER_RUNTIME, false, 8_573_270, 0)],
            &models,
        );
        assert_eq!(space_needed(&llama_present).0, 8_573_270 + text_bytes);
        assert_eq!(llama_present[0].state, ItemState::Installed);
        assert_eq!(llama_present[0].key, "server:llama-server");
    }

    /// A partial download counts as progress: Resume shows only what is left.
    #[test]
    fn v0_37_partials_shrink_the_remaining_size() {
        let items = build_items(&[rt(catalog::WHISPER_RUNTIME, false, 1_000, 400)], &[]);
        assert_eq!(items[0].remaining, 600);
        assert_eq!(items[0].bytes, 1_000);
    }

    /// Installed models are skipped, in catalog order, under the progress-channel key
    /// the per-row controls already use.
    #[test]
    fn v0_37_installed_models_are_not_fetched_again() {
        let picks = catalog::recommended_models();
        let models: Vec<ModelView> = picks
            .iter()
            .enumerate()
            .map(|(i, (slot, spec))| ModelView {
                slot: *slot,
                spec,
                installed: i == 0,
                remaining: if i == 0 { 0 } else { 5 },
            })
            .collect();
        let items = build_items(&[], &models);
        assert_eq!(items.len(), picks.len());
        assert_eq!(items[0].state, ItemState::Installed);
        assert_eq!(items[0].remaining, 0);
        assert_eq!(items[0].key, "text:embeddinggemma-300m-q8");
        assert!(items[1..].iter().all(|i| i.state == ItemState::Waiting && i.remaining == 5));
        assert!(!items.iter().any(|i| i.label.ends_with("— default")));
    }

    /// A complete `.part` leaves nothing to download but is not installed: the run must
    /// still verify and move it, so the plan is not done.
    #[test]
    fn v0_37_a_complete_partial_is_not_installed() {
        let items = build_items(&[rt(catalog::WHISPER_RUNTIME, false, 1_000, 1_000)], &[]);
        assert_eq!(space_needed(&items).0 + items[0].remaining, 0, "nothing left to fetch");
        assert!(!all_installed(&items), "but it still has to be verified and unpacked");
        let installed = build_items(&[rt(catalog::WHISPER_RUNTIME, true, 1_000, 0)], &[]);
        assert!(all_installed(&installed));
    }

    /// A Stop only acts on a run that is going; it never rewrites a finished one.
    #[test]
    fn v0_37_a_late_stop_leaves_a_finished_run_alone() {
        for terminal in [Phase::Done, Phase::Stopped, Phase::Failed, Phase::Idle] {
            let mut st = SetupStatus { phase: terminal, current: Some("text:x".into()), ..SetupStatus::idle() };
            assert!(request_stop(&mut st).is_none());
            assert_eq!(st.phase, terminal);
        }
        let mut st = SetupStatus { phase: Phase::Running, current: Some("text:x".into()), ..SetupStatus::idle() };
        assert_eq!(request_stop(&mut st), Some(Some("text:x".to_string())));
        assert_eq!(st.phase, Phase::Stopping);
        // A second Stop while stopping still names the item, and stays Stopping.
        assert_eq!(request_stop(&mut st), Some(Some("text:x".to_string())));
        assert_eq!(st.phase, Phase::Stopping);
    }

    /// v0.40: the Hindi model is in the plan, and in its size, only when the user speaks Hindi.
    #[test]
    fn v0_40_the_plan_lists_the_hindi_model_only_for_hindi() {
        let plan = |languages: &[&str]| {
            let views: Vec<ModelView> = planned_models(&speech_models::models_for_languages(languages, |_| true))
                .into_iter()
                .map(|(slot, spec)| ModelView { slot, spec, installed: false, remaining: spec.files.iter().map(|f| f.bytes.unwrap()).sum() })
                .collect();
            build_items(&[], &views)
        };
        let (without, with) = (plan(&["en", "es"]), plan(&["en", "hi"]));
        assert!(without.iter().all(|i| i.slot != "hindi-speech"));
        assert_eq!(with.len(), without.len() + 1);
        let item = with.last().unwrap();
        assert_eq!((item.key.as_str(), item.label.as_str()), ("hindi-speech:sravaani-1.5-q8_0", "SraVaani 1.5 (Hindi transcription)"));
        let bytes = spec(Slot::HindiSpeech).files[0].bytes.unwrap();
        assert_eq!((item.bytes, item.remaining), (bytes, bytes));
        assert_eq!(space_needed(&with).0, space_needed(&without).0 + bytes);
        // `run` finds the model again from the item's own fields.
        assert!(slots::find_model(Slot::from_str(&item.slot).unwrap(), &item.id).is_some());
        assert!(with.iter().any(|i| i.slot == "audio"), "beside Whisper, not instead of it");
    }

    /// A run that was stopped after its last byte: nothing to fetch, and still not installed.
    #[test]
    fn v0_43_a_downloaded_but_uninstalled_model_is_still_pending() {
        let plan = |installed| {
            build_items(&[], &[ModelView { slot: Slot::Text, spec: spec(Slot::Text), installed, remaining: 0 }])
        };
        let half = estimate_of(&plan(false), Some(5));
        assert_eq!((half.pending, half.remaining_bytes, half.free_bytes), (true, 0, Some(5)));
        assert!(!estimate_of(&plan(true), None).pending);
    }

    #[test]
    fn v0_37_nothing_missing_needs_no_space() {
        let items = build_items(
            &[rt(catalog::LLAMA_RUNTIME, true, 10, 0)],
            &[ModelView { slot: Slot::Text, spec: spec(Slot::Text), installed: true, remaining: 0 }],
        );
        assert_eq!(space_needed(&items), (0, 0));
    }
}
