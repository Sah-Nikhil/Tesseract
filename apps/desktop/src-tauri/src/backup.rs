//! v0.10 D9/D10 (ADR-0009): manual, one-click backup to an external drive, offered
//! (not forced) when a removable volume is detected. Online-consistent DB snapshot
//! via `rusqlite`'s backup API — no "close the app to back up."

use crate::vault::AppState;
use rusqlite::backup::{Backup, StepResult};
use rusqlite::{Connection, OpenFlags};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, TryLockError};
use crate::AppHandle;
use tauri::{Emitter, Manager, State};

const FOLDER: &str = "TesseractBackups";
const PARTIAL: &str = ".partial";

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DriveInfo {
    pub mount_point: String,
    pub name: String,
    pub total_space: u64,
    pub available_space: u64,
    /// v0.30.11: on the same physical disk as the Vault. A backup there would be
    /// lost with the Vault, so Settings leaves it out of the picker and `backup_now`
    /// refuses it.
    pub holds_vault: bool,
}

/// D10: every currently-connected removable volume — the Settings drive picker's
/// source list.
#[tauri::command]
pub fn list_removable_drives(state: State<AppState>) -> Vec<DriveInfo> {
    let vault = state.vault.lock().unwrap().clone();
    let mut drives = external_drives();
    if let Some(vault) = vault {
        for d in &mut drives {
            d.holds_vault = holds_vault(&vault, Path::new(&d.mount_point));
        }
    }
    drives
}

/// v0.30.11: `sysinfo`'s `is_removable` is only Windows' `DRIVE_REMOVABLE` (USB
/// sticks, card readers). A USB SSD or hard drive reports `DRIVE_FIXED`, so the
/// external SSD ADR-0009 is about never appeared. The bus the disk sits on decides
/// it too (`on_external_bus`).
fn external_drives() -> Vec<DriveInfo> {
    let disks = sysinfo::Disks::new_with_refreshed_list();
    disks
        .list()
        .iter()
        .filter(|d| d.is_removable() || on_external_bus(d.mount_point()))
        .map(|d| DriveInfo {
            mount_point: d.mount_point().to_string_lossy().to_string(),
            name: d.name().to_string_lossy().to_string(),
            total_space: d.total_space(),
            available_space: d.available_space(),
            holds_vault: false,
        })
        .collect()
}

/// v0.30.11: whether `drive` (a mount point, `E:\`) is on the same physical disk as
/// the Vault. Another partition of the Vault's disk counts too: `E:` and `F:` on
/// one USB SSD fail together.
fn holds_vault(vault: &Path, drive: &Path) -> bool {
    let (Some(v), Some(d)) = (letter_holding(vault), root_letter(drive)) else {
        return false; // a network share, or a folder mount point
    };
    same_disk(v, d, disk_of(v), disk_of(d))
}

/// Which physical disk a volume is on: Windows' `(DeviceType, DeviceNumber)`.
type DiskId = (u32, u32);

/// The same letter is the same disk. Different letters are the same disk only when
/// both disk numbers are known and equal; an unknown one (a volume spanning disks)
/// doesn't count as a match.
fn same_disk(a: char, b: char, disk_a: Option<DiskId>, disk_b: Option<DiskId>) -> bool {
    a == b || matches!((disk_a, disk_b), (Some(x), Some(y)) if x == y)
}

/// `E:\` → `E`. A folder mount point (`C:\mnt\usb`) is not a drive root, and asking
/// `C:` about it would describe the wrong disk, so it gets `None`.
fn root_letter(mount_point: &Path) -> Option<char> {
    if mount_point.parent().is_some() {
        return None;
    }
    prefix_letter(mount_point)
}

/// The letter of the drive a path lives on, after resolving junctions and symlinks,
/// so a Vault reached through a link is placed on the disk it is really on.
fn letter_holding(path: &Path) -> Option<char> {
    // A network share has no letter. Checking first keeps `canonicalize` from
    // waiting on the network (10 s for an unreachable server).
    prefix_letter(path)?;
    let real = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    prefix_letter(&real)
}

fn prefix_letter(path: &Path) -> Option<char> {
    use std::path::{Component, Prefix};
    match path.components().next()? {
        Component::Prefix(p) => match p.kind() {
            Prefix::Disk(l) | Prefix::VerbatimDisk(l) => Some((l as char).to_ascii_uppercase()),
            _ => None,
        },
        _ => None,
    }
}

#[cfg(windows)]
fn on_external_bus(mount_point: &Path) -> bool {
    root_letter(mount_point).and_then(bus_type_of).is_some_and(is_external_bus)
}

#[cfg(not(windows))]
fn on_external_bus(_mount_point: &Path) -> bool {
    false
}

#[cfg(windows)]
fn disk_of(letter: char) -> Option<DiskId> {
    use windows::Win32::System::Ioctl::{IOCTL_STORAGE_GET_DEVICE_NUMBER, STORAGE_DEVICE_NUMBER};
    let volume = Volume::open(letter)?;
    // SAFETY: `STORAGE_DEVICE_NUMBER` is three `u32`s; all-zero is valid.
    let n: STORAGE_DEVICE_NUMBER = unsafe { volume.query::<(), _>(IOCTL_STORAGE_GET_DEVICE_NUMBER, None)? };
    Some((n.DeviceType, n.DeviceNumber))
}

#[cfg(not(windows))]
fn disk_of(_letter: char) -> Option<DiskId> {
    None
}

/// USB, FireWire, SD and MMC: the buses of a drive you plug in and carry away.
/// A Thunderbolt NVMe enclosure reports `BusTypeNvme`, the same as an internal SSD,
/// so it still doesn't count.
#[cfg(windows)]
fn is_external_bus(bus: i32) -> bool {
    use windows::Win32::Storage::FileSystem::{BusType1394, BusTypeMmc, BusTypeSd, BusTypeUsb};
    [BusTypeUsb, BusType1394, BusTypeSd, BusTypeMmc].iter().any(|b| b.0 == bus)
}

/// The bus a volume's disk is attached through (Windows' `STORAGE_BUS_TYPE`), or
/// `None` when the volume can't be asked.
#[cfg(windows)]
fn bus_type_of(letter: char) -> Option<i32> {
    use windows::Win32::System::Ioctl::{
        PropertyStandardQuery, StorageDeviceProperty, IOCTL_STORAGE_QUERY_PROPERTY,
        STORAGE_DEVICE_DESCRIPTOR, STORAGE_PROPERTY_QUERY,
    };

    // The descriptor is followed by the vendor and product strings. Room for them
    // keeps drivers that won't truncate from failing the call.
    #[repr(C)]
    struct Reply {
        desc: STORAGE_DEVICE_DESCRIPTOR,
        _strings: [u8; 1024],
    }

    let volume = Volume::open(letter)?;
    let query = STORAGE_PROPERTY_QUERY {
        PropertyId: StorageDeviceProperty,
        QueryType: PropertyStandardQuery,
        ..Default::default()
    };
    // SAFETY: `Reply` is integers, `bool`s and byte arrays; all-zero is valid.
    let reply: Reply = unsafe { volume.query(IOCTL_STORAGE_QUERY_PROPERTY, Some(&query))? };
    Some(reply.desc.BusType.0)
}

/// A volume opened by its letter (`\\.\E:`) with no access rights: enough for the
/// storage queries, and needs no admin. Closed on drop.
#[cfg(windows)]
struct Volume(windows::Win32::Foundation::HANDLE);

#[cfg(windows)]
impl Volume {
    fn open(letter: char) -> Option<Self> {
        use windows::core::PCWSTR;
        use windows::Win32::Storage::FileSystem::{
            CreateFileW, FILE_FLAGS_AND_ATTRIBUTES, FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING,
        };
        let device: Vec<u16> = format!(r"\\.\{letter}:").encode_utf16().chain(Some(0)).collect();
        let handle = unsafe {
            CreateFileW(
                PCWSTR(device.as_ptr()),
                0,
                FILE_SHARE_READ | FILE_SHARE_WRITE,
                None,
                OPEN_EXISTING,
                FILE_FLAGS_AND_ATTRIBUTES(0),
                None,
            )
        }
        .ok()?;
        Some(Self(handle))
    }

    /// One `DeviceIoControl` round trip. The reply starts zeroed, so fields a short
    /// reply doesn't reach read as 0.
    ///
    /// Safety: `T` must be plain `repr(C)` data for which all-zero bytes are valid.
    unsafe fn query<I, T>(&self, code: u32, input: Option<&I>) -> Option<T> {
        use windows::Win32::System::IO::DeviceIoControl;
        let mut reply: T = std::mem::zeroed();
        let mut returned = 0u32; // required when there's no OVERLAPPED
        DeviceIoControl(
            self.0,
            code,
            input.map(|i| i as *const I as *const std::ffi::c_void),
            input.map_or(0, |_| std::mem::size_of::<I>() as u32),
            Some(&mut reply as *mut T as *mut std::ffi::c_void),
            std::mem::size_of::<T>() as u32,
            Some(&mut returned),
            None,
        )
        .ok()?;
        Some(reply)
    }
}

#[cfg(windows)]
impl Drop for Volume {
    fn drop(&mut self) {
        let _ = unsafe { windows::Win32::Foundation::CloseHandle(self.0) };
    }
}

/// D10: called every 5s from the existing background loop in `lib.rs`. Emits a
/// Tauri event on a newly-connected removable volume — the Settings screen turns
/// this into a non-intrusive banner ("offered, not forced", ADR-0009), never an
/// automatic backup.
pub fn poll_removable_drives(app: &AppHandle) {
    let state = app.state::<AppState>();
    let current: std::collections::HashSet<String> =
        external_drives().into_iter().map(|d| d.mount_point).collect();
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
        if !entry.path().is_dir() || entry.file_name().to_string_lossy().ends_with(PARTIAL) {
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

/// D9: `TesseractBackups/<YYYY-MM-DDTHH-MM-SS>/` — DB via `rusqlite::backup` (online-
/// consistent), then `attachments/`, then a redacted `config.json`, then `RESTORE.md`.
/// Prunes beyond `backup_retention` (oldest-first) at the end.
///
/// On a thread of its own: on the main one the window froze for as long as the copy took.
#[tauri::command]
pub async fn backup_now(app: AppHandle, target_drive: String) -> Result<BackupSummary, String> {
    tauri::async_runtime::spawn_blocking(move || run_backup(&app, &target_drive))
        .await
        .map_err(|e| e.to_string())?
}

fn run_backup(app: &AppHandle, target_drive: &str) -> Result<BackupSummary, String> {
    // One at a time: two would prune each other's work.
    static RUNNING: Mutex<()> = Mutex::new(());
    let _running = match RUNNING.try_lock() {
        Err(TryLockError::WouldBlock) => return Err("a backup is already running".into()),
        Err(TryLockError::Poisoned(e)) => e.into_inner(),
        Ok(guard) => guard,
    };
    let state = app.state::<AppState>();
    let vault = state.vault.lock().unwrap().clone().ok_or("vault not initialized")?;
    let cfg = crate::vault::read_config(app).ok_or("vault not initialized")?;

    // v0.30.11: Settings already hides this drive; this is the guard that holds
    // whatever calls the command.
    if holds_vault(&vault, Path::new(target_drive)) {
        return Err("that drive holds the Vault, and a backup on the same disk would be lost with it".into());
    }

    let folder = PathBuf::from(target_drive).join(FOLDER);
    let (path, attachments_copied) = write_snapshot(&folder, &chrono_stamp(), |dir| {
        // 1. Online-consistent DB copy. The app's own lock is held only while the moment to copy
        // is chosen, so that it never falls between two halves of one change.
        let src = open_source(&vault.join("tesseract.db"))?;
        {
            let _between_changes = state.db.lock().unwrap();
            pin_moment(&src)?;
        }
        backup_db(&src, &dir.join("tesseract.db"))?;

        // 2. Attachments.
        let copied = copy_vault_files(&vault, dir)?;

        // 3. config.json. This used to blank `api_token` first (D9 revision: a stale
        // token sitting in an old backup folder shouldn't stay valid forever). v0.21
        // deleted that field — a credential is a `devices` row now — so there is nothing
        // left here to redact.
        //
        // The snapshot's `tesseract.db` does carry the `devices` table, and that is fine
        // by construction: it stores `token_hash`, never a usable token (ADR-0032 D9).
        // A future config field holding a secret would need the redaction back.
        crate::vault::write_config_to(&dir.join("config.json"), &cfg)?;

        // 4. Restore instructions.
        std::fs::write(dir.join("RESTORE.md"), RESTORE_MD).map_err(|e| e.to_string())?;
        Ok(copied)
    })?;

    // 5. Prune beyond retention.
    let pruned = prune_snapshots(target_drive, cfg.backup_retention)?;

    Ok(BackupSummary { path: path.to_string_lossy().to_string(), attachments_copied, pruned })
}

/// Fills a folder named `<stamp>.partial` and gives it its real name only once it is complete.
/// `list_snapshots` doesn't see a partial one, so an unfinished backup is never offered for a
/// restore and never counts towards the ones to keep.
fn write_snapshot<T>(
    folder: &Path,
    stamp: &str,
    fill: impl FnOnce(&Path) -> Result<T, String>,
) -> Result<(PathBuf, T), String> {
    // Left by a backup that the app was closed in the middle of.
    for entry in std::fs::read_dir(folder).into_iter().flatten().flatten() {
        if entry.file_name().to_string_lossy().ends_with(PARTIAL) {
            let _ = std::fs::remove_dir_all(entry.path());
        }
    }
    let partial = folder.join(format!("{stamp}{PARTIAL}"));
    std::fs::create_dir_all(&partial).map_err(|e| e.to_string())?;
    let done = folder.join(stamp);
    let filled = fill(&partial).and_then(|out| {
        std::fs::rename(&partial, &done).map_err(|e| e.to_string())?;
        Ok((done, out))
    });
    if filled.is_err() {
        let _ = std::fs::remove_dir_all(&partial);
    }
    filled
}

/// A connection of its own to the Vault's database, so that a copy doesn't hold up the app.
/// Without `CREATE`: a missing database is an error, never an empty backup.
fn open_source(path: &Path) -> Result<Connection, String> {
    Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE).map_err(|e| e.to_string())
}

/// From here on `src` reads the database as it is now, whatever is written meanwhile (WAL mode).
/// `BEGIN` alone chooses nothing; the first read does.
fn pin_moment(src: &Connection) -> Result<(), String> {
    src.execute_batch("BEGIN").map_err(|e| e.to_string())?;
    src.query_row("SELECT COUNT(*) FROM sqlite_master", [], |_| Ok(())).map_err(|e| e.to_string())
}

fn backup_db(src: &Connection, dst_path: &Path) -> Result<(), String> {
    let mut dst = Connection::open(dst_path).map_err(|e| e.to_string())?;
    let backup = Backup::new(src, &mut dst).map_err(|e| e.to_string())?;
    match backup.step(-1).map_err(|e| e.to_string())? {
        StepResult::Done => Ok(()),
        other => Err(format!("the database copy stopped early ({other:?})")),
    }
}

/// The files of a Vault that a backup holds: its attachments, by name. Never the whole folder: since
/// v0.43 the AI models are inside it by default, several GB that any computer can download again.
fn copy_vault_files(vault: &Path, snapshot: &Path) -> Result<usize, String> {
    copy_dir(&vault.join("attachments"), &snapshot.join("attachments"))
}

fn copy_dir(src: &Path, dst: &Path) -> Result<usize, String> {
    std::fs::create_dir_all(dst).map_err(|e| e.to_string())?;
    let entries = match std::fs::read_dir(src) {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(0),
        Err(e) => return Err(e.to_string()),
    };
    let mut n = 0usize;
    for entry in entries {
        let path = entry.map_err(|e| e.to_string())?.path();
        // A `.part` is an upload or an import still arriving.
        let Some(name) = path.file_name().filter(|n| !n.to_string_lossy().ends_with(".part")) else { continue };
        if !path.is_file() {
            continue;
        }
        match std::fs::copy(&path, dst.join(name)) {
            Ok(_) => n += 1,
            // Deleted for good from the Trash since the folder was listed.
            Err(_) if !path.exists() => {}
            Err(e) => return Err(e.to_string()),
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
    stamp_from_ms(crate::commands::objects::now_ms())
}

/// No chrono dependency needed — format the same `now_ms()` this codebase already
/// uses everywhere else, UTC (matches every other timestamp in this schema, which
/// are all UTC millis).
///
/// v0.30.11: `YYYY-MM-DDTHH-MM-SS`, the shape Settings' `parseSnapshotName`
/// (`lib/backup.ts`) reads. Until then it was `yyyy-MM-dd-HHmm`, which Settings never
/// parsed, and two backups in one minute landed in the same folder. Old snapshots
/// keep their names and still sort correctly for pruning: on the same day, `-`
/// sorts before `T`, and every old name predates every new one.
fn stamp_from_ms(ms: i64) -> String {
    let secs = ms.div_euclid(1000);
    let days = secs.div_euclid(86_400);
    let time_of_day = secs.rem_euclid(86_400);
    let (y, m, d) = civil_from_days(days);
    let hh = time_of_day / 3600;
    let mm = (time_of_day % 3600) / 60;
    let ss = time_of_day % 60;
    format!("{y:04}-{m:02}-{d:02}T{hh:02}-{mm:02}-{ss:02}")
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

    /// The old copy held the app's database lock for minutes. This one carries on while the app
    /// writes, and holds the database as it was when the backup began.
    #[test]
    fn a_backup_holds_the_moment_it_began_and_lets_the_app_write() {
        let v = TestVault::new();
        for i in 0..300 {
            let id = crate::test_support::make_object(&v.conn, "note", &format!("Note {i}"));
            v.conn.execute("UPDATE objects SET content = ?1 WHERE id = ?2", rusqlite::params!["x".repeat(9_000), id]).unwrap();
        }
        let src = open_source(&v.vault_path().join("test.db")).unwrap();
        pin_moment(&src).unwrap();
        v.conn.execute("DELETE FROM objects", []).unwrap();

        let copy = v.vault_path().join("copy.db");
        backup_db(&src, &copy).unwrap();

        let copied = crate::db::open(&copy).unwrap();
        let (rows, check): (i64, String) = copied
            .query_row("SELECT (SELECT COUNT(*) FROM objects), (SELECT integrity_check FROM pragma_integrity_check)", [], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .unwrap();
        assert_eq!((rows, check.as_str()), (300, "ok"));
    }

    #[test]
    fn a_missing_database_is_an_error_and_not_an_empty_backup() {
        let v = TestVault::new();
        assert!(open_source(&v.vault_path().join("gone.db")).is_err());
    }

    /// Counted while unfinished, a backup that then failed could push the last good one out.
    #[test]
    fn an_unfinished_backup_is_never_listed_and_a_failed_one_leaves_nothing() {
        let v = TestVault::new();
        let drive = v.vault_path().to_string_lossy().to_string();
        let folder = v.vault_path().join(FOLDER);
        let names = || list_snapshots(drive.clone()).unwrap().into_iter().map(|s| s.name).collect::<Vec<_>>();
        std::fs::create_dir_all(folder.join("2026-01-01T00-00-00")).unwrap();
        std::fs::create_dir_all(folder.join("2026-01-02T00-00-00.partial")).unwrap();

        let failed = write_snapshot(&folder, "2026-01-03T00-00-00", |dir| -> Result<(), String> {
            std::fs::write(dir.join("tesseract.db"), b"half").unwrap();
            assert_eq!(names(), ["2026-01-01T00-00-00"]);
            Err("the drive was pulled out".into())
        });
        assert!(failed.is_err());
        assert_eq!(std::fs::read_dir(&folder).unwrap().count(), 1, "no partial folder is left behind");

        write_snapshot(&folder, "2026-01-04T00-00-00", |_| Ok(())).unwrap();
        assert_eq!(names(), ["2026-01-04T00-00-00", "2026-01-01T00-00-00"]);
    }

    #[test]
    fn v0_43_a_backup_leaves_the_ai_models_in_the_vault_out() {
        let v = TestVault::new();
        let (vault, snapshot) = (v.vault_path().join("vault"), v.vault_path().join("snapshot"));
        std::fs::create_dir_all(vault.join("ai").join("models").join("audio")).unwrap();
        std::fs::write(vault.join("ai").join("models").join("audio").join("whisper.bin"), b"big").unwrap();
        std::fs::create_dir_all(vault.join("attachments")).unwrap();
        std::fs::write(vault.join("attachments").join("photo.jpg"), b"photo").unwrap();

        assert_eq!(copy_vault_files(&vault, &snapshot).unwrap(), 1);
        assert!(snapshot.join("attachments").join("photo.jpg").is_file());
        let copied: Vec<_> = std::fs::read_dir(&snapshot).unwrap().map(|e| e.unwrap().file_name()).collect();
        assert_eq!(copied, ["attachments"], "nothing but the attachments");
    }

    #[cfg(windows)]
    fn system_letter() -> char {
        std::env::var("SystemDrive").ok().and_then(|d| d.chars().next()).unwrap_or('C')
    }

    /// Calls the real IOCTL, so it fails if the device path or the query is wrong
    /// (`bus_type_of` would return `None`). The system drive is never on USB, on this
    /// machine or on CI's.
    #[cfg(windows)]
    #[test]
    fn v0_30_11_system_drive_answers_with_an_internal_bus() {
        let bus = bus_type_of(system_letter()).expect("the system drive should report its bus type");
        assert_ne!(bus, 0, "BusTypeUnknown means the reply was empty");
        assert!(!is_external_bus(bus), "the system drive (bus {bus}) must not count as external");
    }

    #[cfg(windows)]
    #[test]
    fn v0_30_11_usb_and_card_buses_count_as_external() {
        // USB, 1394, SD, MMC count; ATA, SAS, SATA, NVMe and Virtual don't.
        for bus in [7, 4, 12, 13] {
            assert!(is_external_bus(bus), "bus {bus} should count as external");
        }
        for bus in [3, 10, 11, 17, 14] {
            assert!(!is_external_bus(bus), "bus {bus} should not count as external");
        }
        assert_eq!(root_letter(Path::new(r"e:\")), Some('E'));
        assert_eq!(root_letter(Path::new(r"C:\mounts\data")), None, "a folder mount point isn't asked");
    }

    /// Real IOCTL again: fails if the disk-number query is wrong.
    #[cfg(windows)]
    #[test]
    fn v0_30_11_a_vault_on_a_drive_is_held_by_that_drive() {
        let letter = system_letter();
        let root = PathBuf::from(format!("{letter}:\\"));
        assert!(disk_of(letter).is_some(), "the system drive should report its disk number");

        let windir = std::env::var("SystemRoot").unwrap_or_else(|_| format!("{letter}:\\Windows"));
        assert!(holds_vault(Path::new(&windir), &root), "a Vault on the system drive is held by it");
        assert!(
            !holds_vault(Path::new(r"\\server\share\Vault"), &root),
            "a Vault on a network share is on no local drive"
        );
    }

    #[test]
    fn v0_30_11_another_partition_of_the_vaults_disk_counts() {
        let usb = Some((7, 2));
        assert!(same_disk('E', 'E', None, None), "the same letter, even with no disk number");
        assert!(same_disk('E', 'F', usb, usb), "two partitions of one disk");
        assert!(!same_disk('E', 'F', usb, Some((7, 3))), "two disks");
        assert!(!same_disk('E', 'F', None, None), "unknown disks don't match");
        assert!(!same_disk('E', 'F', usb, None));
    }

    #[test]
    fn v0_30_11_snapshot_names_are_what_settings_parses() {
        // `lib/backup.test.ts` parses these same strings. Change both together.
        assert_eq!(stamp_from_ms(0), "1970-01-01T00-00-00");
        assert_eq!(stamp_from_ms(1_790_587_845_000), "2026-09-28T09-30-45");
    }
}
