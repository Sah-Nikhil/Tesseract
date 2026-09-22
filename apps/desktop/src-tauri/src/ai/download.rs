//! Model download manager (v0.5 D9): streamed HuggingFace downloads with `.part`
//! resume via Range, optional sha256 verification (when pinned in the registry),
//! atomic rename into the slot path, and progress events to the UI.

use crate::ai::slots::{self, Slot};
use futures_util::StreamExt;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::io::{Seek, Write};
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

/// Check-and-clear this download's abort flag. `cancel_download` sets it; the
/// streaming loop drains it every chunk so a stale abort from an earlier run
/// can't cancel a fresh re-download of the same model. Returns true if the user
/// asked to abort since the last check.
fn take_cancel(app: &AppHandle, key: &str) -> bool {
    app.state::<crate::vault::AppState>()
        .cancel_downloads
        .lock()
        .unwrap()
        .remove(key)
}

/// User pressed Abort on a downloading model (or the llama-server binary). Sets a
/// flag the in-flight `download_model` / `download_llama_server` loop reads on its
/// next chunk — it then discards the partial file and returns an "aborted" error.
/// No-op if nothing is currently downloading that key.
#[tauri::command]
pub fn cancel_download(app: AppHandle, slot: String, model_id: String) {
    app.state::<crate::vault::AppState>()
        .cancel_downloads
        .lock()
        .unwrap()
        .insert(format!("{slot}:{model_id}"));
}

/// Download every file of a registry model into its slot dir. Long-running command;
/// the frontend fires it and watches `model-download-progress` events.
#[tauri::command]
pub async fn download_model(app: AppHandle, slot: String, model_id: String) -> Result<(), String> {
    let slot_e = Slot::from_str(&slot).ok_or("unknown slot")?;
    let spec = slots::find_model(slot_e, &model_id).ok_or("unknown model id")?;
    let dir = crate::ai::slot_dir(&app, slot_e)?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;

    // Disk-space preflight: need remaining bytes + 10% headroom (approximate).
    let free = free_space_bytes(&dir);
    let need = (spec.size_mb * 1024 * 1024) as f64 * 1.1;
    if (free as f64) < need {
        return Err(format!(
            "not enough disk space: need ~{} MB free, have {} MB",
            (need / 1_048_576.0) as u64,
            free / 1_048_576
        ));
    }

    // Clear any abort flag left over from a previous (aborted) attempt so it can't
    // cancel this fresh download before it starts.
    let cancel_key = format!("{slot}:{model_id}");
    take_cancel(&app, &cancel_key);

    let client = reqwest::Client::new();
    for f in spec.files {
        let final_path = dir.join(f.filename);
        if final_path.exists() {
            continue; // already downloaded (e.g. resumed session)
        }
        let part_path = dir.join(format!("{}.part", f.filename));
        let existing = std::fs::metadata(&part_path).map(|m| m.len()).unwrap_or(0);

        let mut req = client.get(f.url);
        if existing > 0 {
            req = req.header("Range", format!("bytes={existing}-"));
        }
        let resp = req.send().await.map_err(|e| e.to_string())?;
        let status = resp.status();
        if !status.is_success() {
            let msg = format!("download of {} failed: HTTP {status}", f.filename);
            emit(&app, DownloadProgress {
                slot: slot.clone(), model_id: model_id.clone(), file: f.filename.into(),
                downloaded: 0, total: 0, done: false, error: Some(msg.clone()),
            });
            return Err(msg);
        }
        // 206 ⇒ server honored the Range; 200 ⇒ restart from zero.
        let resumed = status.as_u16() == 206;
        let mut downloaded = if resumed { existing } else { 0 };
        let total = resp.content_length().unwrap_or(0) + if resumed { existing } else { 0 };

        // truncate(false): the resumed/not-resumed branches below handle
        // truncation themselves (seek-to-end to append vs. explicit set_len(0)),
        // so opening must not truncate unconditionally.
        let mut file = std::fs::OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(false)
            .open(&part_path)
            .map_err(|e| e.to_string())?;
        if resumed {
            file.seek(std::io::SeekFrom::End(0)).map_err(|e| e.to_string())?;
        } else {
            file.set_len(0).map_err(|e| e.to_string())?;
        }

        let mut stream = resp.bytes_stream();
        let mut last_emit = std::time::Instant::now();
        while let Some(chunk) = stream.next().await {
            if take_cancel(&app, &cancel_key) {
                drop(file);
                std::fs::remove_file(&part_path).ok(); // discard the partial
                let msg = format!("download of {} aborted", f.filename);
                emit(&app, DownloadProgress {
                    slot: slot.clone(), model_id: model_id.clone(), file: f.filename.into(),
                    downloaded, total, done: false, error: Some(msg.clone()),
                });
                return Err(msg);
            }
            let chunk = chunk.map_err(|e| e.to_string())?;
            file.write_all(&chunk).map_err(|e| e.to_string())?;
            downloaded += chunk.len() as u64;
            if last_emit.elapsed().as_millis() > 250 {
                last_emit = std::time::Instant::now();
                emit(&app, DownloadProgress {
                    slot: slot.clone(), model_id: model_id.clone(), file: f.filename.into(),
                    downloaded, total, done: false, error: None,
                });
            }
        }
        drop(file);

        if let Some(expected) = f.sha256 {
            let actual = sha256_file(&part_path)?;
            if !actual.eq_ignore_ascii_case(expected) {
                std::fs::remove_file(&part_path).ok();
                return Err(format!("{}: sha256 mismatch (corrupt download, removed)", f.filename));
            }
        }
        std::fs::rename(&part_path, &final_path).map_err(|e| e.to_string())?;
        emit(&app, DownloadProgress {
            slot: slot.clone(), model_id: model_id.clone(), file: f.filename.into(),
            downloaded, total, done: true, error: None,
        });
    }
    Ok(())
}

/// Fetch the llama.cpp llama-server binary at runtime — the in-app equivalent of
/// `scripts/fetch-llama-server.ps1`, so a fresh install can get every AI slot
/// running from the Settings "Download all" button without touching PowerShell.
/// Downloads the latest release's Windows Vulkan build, extracts llama-server.exe
/// + its DLLs into {app_data}/bin. Emits progress on the same channel models use,
/// keyed slot="server", modelId="llama-server".
#[tauri::command]
pub async fn download_llama_server(app: AppHandle) -> Result<(), String> {
    const SLOT: &str = "server";
    const MODEL_ID: &str = "llama-server";
    let emit_err = |app: &AppHandle, file: &str, msg: String| {
        emit(app, DownloadProgress {
            slot: SLOT.into(), model_id: MODEL_ID.into(), file: file.into(),
            downloaded: 0, total: 0, done: false, error: Some(msg),
        });
    };

    // Already present (bundled or previously downloaded) — nothing to do.
    if crate::models_host::llama_server_path(&app).is_some() {
        emit(&app, DownloadProgress {
            slot: SLOT.into(), model_id: MODEL_ID.into(), file: "llama-server".into(),
            downloaded: 1, total: 1, done: true, error: None,
        });
        return Ok(());
    }

    let dest = crate::models_host::llama_server_runtime_dir(&app)
        .ok_or("could not resolve app data dir")?;
    std::fs::create_dir_all(&dest).map_err(|e| e.to_string())?;

    // Clear a stale abort flag from a previous attempt (see download_model).
    let cancel_key = format!("{SLOT}:{MODEL_ID}");
    take_cancel(&app, &cancel_key);

    let client = reqwest::Client::new();

    // GitHub API requires a User-Agent. `/releases`, not `/releases/latest` — see
    // `pick_llama_asset` (v0.28.3: latest is a semver tag carrying no Windows build).
    let releases: serde_json::Value = client
        .get("https://api.github.com/repos/ggml-org/llama.cpp/releases?per_page=20")
        .header("User-Agent", "tesseract-fetch")
        .send().await.map_err(|e| e.to_string())?
        .error_for_status().map_err(|e| e.to_string())?
        .json().await.map_err(|e| e.to_string())?;

    let (_tag, asset_name, url) = pick_llama_asset(&releases, LLAMA_ASSETS).ok_or_else(|| {
        format!(
            "no Windows llama-server build in the 20 most recent llama.cpp releases              (looked for {})",
            LLAMA_ASSETS.join(", ")
        )
    })?;

    // Stream the zip to a temp file (zip extraction needs Read+Seek).
    let zip_path = std::env::temp_dir().join(&asset_name);
    let resp = client.get(&url).header("User-Agent", "tesseract-fetch")
        .send().await.map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        let msg = format!("llama-server download failed: HTTP {}", resp.status());
        emit_err(&app, &asset_name, msg.clone());
        return Err(msg);
    }
    let total = resp.content_length().unwrap_or(0);
    let mut downloaded = 0u64;
    let mut file = std::fs::File::create(&zip_path).map_err(|e| e.to_string())?;
    let mut stream = resp.bytes_stream();
    let mut last_emit = std::time::Instant::now();
    while let Some(chunk) = stream.next().await {
        if take_cancel(&app, &cancel_key) {
            drop(file);
            std::fs::remove_file(&zip_path).ok(); // discard the partial
            let msg = "llama-server download aborted".to_string();
            emit_err(&app, &asset_name, msg.clone());
            return Err(msg);
        }
        let chunk = chunk.map_err(|e| e.to_string())?;
        file.write_all(&chunk).map_err(|e| e.to_string())?;
        downloaded += chunk.len() as u64;
        if last_emit.elapsed().as_millis() > 250 {
            last_emit = std::time::Instant::now();
            emit(&app, DownloadProgress {
                slot: SLOT.into(), model_id: MODEL_ID.into(), file: asset_name.clone(),
                downloaded, total, done: false, error: None,
            });
        }
    }
    drop(file);

    // Extract llama-server.exe + every DLL (flattened) into the slot's own bin dir.
    let outcome = extract_server_zip(&zip_path, &dest, crate::sync::config::LLAMA_SERVER_BIN);
    std::fs::remove_file(&zip_path).ok();
    if let Err(msg) = outcome {
        emit_err(&app, &asset_name, msg.clone());
        return Err(msg);
    }

    if crate::models_host::llama_server_path(&app).is_none() {
        let msg = "llama-server was extracted but cannot be resolved afterwards".to_string();
        emit_err(&app, &asset_name, msg.clone());
        return Err(msg);
    }
    emit(&app, DownloadProgress {
        slot: SLOT.into(), model_id: MODEL_ID.into(), file: asset_name,
        downloaded: total.max(1), total: total.max(1), done: true, error: None,
    });
    Ok(())
}

/// llama.cpp's Windows asset names, best first — matched as **substrings**, because
/// the build number is baked into the filename (`llama-b11099-bin-win-vulkan-x64.zip`)
/// and so no exact name is stable across releases. That is the one way this differs
/// from `pick_whisper_asset`, whose asset names are fixed.
///
/// Vulkan before CPU: it works on this project's reference GPU (an RTX 4060) without
/// the CUDA toolkit installed, which is the same default `scripts/fetch-llama-server.ps1`
/// uses. A machine that cannot run the Vulkan build falls through to the CPU one rather
/// than failing outright.
///
/// **Every entry must end in `-x64`.** `arm64` variants of each backend exist on the
/// same release (`llama-b11099-bin-win-cpu-arm64.zip`), and a substring that stopped at
/// `bin-win-cpu` would match whichever came first in the listing. The `cudart-` archives
/// are the CUDA *runtime*, not a server, and match none of these.
const LLAMA_ASSETS: &[&str] = &["bin-win-vulkan-x64", "bin-win-cpu-x64"];

/// Choose a release **and** an asset for llama-server from GitHub's `/releases` listing.
///
/// v0.28.3. This is the bug `pick_whisper_asset`'s own doc comment predicted in v0.28:
/// *"Asking for `/releases/latest` the way `download_llama_server` does would therefore
/// find nothing at all, forever, with a confusing error."* It was written down, applied
/// to whisper.cpp, and not applied here — and then llama.cpp started publishing semver
/// releases carrying no Windows builds. `/releases/latest` returns the newest
/// **non-prerelease**, so on 2026-09-22 it returned `v0.4.1`: one asset, nothing for
/// Windows. The download failed on its first lookup for every user, having already
/// created an empty `bin/llama` on the way.
///
/// Walking the listing newest-first finds `b11099` immediately, with 33 assets.
///
/// Pure over the API's JSON for the same reason the whisper one is: the selection rule
/// is the part most likely to be quietly wrong, and it cannot be tested through a
/// network call.
pub(crate) fn pick_llama_asset(
    releases: &serde_json::Value,
    wanted: &[&str],
) -> Option<(String, String, String)> {
    let list = releases.as_array()?;
    for rel in list {
        let tag = rel["tag_name"].as_str().unwrap_or("").to_string();
        let Some(assets) = rel["assets"].as_array() else {
            continue; // a release with no assets is not an error, it is just not ours
        };
        for want in wanted {
            if let Some(a) = assets
                .iter()
                .find(|a| a["name"].as_str().is_some_and(|n| n.contains(want)))
            {
                let name = a["name"].as_str()?.to_string();
                let url = a["browser_download_url"].as_str()?.to_string();
                return Some((tag, name, url));
            }
        }
    }
    None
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

/// v0.28 (ADR-0044): the asset names whisper.cpp publishes for Windows, best first.
///
/// **Not the same shape as llama.cpp's** and the difference is the whole reason this
/// is a separate function rather than a parameter on the llama one:
///
/// * There is **no Vulkan build**. Acceleration on Windows is cuBLAS or nothing, so
///   an NVIDIA machine wants `cublas` and everything else takes the CPU build.
/// * `arm64` variants exist and must never be picked on x64 — `contains("x64")`
///   alone is not enough, because `whisper-bin-win-cuda-13.4-arm64.zip` contains
///   neither "x64" nor anything else that distinguishes it from what we want.
///
/// CUDA 12.4 before 11.8: a 40-series card needs the newer runtime, and an older
/// card that cannot use it falls through to the CPU build rather than failing.
const WHISPER_ASSETS_NVIDIA: &[&str] = &[
    "whisper-cublas-12.4.0-bin-x64.zip",
    "whisper-cublas-11.8.0-bin-x64.zip",
    "whisper-bin-x64.zip",
];
const WHISPER_ASSETS_CPU: &[&str] = &["whisper-bin-x64.zip"];

/// Choose a release **and** an asset from GitHub's `/releases` listing.
///
/// A pure function over the API's JSON, because the selection rule is the one thing
/// here most likely to be quietly wrong: whisper.cpp's semver tags (`v1.9.4`,
/// `v1.9.3`) carry **zero assets** — the Windows builds live only on the nightly
/// `b####` tags. Asking for `/releases/latest` the way `download_llama_server` does
/// would therefore find nothing at all, forever, with a confusing error.
///
/// So: walk the listing newest-first and take the first release that actually has
/// one of `wanted`, preferring earlier entries in `wanted` within a single release.
pub(crate) fn pick_whisper_asset(
    releases: &serde_json::Value,
    wanted: &[&str],
) -> Option<(String, String, String)> {
    let list = releases.as_array()?;
    for rel in list {
        let tag = rel["tag_name"].as_str().unwrap_or("").to_string();
        let assets = rel["assets"].as_array()?;
        for want in wanted {
            if let Some(a) = assets
                .iter()
                .find(|a| a["name"].as_str().is_some_and(|n| n.eq_ignore_ascii_case(want)))
            {
                let url = a["browser_download_url"].as_str()?.to_string();
                return Some((tag, (*want).to_string(), url));
            }
        }
    }
    None
}

/// Whether this machine has an NVIDIA GPU, and so wants the cuBLAS build.
///
/// Deliberately crude — `nvidia-smi` on PATH. The cost of being wrong is small in
/// one direction (we fetch the CPU build on a CUDA machine and transcription is
/// slower) and only slightly worse in the other (the cuBLAS build refuses to start
/// and the job says so), which does not justify linking a GPU-enumeration crate.
fn has_nvidia_gpu() -> bool {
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

/// Fetch whisper.cpp's `whisper-server` at runtime — the audio slot's half of what
/// `download_llama_server` does for the other four. Same progress channel, keyed
/// slot="server", modelId="whisper-server".
#[tauri::command]
pub async fn download_whisper_server(app: AppHandle) -> Result<(), String> {
    const SLOT: &str = "server";
    const MODEL_ID: &str = "whisper-server";
    let emit_err = |app: &AppHandle, file: &str, msg: String| {
        emit(app, DownloadProgress {
            slot: SLOT.into(), model_id: MODEL_ID.into(), file: file.into(),
            downloaded: 0, total: 0, done: false, error: Some(msg),
        });
    };

    if crate::models_host::whisper_server_path(&app).is_some() {
        emit(&app, DownloadProgress {
            slot: SLOT.into(), model_id: MODEL_ID.into(), file: MODEL_ID.into(),
            downloaded: 1, total: 1, done: true, error: None,
        });
        return Ok(());
    }

    // v0.28.1: whisper's own directory, never llama's. Both archives carry ggml.dll,
    // ggml-base.dll, llama.dll and nine ggml-cpu-*.dll built from different ggml
    // commits, and the loop below keeps every .dll, so one flat directory meant the
    // second download silently replaced the first server's core libraries.
    let dest = crate::models_host::whisper_server_runtime_dir(&app)
        .ok_or("could not resolve app data dir")?;
    std::fs::create_dir_all(&dest).map_err(|e| e.to_string())?;

    let cancel_key = format!("{SLOT}:{MODEL_ID}");
    take_cancel(&app, &cancel_key);

    let client = reqwest::Client::new();

    // `/releases`, not `/releases/latest` — see `pick_whisper_asset`.
    let releases: serde_json::Value = client
        .get("https://api.github.com/repos/ggml-org/whisper.cpp/releases?per_page=20")
        .header("User-Agent", "tesseract-fetch")
        .send().await.map_err(|e| e.to_string())?
        .error_for_status().map_err(|e| e.to_string())?
        .json().await.map_err(|e| e.to_string())?;

    let wanted = if has_nvidia_gpu() { WHISPER_ASSETS_NVIDIA } else { WHISPER_ASSETS_CPU };
    let (tag, asset_name, url) = pick_whisper_asset(&releases, wanted).ok_or_else(|| {
        format!(
            "no Windows whisper-server build in the 20 most recent whisper.cpp releases \
             (looked for {})",
            wanted.join(", ")
        )
    })?;

    let zip_path = std::env::temp_dir().join(format!("{tag}-{asset_name}"));
    let resp = client.get(&url).header("User-Agent", "tesseract-fetch")
        .send().await.map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        let msg = format!("whisper-server download failed: HTTP {}", resp.status());
        emit_err(&app, &asset_name, msg.clone());
        return Err(msg);
    }
    let total = resp.content_length().unwrap_or(0);
    let mut downloaded = 0u64;
    let mut file = std::fs::File::create(&zip_path).map_err(|e| e.to_string())?;
    let mut stream = resp.bytes_stream();
    let mut last_emit = std::time::Instant::now();
    while let Some(chunk) = stream.next().await {
        if take_cancel(&app, &cancel_key) {
            drop(file);
            std::fs::remove_file(&zip_path).ok();
            let msg = "whisper-server download aborted".to_string();
            emit_err(&app, &asset_name, msg.clone());
            return Err(msg);
        }
        let chunk = chunk.map_err(|e| e.to_string())?;
        file.write_all(&chunk).map_err(|e| e.to_string())?;
        downloaded += chunk.len() as u64;
        if last_emit.elapsed().as_millis() > 250 {
            last_emit = std::time::Instant::now();
            emit(&app, DownloadProgress {
                slot: SLOT.into(), model_id: MODEL_ID.into(), file: asset_name.clone(),
                downloaded, total, done: false, error: None,
            });
        }
    }
    drop(file);

    // Every DLL, not just the obvious ones: the build ships nine per-microarchitecture
    // `ggml-cpu-*.dll` variants and picks one at runtime (confirmed by running it —
    // it loaded `ggml-cpu-cascadelake.dll`). Keeping only `whisper.dll` and `ggml.dll`
    // would produce a binary that starts and then cannot find a backend. Taking all of
    // them is also exactly why this must land in whisper's own directory (v0.28.1).
    let outcome = extract_server_zip(&zip_path, &dest, crate::sync::config::WHISPER_SERVER_BIN);
    std::fs::remove_file(&zip_path).ok();
    if let Err(msg) = outcome {
        emit_err(&app, &asset_name, msg.clone());
        return Err(msg);
    }

    if crate::models_host::whisper_server_path(&app).is_none() {
        let msg = "whisper-server was extracted but cannot be resolved afterwards".to_string();
        emit_err(&app, &asset_name, msg.clone());
        return Err(msg);
    }
    emit(&app, DownloadProgress {
        slot: SLOT.into(), model_id: MODEL_ID.into(), file: asset_name,
        downloaded: total.max(1), total: total.max(1), done: true, error: None,
    });
    Ok(())
}

#[tauri::command]
pub fn delete_model(app: AppHandle, slot: String, model_id: String) -> Result<(), String> {
    let slot_e = Slot::from_str(&slot).ok_or("unknown slot")?;
    let spec = slots::find_model(slot_e, &model_id).ok_or("unknown model id")?;
    let dir = crate::ai::slot_dir(&app, slot_e)?;
    for f in spec.files {
        std::fs::remove_file(dir.join(f.filename)).ok();
        std::fs::remove_file(dir.join(format!("{}.part", f.filename))).ok();
    }
    Ok(())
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

#[cfg(not(windows))]
pub(crate) fn free_space_bytes(_dir: &std::path::Path) -> u64 {
    u64::MAX
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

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

    // ── v0.28.3: the llama picker ──────────────────────────────────────────────
    //
    // Pinned to what api.github.com actually returned on 2026-09-22, because the
    // failure was not a bug in the matching — it was asking the wrong endpoint, and
    // only the real shape shows that.

    /// `/repos/ggml-org/llama.cpp/releases`, newest first, as published on
    /// 2026-09-22: a semver tag carrying **no Windows build at all** sitting above the
    /// nightly `b#####` tags that carry every real binary. `/releases/latest` returns
    /// the first of these and nothing else.
    fn llama_releases_as_published() -> serde_json::Value {
        let asset = |n: &str| json!({
            "name": n,
            "browser_download_url": format!("https://example.invalid/{n}")
        });
        json!([
            // The one that broke it: latest by GitHub's reckoning, useless to us.
            { "tag_name": "v0.4.1", "assets": [asset("llama-v0.4.1-source.tar.gz")] },
            {
                "tag_name": "b11099",
                "assets": [
                    asset("cudart-llama-bin-win-cuda-12.4-x64.zip"),
                    asset("llama-b11099-bin-win-cpu-arm64.zip"),
                    asset("llama-b11099-bin-win-cpu-x64.zip"),
                    asset("llama-b11099-bin-win-cuda-13.4-arm64.zip"),
                    asset("llama-b11099-bin-win-vulkan-x64.zip"),
                ]
            },
        ])
    }

    #[test]
    fn v0_28_3_the_picker_walks_past_a_release_with_no_windows_build() {
        let (tag, name, url) =
            pick_llama_asset(&llama_releases_as_published(), LLAMA_ASSETS).unwrap();
        assert_eq!(tag, "b11099", "v0.4.1 is newest and has nothing we can use");
        assert_eq!(name, "llama-b11099-bin-win-vulkan-x64.zip");
        assert!(url.ends_with("llama-b11099-bin-win-vulkan-x64.zip"));
    }

    /// Vulkan outranks CPU inside one release, and neither may be an arm64 build —
    /// `llama-b11099-bin-win-cpu-arm64.zip` sorts before the x64 one in the listing.
    #[test]
    fn v0_28_3_the_picker_prefers_vulkan_and_never_takes_arm64() {
        let (_, name, _) =
            pick_llama_asset(&llama_releases_as_published(), LLAMA_ASSETS).unwrap();
        assert!(name.contains("vulkan"), "{name}");
        assert!(!name.contains("arm64"), "{name}");

        // With Vulkan absent, the CPU x64 build is the fallback — still not arm64.
        let cpu_only = json!([{
            "tag_name": "b11099",
            "assets": [
                { "name": "llama-b11099-bin-win-cpu-arm64.zip", "browser_download_url": "https://example.invalid/a" },
                { "name": "llama-b11099-bin-win-cpu-x64.zip", "browser_download_url": "https://example.invalid/b" },
            ]
        }]);
        let (_, name, _) = pick_llama_asset(&cpu_only, LLAMA_ASSETS).unwrap();
        assert_eq!(name, "llama-b11099-bin-win-cpu-x64.zip");
    }

    /// The CUDA *runtime* archive is not a server and must never be chosen — it is the
    /// one asset whose name could plausibly be caught by a looser substring.
    #[test]
    fn v0_28_3_the_picker_never_takes_the_cuda_runtime() {
        let cudart_only = json!([{
            "tag_name": "b11099",
            "assets": [
                { "name": "cudart-llama-bin-win-cuda-12.4-x64.zip", "browser_download_url": "https://example.invalid/c" },
            ]
        }]);
        assert!(pick_llama_asset(&cudart_only, LLAMA_ASSETS).is_none());
    }

    /// A release with no `assets` key at all is skipped, not treated as the end of the
    /// listing — the old code read one release and gave up.
    #[test]
    fn v0_28_3_a_release_without_assets_is_skipped_not_fatal() {
        let ragged = json!([
            { "tag_name": "v0.4.1" },
            { "tag_name": "b11099", "assets": [
                { "name": "llama-b11099-bin-win-vulkan-x64.zip", "browser_download_url": "https://example.invalid/v" }
            ]},
        ]);
        let (tag, _, _) = pick_llama_asset(&ragged, LLAMA_ASSETS).unwrap();
        assert_eq!(tag, "b11099");
    }

    /// The exact shape the API returned on 2026-09-17, trimmed to the fields the
    /// picker reads: two semver tags carrying **no assets at all**, with the real
    /// binaries only on the nightly `b####` tags below them.
    fn releases_as_published() -> serde_json::Value {
        let asset = |n: &str| json!({
            "name": n,
            "browser_download_url": format!("https://example.invalid/{n}")
        });
        json!([
            { "tag_name": "v1.9.4", "assets": [] },
            {
                "tag_name": "b5130",
                "assets": [
                    asset("whisper-bin-win-cpu-arm64.zip"),
                    asset("whisper-bin-win-cuda-13.4-arm64.zip"),
                    asset("whisper-bin-Win32.zip"),
                    asset("whisper-bin-x64.zip"),
                    asset("whisper-blas-bin-x64.zip"),
                    asset("whisper-cublas-11.8.0-bin-x64.zip"),
                    asset("whisper-cublas-12.4.0-bin-x64.zip"),
                ]
            },
            { "tag_name": "v1.9.3", "assets": [] },
        ])
    }

    /// The bug this function exists to prevent: the newest release has no assets, so
    /// anything modelled on `download_llama_server`'s `/releases/latest` call finds
    /// nothing. The picker must skip past it to the nightly that actually has one.
    #[test]
    fn v0_28_skips_releases_that_carry_no_assets() {
        let (tag, name, url) =
            pick_whisper_asset(&releases_as_published(), WHISPER_ASSETS_CPU).unwrap();
        assert_eq!(tag, "b5130", "must skip the asset-less v1.9.4");
        assert_eq!(name, "whisper-bin-x64.zip");
        assert!(url.ends_with("whisper-bin-x64.zip"));
    }

    /// Preference order within one release: CUDA 12.4 beats 11.8 beats CPU. A
    /// 40-series card needs the newer runtime.
    #[test]
    fn v0_28_prefers_the_newest_cuda_build_on_nvidia() {
        let (_, name, _) =
            pick_whisper_asset(&releases_as_published(), WHISPER_ASSETS_NVIDIA).unwrap();
        assert_eq!(name, "whisper-cublas-12.4.0-bin-x64.zip");
    }

    /// arm64 and Win32 assets are present in every real release and must never be
    /// selected on x64. `whisper-bin-win-cuda-13.4-arm64.zip` is the trap: a
    /// substring match on "cuda" or "win" picks it, and it will not run.
    #[test]
    fn v0_28_never_picks_an_arm64_or_win32_build() {
        for wanted in [WHISPER_ASSETS_NVIDIA, WHISPER_ASSETS_CPU] {
            let (_, name, _) = pick_whisper_asset(&releases_as_published(), wanted).unwrap();
            assert!(!name.contains("arm64"), "picked an arm64 build: {name}");
            assert!(!name.contains("Win32"), "picked a 32-bit build: {name}");
            assert!(name.contains("x64"), "expected an x64 build, got {name}");
        }
    }

    /// No Windows build anywhere in the window ⇒ `None`, so the caller can say so
    /// instead of downloading whatever happened to be first.
    #[test]
    fn v0_28_returns_none_when_no_release_has_a_windows_build() {
        let only_source = json!([
            { "tag_name": "v1.9.4", "assets": [] },
            { "tag_name": "b5130", "assets": [
                { "name": "whisper-bin-win-cpu-arm64.zip",
                  "browser_download_url": "https://example.invalid/arm" }
            ]},
        ]);
        assert!(pick_whisper_asset(&only_source, WHISPER_ASSETS_CPU).is_none());
        assert!(pick_whisper_asset(&json!([]), WHISPER_ASSETS_CPU).is_none());
    }
}
