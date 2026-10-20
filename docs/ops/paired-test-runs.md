# Paired test runs: a test desktop and a test phone app, driven by an agent

How the 2026-09-23 → 2026-09-30 runs worked `user_test.md` and `mobile_test.md` through without
touching the real install, and the rules that came out of them. For the desktop's own release
and install steps see `run.md` / `local_release.md`; for screenshots, `visual-tests.md`.

## The setup

### v0.32 Stage B transport test

The test desktop serves iroh on UDP `serverPort` 7415 from its test `config.json`. Check the
actual bound port in Settings: if 7415 is occupied, iroh retries on a free UDP port and the
pairing QR carries that port. There is no TCP `/health` endpoint, so `curl` is useful only to
confirm that old `http://<lan-ip>:7414/health` and tailnet URLs fail to connect.

The test executable is run directly. The installer adds no rule in v0.32, and approving a
phone asks nothing about the firewall. On the tested network, direct sync worked even with
the test executable's allow rules disabled (device runs r7f and r12). Settings → Phone sync →
Direct connections keeps optional **Allow** for a faster first sync after the phone app opens;
it adds a private-network UDP rule for the exact test `desktop.exe` path after UAC. If a run
needs a rule, use the test executable's path, not the installed app's rule. Restore each test
rule to its prior state after the run.

Windows writes `Query User` block rules for a new executable as soon as its firewall pop-up
appears. **Allow** or **Cancel** only flips those rules; neither leaves a no-rule executable.
Do not treat a dismissed pop-up as a clean no-rule case. Record the exact program path, rule
names and enabled states before changing them.

For API checks, show a fresh Pairing Code in the test desktop, then run
`pwsh scripts/api-smoke.ps1 -EndpointId <desktop-key> -Code <pairing-code> -Addr <ip:port>`.
The script runs `apps/desktop/src-tauri/examples/iroh_smoke.rs` with `cargo run`; approve its
`api-smoke` Device on the desktop after comparing the short codes. Use `-Relay <url>` if needed.
The example Disconnects that Device when it finishes. `-KeepDevice -KeyFile <path>` preserves
its key for a later `-Token <token>` run; do not use a token without its matching key.

A Stage B phone test APK always uses iroh. There is no `EXPO_PUBLIC_IROH_PROTO` switch.
Run `apps/mobile/modules/iroh-transport/build-rust.sh` in the WSL scratch clone before Gradle
(`tmp/wsl-v032b-build.sh` did this on 2026-10-19: native build, A2 alignment and merged manifest
checked; `mobile_test.md` § v0.32 Stage B). CI's `android-apk` action runs the same script but no
hosted run has proved it. Device runs r7–r15 checked live pairing, direct and relay paths,
key binding and re-pairing; the full
desktop and phone checklists remain open.

**Desktop: "TesseractTest", never installed.**

- Build a runnable exe with its own identity and target folder, and run it straight from there:
  `bunx tauri build --no-bundle --config <override.json>` from `apps/desktop`, with
  `CARGO_TARGET_DIR` set to a separate folder (e.g. `D:\cargo-target-v031test`; ~1 min warm,
  ~10 min cold). The override sets `productName` "TesseractTest", its own `identifier`, no updater
  artifacts (an updater endpoint must be `https://` or the app panics at startup), and
  `app.windows[0].additionalBrowserArgs = "--remote-debugging-port=9333"`.
- **Never run the installer for a test build.** Tauri's installer and uninstaller kill every
  running `desktop.exe` by name, silently under `/S`, including the real Tesseract (KNOWN_ISSUES
  § v0.30.2; the fix is renaming `mainBinaryName`, a decision still open).
- Seed `%APPDATA%\<test identifier>\config.json`: its own Vault (a `VACUUM INTO` copy of the real
  database with `DELETE FROM devices`), `serverPort` 7415 so the real app keeps 7414.
- **Never let it share the real `ai` folder.** At startup `models_host::supervisor::sweep_orphans`
  kills every process whose exe path equals that folder's server, i.e. the real app's
  `llama-server`. Give it a folder of NTFS hard links to the real model files instead (same
  volume, no disk cost; deleting a link leaves the original). The same sweep kills any
  `whisper-server` you started from the test folder yourself, so don't restart the test desktop
  while a measurement uses it.
- Drive the WebView with Node (not Bun: Bun's WebSocket times out on `connectOverCDP`) and
  playwright-core from the root `node_modules/.bun/playwright-core@*/`. IPC is
  `window.__TAURI_INTERNALS__.invoke(cmd, args)`.
  - Paste: dispatch a synthetic `ClipboardEvent("paste")` with its own `DataTransfer`, so the OS
    clipboard is never touched.
  - Right-click: dispatch a `contextmenu` MouseEvent on the element.
  - Mouse coordinates are CSS pixels. The board culls off-screen cards, so press "Fit all" before
    looking a card up.
  - **Never `.remove()` DOM nodes React owns** (a toast): it blanked the app until a reload.
- Read the test Vault's database with `bun:sqlite` **read-only**. bun can't load `vec0`, so
  anything that joins `object_embeddings_text` must use its shadow table
  `object_embeddings_text_rowids` (`id`, `chunk_id`, `chunk_offset`) and read vectors from
  `object_embeddings_text_vector_chunks00`.

**Phone: "Tesseract Test" (`com.v3sper.tesseract.test`), debug-signed, no OTA.**

- The APK builds only in WSL (Ubuntu-24.04); an agent's sandbox can't call `wsl`, so the user runs
  the script in their own terminal. Build in a scratch clone (e.g. `~/tesseract-v031test`), never
  in `~/tesseract`: check out a base commit that exists in WSL, `git apply --binary` a patch made
  on Windows with `git diff --binary <base> HEAD`, then sed the identity: `applicationId`
  `com.v3sper.tesseract.test` and `app_name` "Tesseract Test". Since v0.32.2 the app has no
  `expo-updates`, so there is no OTA flag to turn off; a base older than v0.32.2 still needs
  `expo.modules.updates.ENABLED` set false, or OTA replaces the branch's JS with the production
  bundle. It installs beside the real app. Check the patch applies first with a throwaway index:
  `GIT_INDEX_FILE=<tmp> git read-tree <base>` then `git apply --check --cached <patch>`.
- `git clean -fd` in the scratch clone keeps `node_modules` and the gradle caches (ignored), so a
  rebuild is minutes, but it also means a previous run's install is still there: verify installed
  versions by reading `apps/mobile/node_modules/<pkg>/package.json` directly
  (`require.resolve('<pkg>/package.json')` fails for packages whose `exports` hide it, whisper.rn
  among them).
- When the build changes dependencies, run `bun install` without `--frozen-lockfile` and copy the
  regenerated `bun.lock` back to be committed with the change.
- Pairing needs the user to scan the desktop's QR; there is no manual entry.
- Release builds strip `console`, so logcat has no JS logs (the share path logs through
  `shareLog`, tag `TesseractShare`).
- When Git Bash passes a Windows path to WSL, set `MSYS_NO_PATHCONV=1` for that invocation so
  MSYS does not rewrite the path before WSL receives it.

## Phone safety rules (mandatory; learned the hard way)

The phone is the user's own, in daily use, while ADB is attached.

1. **2026-09-29: a scripted tap landed on a WhatsApp heads-up notification that slid in at that
   moment and opened a private chat** (~20 s on screen; nothing typed or sent; its messages were
   probably marked read). Since then, before **every** tap, swipe, text or key event:
   - `dumpsys window` → `mCurrentFocus` and `dumpsys activity activities` →
     `topResumedActivity` must both be the test app;
   - no notification may have been posted in the last ~10–12 s (compare post times from
     `dumpsys notification --noredact` with the phone's clock; read times and package names only,
     never notification text). Some apps (e.g. a screen-filter app) re-post a silent notification
     every few seconds, which blocks the gate; wait rather than relax it;
   - tap only coordinates from a `uiautomator dump` taken seconds before, on a node whose package
     is the test app; `input text` only into a focused test-app field.
2. **If the user is using the phone (any other app in front, the shade open, "could not get idle
   state" from `uiautomator` because a video plays), send nothing and wait.** Poll every 60 s; give
   up after ~10 minutes and report.
3. **Never try to dismiss or bypass the lock screen** (`wm dismiss-keyguard` and the like). On
   2026-09-29 an agent tried it after waking a dozing screen; the permission check refused it.
   If the screen locks, stop and wait for the user.
4. Launch the test app only with an explicit component
   (`monkey -p com.v3sper.tesseract.test -c android.intent.category.LAUNCHER 1`), never a deep
   link (it could open the real app).
5. Screenshots only while the test app is in front: `adb exec-out screencap -p > file.png` from
   Git Bash (PowerShell redirection corrupts the bytes). `screencap` renders a camera preview
   black.
   Check that `com.v3sper.tesseract.test` is foreground before **every UI dump** too. A dump
   taken while another app was in front captured its private screen on 2026-10-19; that file
   was deleted. Do not dump or retain another app's UI.
6. Restore anything changed for the run (e.g. `settings put system screen_off_timeout 300000`)
   and leave with HOME only if the test app is in front.
7. **Sound is an input too** (2026-09-30). Playing a memo takes audio focus: it paused the
   user's Spotify, and once ran while they were on a call. Before any playback or TTS check say
   that sound is coming, and stop at once when the user says they are on a call; don't send a
   second tap to pause, the clip ends by itself.
8. **`uiautomator dump` goes stale while anything animates** (a memo's progress bar): it fails
   with "could not get idle state" and the file pulled is the previous dump. Read playback state
   from a screenshot or `dumpsys audio`, and tap by coordinates taken from a dump made while the
   layout was the same and nothing was playing.
9. Test files left on the phone (`/sdcard/Pictures/V031Test/`, `/sdcard/Music/V031Test/`,
   `/sdcard/Download/`) are deleted only with the user's say-so.

A ready-made gate script from the 2026-09-29 runs (`safe.ps1`) lived in that job's scratch
folder; rewrite it from rule 1 if it is gone.

## Other traps

- A PowerShell function named `Adb` shadows `adb.exe` and recurses; call `adb.exe`.
- PowerShell variables are case-insensitive: `$h` silently overwrote `$H`.
- `tauri build` can rewrite `src-tauri/Cargo.toml`'s line endings; check `git diff` after.
- A new `.ps1` with non-ASCII text fails the repo's BOM test; run `bun run test:ts` after adding
  one.
- Run `scripts/test-installer-hooks.ps1` with
  `pwsh -NoProfile -ExecutionPolicy Bypass -File scripts/test-installer-hooks.ps1`.
  Windows PowerShell refuses the unsigned script.
- A phone on AC power is not USB-powered. For an awake device run use
  `adb shell svc power stayon true`, then restore
  `adb shell settings put global stay_on_while_plugged_in 0` when done.
- A T3 crash cancels its running children. Before resuming a device run, check each child task's
  status and the live device state: test desktop PIDs and executable paths, phone Wi-Fi and
  foreground app, and `stay_on_while_plugged_in`. Do not infer those states from the last report.
- Cancel every device-run child task when its run ends. After a Claude or Codex usage-limit
  reset, T3 may restart an interrupted child with a stale brief. On 2026-10-20 an old
  2026-10-19 child closed the test desktop, started a scratch desktop and asked to pair a
  smoke device; the owner declined. After a reset, check for unexpected `desktop.exe`, CDP
  and ADB activity before trusting the device or desktop state.
- A PC restart stops the test desktop. Relaunch the same executable to keep its key and Vault.
  If ADB over USB disappears, use a data-capable cable, set USB mode to File transfer and
  allow USB debugging again.
- A third `scripts/api-smoke.ps1` run against the same Vault can fail at the tag step with
  `expected one new tag, 98 -> 98`. Earlier runs leave the tag. Use a fresh Vault or inspect
  that tag state before treating the failure as an app defect.
- `whisper-server`'s `verbose_json` response format runs an extra language-detection encode per
  request and doubles the time; use `json` or `srt` when measuring.
- Speech for memo tests: Windows TTS (`System.Speech`) to WAV, ffmpeg to m4a/opus, push to
  `/sdcard/Music/<dir>/`, then `MEDIA_SCANNER_SCAN_FILE`, and share it from the Files app. A shell
  `am start --grant-read-uri-permission` can't grant a `content://media/` URI.
