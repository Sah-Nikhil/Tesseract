//! v0.10 D9/D10 (ADR-0009): manual, one-click backup to an external drive, offered
//! (not forced) when a removable volume is detected. Online-consistent DB snapshot
//! via `rusqlite`'s backup API — no "close the app to back up."

use crate::vault::AppState;
use rusqlite::backup::Backup;
use rusqlite::Connection;
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, State};

const FOLDER: &str = "TesseractBackups";

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DriveInfo {
    pub mount_point: String,
    pub name: String,
    pub total_space: u64,
    pub available_space: u64,
}

/// D10: every currently-connected removable volume — the Settings drive picker's
/// source list (and, indirectly, `poll_removable_drives`'s "is this new?" check).
#[tauri::command]
pub fn list_removable_drives() -> Vec<DriveInfo> {
    let disks = sysinfo::Disks::new_with_refreshed_list();
    disks
        .list()
        .iter()
        .filter(|d| d.is_removable())
        .map(|d| DriveInfo {
            mount_point: d.mount_point().to_string_lossy().to_string(),
            name: d.name().to_string_lossy().to_string(),
            total_space: d.total_space(),
            available_space: d.available_space(),
        })
        .collect()
}

/// D10: called every 5s from the existing background loop in `lib.rs`. Emits a
/// Tauri event on a newly-connected removable volume — the Settings screen turns
/// this into a non-intrusive banner ("offered, not forced", ADR-0009), never an
/// automatic backup.
pub fn poll_removable_drives(app: &AppHandle) {
    let state = app.state::<AppState>();
    let current: std::collections::HashSet<String> =
        list_removable_drives().into_iter().map(|d| d.mount_point).collect();
    let mut known = state.known_removable.lock().unwrap();
    let new_drives: Vec<&String> = current.difference(&known).collect();
    if !new_drives.is_empty() {
        let _ = app.emit("removable-drive-detected", &new_drives);
    }
    *known = current;
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotInfo {
    pub name: String,
    pub path: String,
    pub size_bytes: u64,
}

/// The existing snapshots already on a drive (sizes/dates) — shown in Settings
/// alongside the "Back up now" button.
#[tauri::command]
pub fn list_snapshots(target_drive: String) -> Result<Vec<SnapshotInfo>, String> {
    let dir = PathBuf::from(&target_drive).join(FOLDER);
    let Ok(entries) = std::fs::read_dir(&dir) else { return Ok(Vec::new()) };
    let mut out = Vec::new();
    for entry in entries.flatten() {
        if !entry.path().is_dir() {
            continue;
        }
        let size = dir_size(&entry.path());
        out.push(SnapshotInfo {
            name: entry.file_name().to_string_lossy().to_string(),
            path: entry.path().to_string_lossy().to_string(),
            size_bytes: size,
        });
    }
    out.sort_by(|a, b| b.name.cmp(&a.name)); // timestamp-named — newest first
    Ok(out)
}

fn dir_size(dir: &Path) -> u64 {
    let Ok(entries) = std::fs::read_dir(dir) else { return 0 };
    entries
        .flatten()
        .map(|e| {
            let path = e.path();
            if path.is_dir() {
                dir_size(&path)
            } else {
                e.metadata().map(|m| m.len()).unwrap_or(0)
            }
        })
        .sum()
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupSummary {
    pub path: String,
    pub attachments_copied: usize,
    pub pruned: usize,
}

const RESTORE_MD: &str = "\
# Restoring this Vault

This folder is a complete, self-contained snapshot of a Tesseract Vault at the time \
it was taken.

1. Close Tesseract if it's running.
2. Copy `tesseract.db` and the `attachments/` folder from this snapshot into a fresh \
   Vault folder (or overwrite an existing one you're rolling back).
3. Launch Tesseract and point it at that folder (first-run screen, or Settings if \
   you're switching Vaults).
4. Paired phones come back with the Vault: since v0.21 a phone's credential lives in \
   `tesseract.db` (the `devices` table), not in `config.json`, so restoring this \
   snapshot restores whatever devices were paired when it was taken. Check Settings \
   > Phone sync > Paired devices and revoke anything you don't recognise. Only the \
   hash of each credential is stored, never the credential itself.
";

/// D9: `TesseractBackups/<yyyy-MM-dd-HHmm>/` — DB via `rusqlite::backup` (online-
/// consistent), then `attachments/`, then a redacted `config.json`, then `RESTORE.md`.
/// Prunes beyond `backup_retention` (oldest-first) at the end.
#[tauri::command]
pub fn backup_now(app: AppHandle, state: State<AppState>, target_drive: String) -> Result<BackupSummary, String> {
    let vault = state.vault.lock().unwrap().clone().ok_or("vault not initialized")?;
    let cfg = crate::vault::read_config(&app).ok_or("vault not initialized")?;

    let stamp = chrono_stamp();
    let snapshot_dir = PathBuf::from(&target_drive).join(FOLDER).join(&stamp);
    std::fs::create_dir_all(&snapshot_dir).map_err(|e| e.to_string())?;

    // 1. Online-consistent DB copy.
    {
        let guard = state.db.lock().unwrap();
        let src = guard.as_ref().ok_or("vault not initialized")?;
        backup_db(src, &snapshot_dir.join("tesseract.db"))?;
    }

    // 2. Attachments (DB lock already released — this only touches the filesystem).
    let attachments_copied = copy_dir(&vault.join("attachments"), &snapshot_dir.join("attachments"))?;

    // 3. config.json. This used to blank `api_token` first (D9 revision: a stale
    // token sitting in an old backup folder shouldn't stay valid forever). v0.21
    // deleted that field — a credential is a `devices` row now — so there is nothing
    // left here to redact.
    //
    // The snapshot's `tesseract.db` does carry the `devices` table, and that is fine
    // by construction: it stores `token_hash`, never a usable token (ADR-0032 D9).
    // A future config field holding a secret would need the redaction back.
    crate::vault::write_config_to(&snapshot_dir.join("config.json"), &cfg)?;

    // 4. Restore instructions.
    std::fs::write(snapshot_dir.join("RESTORE.md"), RESTORE_MD).map_err(|e| e.to_string())?;

    // 5. Prune beyond retention.
    let pruned = prune_snapshots(&target_drive, cfg.backup_retention)?;

    Ok(BackupSummary {
        path: snapshot_dir.to_string_lossy().to_string(),
        attachments_copied,
        pruned,
    })
}

fn backup_db(src: &Connection, dst_path: &Path) -> Result<(), String> {
    let mut dst = Connection::open(dst_path).map_err(|e| e.to_string())?;
    let backup = Backup::new(src, &mut dst).map_err(|e| e.to_string())?;
    backup
        .run_to_completion(5, Duration::from_millis(250), None)
        .map_err(|e| e.to_string())
}

fn copy_dir(src: &Path, dst: &Path) -> Result<usize, String> {
    std::fs::create_dir_all(dst).map_err(|e| e.to_string())?;
    let Ok(entries) = std::fs::read_dir(src) else { return Ok(0) };
    let mut n = 0usize;
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_file() {
            std::fs::copy(&path, dst.join(entry.file_name())).map_err(|e| e.to_string())?;
            n += 1;
        }
    }
    Ok(n)
}

/// D9: min 1 is already enforced when `backup_retention` is set (`vault::update_settings`);
/// this just deletes the oldest folders beyond that count.
fn prune_snapshots(target_drive: &str, retention: u32) -> Result<usize, String> {
    let mut snapshots = list_snapshots(target_drive.to_string())?;
    snapshots.sort_by(|a, b| b.name.cmp(&a.name)); // newest first
    let mut pruned = 0usize;
    for old in snapshots.into_iter().skip(retention.max(1) as usize) {
        if std::fs::remove_dir_all(&old.path).is_ok() {
            pruned += 1;
        }
    }
    Ok(pruned)
}

fn chrono_stamp() -> String {
    // No chrono dependency needed — format the same `now_ms()` this codebase already
    // uses everywhere else into `yyyy-MM-dd-HHmm`, UTC (matches every other
    // timestamp in this schema, which are all UTC millis).
    let ms = crate::commands::objects::now_ms();
    let secs = ms / 1000;
    let days = secs.div_euclid(86_400);
    let time_of_day = secs.rem_euclid(86_400);
    let (y, m, d) = civil_from_days(days);
    let hh = time_of_day / 3600;
    let mm = (time_of_day % 3600) / 60;
    format!("{y:04}-{m:02}-{d:02}-{hh:02}{mm:02}")
}

/// Howard Hinnant's `civil_from_days` — days-since-epoch to (year, month, day),
/// proleptic Gregorian, UTC. Avoids pulling in `chrono` for one timestamp format.
fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (if m <= 2 { y + 1 } else { y }, m, d)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::TestVault;

    #[test]
    fn v0_10_civil_from_days_date_math() {
        assert_eq!(civil_from_days(0), (1970, 1, 1), "day 0 is the Unix epoch");
        assert_eq!(civil_from_days(11017), (2000, 3, 1), "known Hinnant algorithm reference date");
    }

    #[test]
    fn v0_10_prune_snapshots_retention() {
        let v = TestVault::new();
        let drive = v.vault_path().to_string_lossy().to_string();
        let dir = v.vault_path().join(FOLDER);
        for name in ["2026-01-01-0000", "2026-01-02-0000", "2026-01-03-0000", "2026-01-04-0000", "2026-01-05-0000"] {
            std::fs::create_dir_all(dir.join(name)).unwrap();
        }

        let pruned = prune_snapshots(&drive, 3).unwrap();
        assert_eq!(pruned, 2, "should prune everything past the retention count, oldest first");

        let remaining = list_snapshots(drive).unwrap();
        let names: Vec<String> = remaining.iter().map(|s| s.name.clone()).collect();
        assert_eq!(names.len(), 3);
        assert!(names.contains(&"2026-01-05-0000".to_string()));
        assert!(names.contains(&"2026-01-04-0000".to_string()));
        assert!(names.contains(&"2026-01-03-0000".to_string()));
        assert!(!names.contains(&"2026-01-01-0000".to_string()), "the two oldest should be pruned");
    }
}
