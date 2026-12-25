//! v0.19.7 — the tray icon, close-to-tray, and the `--minimized` login launch.
//!
//! Everything here exists so the desktop app can stay running: since v0.10 the app
//! **is** the backend (ADR-0009), and the REST server the phone syncs against only
//! exists while this process does. See `docs/plans/launch-at-startup.md`.
//!
//! D1 is the load-bearing decision: the tray is built in the same phase as the
//! toggles, never later. Close-to-tray without a tray icon is an unkillable
//! invisible process, and start-hidden without one is worse.

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager};

/// The argument the login registration passes (`tauri-plugin-autostart`'s
/// convention). Its *presence* only means "this launch came from login" — whether
/// the window is actually withheld is `VaultConfig::start_minimized` (D9), so
/// turning the preference off doesn't require re-registering autostart.
pub const MINIMIZED_ARG: &str = "--minimized";

/// Was this process started by the login registration? Pure and argument-taking so
/// it is testable without a window or a real `std::env::args()` (plan §7).
///
/// Deliberately tolerant of `--minimized=1` / `--minimized true`: the flag is
/// written by the plugin today, but a hand-edited Run key is exactly the sort of
/// thing that shows up in a bug report, and treating a near-miss as "not from
/// login" would show the window when the user asked for the tray.
pub fn wants_minimized<I, S>(args: I) -> bool
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    args.into_iter().any(|a| {
        let a = a.as_ref();
        a == MINIMIZED_ARG || a.starts_with(&format!("{MINIMIZED_ARG}="))
    })
}

/// Bring the main window back: un-hide, un-minimize, focus. Used by the tray's
/// left-click, its Open item, and D13's second-instance handler — "I double-clicked
/// the icon and nothing happened" has the same answer as "open it from the tray".
pub fn show_main_window(app: &AppHandle) {
    let Some(win) = app.get_webview_window("main") else {
        return;
    };
    // v0.36 (review r4, P3-3): a ✕-to-tray still saving would hide the window again. Fix
    // round 13: it ends that hide (and drops queued ones); the next queued close then starts.
    crate::close::window_shown(app);
    let _ = win.show();
    // v0.36 (ADR-0055 Amendment 6): the frontend offers the phone's version of any note whose
    // typing a hide kept over a phone change.
    let _ = app.emit(crate::close::WINDOW_SHOWN_EVENT, ());
    // A window hidden while minimized comes back minimized otherwise, which reads
    // as the click having done nothing.
    let _ = win.unminimize();
    let _ = win.set_focus();
}

/// D3: Open and Quit, minimum, and Quit really quits. Without an explicit Quit there
/// is no way out of close-to-tray mode except Task Manager.
///
/// D5: Quit runs `app.exit(0)` — the *same* path the last window closing takes today,
/// not a second teardown route. v0.19.5 exists because leaked `llama-server`
/// processes accumulated one per launch (KNOWN_ISSUES § v0.19.5); a bespoke exit that
/// skipped `RunEvent::Exit` would re-create exactly that.
pub fn build(app: &AppHandle) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, "tray_open", "Open Tesseract", true, None::<&str>)?;
    // Run Sync from the tray (v0.19.7 follow-up). The point of the tray is that the
    // app is useful with no window; a Sync you can only trigger from the Board is a
    // reason to open one. Deliberately between Open and Quit, and separated from
    // Quit so the destructive item isn't adjacent to a routine one.
    let sync = MenuItem::with_id(app, "tray_sync", "Run Sync", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "tray_quit", "Quit Tesseract", true, None::<&str>)?;
    let menu = Menu::with_items(
        app,
        &[&open, &sync, &PredefinedMenuItem::separator(app)?, &quit],
    )?;

    let mut builder = TrayIconBuilder::with_id("main")
        .tooltip("Tesseract")
        .menu(&menu)
        // Windows convention: left-click restores, right-click opens the menu.
        // Left-click opening the menu instead would leave no cheap way back in.
        // macOS: a menu bar item opens its menu on any click, and the Dock is the way back.
        .show_menu_on_left_click(cfg!(target_os = "macos"))
        .on_menu_event(|app, event| match event.id.as_ref() {
            "tray_open" => show_main_window(app),
            "tray_sync" => run_sync_from_tray(app),
            // v0.36 fix round 4: the editors save first; it still ends in `app.exit(0)`
            // (`close::finish`), the one exit path.
            "tray_quit" => crate::close::request(app, crate::close::CloseMode::Quit),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                if !cfg!(target_os = "macos") {
                    show_main_window(tray.app_handle());
                }
            }
        });
    // A template image: macOS uses only its shape and colours it for the menu bar, light or
    // dark, so the two polarities below don't matter there.
    #[cfg(target_os = "macos")]
    {
        builder = builder.icon_as_template(true);
    }

    // The dedicated tray glyph, in whichever polarity the taskbar needs. Falls back
    // to the bundled window icon if the embedded PNG will not decode — a tray icon
    // that is the wrong shape is a cosmetic problem; a tray that failed to build is
    // an unkillable invisible process, which is what `tray_ok` in `lib.rs` guards.
    match current_icon() {
        Ok(icon) => builder = builder.icon(icon),
        Err(e) => {
            eprintln!("[tesseract] tray glyph would not decode, using the app icon: {e}");
            if let Some(icon) = app.default_window_icon() {
                builder = builder.icon(icon.clone());
            }
        }
    }

    builder.build(app)?;

    #[cfg(windows)]
    watch_taskbar_theme(app.clone());

    Ok(())
}

/// Both polarities of the tray glyph, compiled in.
///
/// Embedded rather than resolved from the resource directory because the tray is
/// built first in `setup`, before anything decides whether to show a window — a
/// path resolution that can fail differently in dev and release is exactly what
/// should not sit in front of that. The names describe the **taskbar** they are
/// drawn on, not the glyph: `tray-dark` is the light (cream) glyph that goes on a
/// dark taskbar.
///
/// Both are generated by `bun run brand`; see `brand/README.md`. They are the mark
/// in one flat colour, never the plated app icon — a notification-area slot is 16px
/// with no plate, so the mark's own edges have to be the icon's edges.
const TRAY_DARK: &[u8] = include_bytes!("../icons/tray-dark.png");
const TRAY_LIGHT: &[u8] = include_bytes!("../icons/tray-light.png");

/// The main window's icon — **not** the app icon, and deliberately different from it.
///
/// Windows draws this in three places: the titlebar, the taskbar button while the
/// app is running, and Alt-Tab. Everything else — the installer, the Explorer icon,
/// the Start tile, the uninstall entry — uses the bundled `icon.ico` and keeps its
/// plate.
///
/// The split exists because the titlebar is the app's *own chrome*. A near-black
/// rounded plate is right on a launcher or a Start tile, where the icon is an object
/// among other objects; sitting 16px tall on a `#f9f9f9` titlebar it reads as a hole
/// punched in the window frame. So the window gets the mark on transparency, which
/// is the same treatment the tray glyph already gets and for the same reason.
///
/// It is a *fixed* asset rather than a theme-swapped pair like the tray, because one
/// image serves both the titlebar (which follows the app theme) and the taskbar
/// button (which follows the system theme) and those two can disagree. Hence
/// `MARK_GRADIENT_BARE`: the same warm metal, re-ranged so its lightest stop still
/// reads on a near-white titlebar and its darkest still reads on a dark taskbar.
const WINDOW_ICON: &[u8] = include_bytes!("../icons/window-icon.png");

/// Apply it. Failure is logged and ignored: the window falls back to the bundled
/// app icon, which is merely the wrong *look*, and refusing to show a window over an
/// icon would be the worst trade in this file.
pub fn apply_window_icon(win: &tauri::WebviewWindow) {
    match tauri::image::Image::from_bytes(WINDOW_ICON) {
        Ok(icon) => {
            if let Err(e) = win.set_icon(icon) {
                eprintln!("[tesseract] could not set the window icon: {e}");
            }
        }
        Err(e) => eprintln!("[tesseract] window-icon.png would not decode: {e}"),
    }
}

fn current_icon() -> tauri::Result<tauri::image::Image<'static>> {
    let bytes = if taskbar_is_light() { TRAY_LIGHT } else { TRAY_DARK };
    tauri::image::Image::from_bytes(bytes)
}

/// Is the *taskbar* light?
///
/// Deliberately `SystemUsesLightTheme` and not `AppsUseLightTheme`, and not the
/// app's own theme either. Windows lets those disagree — "Choose your mode:
/// Custom" is a supported setting — and the notification area follows the system
/// one. Reading the app theme, or `config.json`'s `theme` (which is a claim about
/// this Vault's UI, not about this machine's shell — ADR-0026), would hand a
/// monochrome glyph to a taskbar of the same colour for anyone running mixed mode.
#[cfg(windows)]
fn taskbar_is_light() -> bool {
    use windows::core::{w, PCWSTR};
    use windows::Win32::Foundation::ERROR_SUCCESS;
    use windows::Win32::System::Registry::{
        RegCloseKey, RegGetValueW, RegOpenKeyExW, HKEY, HKEY_CURRENT_USER, KEY_READ,
        RRF_RT_REG_DWORD,
    };

    unsafe {
        let mut key = HKEY::default();
        let opened = RegOpenKeyExW(
            HKEY_CURRENT_USER,
            w!("Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize"),
            None,
            KEY_READ,
            &mut key,
        );
        if opened != ERROR_SUCCESS {
            // The key is absent on Windows Server SKUs with no theme service. Dark
            // is the safer guess: the default taskbar is dark.
            return false;
        }

        let mut value: u32 = 0;
        let mut size = std::mem::size_of::<u32>() as u32;
        let read = RegGetValueW(
            key,
            PCWSTR::null(),
            w!("SystemUsesLightTheme"),
            RRF_RT_REG_DWORD,
            None,
            Some(&mut value as *mut u32 as *mut std::ffi::c_void),
            Some(&mut size),
        );
        let _ = RegCloseKey(key);

        read == ERROR_SUCCESS && value == 1
    }
}

#[cfg(not(windows))]
fn taskbar_is_light() -> bool {
    false
}

/// Swap the glyph when the system theme changes, without polling.
///
/// `RegNotifyChangeKeyValue` in its synchronous form blocks the calling thread
/// until the key changes, which is exactly what a dedicated thread wants. A timer
/// would burn a wakeup every interval forever to catch an event that happens a
/// handful of times in a machine's life — and since v0.19.7 this process is
/// long-lived by design, so "forever" means the whole time the machine is on.
///
/// The notification is one-shot, so it is re-armed each iteration. The thread is
/// detached and never joined: it holds no lock, touches no DB handle, and its only
/// effect is `set_icon`, so leaving it blocked at exit is not a leak that outlives
/// the process.
#[cfg(windows)]
fn watch_taskbar_theme(app: AppHandle) {
    use windows::core::w;
    use windows::Win32::Foundation::ERROR_SUCCESS;
    use windows::Win32::System::Registry::{
        RegCloseKey, RegNotifyChangeKeyValue, RegOpenKeyExW, HKEY, HKEY_CURRENT_USER, KEY_NOTIFY,
        REG_NOTIFY_CHANGE_LAST_SET,
    };

    std::thread::spawn(move || unsafe {
        let mut key = HKEY::default();
        if RegOpenKeyExW(
            HKEY_CURRENT_USER,
            w!("Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize"),
            None,
            KEY_NOTIFY,
            &mut key,
        ) != ERROR_SUCCESS
        {
            return;
        }

        loop {
            if RegNotifyChangeKeyValue(key, false, REG_NOTIFY_CHANGE_LAST_SET, None, false)
                != ERROR_SUCCESS
            {
                break;
            }
            if let (Some(tray), Ok(icon)) = (app.tray_by_id("main"), current_icon()) {
                let _ = tray.set_icon(Some(icon));
            }
        }

        let _ = RegCloseKey(key);
    });
}

/// The event the frontend listens for after a tray-triggered Sync.
///
/// It exists for **cache invalidation**, not for the message: a Sync files cards into
/// boxes, renames Collections and adds tags, so an open Board that didn't hear about
/// it is showing a stale canvas with no indication. Every other Sync entry point
/// invalidates the query cache from the caller; this one has no caller in the
/// frontend, so it has to say so.
pub const SYNC_FINISHED_EVENT: &str = "tray-sync-finished";

/// Payload for [`SYNC_FINISHED_EVENT`].
#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TraySyncResult {
    /// Human-readable one-liner — the same summary the Board's toast shows.
    pub message: String,
    /// Did an OS notification already deliver `message`? The window being hidden is
    /// exactly when the frontend can't, so the two routes are mutually exclusive and
    /// the frontend skips its toast when this is true. Without it, running Sync from
    /// the tray with the window open would say the same thing twice, and running it
    /// with the window hidden would say it zero times.
    pub notified: bool,
}

/// The one-line Sync summary, worded to match the app's own toast (`syncSummary` in
/// `src/lib/useVaultSync.ts`).
///
/// Pure so it can be tested without a Vault, a model or a window. Two Sync surfaces
/// disagreeing about what a pass did is the kind of drift that makes a report
/// unreadable — if that wording changes, this is the other half.
pub fn sync_summary_line(s: &crate::sync::SyncSummary) -> String {
    let gen = if s.generative_skipped {
        " · AI naming/tags skipped (model not installed)".to_string()
    } else {
        format!(" · {} named · {} tagged", s.named, s.tagged)
    };
    let cleaned = if s.collections_cleaned > 0 {
        format!(" · {} empty collection cleaned up", s.collections_cleaned)
    } else {
        String::new()
    };
    // v0.19.5: the one number that says "this pass was blind to N cards". Last, and
    // only when non-zero — that is the state that needs explaining.
    let waiting = if s.awaiting_embedding > 0 {
        format!(" · {} still waiting to be embedded", s.awaiting_embedding)
    } else {
        String::new()
    };
    format!(
        "{} embedded · {} filed · {} new · {} loose · {} pinned untouched{gen}{cleaned}{waiting}",
        s.embedded, s.filed, s.new_clusters, s.loose, s.pinned_untouched
    )
}

/// Turn a `run_sync` error into something worth reading in a notification.
///
/// Pure, and deliberately only special-cases the two failures the *tray* can actually
/// provoke — everything else passes through verbatim rather than being flattened into
/// a friendly lie. The unreviewed-imports gate (v0.13 D9) matters most: the Board
/// answers it with a dialog offering to override, and the tray has nowhere to put
/// one, so the only useful thing it can say is "open the app".
pub fn sync_error_line(err: &str) -> String {
    if err.contains("vault not initialized") {
        "No Vault is open yet — open Tesseract to set one up.".into()
    } else if err.contains("sync already running") {
        "Sync is already running.".into()
    } else if err.contains("unreviewed import") {
        "Sync is waiting on an import review — open Tesseract to approve it.".into()
    } else {
        format!("Sync failed: {err}")
    }
}

/// Tray → Run Sync. Spawns onto the async runtime because the menu handler is sync
/// and a full pass can take minutes (a cold model, a full embedding drain); blocking
/// here would freeze the menu and, with it, the Quit item.
///
/// `allow_unreviewed_imports: None` on purpose — the override is a decision that needs
/// a dialog, and `sync_error_line` redirects the user to the window for it rather than
/// silently choosing on their behalf.
pub fn run_sync_from_tray(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let message = match crate::sync::run_sync(app.clone(), None).await {
            Ok(summary) => sync_summary_line(&summary),
            Err(e) => sync_error_line(&e),
        };
        report_sync(&app, message);
    });
}

/// Deliver a tray Sync's outcome by whichever route the user can actually see.
///
/// Same reasoning as D4: a `toast()` drawn inside a hidden window is not a message.
/// So the OS notification fires only when the window isn't visible, and the event
/// always fires — because the cache needs invalidating either way.
fn report_sync(app: &AppHandle, message: String) {
    use tauri_plugin_notification::NotificationExt;

    let visible = app
        .get_webview_window("main")
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false);

    let mut notified = false;
    if !visible {
        notified = app
            .notification()
            .builder()
            .title("Tesseract — Sync finished")
            .body(&message)
            .show()
            .is_ok();
    }

    let _ = app.emit(SYNC_FINISHED_EVENT, TraySyncResult { message, notified });
}

/// The ✕ handler (D2). Returns `true` when the window should be hidden instead of
/// the app quitting — the caller does the `prevent_close()`, because the close API is
/// only available inside the event handler.
///
/// Reads `config.json` on every close rather than caching the flag at startup: the
/// Settings switch writes the config directly, and a cached copy would mean the
/// switch didn't take effect until relaunch.
///
/// macOS always hides: there the red button closes a window, ⌘Q quits, and the Dock icon
/// brings the window back (docs/plans/macos-port.md, D3). There is no switch for it.
pub fn should_hide_on_close(app: &AppHandle) -> bool {
    cfg!(target_os = "macos") || crate::vault::read_config(app).is_some_and(|c| c.close_to_tray)
}

/// D4: one OS notification, once ever, the first time ✕ hides the window.
///
/// It has to be an OS notification and not a `toast()` — the window is already gone
/// by the time this fires, so anything drawn inside the app is invisible. The
/// mitigation is not optional: Windows parks a brand-new tray icon behind the
/// overflow chevron, so without this, close-to-tray is indistinguishable from the
/// app having vanished (plan §6).
///
/// Failure to notify is swallowed. A missing notification permission must not turn
/// into "✕ crashed the app".
pub fn maybe_notify_hidden(app: &AppHandle) {
    use tauri_plugin_notification::NotificationExt;

    // The platform default on macOS (ADR-0026), so there is nothing to explain.
    if cfg!(target_os = "macos") {
        return;
    }
    let Some(mut cfg) = crate::vault::read_config(app) else {
        return;
    };
    if cfg.close_to_tray_notice_shown {
        return;
    }
    let _ = app
        .notification()
        .builder()
        .title("Tesseract is still running")
        .body("It's in the system tray, so your phone can still sync. Right-click the tray icon to quit.")
        .show();
    cfg.close_to_tray_notice_shown = true;
    let _ = crate::vault::write_config(app, &cfg);
}

/// D12: re-register the login entry against the *current* executable path.
///
/// ADR-0018's updater replaces the binary through the NSIS installer. The normal case
/// keeps the same install dir, but a per-user → per-machine install (or a manual
/// move) leaves a Run key pointing at a path that no longer exists — and it fails
/// *silently at boot*, the one place nobody is watching.
///
/// Re-registers unconditionally rather than comparing paths first: the plugin's
/// `AutoLaunchManager` wraps `auto_launch::AutoLaunch` in a private field and exposes
/// no getter for the registered target, so there is nothing to compare against
/// without re-deriving the registry layout ourselves. `enable()` is idempotent and
/// writes `current_exe()`, so the write *is* the comparison.
///
/// Compatible with D7 — it corrects a stale path and never re-enables something the
/// user turned off, because it only runs when `is_enabled()` already says on. That
/// also makes it safe against Windows' `StartupApproved` flag: `auto-launch` 0.5
/// reads that flag, so an entry disabled from Task Manager reports `false` here and
/// is left alone rather than being quietly re-approved.
///
/// D11: never in a dev build. A debug binary that registers itself points the Run key
/// at `target\debug\desktop.exe`, which then launches a dev build every login against
/// whatever Vault `config.json` names — and uninstalling the real app wouldn't remove
/// it.
#[cfg(not(debug_assertions))]
pub fn self_heal_autostart(app: &AppHandle) {
    use tauri_plugin_autostart::ManagerExt;

    let manager = app.autolaunch();
    match manager.is_enabled() {
        Ok(true) => {
            if let Err(e) = manager.enable() {
                eprintln!("[tesseract] could not refresh the autostart entry: {e}");
            }
        }
        Ok(false) => {}
        Err(e) => eprintln!("[tesseract] could not read the autostart entry: {e}"),
    }
}

#[cfg(debug_assertions)]
pub fn self_heal_autostart(_app: &AppHandle) {}

/// v0.30.2 (ADR-0026 amendment): the file `installer-hooks.nsh` writes, beside the
/// Vault pointer, when an uninstall deletes a login entry that was effectively on.
///
/// This constant, the one below and `handoff_is_fresh` are read only by the release
/// build's `restore_autostart_after_reinstall` (D11 compiles it out of debug) and by
/// the tests, hence the debug-only `dead_code` allowance on all three.
#[cfg_attr(debug_assertions, allow(dead_code))]
pub(crate) const AUTOSTART_HANDOFF_FILE: &str = "autostart-on-reinstall";

/// How long a hand-off stays good. A reinstall happens within minutes of its
/// uninstall; a real uninstall leaves the marker behind with the pointer, and a
/// reinstall weeks later should not quietly register itself at login on the strength
/// of a claim that old.
#[cfg_attr(debug_assertions, allow(dead_code))]
pub(crate) const AUTOSTART_HANDOFF_MAX_AGE: std::time::Duration =
    std::time::Duration::from_secs(7 * 24 * 60 * 60);

/// Is a hand-off written at `written` still good at `now`? A timestamp in the future
/// (the clock moved back since) counts as just written — the marker exists because an
/// uninstall ran, and a clock change is not a reason to discard that.
#[cfg_attr(debug_assertions, allow(dead_code))]
pub(crate) fn handoff_is_fresh(written: std::time::SystemTime, now: std::time::SystemTime) -> bool {
    now.duration_since(written).map_or(true, |age| age <= AUTOSTART_HANDOFF_MAX_AGE)
}

/// v0.30.2 (ADR-0026 amendment): put back the login entry an uninstall removed.
///
/// Tauri's uninstaller deletes the Run value on every non-update uninstall, including
/// the "Uninstall before installing" the installer pre-selects on an upgrade. The
/// uninstall hook records whether the entry was effectively on (Run value present and
/// not disabled in Task Manager, `auto-launch`'s rule) in a one-shot marker; this reads
/// it once.
///
/// Three guards keep it inside ADR-0026. It is **consumed on sight**, acted on or not,
/// so it can fire at most once. It only **enables when the OS says off**, so it never
/// overrides a registration that already exists. And it is **not a preference**: it
/// records what the OS said at the one moment Tesseract's own code destroyed that
/// state, never what the user last clicked.
///
/// D11: never in a dev build, which must not register itself — and must not eat the
/// installed app's marker either, which is why the whole function is compiled out.
#[cfg(not(debug_assertions))]
pub fn restore_autostart_after_reinstall(app: &AppHandle) {
    use tauri_plugin_autostart::ManagerExt;

    let Ok(dir) = crate::vault::breadcrumb_dir(app) else { return };
    let marker = dir.join(AUTOSTART_HANDOFF_FILE);
    let Ok(meta) = std::fs::metadata(&marker) else { return };
    let fresh = meta
        .modified()
        .map(|written| handoff_is_fresh(written, std::time::SystemTime::now()))
        .unwrap_or(false);
    if let Err(e) = std::fs::remove_file(&marker) {
        // Not removable means it would fire again next launch; refuse rather than
        // risk re-registering against a later "off".
        eprintln!("[tesseract] could not consume the autostart hand-off: {e}");
        return;
    }
    if !fresh {
        return;
    }
    let manager = app.autolaunch();
    match manager.is_enabled() {
        Ok(false) => match manager.enable() {
            Ok(()) => eprintln!("[tesseract] launch at login restored after a reinstall"),
            Err(e) => eprintln!("[tesseract] could not restore launch at login: {e}"),
        },
        Ok(true) => {}
        Err(e) => eprintln!("[tesseract] could not read the autostart entry: {e}"),
    }
}

#[cfg(debug_assertions)]
pub fn restore_autostart_after_reinstall(_app: &AppHandle) {}

#[cfg(test)]
mod tests {
    use super::*;

    /// Both polarities have to exist and be real PNGs, and they have to be
    /// DIFFERENT files.
    ///
    /// The failure this catches is not a typo. `bun run brand` is the only thing
    /// that writes these, and the two ways they go wrong are someone running
    /// `tauri icon` (which overwrites the whole icons/ directory with Tauri's
    /// default artwork and drops the tray pair entirely) and a palette edit that
    /// makes the light-taskbar and dark-taskbar glyphs the same colour. The second
    /// one is silent: the tray still builds, still swaps on a theme change, and is
    /// invisible in one of the two themes.
    #[test]
    fn v0_24_12_both_tray_polarities_are_distinct_pngs() {
        const PNG_MAGIC: &[u8] = &[0x89, b'P', b'N', b'G'];
        assert!(TRAY_DARK.starts_with(PNG_MAGIC), "tray-dark.png is not a PNG");
        assert!(TRAY_LIGHT.starts_with(PNG_MAGIC), "tray-light.png is not a PNG");
        assert_ne!(
            TRAY_DARK, TRAY_LIGHT,
            "the two tray polarities are identical; one taskbar theme will show nothing"
        );
    }

    /// The window icon must decode, and must NOT be the same bytes as the plated
    /// app icon — if someone re-points the generator at the plated raster, the
    /// titlebar silently goes back to the black square this split exists to remove.
    #[test]
    fn v0_24_13_the_window_icon_is_a_distinct_decodable_png() {
        const PNG_MAGIC: &[u8] = &[0x89, b'P', b'N', b'G'];
        assert!(WINDOW_ICON.starts_with(PNG_MAGIC), "window-icon.png is not a PNG");
        let icon = tauri::image::Image::from_bytes(WINDOW_ICON).expect("must decode");
        assert!(icon.width() > 0 && icon.height() > 0);
        assert_ne!(
            WINDOW_ICON,
            include_bytes!("../icons/32x32.png").as_slice(),
            "the window icon is the plated app icon again"
        );
    }

    /// Reading the taskbar theme must always answer, whatever this machine's
    /// registry looks like — it runs inside `setup`, before the window is shown,
    /// and a panic or a hang there is an app that never appears.
    #[test]
    fn v0_24_12_reading_the_taskbar_theme_always_answers() {
        let _ = taskbar_is_light();
    }

    /// The embedded bytes have to decode as an image, not merely start with the
    /// PNG magic. `Image::from_bytes` is what runs during startup; a truncated or
    /// half-written file would pass the magic check above and fail there.
    #[test]
    fn v0_24_12_the_current_tray_icon_decodes() {
        let icon = current_icon().expect("the tray glyph for this taskbar theme must decode");
        assert!(icon.width() > 0 && icon.height() > 0);
    }

    #[test]
    fn v0_19_7_wants_minimized_detects_the_login_flag() {
        assert!(wants_minimized(["C:\\Tesseract.exe", "--minimized"]));
        assert!(wants_minimized(["--minimized=1"]));
    }

    #[test]
    fn v0_19_7_wants_minimized_is_false_for_a_normal_launch() {
        assert!(!wants_minimized(["C:\\Tesseract.exe"]));
        assert!(!wants_minimized(Vec::<String>::new()));
    }

    /// The flag must not be matched by a prefix — `--minimized-window` is a
    /// different (hypothetical) argument, and treating it as the login launch would
    /// withhold the window from someone who asked for it.
    #[test]
    fn v0_19_7_wants_minimized_does_not_match_a_longer_flag() {
        assert!(!wants_minimized(["--minimized-window"]));
        assert!(!wants_minimized(["--not-minimized"]));
    }

    fn summary(embedded: usize, filed: usize, awaiting: usize) -> crate::sync::SyncSummary {
        crate::sync::SyncSummary {
            embedded,
            filed,
            new_clusters: 0,
            loose: 0,
            pinned_untouched: 0,
            awaiting_embedding: awaiting,
            named: 2,
            tagged: 3,
            generative_skipped: false,
            collections_cleaned: 0,
        }
    }

    /// The tray's summary must read the same as the Board's toast — two Sync surfaces
    /// describing the same pass differently is how a report stops being trustworthy.
    #[test]
    fn v0_19_7_tray_sync_summary_matches_the_board_wording() {
        let line = sync_summary_line(&summary(5, 2, 0));
        assert_eq!(
            line,
            "5 embedded · 2 filed · 0 new · 0 loose · 0 pinned untouched · 2 named · 3 tagged"
        );
    }

    /// v0.19.5's blind-spot counter is appended only when non-zero — that is the
    /// state that needs explaining, and a trailing "· 0 still waiting" on every
    /// healthy pass would train the reader to skip the end of the line.
    #[test]
    fn v0_19_7_tray_sync_summary_appends_awaiting_only_when_nonzero() {
        assert!(!sync_summary_line(&summary(1, 1, 0)).contains("waiting to be embedded"));
        assert!(sync_summary_line(&summary(1, 1, 4)).ends_with("· 4 still waiting to be embedded"));
    }

    #[test]
    fn v0_19_7_tray_sync_summary_reports_a_missing_generative_model() {
        let mut s = summary(0, 0, 0);
        s.generative_skipped = true;
        let line = sync_summary_line(&s);
        assert!(line.contains("AI naming/tags skipped"));
        assert!(!line.contains("named"), "the counts are meaningless when it was skipped");
    }

    /// The tray cannot offer the import-review override dialog the Board does, so the
    /// only honest thing it can say is "open the app" — not a silent override, and
    /// not a raw error the user can't act on.
    #[test]
    fn v0_19_7_tray_sync_errors_point_at_the_window_when_it_cannot_ask() {
        assert!(sync_error_line("2 unreviewed import placements").contains("open Tesseract"));
        assert!(sync_error_line("vault not initialized").contains("open Tesseract"));
        assert_eq!(sync_error_line("sync already running"), "Sync is already running.");
    }

    /// Anything unrecognised passes through verbatim. A friendly catch-all would turn
    /// a real failure into a shrug.
    #[test]
    fn v0_19_7_tray_sync_passes_unknown_errors_through() {
        assert_eq!(
            sync_error_line("database is locked"),
            "Sync failed: database is locked"
        );
    }

    /// Plan §7: the autostart permission is granted in the capability file.
    ///
    /// Worth a test precisely because the failure mode is invisible at build time —
    /// without the grant, `enable()`/`isEnabled()` fail at *runtime*, in the one
    /// screen nobody opens twice, with a permission error rather than a compile
    /// error. Reading the JSON is cruder than asking Tauri, but the capability file
    /// is the artifact that ships.
    #[test]
    fn v0_19_7_capability_grants_autostart() {
        let path =
            std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("capabilities/default.json");
        let text = std::fs::read_to_string(&path).expect("capabilities/default.json");
        let json: serde_json::Value = serde_json::from_str(&text).unwrap();
        let perms = json["permissions"].as_array().expect("permissions array");
        assert!(
            perms.iter().any(|p| p.as_str() == Some("autostart:default")),
            "capabilities/default.json must grant autostart:default"
        );
    }

    /// D14: the NSIS uninstall hook is wired up *and* clears both values
    /// `auto-launch` writes. Without the hook, uninstalling with autostart on leaves
    /// an entry pointing at a deleted binary — an error dialog at every login on a
    /// machine that no longer has the app. Nothing else in the build would notice
    /// its absence until someone uninstalls.
    #[test]
    fn v0_19_7_nsis_uninstall_hook_removes_the_run_key() {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
        let conf: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(root.join("tauri.conf.json")).unwrap())
                .unwrap();
        let hooks = conf["bundle"]["windows"]["nsis"]["installerHooks"]
            .as_str()
            .expect("bundle.windows.nsis.installerHooks must point at the hook file");

        let script = std::fs::read_to_string(root.join(hooks)).expect("installer hook file");
        assert!(script.contains("NSIS_HOOK_POSTUNINSTALL"));
        assert!(script.contains(r"CurrentVersion\Run"));
        assert!(script.contains("StartupApproved"));
        // The entry is keyed by productName; a rename there silently orphans the key.
        // v0.30.2: the name is a define now (so the harness can retarget it), so pin
        // the define itself, not merely that the word appears somewhere in the file.
        let product = conf["productName"].as_str().unwrap();
        let define = format!("!define TESSERACT_AUTOSTART_NAME \"{product}\"");
        assert!(script.contains(&define), "hook must declare {define}");
    }

    /// v0.30.2: guarded by the template's own condition. **Correction:** this test's
    /// first doc comment said every in-app update ran this hook and switched launch-
    /// at-login off. It never did — Tauri's installer skips the uninstaller entirely
    /// under `/UPDATE`. The guard stays because the WiX-migration path does run the
    /// uninstaller with `/UPDATE`, and the deletes must sit inside it, not after it.
    #[test]
    fn v0_30_2_an_update_does_not_remove_the_run_key() {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
        let script = std::fs::read_to_string(root.join("installer-hooks.nsh")).unwrap();
        let body = script.split("!macro NSIS_HOOK_POSTUNINSTALL").nth(1).expect("hook macro");
        let guard = body.find("${If} $UpdateMode <> 1").expect("hook must skip updates");
        let first_delete = body.find("DeleteRegValue").expect("hook deletes the entry");
        let end = body.find("${EndIf}").expect("guard is closed");
        assert!(guard < first_delete && body.rfind("DeleteRegValue").unwrap() < end);
    }

    /// v0.30.2 (ADR-0026 amendment): the uninstaller writes the hand-off and the app
    /// reads it, in two languages. Drift is silent — the marker lands in one folder,
    /// the app looks in another, and every reinstall loses launch-at-login again.
    #[test]
    fn v0_30_2_the_uninstaller_writes_the_handoff_where_the_app_reads_it() {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
        let script = std::fs::read_to_string(root.join("installer-hooks.nsh")).unwrap();
        let pre = script
            .split("!macro NSIS_HOOK_PREUNINSTALL")
            .nth(1)
            .and_then(|s| s.split("!macroend").next())
            .expect("the PREUNINSTALL hook exists");

        // `crate::vault::breadcrumb_dir` is `data_dir()/{identifier}.vault`, and the
        // hook spells the same folder as `%APPDATA%\${BUNDLEID}.vault`.
        assert_eq!(crate::vault::pointer_dir_name("ID"), "ID.vault");
        let written = format!(r"$5\${{BUNDLEID}}.vault\{AUTOSTART_HANDOFF_FILE}");
        assert!(pre.contains(&written), "hook must write {written}");
        assert!(pre.contains("ReadEnvStr $5 APPDATA"), "the folder must come from %APPDATA%");

        // Only on a real uninstall: an update keeps the entry, so there is nothing to hand over.
        let guard = pre.find("${If} $UpdateMode <> 1").expect("hook must skip updates");
        assert!(guard < pre.find("FileOpen").expect("hook writes the marker"));
    }

    /// v0.30.2: a reinstall is minutes after its uninstall; a real uninstall's leftover
    /// marker must not re-register the app at login when it comes back weeks later.
    #[test]
    fn v0_30_2_a_handoff_is_good_for_seven_days() {
        use std::time::{Duration, SystemTime};
        let written = SystemTime::UNIX_EPOCH + Duration::from_secs(1_000_000_000);
        assert!(handoff_is_fresh(written, written));
        assert!(handoff_is_fresh(written, written + AUTOSTART_HANDOFF_MAX_AGE));
        assert!(!handoff_is_fresh(written, written + AUTOSTART_HANDOFF_MAX_AGE + Duration::from_secs(1)));
        // Clock moved back since the uninstall: still the marker of a real uninstall.
        assert!(handoff_is_fresh(written, written - Duration::from_secs(60)));
    }
}
