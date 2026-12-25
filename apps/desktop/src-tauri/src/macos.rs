//! What only macOS needs (docs/plans/macos-port.md, steps 4 and 5).
//!
//! * **Quitting.** ⌘Q, the app menu's Quit, Dock → Quit, log out and shut down all reach
//!   `-[NSApplication terminate:]`. tao's delegate has no `applicationShouldTerminate:`, so
//!   AppKit ended the app at once and about 600 ms of typing could be lost. [`hook_quit`]
//!   adds the method: the quit becomes an ordinary `close::request(Quit)`, the editors save,
//!   and [`answer_quit`] then tells AppKit to go on (or not, after "Don't quit").
//!   `NSTerminateLater`, not `NSTerminateCancel`: a cancel would also call off a log out.
//! * **Disks.** Which physical disk a path is on, for "a backup beside the Vault is no
//!   backup" (`backup.rs`), and whether a volume is only a mounted disk image.

use objc2::runtime::{AnyObject, Imp, Sel};
use objc2::{sel, MainThreadMarker};
use objc2_app_kit::{NSApplication, NSApplicationTerminateReply};
use std::ffi::CStr;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;
use tauri::AppHandle;

static APP: OnceLock<AppHandle> = OnceLock::new();
/// AppKit is waiting for `replyToApplicationShouldTerminate:`.
static QUIT_PENDING: AtomicBool = AtomicBool::new(false);

/// Route every macOS quit through `close::request`. Called once from `setup`, on the main
/// thread, after tao has installed its delegate.
pub fn hook_quit(app: &AppHandle) -> Result<(), String> {
    let mtm = MainThreadMarker::new().ok_or("not on the main thread")?;
    let ns_app = NSApplication::sharedApplication(mtm);
    let delegate = ns_app.delegate().ok_or("the app has no delegate")?;
    APP.set(app.clone()).map_err(|_| "already hooked")?;

    let object: &AnyObject = (*delegate).as_ref();
    let class = object.class() as *const _ as *mut _;
    // SAFETY: the signature is `applicationShouldTerminate:`'s, `NSUInteger (id, SEL, id)`,
    // which is what the type encoding "Q@:@" says.
    let added = unsafe {
        let imp: Imp = std::mem::transmute::<
            extern "C-unwind" fn(&AnyObject, Sel, *mut AnyObject) -> NSApplicationTerminateReply,
            Imp,
        >(should_terminate);
        objc2::ffi::class_addMethod(class, sel!(applicationShouldTerminate:), imp, c"Q@:@".as_ptr())
    };
    if !added.as_bool() {
        return Err("the delegate already answers applicationShouldTerminate:".into());
    }
    // AppKit notes what a delegate answers when it is set, so set it again.
    ns_app.setDelegate(None);
    ns_app.setDelegate(Some(&delegate));
    Ok(())
}

extern "C-unwind" fn should_terminate(_: &AnyObject, _: Sel, _: *mut AnyObject) -> NSApplicationTerminateReply {
    let Some(app) = APP.get() else {
        return NSApplicationTerminateReply::TerminateNow;
    };
    // Nobody would answer: no editor is on screen yet, or the app is already on its way out.
    if !crate::close::can_wait_for_saves() {
        return NSApplicationTerminateReply::TerminateNow;
    }
    if !QUIT_PENDING.swap(true, Ordering::SeqCst) {
        crate::close::request(app, crate::close::CloseMode::Quit);
    }
    NSApplicationTerminateReply::TerminateLater
}

/// Answer the quit AppKit is waiting on, if there is one. `true` lets it go on, which ends
/// in `RunEvent::Exit` like `app.exit(0)` does. Returns whether a quit was waiting.
pub fn answer_quit(app: &AppHandle, go_on: bool) -> bool {
    if !QUIT_PENDING.swap(false, Ordering::SeqCst) {
        return false;
    }
    let _ = app.run_on_main_thread(move || {
        if let Some(mtm) = MainThreadMarker::new() {
            NSApplication::sharedApplication(mtm).replyToApplicationShouldTerminate(go_on);
        }
    });
    true
}

/// `/dev/disk3s5` for the volume `path` is on, `None` for a network volume.
fn device_of(path: &Path) -> Option<String> {
    use std::os::unix::ffi::OsStrExt;
    let c = std::ffi::CString::new(path.as_os_str().as_bytes()).ok()?;
    // SAFETY: all-zero is a valid `statfs`; the call fills it on success.
    let mut st: libc::statfs = unsafe { std::mem::zeroed() };
    if unsafe { libc::statfs(c.as_ptr(), &mut st) } != 0 {
        return None;
    }
    // SAFETY: the kernel ends `f_mntfromname` with a NUL inside the array.
    let from = unsafe { CStr::from_ptr(st.f_mntfromname.as_ptr()) }.to_str().ok()?;
    from.starts_with("/dev/disk").then(|| from.to_string())
}

fn diskutil_info(device: &str) -> Option<String> {
    let out = std::process::Command::new("/usr/sbin/diskutil").args(["info", "-plist", device]).output().ok()?;
    out.status.success().then(|| String::from_utf8_lossy(&out.stdout).into_owned())
}

/// The string after `<key>{key}</key>` in a property list `diskutil` printed.
fn plist_string<'a>(plist: &'a str, key: &str) -> Option<&'a str> {
    let after = plist.split_once(&format!("<key>{key}</key>"))?.1.trim_start();
    after.strip_prefix("<string>")?.split_once("</string>").map(|(v, _)| v)
}

/// `disk4s2` → `disk4`.
fn whole_disk(id: &str) -> Option<&str> {
    let digits = id.strip_prefix("disk")?;
    let end = digits.find(|c: char| !c.is_ascii_digit()).unwrap_or(digits.len());
    (end > 0).then(|| &id[.."disk".len() + end])
}

/// The physical disk a volume is on. An APFS volume sits on a synthesized disk, so its
/// physical store is what names the hardware.
fn physical_disk(plist: &str) -> Option<String> {
    let id = plist_string(plist, "APFSPhysicalStore").or_else(|| plist_string(plist, "ParentWholeDisk"))?;
    whole_disk(id).map(str::to_string)
}

/// Whether two paths are on one physical disk. Unknown (a network share) counts as no.
pub fn same_physical_disk(a: &Path, b: &Path) -> bool {
    let (Some(a), Some(b)) = (device_of(a), device_of(b)) else { return false };
    if a == b {
        return true;
    }
    let disk = |device: &str| diskutil_info(device).and_then(|p| physical_disk(&p));
    matches!((disk(&a), disk(&b)), (Some(x), Some(y)) if x == y)
}

/// Whether the volume at `mount_point` is a mounted `.dmg`: ejectable like a USB stick, and
/// no place for a backup. Asked every 5 s by the drive poll, so each device is looked up
/// once while it stays mounted.
pub fn is_disk_image(mount_point: &Path) -> bool {
    use std::collections::HashMap;
    use std::sync::Mutex;
    static KNOWN: Mutex<Option<HashMap<(String, std::path::PathBuf), bool>>> = Mutex::new(None);

    let Some(device) = device_of(mount_point) else { return false };
    let key = (device, mount_point.to_path_buf());
    let mut guard = KNOWN.lock().unwrap();
    let known = guard.get_or_insert_with(HashMap::new);
    if let Some(v) = known.get(&key) {
        return *v;
    }
    // A failed lookup isn't kept: the next poll asks again.
    let Some(info) = diskutil_info(&key.0) else { return false };
    let image = plist_string(&info, "BusProtocol") == Some("Disk Image");
    known.insert(key, image);
    image
}

#[cfg(test)]
mod tests {
    use super::*;

    const APFS: &str = "<dict><key>APFSPhysicalStores</key><array><dict><key>APFSPhysicalStore</key>\n<string>disk0s2</string></dict></array><key>BusProtocol</key><string>Apple Fabric</string><key>ParentWholeDisk</key><string>disk3</string></dict>";
    const EXFAT: &str = "<dict><key>BusProtocol</key>\n\t<string>USB</string><key>ParentWholeDisk</key>\n\t<string>disk4</string></dict>";

    #[test]
    fn macos_an_apfs_volume_is_on_its_physical_store() {
        assert_eq!(physical_disk(APFS).as_deref(), Some("disk0"), "not the synthesized disk3");
        assert_eq!(physical_disk(EXFAT).as_deref(), Some("disk4"));
        assert_eq!(plist_string(EXFAT, "BusProtocol"), Some("USB"));
        assert_eq!(plist_string(EXFAT, "Absent"), None);
    }

    #[test]
    fn macos_whole_disk_drops_the_slice() {
        assert_eq!(whole_disk("disk12s3s1"), Some("disk12"));
        assert_eq!(whole_disk("disk4"), Some("disk4"));
        assert_eq!(whole_disk("disk"), None);
        assert_eq!(whole_disk("nfs"), None);
    }

    /// Asks this Mac for real: `/` (the sealed system volume) and the home folder are two
    /// APFS volumes on one internal disk, and neither is a disk image.
    #[test]
    fn macos_the_system_and_home_volumes_share_a_disk() {
        let home = std::path::PathBuf::from(std::env::var("HOME").unwrap());
        assert!(device_of(&home).is_some());
        assert!(same_physical_disk(Path::new("/"), &home));
        assert!(!same_physical_disk(Path::new("/no/such/path"), &home));
        assert!(!is_disk_image(Path::new("/")));
    }
}
