//! Model download manager (v0.5 D9): streamed HuggingFace downloads with `.part`
//! resume via Range, optional sha256 verification (when pinned in the registry),
//! atomic rename into the slot path, and progress events to the UI.

use crate::ai::slots::{self, Slot};
use futures_util::StreamExt;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::io::{Seek, Write};
use tauri::{AppHandle, Emitter};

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

        let mut file = std::fs::OpenOptions::new()
            .create(true)
            .write(true)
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

#[cfg(windows)]
fn free_space_bytes(dir: &std::path::Path) -> u64 {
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
fn free_space_bytes(_dir: &std::path::Path) -> u64 {
    u64::MAX
}
