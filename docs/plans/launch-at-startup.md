# Launch at startup, and staying alive — Windows first

**Status:** phases 1 and 2 **built** 2026-07-30 as v0.19.7 (code complete, GUI-unverified — see `docs/records/user_test.md` § v0.19.7). *Partly exercised 2026-09-23 by v0.30.2's installed-build run (`user_test.md` § v0.30.2): the Run value, its `--minimized` registration, Task Manager's disable surviving a reinstall, and a real uninstall removing both. A login that actually starts Tesseract hidden has still never been observed.* Phase 3 (macOS) not started. Decisions reviewed and settled 2026-07-29; D17 revised at build time, §6's top risk corrected — both marked inline below.
**Depends on:** v0.10 (the local REST server this exists to keep reachable), ADR-0009 (laptop-only backend), ADR-0018 (auto-update — it moves the binary this feature points at), ADR-0019 (macOS CI build — phase 3 cannot ship without it)
**Numbering:** **phases 1 and 2 shipped together as v0.19.7.** (Written as v0.19.6; by build time that number was already taken by the in-flight mean-centred-Sync work, which was in the tree unreleased when this plan was drafted.) They only solve the problem together — autostart alone is undone by the first ✕, and the tray alone still needs someone to open the app once a day. Phase 3 (macOS) is its own release, whenever a signed build exists. Version-agnostic filename, like `auto-update.md` and `ios-eas-lane.md`.

---

## 1. Goal

The desktop app starts with the machine and stays running, so the phone can sync without anyone remembering to open — or avoid closing — a laptop app.

This is not a convenience feature. Since v0.10 the desktop app **is** the backend (ADR-0009): the mobile client talks to `127.0.0.1:7414` over Tailscale/LAN, and that server exists only while the desktop app is running. Every capture made while the laptop app is closed sits in the phone's queue. v0.19.3 built a status dot to make that backlog visible; this phase attacks the two causes.

They are genuinely two, and the first draft of this plan only addressed one:

- **"I never opened it."** → launch at login.
- **"I closed the window at lunch."** → close to tray, keep running.

Shipping the first without the second gives you an app that is reliably running until the first time someone presses ✕, which is most days. So the tray is in scope, not deferred.

**Exit criteria**

1. A switch in Settings turns "start Tesseract when I log in" on and off, effective at the OS level immediately — no restart, no installer re-run.
2. That switch reflects the **actual** OS state when Settings opens, including changes made outside the app.
3. A second switch makes ✕ close to the system tray instead of quitting. The REST server, the job drain and the model slots keep running.
4. There is always an obvious way to bring the window back, and an obvious way to actually quit.
5. A third switch, meaningful only alongside (1), starts the app straight into the tray at login instead of showing the window.
6. Windows first; the same three switches work on macOS with no UI change and no second frontend code path.

---

## 2. Scope

**In**

- A **tray icon** with a menu (Open / Quit) — the prerequisite that makes everything else honest.
- `close_to_tray`: ✕ hides instead of quitting.
- `tauri-plugin-autostart`, its capability permission, and a `--minimized` launch argument.
- `start_minimized`: the login launch goes straight to the tray.
- A startup self-heal for the recorded executable path, and the Windows uninstaller cleanup.
- `tauri-plugin-single-instance` — see D13; autostart is what makes it necessary.

**Out**

- Running while logged out, or waking the machine. That is a Windows Service / `launchd` daemon, and it contradicts ADR-0009's laptop-only framing.
- A headless mode that serves without a window at all. Different architecture; ADR-0009 chose "the app is the backend", not "a service is the backend".
- Any change to what the server *does*, or to sync semantics. This phase only changes how long the process lives.
- Linux. No packaging story exists for it in this repo.

---

## 3. Decisions

### The tray (phase 1)

| # | Decision | Why |
|---|---|---|
| **D1** | **Build the tray icon in this phase**, not a later one | Every other decision here degrades without it. Close-to-tray with no tray icon is an unkillable invisible process; start-minimized with no tray icon is worse. The first draft of this plan deferred it and ended up with a feature whose own risk table said it only half worked. |
| **D2** | **✕ closes to tray behind a toggle, default OFF** | An app that doesn't quit when you tell it to quit is user-hostile, and it is *especially* hostile as a silent default on first launch after an update. Default off means the behaviour only ever appears because someone asked for it. |
| **D2b** | **The choice is offered during vault setup** — a checkbox on `screens/FirstRun.tsx`, beside the folder picker | Settled 2026-07-29. Default-off's real cost is discoverability: the switch sits in Settings → Phone sync, and nobody visits Settings to solve a problem they don't know they have. First-run is the one moment the user is already making setup decisions, so the choice is *presented* rather than *hidden behind a default*. Still ships off unless ticked — this changes where the question is asked, not what happens if it isn't answered. **Two caveats, both real:** (a) an existing Vault never sees FirstRun, so for every current install the Settings switch remains the only path; (b) at first-run, Phone sync isn't enabled yet (`server_enabled` defaults false), so "keep running so your phone can sync" is describing a feature the user hasn't set up. Suggested resolution, small enough to fold in: offer it at FirstRun **and** the first time Phone sync is enabled, whichever comes first, once — reusing `close_to_tray_notice_shown`'s pattern. Flagged rather than assumed; if the second half is unwanted, the FirstRun checkbox alone is still a strict improvement. |
| **D3** | The tray menu has **Open and Quit, minimum**, and Quit really quits | Without an explicit Quit there is no way to exit an app in close-to-tray mode except Task Manager. Left-click on the tray icon restores the window (Windows convention); the menu is right-click. |
| **D4** | **A one-time notification the first time ✕ hides the window** | "Tesseract is still running — it's in the tray, so your phone can still sync." Fires once, ever. This is the single cheapest thing that prevents "where did my app go", and every app that skips it generates the same support question. Track with a `close_to_tray_notice_shown` config bool. |
| **D5** | Quitting from the tray menu runs the **same shutdown path** as closing the window does today | The model subprocesses (`kill_on_drop`), the REST server and the mDNS daemon all currently get torn down on app exit. A second exit route that skips any of that recreates the orphan-process problem v0.19.5 just fixed — see KNOWN_ISSUES §v0.19.5 for what twelve leaked `llama-server` processes look like. |

### Launch at startup (phase 2)

| # | Decision | Why |
|---|---|---|
| **D6** | Use **`tauri-plugin-autostart` v2** (official), not a hand-rolled registry write | It wraps the `auto-launch` crate, which already knows the per-OS mechanism (HKCU `Run` key, `LaunchAgent` plist, XDG autostart). Hand-rolling means owning three platform quirks to save one dependency, maintained by the same people as the updater and process plugins already in `Cargo.toml`. |
| **D7** | **`launch_at_startup` is NOT a `VaultConfig` field. The OS is the source of truth**; Settings reads `isEnabled()` on mount | Deliberately breaks this repo's "every toggle is a config.json field" convention, for two reasons. (a) **Drift is guaranteed:** Windows Task Manager → Startup apps and macOS System Settings → Login Items both flip this behind the app's back, with no event to observe. A mirrored bool would confidently display the wrong state. (b) **It isn't a Vault preference.** `config.json` lives beside the Vault path and travels with it; opening the same Vault on a second machine would carry a startup claim that machine never made. |
| **D8** | **`close_to_tray` and `start_minimized` ARE `VaultConfig` fields** | D7's reasoning is about *OS state*, not about every preference — the line is: **OS state lives in the OS; app behaviour lives in `config.json`.** Nothing outside Tesseract can change what ✕ does, so there is nothing to drift against. And a Vault carried to a second machine inheriting "✕ minimises" is harmless, unlike inheriting a startup registration that machine never made. Stating the rule this way keeps D7 from reading as a precedent for putting settings anywhere. **Accepted 2026-07-29; D7+D8 become ADR-0026** so the exception is settled rather than re-derived — or wrongly cited as precedent — next session. |
| **D9** | `start_minimized` is **visible but disabled** when autostart is off — indented under it, with a reason — not hidden | A control that vanishes reads as a feature the app lost, and it makes the two switches' relationship invisible right when the user is deciding about both. Disabled-with-reason teaches; hidden hides. |
| **D10** | Name it for what it does: **"Start hidden in the tray"**, not "start minimized" | Once a tray exists, "minimized" is ambiguous — taskbar or tray? The mechanism passes `--minimized` (the plugin's convention) but the *label* should say tray, because that's where the window goes. |
| **D11** | **Dev builds never register autostart.** The switch is disabled with a reason under `#[cfg(debug_assertions)]` | Otherwise flipping it during `bun run dev` writes a Run key pointing at `target\debug\desktop.exe`, which then launches a dev build every login, against whatever Vault `config.json` names, until someone finds the registry entry. Uninstalling the real app wouldn't remove it. |
| **D12** | **Self-heal the recorded path on launch** | ADR-0018's updater replaces the binary via the NSIS installer. Same install dir in the normal case, but a per-user → per-machine install (or a manual move) leaves a Run key pointing at a path that no longer exists — and it fails *silently at boot*, the one place nobody is watching. On startup: if `is_enabled()`, compare the registered target against `current_exe()`; if they differ, re-register. Compatible with D7 — it corrects a stale *path*, it never re-enables something the user turned off. |
| **D13** | **Wire `tauri-plugin-single-instance` in this phase** | Nothing enforces single-instance today. Autostart turns "one from login, one double-clicked" from rare into routine, and two processes on one SQLite file — each running `sweep_orphans` and killing the other's model subprocesses (KNOWN_ISSUES §v0.19.5) — is a real hazard this feature creates. The second instance should focus the first window and exit, which is also the correct answer to "I double-clicked the icon and nothing happened" once the app is already in the tray. |
| **D14** | Windows uninstall removes the Run key via an **NSIS uninstall hook** | `tauri.conf.json` supports `bundle.windows.nsis.installerHooks`. Without it, uninstalling leaves an entry pointing at a deleted binary — an error dialog at every login on a machine that no longer has the app. | **v0.30.2 amendment (ADR-0026 § Amendment):** Tauri's template also deletes the Run value on every non-update uninstall, so "Uninstall before installing" switched autostart off on every manual upgrade. A `NSIS_HOOK_PREUNINSTALL` now hands an effectively-on entry across the reinstall as a one-shot marker.

### macOS (phase 3)

| # | Decision | Why |
|---|---|---|
| **D15** | macOS autostart uses **`MacosLauncher::LaunchAgent`**, not the AppleScript login item | The AppleScript path drives System Events and needs an automation permission prompt the first time — a terrible thing to hit when the user just clicked a switch. A `LaunchAgent` plist in `~/Library/LaunchAgents/` is declarative and needs no permission. Cost: it does not appear in System Settings → Login Items where a macOS user looks, so the in-app switch becomes the only place it's visible. |
| **D16** | Ship **Windows alone first**, with the macOS arm compiled but unverified | Phase 3's blocker isn't code — the plugin calls are identical — it's that an unsigned/un-notarized `.app` in a LaunchAgent gets stopped by Gatekeeper at login. That is ADR-0019 territory and no macOS machine has been attached to this project. One verified platform beats two that are "code complete". |
| **D17** | ~~On macOS, ✕ hiding the window is **the platform default**, so `close_to_tray` means something slightly different there~~ → **revised 2026-07-30: `close_to_tray` is a Windows-only switch.** | macOS apps already survive their last window closing; the Dock icon stays and ⌘Q is the real quit. So on macOS the switch would be explaining the operating system to its own users, and D4's notification would be noise. **Settled before build** (it decides whether the control is conditional in the UI, which is far easier to get right now than to retrofit): the row is simply **not rendered** on macOS — `lib/platform.ts`'s `supportsCloseToTray` gates both the Settings row and D2b's FirstRun switch. The **Rust side is deliberately not `#[cfg]`-gated**: `should_hide_on_close` reads the config bool wherever it runs, so there is one code path and phase 3 is free to decide what sets it on macOS without touching the close handler. **Accepted gap:** until phase 3 the flag stays false on macOS, so ✕ *quits* there — less native than Windows now is, not more. Deliberate under D16; shipping unverified macOS window behaviour to fix a paper cut trades a known small wrong for an unknown one. Recorded in ADR-0026. |

---

## 4. Work breakdown

### Phase 1 — Tray + close to tray

1. **Tray icon.** Tauri v2 `TrayIconBuilder` in `lib.rs`'s `setup`; needs the `tray-icon` Cargo feature and an icon asset (reuse the app icon). Menu: Open, Quit. Left-click restores.
2. **`close_to_tray`** in `VaultConfig` (+ `SettingsPatch`), default `false`. Intercept the window close-requested event: if on, `prevent_close()` + `hide()`; if off, current behaviour unchanged.
3. **`close_to_tray_notice_shown`** in `VaultConfig`, and the one-time notification (D4).
4. **Quit path** (D5) — confirm it runs the same teardown as today's exit.
5. **Settings rows** in `PhoneSyncSection` — that is the section whose feature dies when the app isn't running.
6. **FirstRun checkbox** (D2b) — `screens/FirstRun.tsx`, beside the folder picker. `choose_vault` writes the Vault's initial `config.json`, so the value has to reach it: either extend that command or write it immediately after via `update_settings`. Prefer the latter — `choose_vault` has enough jobs.

### Phase 2 — Launch at startup (Windows)

*Ships in the same release as phase 1 (v0.19.7); split here only because it is a separable body of work.*

7. **Deps.** `tauri-plugin-autostart = "2"` and `tauri-plugin-single-instance = "2"` in `Cargo.toml`; `@tauri-apps/plugin-autostart` in `package.json` (**`bun add`**, never npm).
8. **Register both plugins** in `lib.rs`'s builder chain beside updater/process, gated `#[cfg(desktop)]` the same way. Autostart args: `Some(vec!["--minimized"])`. Launcher: `MacosLauncher::LaunchAgent` — set it now so phase 3 is a verification pass, not a code change.
9. **Capability.** Add `"autostart:default"` to `capabilities/default.json`. Without it the frontend calls fail at *runtime*, not at build — hence the config test in §7.
10. **`--minimized` handling** in `setup`: parse `std::env::args()`; if present **and** `start_minimized` is on, start hidden to tray. Prefer `visible: false` in `tauri.conf.json` + a conditional `show()` if that avoids a flash of window.
11. **Settings rows:** "Start Tesseract when I log in", and indented beneath it "Start hidden in the tray" (D9/D10).
12. **Frontend wiring** — `isEnabled`/`enable`/`disable` straight from `@tauri-apps/plugin-autostart`; **no `api.ts` command and no `VaultConfig` field for this one** (D7). `close_to_tray`/`start_minimized` go through the existing `update_settings` path (D8). Refetch `isEnabled()` on section mount so an external change is picked up.
13. **Self-heal** (D12) in the same startup task that runs `sweep_orphans`.
14. **NSIS uninstall hook** (D14).
15. **Docs, same session:** ROADMAP §v0.19.7, KNOWN_ISSUES §v0.19.7 (the risks in §6, including the `StartupApproved` caveat), `docs/records/user_test.md` §v0.19.7, and **ADR-0026** for D7+D8 — the OS-state-vs-app-behaviour line, settled 2026-07-29. Number 0026 is next free; **0021 stays reserved** for v0.17's unbuilt ink overlay.

### Phase 3 — macOS

> **2026-12-25:** a MacBook is available now, so this phase can start. It is step 5 of
> [macos-port.md](macos-port.md) (the menu bar and close button are step 4). Test the locally built app
> first; item 18's notarized build is still a paid step the user declined (ADR-0019).

16. Verify the LaunchAgent plist lands at `~/Library/LaunchAgents/com.v3sper.tesseract.plist` and that its `Program` path survives the app being dragged to `/Applications` after first run.
17. Menu bar item behaviour, and whether `close_to_tray` should be Windows-only (D17).
18. Gatekeeper: confirm a signed + notarized build actually launches from the LaunchAgent at login. **This is the phase-3 exit criterion.**

---

## 5. Schema / config / API changes

No migration, no `objects` column, no REST endpoint.

`VaultConfig` + `SettingsPatch` gain three additive fields, all defaulting to today's behaviour so old configs upgrade in place (the same pattern as `fetch_link_previews` and `suggest_tags_for_filed`):

| Field | Default | Note |
|---|---|---|
| `close_to_tray` | `false` | D2 — off means ✕ quits, exactly as now |
| `start_minimized` | `false` | inert unless autostart is on |
| `close_to_tray_notice_shown` | `false` | D4's one-time flag, not user-facing |

`launch_at_startup` is deliberately **absent** (D7). Its state lives in `HKCU\Software\Microsoft\Windows\CurrentVersion\Run\Tesseract` on Windows and `~/Library/LaunchAgents/com.v3sper.tesseract.plist` on macOS.

---

## 6. Risks

| Risk | Severity | Note |
|---|---|---|
| ~~**Windows' `StartupApproved` flag is invisible to the plugin**~~ **— corrected 2026-07-30: it isn't** | ⚪ Not a risk | The premise was wrong. `auto-launch` **0.5.0** (what `tauri-plugin-autostart` 2.5.1 pins) reads the flag: `is_enabled()` returns `al_enabled && task_manager_enabled`, and `enable()` writes the approving blob to `...\Explorer\StartupApproved\Run` alongside the Run key. So a Task Manager disable makes the switch read **off**, which is correct, and the probe this row declined to build stays unbuilt for a better reason than cost. Two things carried forward: the uninstall hook (D14) must delete **both** values, not just the Run key — it does; and `docs/records/user_test.md` § v0.19.7 step 13 still checks this by hand, because it is inferred from the crate source rather than observed. |
| **`auto-launch` writes the Run value unquoted** | 🟡 Latent, found while reading the crate | `format!("{} {}", app_path, args.join(" "))` — no quotes. A path with spaces yields `C:\Program Files\...\Tesseract.exe --minimized`, which only works via CreateProcess' successive-interpretation heuristic. Tauri's NSIS bundle installs per-user to `%LOCALAPPDATA%\Tesseract`, so it doesn't bite today; a per-machine install into `C:\Program Files` is the trigger, and it fails silently at boot. Not fixable in our code — upstream change or a hand-rolled registry write. |
| **Windows hides new tray icons in the overflow chevron** | 🟠 Will happen to the first user, every time | A fresh tray icon is not pinned to the taskbar by default — it's behind the `^`. So "close to tray" looks exactly like "the app vanished" until the user goes looking. D4's one-time notification is the mitigation and it is why that decision is not optional. |
| **An unquittable app** | 🟠 Mitigated by D3 | Close-to-tray with no visible icon and no Quit is a Task Manager job. Both halves must land in the same phase as the toggle. |
| **Two Tesseracts on one SQLite file** | 🟠 Mitigated by D13 | Pre-existing, but autostart makes it routine rather than rare, and two `sweep_orphans` calls will kill each other's model subprocesses. |
| **A second exit route that skips teardown** | 🟠 Mitigated by D5 | v0.19.5 exists because leaked `llama-server` processes accumulated one per launch. The tray's Quit must not become a second way to leak them. |
| **Stale path after an update or reinstall** | 🟠 Mitigated by D12 | Fails at boot, where nobody is looking. The self-heal can't fix a path that broke while the app wasn't running. |
| **Unsigned macOS build blocked by Gatekeeper at login** | 🟠 Phase 3 blocker | Precisely why D16 splits the platforms. |
| **A dev build registering itself** | 🟡 Mitigated by D11 | Annoying to diagnose: a second Tesseract launching at login against the real Vault, from `target\debug`. |
| **Always-running changes the RAM story** | 🟡 Worth watching | ADR-0009's budget assumes model slots load per batch and unload on idle, which is unchanged — but the *base* process now sits resident all day rather than for a work session. Worth measuring idle RSS once before calling this done. |

---

## 7. Verification

Unit tests buy little here — the interesting behaviour is all OS state and window events. Three worth having:

- The capability grants the autostart permissions (a config assertion; catches a silent runtime denial).
- The `--minimized` argument parse, factored into a pure function testable without a window.
- `close_to_tray` + `start_minimized` round-trip through `update_settings` and default correctly on a config written before this phase.

Everything else is manual, in `docs/records/user_test.md` §v0.19.7:

1. **Tray exists.** Icon appears; left-click restores; right-click → Open/Quit both work.
2. **Close-to-tray off (default):** ✕ quits, exactly as today. `http://127.0.0.1:7414/health` stops answering.
3. **Close-to-tray on:** ✕ hides; the one-time notification appears **once**; `/health` still answers; capture on the phone and confirm it syncs with the window closed.
4. **Quit from the tray** → no `llama-server` survives (`Get-Process llama-server` → nothing). This is the v0.19.5 regression check.
5. **Autostart on** → `HKCU\...\Run` gains a `Tesseract` value pointing at the installed exe with `--minimized`.
6. **Reboot** with "start hidden in the tray" **off** → window appears. **On** → only the tray icon, and `/health` answers without touching the window.
7. Capture on the phone while the laptop sits at the login screen; log in; confirm it syncs with no interaction.
8. **Autostart off** → registry value gone; reboot → no launch.
9. Disable it from Task Manager → Startup apps, reopen Settings → **record what the switch shows.** This is the `StartupApproved` case, and the answer decides whether the probe gets built.
10. **Double-click the icon while already running in the tray** → the existing window focuses; no second process (D13).
11. Uninstall with autostart on → no Run key survives.
12. `bun run dev` → the autostart switch is disabled with a reason, and no registry write occurs.
