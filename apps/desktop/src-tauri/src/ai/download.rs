//! Model download manager (v0.5 D9): streamed HuggingFace downloads with `.part`
//! resume via Range, sha256 verification, atomic rename into the slot path, and
//! progress events to the UI.
//!
//! One-tap AI setup (2026-12-05) made this the single download path for both the
//! per-row Settings buttons and the app-lifetime installer (`ai::setup`):
//!
//! * **Every file is verified before use.** Each recommended model and both runtime
//!   archives carry an exact size and sha256 (`slots.rs`, `ai::catalog`). A staged
//!   `.part` is checked for size, then hashed, and only then renamed into place or
//!   unzipped. A short file is kept so the next attempt resumes it; a long or
//!   mismatching one is deleted.
//! * **Runtimes come from pinned releases**, not "the newest nightly". The release
//!   walkers (`pick_llama_asset`, `pick_whisper_asset`, v0.28/v0.28.3) are gone with
//!   that: a pinned URL has no listing to misread.
//! * **One writer per file, and none during an AI-folder move** (`AiFileLocks`). Two
//!   downloads of one model used to append to the same `.part`, and a folder move
//!   during a download copied a half-written file and then lost the rest.
//! * **A stalled connection gives up** after `STALL_SECS` without a byte, and Stop is
//!   seen within a second even while nothing arrives.

use crate::ai::catalog;
use crate::ai::slots::{self, FileSpec, ModelSpec, Slot};
use futures_util::StreamExt;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::io::{Seek, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct DownloadProgress {
    pub slot: String,
    pub model_id: String,
    pub file: String,
    pub downloaded: u64,
    pub total: u64,
    pub done: bool,
    pub error: Option<String>,
}

fn emit(app: &AppHandle, p: DownloadProgress) {
    let _ = app.emit("model-download-progress", p);
}

/// The progress-channel key of a runtime: `slot = "server"`, `modelId` = the runtime.
pub const SERVER_SLOT: &str = "server";

/// How long a download may go without receiving a byte before it fails. The file is
/// kept, so the retry resumes where it stopped.
const STALL_SECS: u64 = 60;

// ---------------------------------------------------------------------------
// One writer per file
// ---------------------------------------------------------------------------

/// Who is writing under the AI folder right now (one-tap AI setup).
///
/// `downloads` holds `"{slot}:{model_id}"` keys (the cancel keys, so a row's Stop and
/// its lock name the same thing) plus `SETUP_RUN_KEY` while the installer runs.
/// `moving` is set for the whole of `vault::set_ai_data_dir`. One mutex holds both so
/// "is anything downloading?" and "start moving" cannot interleave.
#[derive(Default)]
pub struct AiFileLocks {
    downloads: HashSet<String>,
    moving: bool,
}

/// Held by the installer for its whole run, so a folder move cannot slip in between
/// two of its downloads.
pub const SETUP_RUN_KEY: &str = "setup:run";

impl AiFileLocks {
    pub(crate) fn try_download(&mut self, key: &str) -> Result<(), String> {
        if self.moving {
            return Err("the AI folder is being moved — try again when it has finished".into());
        }
        if !self.downloads.insert(key.to_string()) {
            return Err(format!("{key} is already downloading"));
        }
        Ok(())
    }

    pub(crate) fn try_move(&mut self) -> Result<(), String> {
        if self.moving {
            return Err("the AI folder is already being moved".into());
        }
        if !self.downloads.is_empty() {
            return Err("a model download is running — stop it or let it finish, then move the folder".into());
        }
        self.moving = true;
        Ok(())
    }

    pub(crate) fn is_downloading(&self, key: &str) -> bool {
        self.downloads.contains(key)
    }
}

/// Releases its download key on drop, on every exit path (the `FlagGuard` lesson).
pub(crate) struct DownloadClaim {
    app: AppHandle,
    key: String,
}

impl Drop for DownloadClaim {
    fn drop(&mut self) {
        if let Ok(mut l) = self.app.state::<crate::vault::AppState>().ai_files.lock() {
            l.downloads.remove(&self.key);
        }
    }
}

pub(crate) fn claim_download(app: &AppHandle, key: &str) -> Result<DownloadClaim, String> {
    app.state::<crate::vault::AppState>()
        .ai_files
        .lock()
        .unwrap()
        .try_download(key)?;
    Ok(DownloadClaim { app: app.clone(), key: key.to_string() })
}

pub(crate) fn is_downloading(app: &AppHandle, key: &str) -> bool {
    app.state::<crate::vault::AppState>().ai_files.lock().unwrap().is_downloading(key)
}

/// Held by `vault::set_ai_data_dir` for the whole move.
pub(crate) struct MoveClaim {
    app: AppHandle,
}

impl Drop for MoveClaim {
    fn drop(&mut self) {
        if let Ok(mut l) = self.app.state::<crate::vault::AppState>().ai_files.lock() {
            l.moving = false;
        }
    }
}

pub(crate) fn claim_move(app: &AppHandle) -> Result<MoveClaim, String> {
    app.state::<crate::vault::AppState>().ai_files.lock().unwrap().try_move()?;
    Ok(MoveClaim { app: app.clone() })
}

// ---------------------------------------------------------------------------
// Cancel flags
// ---------------------------------------------------------------------------

/// Check-and-clear this download's abort flag. `cancel_download` sets it; the
/// streaming loop drains it so a stale abort from an earlier run can't cancel a fresh
/// re-download of the same model. Returns true if the user asked to abort since the
/// last check.
fn take_cancel(app: &AppHandle, key: &str) -> bool {
    app.state::<crate::vault::AppState>()
        .cancel_downloads
        .lock()
        .unwrap()
        .remove(key)
}

/// Drop a stale abort flag. The installer calls this *before* it names the item as
/// current, so a Stop pressed after that point is never cleared by mistake.
pub(crate) fn clear_cancel(app: &AppHandle, key: &str) {
    take_cancel(app, key);
}

/// A download the user stopped fails with "download of <file> aborted".
pub(crate) fn is_aborted(err: &str) -> bool {
    err.contains(" aborted")
}

/// User pressed Abort on a downloading model (or a runtime). Sets a flag the
/// in-flight download reads within a second — it then stops and returns an
/// "aborted" error. No-op if nothing is currently downloading that key.
#[tauri::command]
pub fn cancel_download(app: AppHandle, slot: String, model_id: String) {
    app.state::<crate::vault::AppState>()
        .cancel_downloads
        .lock()
        .unwrap()
        .insert(format!("{slot}:{model_id}"));
}

// ---------------------------------------------------------------------------
// Fetch and verify
// ---------------------------------------------------------------------------

/// What a Stop does to the partial file. The per-row buttons have always discarded
/// it; the installer keeps it, because its Resume is the point of keeping it.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum OnCancel {
    Discard,
    Keep,
}

/// Which cancel flag stops a download, and what a stop does to its partial file.
#[derive(Clone, Copy)]
struct StopRule<'a> {
    key: &'a str,
    on_cancel: OnCancel,
}

/// What the installer hears while a file downloads.
#[derive(Clone, Copy)]
pub(crate) enum Progress {
    Bytes { downloaded: u64, total: u64 },
    Verifying,
}

pub(crate) type ProgressFn<'a> = &'a (dyn Fn(Progress) + Send + Sync);

pub(crate) fn no_progress(_: Progress) {}

/// What a downloaded file must be.
#[derive(Clone, Copy)]
pub(crate) struct Expected<'a> {
    pub bytes: Option<u64>,
    pub sha256: Option<&'a str>,
}

impl<'a> Expected<'a> {
    fn of(f: &'a FileSpec) -> Self {
        Self { bytes: f.bytes, sha256: f.sha256 }
    }
}

/// Labels for the `model-download-progress` events of one file.
struct Channel<'a> {
    slot: &'a str,
    model_id: &'a str,
    file: &'a str,
}

impl Channel<'_> {
    fn send(&self, app: &AppHandle, downloaded: u64, total: u64, done: bool, error: Option<String>) {
        emit(app, DownloadProgress {
            slot: self.slot.into(),
            model_id: self.model_id.into(),
            file: self.file.into(),
            downloaded,
            total,
            done,
            error,
        });
    }
}

/// Bytes still to fetch for a file whose `.part` holds `partial` bytes.
pub(crate) fn remaining_bytes(expected_total: u64, partial: u64) -> u64 {
    if partial > expected_total {
        expected_total // an oversized partial is discarded and fetched again
    } else {
        expected_total - partial
    }
}

pub(crate) fn file_len(path: &Path) -> u64 {
    std::fs::metadata(path).map(|m| m.len()).unwrap_or(0)
}

/// Check a staged file against what it must be.
///
/// Short ⇒ an error that **keeps** the file, so the next attempt resumes it (a
/// connection that closed early is not corruption). Long, or a sha256 mismatch ⇒ the
/// file is deleted, because resuming it would only extend a wrong file.
pub(crate) fn verify_staged(path: &Path, expected: Expected<'_>, name: &str) -> Result<(), String> {
    let len = file_len(path);
    if let Some(want) = expected.bytes {
        if len < want {
            return Err(format!(
                "{name}: download incomplete ({len} of {want} bytes) — retry to resume it"
            ));
        }
        if len > want {
            std::fs::remove_file(path).ok();
            return Err(format!("{name}: download is larger than expected ({len} > {want} bytes), removed"));
        }
    }
    if let Some(want) = expected.sha256 {
        let actual = sha256_file(path)?;
        if !actual.eq_ignore_ascii_case(want) {
            std::fs::remove_file(path).ok();
            return Err(format!("{name}: sha256 mismatch (corrupt download, removed)"));
        }
    }
    Ok(())
}

/// Stream `url` into `part`, resuming from whatever `part` already holds.
///
/// Returns once the server has sent everything it is going to send; the caller then
/// runs `verify_staged`. A partial that already has the expected size is not fetched
/// again (it was complete when the last attempt stopped, before its hash).
async fn fetch_to_part(
    app: &AppHandle,
    ch: &Channel<'_>,
    url: &str,
    part: &Path,
    expected: Expected<'_>,
    stop: StopRule<'_>,
    progress: ProgressFn<'_>,
) -> Result<(), String> {
    let StopRule { key: cancel_key, on_cancel } = stop;
    let mut existing = file_len(part);
    if let Some(want) = expected.bytes {
        if existing == want {
            return Ok(());
        }
        if existing > want {
            std::fs::remove_file(part).ok();
            existing = 0;
        }
    }

    let client = reqwest::Client::new();
    let mut req = client.get(url).header("User-Agent", "tesseract-fetch");
    if existing > 0 {
        req = req.header("Range", format!("bytes={existing}-"));
    }
    let resp = req.send().await.map_err(|e| format!("{}: {e}", ch.file))?;
    let status = resp.status();
    if status.as_u16() == 416 {
        // The server says the range starts past the end: whatever is on disk is not a
        // prefix of this file. Start again rather than fail every retry the same way.
        std::fs::remove_file(part).ok();
        let msg = format!("{}: the partial download did not match the server's file and was removed — retry", ch.file);
        ch.send(app, 0, 0, false, Some(msg.clone()));
        return Err(msg);
    }
    if !status.is_success() {
        let msg = format!("download of {} failed: HTTP {status}", ch.file);
        ch.send(app, 0, 0, false, Some(msg.clone()));
        return Err(msg);
    }
    // 206 ⇒ server honored the Range; 200 ⇒ restart from zero.
    let resumed = status.as_u16() == 206;
    let mut downloaded = if resumed { existing } else { 0 };
    let total = expected
        .bytes
        .unwrap_or_else(|| resp.content_length().unwrap_or(0) + if resumed { existing } else { 0 });

    // truncate(false): the resumed/not-resumed branches below handle truncation
    // themselves (seek-to-end to append vs. explicit set_len(0)).
    if let Some(parent) = part.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let mut file = std::fs::OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(false)
        .open(part)
        .map_err(|e| e.to_string())?;
    if resumed {
        file.seek(std::io::SeekFrom::End(0)).map_err(|e| e.to_string())?;
    } else {
        file.set_len(0).map_err(|e| e.to_string())?;
    }

    let mut stream = resp.bytes_stream();
    let mut last_emit = Instant::now();
    let mut last_byte = Instant::now();
    loop {
        if take_cancel(app, cancel_key) {
            drop(file);
            if on_cancel == OnCancel::Discard {
                std::fs::remove_file(part).ok();
            }
            let msg = format!("download of {} aborted", ch.file);
            ch.send(app, downloaded, total, false, Some(msg.clone()));
            return Err(msg);
        }
        // Wait at most a second, so a Stop is seen even while nothing arrives.
        let next = match tokio::time::timeout(Duration::from_secs(1), stream.next()).await {
            Err(_) => {
                if last_byte.elapsed() > Duration::from_secs(STALL_SECS) {
                    let msg = format!(
                        "download of {} stalled: nothing received for {STALL_SECS} s — retry to resume it",
                        ch.file
                    );
                    ch.send(app, downloaded, total, false, Some(msg.clone()));
                    return Err(msg);
                }
                continue;
            }
            Ok(None) => break,
            Ok(Some(chunk)) => chunk,
        };
        let chunk = match next {
            Ok(c) => c,
            Err(e) => {
                // The partial stays: a dropped connection is what Resume is for.
                let msg = format!("download of {} was interrupted: {e}", ch.file);
                ch.send(app, downloaded, total, false, Some(msg.clone()));
                return Err(msg);
            }
        };
        last_byte = Instant::now();
        file.write_all(&chunk).map_err(|e| e.to_string())?;
        downloaded += chunk.len() as u64;
        if last_emit.elapsed().as_millis() > 250 {
            last_emit = Instant::now();
            ch.send(app, downloaded, total, false, None);
            progress(Progress::Bytes { downloaded, total });
        }
    }
    file.flush().map_err(|e| e.to_string())?;
    drop(file);
    progress(Progress::Bytes { downloaded, total });
    Ok(())
}

// ---------------------------------------------------------------------------
// Models
// ---------------------------------------------------------------------------

/// Bytes still to download for `spec` into `dir`, counting what each `.part` holds.
pub(crate) fn model_remaining(dir: &Path, spec: &ModelSpec) -> u64 {
    let n = spec.files.len().max(1) as u64;
    spec.files
        .iter()
        .filter(|f| !dir.join(f.filename).exists())
        .map(|f| {
            let total = f.bytes.unwrap_or(spec.size_mb * 1_000_000 / n);
            remaining_bytes(total, file_len(&dir.join(format!("{}.part", f.filename))))
        })
        .sum()
}

/// Download every missing file of a registry model into its slot dir, verified.
/// Shared by the per-row button (`download_model`) and the installer.
pub(crate) async fn install_model(
    app: &AppHandle,
    slot: Slot,
    spec: &'static ModelSpec,
    on_cancel: OnCancel,
    progress: ProgressFn<'_>,
) -> Result<(), String> {
    let slot_name = slot.dir_name();
    let cancel_key = format!("{slot_name}:{}", spec.id);
    let _claim = claim_download(app, &cancel_key)?;
    let dir = crate::ai::slot_dir(app, slot)?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;

    // Disk-space preflight: what is left to fetch, plus 10% headroom.
    let free = free_space_bytes(&dir);
    let need = model_remaining(&dir, spec) as f64 * 1.1;
    if (free as f64) < need {
        return Err(format!(
            "not enough disk space: need ~{} MB free, have {} MB",
            (need / 1_048_576.0) as u64,
            free / 1_048_576
        ));
    }

    // Clear any abort flag left over from a previous (aborted) attempt so it can't
    // cancel this fresh download before it starts. The installer (`Keep`) clears it
    // itself, earlier — see `clear_cancel`.
    if on_cancel == OnCancel::Discard {
        take_cancel(app, &cancel_key);
    }

    let mut offset = 0u64; // bytes of this model's earlier files, for cumulative progress
    for f in spec.files {
        let file_bytes = f.bytes.unwrap_or(0);
        let final_path = dir.join(f.filename);
        if final_path.exists() {
            offset += file_bytes;
            continue; // already downloaded (e.g. resumed session)
        }
        let part_path = dir.join(format!("{}.part", f.filename));
        let ch = Channel { slot: slot_name, model_id: spec.id, file: f.filename };
        let base = offset;
        let cumulative = move |p: Progress| match p {
            Progress::Bytes { downloaded, total } => progress(Progress::Bytes { downloaded: base + downloaded, total }),
            other => progress(other),
        };
        let stop = StopRule { key: &cancel_key, on_cancel };
        fetch_to_part(app, &ch, f.url, &part_path, Expected::of(f), stop, &cumulative).await?;
        offset += file_bytes;
        progress(Progress::Verifying);
        if let Err(msg) = verify_staged(&part_path, Expected::of(f), f.filename) {
            ch.send(app, 0, 0, false, Some(msg.clone()));
            return Err(msg);
        }
        std::fs::rename(&part_path, &final_path).map_err(|e| e.to_string())?;
        let size = file_len(&final_path);
        ch.send(app, size, size, true, None);
    }
    drop(_claim);
    crate::jobs::wake_ready_jobs(app);
    Ok(())
}

/// Download every file of a registry model into its slot dir. Long-running command;
/// the frontend fires it and watches `model-download-progress` events.
#[tauri::command]
pub async fn download_model(app: AppHandle, slot: String, model_id: String) -> Result<(), String> {
    let slot_e = Slot::from_str(&slot).ok_or("unknown slot")?;
    let spec = slots::find_model(slot_e, &model_id).ok_or("unknown model id")?;
    install_model(&app, slot_e, spec, OnCancel::Discard, &no_progress).await
}

// ---------------------------------------------------------------------------
// Runtimes
// ---------------------------------------------------------------------------

/// Whether `runtime` (`catalog::LLAMA_RUNTIME` / `WHISPER_RUNTIME`) already resolves —
/// bundled, previously downloaded, or a legacy flat install.
pub(crate) fn runtime_present(app: &AppHandle, runtime: &str) -> bool {
    match runtime {
        catalog::LLAMA_RUNTIME => crate::models_host::llama_server_path(app).is_some(),
        catalog::WHISPER_RUNTIME => crate::models_host::whisper_server_path(app).is_some(),
        _ => false,
    }
}

/// [`runtime_present`] for an AI folder that need not be the configured one.
pub(crate) fn runtime_present_in(app: &AppHandle, ai_root: &std::path::Path, runtime: &str) -> bool {
    use crate::sync::config::{LLAMA_SERVER_BIN, WHISPER_SERVER_BIN};
    let (own_dir, bin) = match runtime {
        catalog::LLAMA_RUNTIME => ("llama", LLAMA_SERVER_BIN),
        catalog::WHISPER_RUNTIME => ("whisper", WHISPER_SERVER_BIN),
        _ => return false,
    };
    crate::models_host::server_path_in(app, Some(ai_root), own_dir, bin).is_some()
}

/// Where a runtime archive is staged: `{ai_root}/bin/.downloads/<asset>.part`. Under the
/// AI folder rather than the temp dir so a stopped download survives a relaunch and
/// resumes, and on the same volume as the directory it unpacks into.
pub(crate) fn runtime_part_path(app: &AppHandle, asset: &catalog::RuntimeAsset) -> Result<PathBuf, String> {
    Ok(runtime_part_path_in(&crate::vault::ai_root(app)?, asset))
}

/// [`runtime_part_path`] under an AI folder that need not be the configured one.
pub(crate) fn runtime_part_path_in(ai_root: &std::path::Path, asset: &catalog::RuntimeAsset) -> PathBuf {
    ai_root.join("bin").join(".downloads").join(format!("{}.part", asset.filename))
}

/// The archive this machine gets for `runtime`.
pub(crate) fn runtime_asset_for_machine(runtime: &str) -> Result<&'static catalog::RuntimeAsset, String> {
    catalog::runtime_asset(runtime, has_nvidia_gpu()).ok_or_else(|| match runtime {
        // macOS: nobody publishes a whisper-server, so the app carries its own
        // (`scripts/build-whisper-server-macos.ts`); there is nothing to download.
        catalog::WHISPER_RUNTIME if cfg!(target_os = "macos") => {
            "this build of Tesseract was made without its transcription engine".to_string()
        }
        _ => format!("no pinned build of {runtime} for this computer"),
    })
}

/// Fetch, verify and unpack a runtime from its pinned archive. Shared by the two
/// per-row buttons and the installer.
pub(crate) async fn install_runtime(
    app: &AppHandle,
    runtime: &'static str,
    on_cancel: OnCancel,
    progress: ProgressFn<'_>,
) -> Result<(), String> {
    let cancel_key = format!("{SERVER_SLOT}:{runtime}");
    let _claim = claim_download(app, &cancel_key)?;

    // Already present (bundled or previously downloaded) — nothing to do.
    if runtime_present(app, runtime) {
        Channel { slot: SERVER_SLOT, model_id: runtime, file: runtime }.send(app, 1, 1, true, None);
        return Ok(());
    }

    let (dest, server_bin) = match runtime {
        catalog::LLAMA_RUNTIME => (
            crate::models_host::llama_server_runtime_dir(app),
            crate::sync::config::LLAMA_SERVER_BIN,
        ),
        catalog::WHISPER_RUNTIME => (
            crate::models_host::whisper_server_runtime_dir(app),
            crate::sync::config::WHISPER_SERVER_BIN,
        ),
        other => return Err(format!("unknown runtime {other}")),
    };
    let dest = dest.ok_or("could not resolve app data dir")?;
    let asset = runtime_asset_for_machine(runtime)?;
    let ch = Channel { slot: SERVER_SLOT, model_id: runtime, file: &asset.filename };
    let part = runtime_part_path(app, asset)?;
    let expected = Expected { bytes: Some(asset.bytes), sha256: Some(&asset.sha256) };

    // Disk: the archive, plus what it unpacks to (measured at under 3× the zip).
    let free = free_space_bytes(part.parent().unwrap_or(&dest));
    let need = remaining_bytes(asset.bytes, file_len(&part)) + asset.bytes * 3;
    if free < need {
        let msg = format!(
            "not enough disk space: need ~{} MB free, have {} MB",
            need / 1_048_576,
            free / 1_048_576
        );
        ch.send(app, 0, 0, false, Some(msg.clone()));
        return Err(msg);
    }

    if on_cancel == OnCancel::Discard {
        take_cancel(app, &cancel_key);
    }
    let stop = StopRule { key: &cancel_key, on_cancel };
    fetch_to_part(app, &ch, &asset.url, &part, expected, stop, progress).await?;
    progress(Progress::Verifying);
    if let Err(msg) = verify_staged(&part, expected, &asset.filename) {
        ch.send(app, 0, 0, false, Some(msg.clone()));
        return Err(msg);
    }

    // Every DLL, not just the obvious ones: whisper's build ships nine
    // per-microarchitecture `ggml-cpu-*.dll` variants and picks one at runtime. Each
    // server unpacks into its own directory (v0.28.1) through a staging swap.
    std::fs::create_dir_all(dest.parent().unwrap_or(&dest)).map_err(|e| e.to_string())?;
    let outcome = extract_server(&part, &asset.filename, &dest, server_bin);
    if let Err(msg) = outcome {
        ch.send(app, 0, 0, false, Some(msg.clone()));
        return Err(msg);
    }
    std::fs::remove_file(&part).ok();

    if !runtime_present(app, runtime) {
        let msg = format!("{runtime} was extracted but cannot be resolved afterwards");
        ch.send(app, 0, 0, false, Some(msg.clone()));
        return Err(msg);
    }
    ch.send(app, asset.bytes, asset.bytes, true, None);
    drop(_claim);
    crate::jobs::wake_ready_jobs(app);
    Ok(())
}

/// Fetch the llama.cpp llama-server binary at runtime — the in-app equivalent of
/// `scripts/fetch-llama-server.ps1`. Since one-tap AI setup it installs the pinned,
/// hash-checked Vulkan build from `ai::catalog`. Progress is keyed
/// slot="server", modelId="llama-server".
#[tauri::command]
pub async fn download_llama_server(app: AppHandle) -> Result<(), String> {
    install_runtime(&app, catalog::LLAMA_RUNTIME, OnCancel::Discard, &no_progress).await
}

/// Fetch whisper.cpp's `whisper-server` (v0.28, ADR-0044): the pinned cuBLAS build on
/// an NVIDIA machine, the CPU build elsewhere. Progress is keyed
/// slot="server", modelId="whisper-server".
#[tauri::command]
pub async fn download_whisper_server(app: AppHandle) -> Result<(), String> {
    install_runtime(&app, catalog::WHISPER_RUNTIME, OnCancel::Discard, &no_progress).await
}

/// Unpack a runtime archive by its published name: Windows builds are `.zip`, macOS ones
/// `.tar.gz`.
fn extract_server(archive: &Path, filename: &str, dest: &Path, server_bin: &str) -> Result<usize, String> {
    #[cfg(unix)]
    if filename.ends_with(".tar.gz") {
        return extract_server_tar(archive, dest, server_bin);
    }
    if !filename.ends_with(".zip") {
        return Err(format!("{filename}: not an archive this build can unpack"));
    }
    extract_server_zip(archive, dest, server_bin)
}

/// Extract `server_bin` and every `.dylib` from a `.tar.gz` into `dest`, flattened (the
/// programs look for their libraries in their own folder). Staged and swapped like the zip.
///
/// * The libraries' version **links** are kept (`libggml.0.dylib` → `libggml.0.25.3.dylib`):
///   the server names the short one and won't start without it. Only a link to a plain name
///   that this archive also unpacks is accepted, so nothing can point outside `dest`.
/// * Bytes are copied unchanged. Each file carries its own signature, and macOS kills an
///   edited one at launch.
#[cfg(unix)]
pub(crate) fn extract_server_tar(tar_path: &Path, dest: &Path, server_bin: &str) -> Result<usize, String> {
    use std::os::unix::fs::PermissionsExt;

    unpack_and_swap(dest, server_bin, |staging| {
        let reader = std::fs::File::open(tar_path).map_err(|e| e.to_string())?;
        let mut archive = tar::Archive::new(flate2::read::GzDecoder::new(reader));
        let mut extracted = 0;
        let mut links: Vec<(String, String)> = Vec::new();
        for entry in archive.entries().map_err(|e| e.to_string())? {
            let mut entry = entry.map_err(|e| e.to_string())?;
            let path = entry.path().map_err(|e| e.to_string())?.into_owned();
            let Some(name) = path.file_name().and_then(|n| n.to_str()).map(str::to_string) else { continue };
            if name != server_bin && !name.ends_with(".dylib") {
                continue;
            }
            let kind = entry.header().entry_type();
            if kind.is_symlink() {
                let target = entry.link_name().map_err(|e| e.to_string())?.ok_or("a link with no target")?;
                let target = target.to_str().ok_or("a link with an unreadable target")?.to_string();
                if target.is_empty() || target == "." || target == ".." || target.contains('/') {
                    return Err(format!("{name}: refused a link that leaves the folder ({target})"));
                }
                links.push((name, target));
            } else if kind.is_file() {
                let to = staging.join(&name);
                let mut out = std::fs::File::create(&to).map_err(|e| e.to_string())?;
                std::io::copy(&mut entry, &mut out).map_err(|e| e.to_string())?;
                std::fs::set_permissions(&to, std::fs::Permissions::from_mode(0o755)).map_err(|e| e.to_string())?;
                extracted += 1;
            }
        }
        // After every file, so an entry can never be written through a link.
        for (name, target) in &links {
            std::os::unix::fs::symlink(target, staging.join(name)).map_err(|e| format!("{name}: {e}"))?;
        }
        for (name, target) in &links {
            if !staging.join(name).exists() {
                return Err(format!("{name}: its target {target} is not in the archive"));
            }
        }
        Ok(extracted + links.len())
    })
}

/// Extract `server_bin` and every `.dll` from `zip_path` into `dest`, flattened.
///
/// **v0.28.1: through a staging directory, never straight into `dest`.** Writing in
/// place meant one locked or failed file left the slot permanently half-updated, with
/// libraries from two different builds beside each other, and the only post-check was
/// that the executable *existed* — which a stale one satisfies. Here nothing touches
/// `dest` until the whole archive is out and the executable is confirmed present, so a
/// failure anywhere leaves the previous working install exactly as it was.
///
/// Returns the number of files extracted.
pub(crate) fn extract_server_zip(zip_path: &std::path::Path, dest: &std::path::Path, server_bin: &str) -> Result<usize, String> {
    unpack_and_swap(dest, server_bin, |staging| {
        let reader = std::fs::File::open(zip_path).map_err(|e| e.to_string())?;
        let mut archive = zip::ZipArchive::new(reader).map_err(|e| e.to_string())?;
        let mut extracted = 0;
        for i in 0..archive.len() {
            let mut entry = archive.by_index(i).map_err(|e| e.to_string())?;
            if !entry.is_file() {
                continue;
            }
            let name = entry.name().rsplit(['/', '\\']).next().unwrap_or("").to_string();
            let keep =
                name.eq_ignore_ascii_case(server_bin) || name.to_ascii_lowercase().ends_with(".dll");
            if !keep {
                continue;
            }
            let mut out = std::fs::File::create(staging.join(&name)).map_err(|e| e.to_string())?;
            std::io::copy(&mut entry, &mut out).map_err(|e| e.to_string())?;
            extracted += 1;
        }
        Ok(extracted)
    })
}

/// The staging half of both extractors: `unpack` fills an empty staging folder and returns
/// how many files it wrote; the folder then replaces `dest` whole, or not at all.
fn unpack_and_swap(
    dest: &Path,
    server_bin: &str,
    unpack: impl FnOnce(&Path) -> Result<usize, String>,
) -> Result<usize, String> {
    let parent = dest.parent().ok_or("slot directory has no parent")?;
    let leaf = dest
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or("slot directory has no name")?;
    let staging = parent.join(format!("{leaf}.incoming"));
    let previous = parent.join(format!("{leaf}.previous"));

    // A staging directory left by a crashed run is not evidence of anything; drop it.
    let _ = std::fs::remove_dir_all(&staging);
    std::fs::create_dir_all(&staging).map_err(|e| e.to_string())?;

    let extract = || -> Result<usize, String> {
        let extracted = unpack(&staging)?;
        if !staging.join(server_bin).exists() {
            return Err(format!("extracted {extracted} file(s) but {server_bin} was not among them"));
        }
        Ok(extracted)
    };

    let extracted = match extract() {
        Ok(n) => n,
        Err(e) => {
            let _ = std::fs::remove_dir_all(&staging);
            return Err(e);
        }
    };

    // Swap. The old directory moves aside before the new one takes its name, so the
    // window in which neither is in place is one rename wide. A running server holds
    // its files open and makes the first rename fail, which is why the old directory
    // is left untouched and the error says so rather than deleting anything.
    let _ = std::fs::remove_dir_all(&previous);
    if dest.exists() {
        std::fs::rename(dest, &previous).map_err(|e| {
            let _ = std::fs::remove_dir_all(&staging);
            format!("could not replace {}: {e} (is a server from this slot still running?)", dest.display())
        })?;
    }
    if let Err(e) = std::fs::rename(&staging, dest) {
        // Put the working install back rather than leaving the slot with nothing.
        let _ = std::fs::rename(&previous, dest);
        let _ = std::fs::remove_dir_all(&staging);
        return Err(format!("could not move the new files into {}: {e}", dest.display()));
    }
    let _ = std::fs::remove_dir_all(&previous);
    Ok(extracted)
}

/// Whether this machine has an NVIDIA GPU, and so wants the cuBLAS build.
///
/// Deliberately crude — `nvidia-smi` on PATH. The cost of being wrong is small in
/// one direction (we fetch the CPU build on a CUDA machine and transcription is
/// slower) and only slightly worse in the other (the cuBLAS build refuses to start
/// and the job says so), which does not justify linking a GPU-enumeration crate.
///
/// Asked once per run: the one-tap plan and each install read it, and the GPU does
/// not change while the app is open.
pub(crate) fn has_nvidia_gpu() -> bool {
    static NVIDIA: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *NVIDIA.get_or_init(probe_nvidia_gpu)
}

fn probe_nvidia_gpu() -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        std::process::Command::new("nvidia-smi")
            .arg("-L")
            .creation_flags(0x0800_0000) // CREATE_NO_WINDOW
            .output()
            .is_ok_and(|o| o.status.success() && !o.stdout.is_empty())
    }
    #[cfg(not(windows))]
    {
        std::process::Command::new("nvidia-smi")
            .arg("-L")
            .output()
            .is_ok_and(|o| o.status.success() && !o.stdout.is_empty())
    }
}

/// Remove a model's files. Refused while that model is downloading: the download
/// would go on appending to a `.part` this just deleted.
#[tauri::command]
pub async fn delete_model(app: AppHandle, slot: String, model_id: String) -> Result<(), String> {
    let slot_e = Slot::from_str(&slot).ok_or("unknown slot")?;
    let spec = slots::find_model(slot_e, &model_id).ok_or("unknown model id")?;
    let key = format!("{slot}:{model_id}");
    // Only a download of this model gets the "stop it first" wording; any other refusal
    // (an AI folder move in progress) is passed through as it is.
    let _claim = claim_download(&app, &key).map_err(|e| {
        if is_downloading(&app, &key) {
            "stop the download first, then delete the model".to_string()
        } else {
            e
        }
    })?;
    // v0.40: a running speech-server holds its model open, and Windows then refuses the delete.
    // `try_lock`, because the guard is held for as long as a memo takes to transcribe.
    let state = app.state::<crate::vault::AppState>();
    let _transcriber = if slot_e == Slot::HindiSpeech {
        let mut g = state
            .transcriber
            .try_lock()
            .map_err(|_| "a memo is being transcribed — delete the model when it has finished".to_string())?;
        if let Some(t) = g.as_mut() {
            t.use_hindi_engine(None).await;
        }
        Some(g)
    } else {
        None
    };
    remove_model_files(&crate::ai::slot_dir(&app, slot_e)?, spec);
    Ok(())
}

/// Delete one model's files, whole and partial, and nothing else in its folder.
pub(crate) fn remove_model_files(dir: &Path, spec: &ModelSpec) {
    for f in spec.files {
        std::fs::remove_file(dir.join(f.filename)).ok();
        std::fs::remove_file(dir.join(format!("{}.part", f.filename))).ok();
    }
}

fn sha256_file(path: &std::path::Path) -> Result<String, String> {
    let mut file = std::fs::File::open(path).map_err(|e| e.to_string())?;
    let mut h = Sha256::new();
    std::io::copy(&mut file, &mut h).map_err(|e| e.to_string())?;
    Ok(format!("{:x}", h.finalize()))
}

/// v0.14.5: also used by `vault::set_ai_data_dir`'s disk-space preflight before
/// moving the AI tree to a new root.
#[cfg(windows)]
pub(crate) fn free_space_bytes(dir: &std::path::Path) -> u64 {
    use std::os::windows::ffi::OsStrExt;
    let wide: Vec<u16> = dir.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
    let mut free: u64 = 0;
    // SAFETY: GetDiskFreeSpaceExW writes to the provided u64 on success.
    let ok = unsafe {
        extern "system" {
            fn GetDiskFreeSpaceExW(
                lpDirectoryName: *const u16,
                lpFreeBytesAvailableToCaller: *mut u64,
                lpTotalNumberOfBytes: *mut u64,
                lpTotalNumberOfFreeBytes: *mut u64,
            ) -> i32;
        }
        GetDiskFreeSpaceExW(wide.as_ptr(), &mut free, std::ptr::null_mut(), std::ptr::null_mut())
    };
    if ok != 0 { free } else { u64::MAX } // unknown ⇒ don't block the download
}

#[cfg(unix)]
pub(crate) fn free_space_bytes(dir: &std::path::Path) -> u64 {
    use std::os::unix::ffi::OsStrExt;
    let Ok(c) = std::ffi::CString::new(dir.as_os_str().as_bytes()) else { return u64::MAX };
    // SAFETY: all-zero is a valid `statvfs`; the call fills it on success.
    let mut st: libc::statvfs = unsafe { std::mem::zeroed() };
    if unsafe { libc::statvfs(c.as_ptr(), &mut st) } != 0 {
        return u64::MAX; // unknown ⇒ don't block the download
    }
    // The two fields' widths differ between macOS and Linux.
    #[allow(clippy::unnecessary_cast)]
    let free = (st.f_bavail as u64).saturating_mul(st.f_frsize as u64);
    free
}

#[cfg(test)]
mod tests {
    use super::*;
    
    fn scratch_dir(tag: &str) -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("tesseract_{tag}_{}", uuid::Uuid::now_v7()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    /// A zip holding exactly `names`, each file containing its own name as bytes, so a
    /// test can tell a freshly extracted file from one that was already on disk.
    fn zip_of(dir: &std::path::Path, names: &[&str]) -> std::path::PathBuf {
        let path = dir.join("archive.zip");
        let mut w = zip::ZipWriter::new(std::fs::File::create(&path).unwrap());
        for n in names {
            w.start_file(*n, zip::write::SimpleFileOptions::default()).unwrap();
            w.write_all(n.as_bytes()).unwrap();
        }
        w.finish().unwrap();
        path
    }

    #[test]
    fn v0_28_1_extraction_lands_in_the_slot_directory() {
        let root = scratch_dir("extract_ok");
        let bin = crate::sync::config::LLAMA_SERVER_BIN;
        let zip = zip_of(&root, &[bin, "ggml.dll", "readme.txt"]);
        let dest = root.join("llama");

        let n = extract_server_zip(&zip, &dest, bin).unwrap();

        // readme.txt is not kept: the filter is the server binary plus DLLs.
        assert_eq!(n, 2);
        assert!(dest.join(bin).exists());
        assert!(dest.join("ggml.dll").exists());
        assert!(!dest.join("readme.txt").exists());
        std::fs::remove_dir_all(&root).ok();
    }

    /// The staging guarantee, and the whole reason the helper exists. Extracting in
    /// place wrote each file as it came, so an archive that turned out to be unusable
    /// had already replaced part of a working install by the time anyone noticed.
    #[test]
    fn v0_28_1_a_failed_extraction_leaves_the_previous_install_untouched() {
        let root = scratch_dir("extract_fail");
        let bin = crate::sync::config::LLAMA_SERVER_BIN;
        let dest = root.join("llama");
        std::fs::create_dir_all(&dest).unwrap();
        std::fs::write(dest.join(bin), b"the working server").unwrap();
        std::fs::write(dest.join("ggml.dll"), b"the matching ggml").unwrap();

        // An archive with DLLs but no server binary: exactly the shape that would have
        // overwritten ggml.dll and left the old executable calling into it.
        let zip = zip_of(&root, &["ggml.dll", "ggml-base.dll"]);
        let err = extract_server_zip(&zip, &dest, bin).unwrap_err();

        assert!(err.contains("was not among them"), "{err}");
        assert_eq!(std::fs::read(dest.join(bin)).unwrap(), b"the working server");
        assert_eq!(std::fs::read(dest.join("ggml.dll")).unwrap(), b"the matching ggml");
        assert!(!dest.join("ggml-base.dll").exists());
        std::fs::remove_dir_all(&root).ok();
    }

    /// A successful extraction replaces the directory wholesale rather than merging
    /// into it, so a DLL the new build dropped cannot linger beside the new ones.
    #[test]
    fn v0_28_1_a_successful_extraction_does_not_keep_the_old_files() {
        let root = scratch_dir("extract_replace");
        let bin = crate::sync::config::WHISPER_SERVER_BIN;
        let dest = root.join("whisper");
        std::fs::create_dir_all(&dest).unwrap();
        std::fs::write(dest.join("ggml-cpu-obsolete.dll"), b"from the old build").unwrap();

        let zip = zip_of(&root, &[bin, "ggml.dll"]);
        extract_server_zip(&zip, &dest, bin).unwrap();

        assert!(dest.join(bin).exists());
        assert!(!dest.join("ggml-cpu-obsolete.dll").exists());
        std::fs::remove_dir_all(&root).ok();
    }

    /// A `.tar.gz` of files (contents = their own names, not executable) and links, under a
    /// top folder the way llama.cpp publishes one.
    #[cfg(unix)]
    fn tar_of(dir: &Path, files: &[&str], links: &[(&str, &str)]) -> PathBuf {
        let path = dir.join("archive.tar.gz");
        let gz = flate2::write::GzEncoder::new(std::fs::File::create(&path).unwrap(), flate2::Compression::fast());
        let mut w = tar::Builder::new(gz);
        // Links first: the real archive lists some before the file they name.
        for (name, target) in links {
            let mut h = tar::Header::new_gnu();
            h.set_entry_type(tar::EntryType::Symlink);
            h.set_size(0);
            w.append_link(&mut h, format!("llama-b1/{name}"), target).unwrap();
        }
        for n in files {
            let mut h = tar::Header::new_gnu();
            h.set_size(n.len() as u64);
            h.set_mode(0o644);
            w.append_data(&mut h, format!("llama-b1/{n}"), n.as_bytes()).unwrap();
        }
        w.into_inner().unwrap().finish().unwrap();
        path
    }

    #[cfg(unix)]
    #[test]
    fn macos_a_tar_unpacks_with_its_links_and_run_permission() {
        use std::os::unix::fs::PermissionsExt;
        let root = scratch_dir("tar_ok");
        let bin = "llama-server";
        let tar = tar_of(
            &root,
            &[bin, "libggml.0.25.3.dylib", "llama-cli", "LICENSE"],
            &[("libggml.dylib", "libggml.0.dylib"), ("libggml.0.dylib", "libggml.0.25.3.dylib")],
        );
        let dest = root.join("llama");
        assert_eq!(extract_server(&tar, "x.tar.gz", &dest, bin).unwrap(), 4);

        assert_eq!(std::fs::metadata(dest.join(bin)).unwrap().permissions().mode() & 0o777, 0o755);
        assert!(std::fs::symlink_metadata(dest.join("libggml.0.dylib")).unwrap().file_type().is_symlink());
        assert_eq!(std::fs::read(dest.join("libggml.dylib")).unwrap(), b"libggml.0.25.3.dylib", "through both links");
        assert!(!dest.join("llama-cli").exists(), "only the server and its libraries");
        std::fs::remove_dir_all(&root).ok();
    }

    #[cfg(unix)]
    #[test]
    fn macos_a_bad_tar_is_refused_and_the_old_engine_stays() {
        let root = scratch_dir("tar_bad");
        let bin = "llama-server";
        let dest = root.join("llama");
        std::fs::create_dir_all(&dest).unwrap();
        std::fs::write(dest.join(bin), b"the working server").unwrap();
        for (target, why) in [
            ("/etc/passwd", "leaves the folder"),
            ("../whisper/libggml.dylib", "leaves the folder"),
            ("..", "leaves the folder"),
            ("libgone.dylib", "is not in the archive"),
        ] {
            let tar = tar_of(&root, &[bin], &[("libggml.dylib", target)]);
            let err = extract_server(&tar, "x.tar.gz", &dest, bin).unwrap_err();
            assert!(err.contains(why), "{target}: {err}");
            assert_eq!(std::fs::read(dest.join(bin)).unwrap(), b"the working server");
        }
        let tar = tar_of(&root, &["libggml.dylib"], &[]);
        assert!(extract_server(&tar, "x.tar.gz", &dest, bin).unwrap_err().contains("was not among them"));
        assert!(!dest.join("libggml.dylib").exists());
        std::fs::remove_dir_all(&root).ok();
    }

    /// Off Windows this answered "unlimited", so a full disk passed every space check.
    #[test]
    fn macos_free_space_is_a_real_number() {
        let free = free_space_bytes(&std::env::temp_dir());
        assert!(free > 0 && free < 1 << 50, "{free}");
    }

    // ── One-tap AI setup: staging checks and the file locks ──────────────────

    #[test]
    fn v0_37_a_short_staged_file_is_kept_for_resume() {
        let root = scratch_dir("verify_short");
        let part = root.join("m.gguf.part");
        std::fs::write(&part, b"abc").unwrap();
        let err = verify_staged(&part, Expected { bytes: Some(10), sha256: None }, "m.gguf").unwrap_err();
        assert!(err.contains("incomplete"), "{err}");
        assert!(part.exists(), "a short file is a resume point, not corruption");
        std::fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn v0_37_a_long_or_mismatched_staged_file_is_removed() {
        let root = scratch_dir("verify_bad");
        let part = root.join("m.gguf.part");
        std::fs::write(&part, b"abcdef").unwrap();
        let err = verify_staged(&part, Expected { bytes: Some(3), sha256: None }, "m.gguf").unwrap_err();
        assert!(err.contains("larger"), "{err}");
        assert!(!part.exists());

        std::fs::write(&part, b"abc").unwrap();
        let wrong = "0".repeat(64);
        let err = verify_staged(&part, Expected { bytes: Some(3), sha256: Some(&wrong) }, "m.gguf").unwrap_err();
        assert!(err.contains("sha256 mismatch"), "{err}");
        assert!(!part.exists(), "a file that fails its hash must not be resumed");
        std::fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn v0_37_a_matching_staged_file_passes() {
        let root = scratch_dir("verify_ok");
        let part = root.join("m.gguf.part");
        std::fs::write(&part, b"abc").unwrap();
        // sha256("abc")
        let sha = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
        verify_staged(&part, Expected { bytes: Some(3), sha256: Some(sha) }, "m.gguf").unwrap();
        assert!(part.exists());
        std::fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn v0_37_remaining_bytes_counts_the_partial() {
        assert_eq!(remaining_bytes(100, 0), 100);
        assert_eq!(remaining_bytes(100, 40), 60);
        assert_eq!(remaining_bytes(100, 100), 0);
        assert_eq!(remaining_bytes(100, 150), 100, "an oversized partial is fetched again");
    }

    /// Two writers on one `.part` interleave bytes; a folder move during a download
    /// copies half a file. The lock refuses both.
    #[test]
    fn v0_37_one_writer_per_file_and_no_move_while_downloading() {
        let mut l = AiFileLocks::default();
        l.try_download("text:embeddinggemma-300m-q8").unwrap();
        assert!(l.try_download("text:embeddinggemma-300m-q8").is_err(), "second writer refused");
        l.try_download("audio:whisper-large-v3-turbo-q5_0").unwrap();
        assert!(l.try_move().is_err(), "no move while anything downloads");
        assert!(l.is_downloading("text:embeddinggemma-300m-q8"));

        let mut idle = AiFileLocks::default();
        idle.try_move().unwrap();
        assert!(idle.try_download("text:embeddinggemma-300m-q8").is_err(), "no download during a move");
        assert!(idle.try_download(SETUP_RUN_KEY).is_err(), "and no installer run either");
        assert!(idle.try_move().is_err());
    }
}
