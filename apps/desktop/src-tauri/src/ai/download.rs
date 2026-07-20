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

    // GitHub API requires a User-Agent; pick the Windows Vulkan build (works on the
    // RTX 4060 without the CUDA toolkit — same default the fetch script uses).
    let rel: serde_json::Value = client
        .get("https://api.github.com/repos/ggml-org/llama.cpp/releases/latest")
        .header("User-Agent", "tesseract-fetch")
        .send().await.map_err(|e| e.to_string())?
        .error_for_status().map_err(|e| e.to_string())?
        .json().await.map_err(|e| e.to_string())?;

    let asset = rel["assets"].as_array()
        .and_then(|assets| assets.iter().find(|a| {
            a["name"].as_str().map(|n| n.contains("bin-win-vulkan-x64")).unwrap_or(false)
        }))
        .ok_or("no 'bin-win-vulkan-x64' asset in the latest llama.cpp release")?;
    let asset_name = asset["name"].as_str().unwrap_or("llama.cpp.zip").to_string();
    let url = asset["browser_download_url"].as_str()
        .ok_or("release asset has no download URL")?.to_string();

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

    // Extract llama-server.exe + every DLL (flattened) into the runtime bin dir.
    let reader = std::fs::File::open(&zip_path).map_err(|e| e.to_string())?;
    let mut archive = zip::ZipArchive::new(reader).map_err(|e| e.to_string())?;
    let mut extracted = 0;
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(|e| e.to_string())?;
        if !entry.is_file() { continue; }
        let name = entry.name().rsplit(['/', '\\']).next().unwrap_or("").to_string();
        let keep = name.eq_ignore_ascii_case(crate::sync::config::LLAMA_SERVER_BIN)
            || name.to_ascii_lowercase().ends_with(".dll");
        if !keep { continue; }
        let mut out = std::fs::File::create(dest.join(&name)).map_err(|e| e.to_string())?;
        std::io::copy(&mut entry, &mut out).map_err(|e| e.to_string())?;
        extracted += 1;
    }
    std::fs::remove_file(&zip_path).ok();

    if crate::models_host::llama_server_path(&app).is_none() {
        let msg = format!("extracted {extracted} file(s) but llama-server binary not among them");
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
