# 0026 — OS state lives in the OS; app behaviour lives in `config.json`

**Status:** accepted (2026-07-29, built v0.19.7). Constrained by [ADR-0009](0009-laptop-only-backend-for-v1.md) (the desktop app *is* the backend, laptop-only) and [ADR-0018](0018-auto-update.md) (the updater moves the binary this registration points at). Plan: `docs/plans/launch-at-startup.md`.

## Context

v0.19.7 adds three user-facing switches that all sound like the same kind of thing:

1. **Start Tesseract when I log in.**
2. **Keep running in the tray when I close the window** (✕ hides instead of quitting).
3. **Start hidden in the tray** at login.

This repo has one settled convention for a switch: it is a field on `VaultConfig`, persisted in `config.json` beside the Vault path, patched through `update_settings`. `fetch_link_previews`, `suggest_tags_for_filed`, `theme`, `backup_retention` all work that way, and following it for all three would be the obvious move.

It is wrong for the first one, and the reason is not stylistic.

**Drift is guaranteed, not hypothetical.** Windows' Task Manager → Startup apps and macOS' System Settings → Login Items both change the login registration behind the app's back. Neither emits an event the app can observe. A mirrored `launch_at_startup: bool` in `config.json` would therefore, routinely, display the opposite of what the machine will actually do at the next login — and it would display it confidently, in a switch, with no way for the user to tell it was lying. That is a worse failure than having no switch at all.

**It also isn't a Vault preference.** `config.json` travels with the Vault: open the same Vault on a second machine and every field in it comes along. "Launch at login" is a claim about *one machine's* login, and carrying it to a machine that never made that claim is meaningless at best. `close_to_tray` carried across is harmless — the second machine's ✕ behaves the same way, which is probably what the person wanted.

## Decision

**OS state lives in the OS. App behaviour lives in `config.json`.**

| | Owner | Read by | Written by |
|---|---|---|---|
| **launch at login** | the OS — `HKCU\Software\Microsoft\Windows\CurrentVersion\Run\Tesseract` on Windows, `~/Library/LaunchAgents/com.v3sper.tesseract.plist` on macOS | `@tauri-apps/plugin-autostart`'s `isEnabled()`, on every mount of the Settings section | that plugin's `enable()`/`disable()`, and anything else on the machine |
| **`close_to_tray`** | `config.json` | the ✕ handler, on every close | `update_settings` |
| **`start_minimized`** | `config.json` | `setup`, when the process was launched with `--minimized` | `update_settings` |
| **`close_to_tray_notice_shown`** | `config.json` | the ✕ handler | the ✕ handler itself (D4's one-time flag, not user-facing) |

There is deliberately **no `launch_at_startup` field anywhere** — not in `VaultConfig`, not in `SettingsPatch`, not in `api.ts`, and not as a Tauri command. The frontend calls the plugin directly. `vault.rs`'s test suite asserts the field's *absence*, so a future session cannot "complete the set" without deleting a test that explains why.

The dividing question is: **can something other than Tesseract change this?** If yes, Tesseract must ask rather than remember.

### Consequences of not mirroring

- The Settings section re-reads `isEnabled()` on every mount (`staleTime: 0`, `refetchOnMount: "always"`), so a change made in Task Manager is reflected the next time the user opens Settings. There is no push notification of such a change and the switch can be stale while the section sits open — accepted; the alternative is polling the registry.
- `enable()`/`disable()` can fail for reasons the app cannot fix (group policy, a locked hive). The switch reports the error and then refetches, so it snaps back to what the OS actually says rather than to what the user clicked.
- **Self-heal, not sync.** On startup, if `is_enabled()` is already true, the app re-registers with the current `current_exe()`. ADR-0018's updater replaces the binary through the NSIS installer; a per-user → per-machine install (or a manual move) otherwise leaves a Run key pointing at a path that no longer exists, and it fails *silently at boot*, the one place nobody is watching. This corrects a stale **path** and never re-enables something the user turned off — the `is_enabled()` guard is what keeps it compatible with this ADR rather than a backdoor around it.
- Windows' `StartupApproved` flag (what Task Manager writes when you disable a startup app, instead of deleting the Run key) is handled by `auto-launch` 0.5: `is_enabled()` ANDs the Run key against that flag, and `enable()` writes the approving value. So the switch reads **off** after a Task Manager disable, which is the honest answer. This was expected to be a gap and is not one; the plan's risk table has been corrected in place.

## `close_to_tray` is a Windows-only control

Stated here because it is the other half of the same "who owns this?" question, decided at build time rather than in the original plan (D17, reviewed before implementation).

On macOS, an app surviving its last window closing **is the platform default** — the Dock icon stays, ⌘Q is the real quit. A switch offering that behaviour would be explaining the operating system to its own users, and D4's "Tesseract is still running" notification would be pure noise there. So the switch is not rendered on macOS.

The Rust side is deliberately **not** `#[cfg]`-gated: `should_hide_on_close` reads the config bool wherever it runs. Only the UI knows about platforms. That keeps one code path, and leaves phase 3 free to decide what sets the flag on macOS (a menu bar item, or making it unconditional there) without touching the close handler.

**Accepted gap until phase 3:** on macOS the flag stays false, so ✕ quits — which is *less* macOS-native than Windows now is, not more. That is deliberate under ADR-0019/D16: no macOS machine has ever been attached to this project, and shipping unverified macOS window behaviour to fix a paper cut would be trading a known small wrong for an unknown one.

## What this does not change

- Every other preference stays exactly where it was. This ADR is an exception with a stated boundary, not a licence to put settings anywhere — the boundary is the ownership question above, and `close_to_tray` sitting in `config.json` alongside it is the worked example of the *other* side of the line.
- Nothing about what the server does, or about sync semantics (`CONTEXT.md`'s **Sync**). This phase only changes how long the process lives.
- ADR-0009's laptop-only framing. Running while logged out is a Windows Service / `launchd` daemon and is still out of scope.
