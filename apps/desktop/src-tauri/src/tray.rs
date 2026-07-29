//! v0.19.7 — the tray icon, close-to-tray, and the `--minimized` login launch.
//!
//! Everything here exists so the desktop app can stay running: since v0.10 the app
//! **is** the backend (ADR-0009), and the REST server the phone syncs against only
//! exists while this process does. See `docs/plans/launch-at-startup.md`.
//!
//! D1 is the load-bearing decision: the tray is built in the same phase as the
//! toggles, never later. Close-to-tray without a tray icon is an unkillable
//! invisible process, and start-hidden without one is worse.

use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager};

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
    let _ = win.show();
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
    let quit = MenuItem::with_id(app, "tray_quit", "Quit Tesseract", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &quit])?;

    let mut builder = TrayIconBuilder::with_id("main")
        .tooltip("Tesseract")
        .menu(&menu)
        // Windows convention: left-click restores, right-click opens the menu.
        // Left-click opening the menu instead would leave no cheap way back in.
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "tray_open" => show_main_window(app),
            "tray_quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main_window(tray.app_handle());
            }
        });

    // Reuse the bundled app icon rather than shipping a second asset — one icon to
    // keep in step, and it is what the taskbar already shows.
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }

    builder.build(app)?;
    Ok(())
}

/// The ✕ handler (D2). Returns `true` when the window should be hidden instead of
/// the app quitting — the caller does the `prevent_close()`, because the close API is
/// only available inside the event handler.
///
/// Reads `config.json` on every close rather than caching the flag at startup: the
/// Settings switch writes the config directly, and a cached copy would mean the
/// switch didn't take effect until relaunch.
pub fn should_hide_on_close(app: &AppHandle) -> bool {
    crate::vault::read_config(app).map(|c| c.close_to_tray).unwrap_or(false)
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

#[cfg(test)]
mod tests {
    use super::*;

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
        let product = conf["productName"].as_str().unwrap();
        assert!(script.contains(product), "hook must delete the \"{product}\" value");
    }
}
