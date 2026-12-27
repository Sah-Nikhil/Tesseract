# Run — command reference (desktop + mobile)

Every command needed to install, run, build, and test Tesseract. This is the "just tell me the command" doc — for *what to click and check once it's running*, see [`docs/records/user_test.md`](../records/user_test.md) (desktop) and [`docs/records/mobile_test.md`](../records/mobile_test.md) (mobile).

---

**On a Mac?** Read [§ 0b](#0b-on-a-mac-apple-silicon) first. The `bun run …` commands below are the same there; the
PowerShell ones are for Windows.

---

## 0. Prerequisites (one-time, both apps)

| Tool | Check it's there | If missing |
|---|---|---|
| **Bun** ≥ 1.3 | `bun --version` | https://bun.sh |
| **Rust** (stable, MSVC) | `cargo --version` | https://rustup.rs |
| **WebView2** | ships with Windows 11 | https://developer.microsoft.com/microsoft-edge/webview2 |
| **MSVC build tools** | needed by Rust on Windows | "Desktop development with C++" in Visual Studio Build Tools |
| **CMake** (v0.36.1, ADR-0056) | `& $env:CMAKE --version` | libopus is compiled from source by every desktop build, cargo test and clippy included. Use the CMake that ships with Visual Studio Build Tools: set the user environment variable `CMAKE` once, then open a new terminal (below) |

**CMake for libopus (v0.36.1).** The desktop decodes WhatsApp's Opus notes with libopus, which
`opusic-sys` builds with CMake. Without it every `cargo` command on the desktop crate fails with
a CMake error. Visual Studio Build Tools already carries one (3.31.6 when this was written); point
the `CMAKE` user variable at it, once:

```powershell
[Environment]::SetEnvironmentVariable('CMAKE', 'C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\Common7\IDE\CommonExtensions\Microsoft\CMake\CMake\bin\cmake.exe', 'User')
```

An already-open terminal (or agent shell) doesn't see it; set `$env:CMAKE` to the same path in
that session instead. GitHub's Windows and macOS runners have CMake on `PATH` already.

**The Hindi speech engine (v0.40).** `bun run dev` works without it, and Whisper then writes Hindi
memos. To have it in a dev or test build, compile it once, from the repo root:

```powershell
bun scripts/build-speech-server.ts          # both exes, about four minutes
bun scripts/build-speech-server.ts avx2     # only the one a processor with AVX2 uses
```

It needs the CMake above, Visual Studio's C++ tools and the network. The exes land in
`apps/desktop/src-tauri/resources/bin/`; run it again after changing
`apps/desktop/native/speech-server`. The sources are unpacked in the temp folder and deleted
afterwards. While working on the engine, set `SPEECH_SERVER_BUILD_DIR` to a short folder **outside
the repository** to keep them, which makes a rebuild take seconds. Close the app first if it is using
the engine: Windows won't replace a running exe.

Mobile-only, in addition to the above:

| Tool | Check it's there | If missing |
|---|---|---|
| **Android Studio + SDK** | `%LOCALAPPDATA%\Android\Sdk` exists | https://developer.android.com/studio |
| **A physical Android device** (recommended) or an emulator | `adb devices` lists one | Enable USB debugging in Developer Options; emulator via Android Studio's Device Manager |
| **Java 17** (Android Gradle Plugin requirement) | `java -version` | Bundled with Android Studio, or install separately |

**If `cargo` is "not recognized":** Rust is installed but not on this shell's PATH — open a new terminal, or for the current session (PowerShell):
```powershell
$env:Path = "$env:USERPROFILE\.cargo\bin;$env:Path"
```

---

## 0b. On a Mac (Apple Silicon)

Needs macOS 13.3 or later and about 40 GB free. There is no Intel build (ADR-0019).

| Tool | Check it's there | If missing |
|---|---|---|
| **Apple's command line tools** | `xcode-select -p` | `xcode-select --install`; full Xcode isn't needed |
| **Homebrew** | `brew --version` | https://brew.sh |
| **CMake** | `cmake --version` | `brew install cmake`. libopus and `whisper-server` are compiled with it; the `CMAKE` variable in § 0 is only for Windows |
| **Node** | `node --version` | `brew install node`. bun doesn't replace it here: the root `postinstall` script and jest both call `node`, so without it `bun install` and the phone tests fail |
| **Rust** | `cargo --version` | https://rustup.rs. The version comes from `rust-toolchain.toml` |
| **Bun** ≥ 1.3 | `bun --version` and `bunx --version` | https://bun.sh |

**Keep the checkout, the Vault and the models out of Documents, Desktop and any folder iCloud syncs.** iCloud uploaded
gigabytes of build files and turned files inside `.git` into online-only placeholders.

```bash
bun install --frozen-lockfile
bun run whisper:macos      # compile whisper-server once, so a development build finds it
bun run dev                # uses the real app's data; see below for a separate test app
bun run typecheck && bun run lint && bun run test
bun run build:macos        # the .app and the .dmg, ad-hoc signed
```

- **`whisper:macos`** downloads whisper.cpp's pinned source into `tmp/whisper-server-macos` and writes
  `apps/desktop/src-tauri/binaries/whisper-server-aarch64-apple-darwin` (gitignored). `build:macos` runs it too.
- **`build:macos`** writes to `apps/desktop/src-tauri/target/aarch64-apple-darwin/release/bundle/` (`macos/Tesseract.app`,
  `dmg/`). It makes no updater files; those need the release key. Install from the `.dmg` into `/Applications` before
  turning on launch at login.
- **A separate test app**, with its own data folder, so the real Vault is never touched:

  ```bash
  bun --cwd=apps/desktop run tauri dev \
    --config '{"identifier":"com.v3sper.tesseract.test","productName":"TesseractTest"}'
  ```

- **Where things are:** settings and AI models in `~/Library/Application Support/com.v3sper.tesseract/` (`.test` for the
  test app). The Vault is where you put it. The `com.v3sper.tesseract.vault` folder beside it is not a Vault: it only
  records where yours is.
- **AI setup** is the app's own one-tap setup (Settings → AI models). Nothing is placed by hand.
- **Remove everything again:** `bash scripts/uninstall-macos.sh --dry-run` shows what it would do; without
  `--dry-run` it asks about each group, and about each Vault on its own.

---

## 1. Install (once, from repo root)

```powershell
bun install
```

Installs JS/TS deps for both apps, links `@tesseract/shared`, and runs the `postinstall` hook (`apps/mobile/scripts/install-llama-artifacts.mjs` — fetches `llama.rn`'s prebuilt native libraries, needed even before anything calls into them). Rust crates fetch automatically on first build.

---

## 2. Run

### Desktop

```powershell
bun run dev
```

First launch compiles the Rust core (1-2 min); later launches are fast. Leaves a terminal running that hot-reloads the UI and prints Rust errors — leave it open.

> Equivalent manual command: `cd apps/desktop && bun run tauri dev`. Do **not** run `bun run dev` *inside* `apps/desktop` — that package's own `dev` script is `vite` alone (frontend only, no Tauri shell, won't open a window). The root-level `dev` script is the one that wraps `tauri dev` correctly.

### Mobile (Android)

```powershell
cd apps/mobile
bunx expo prebuild --platform android   # generates android/ — safe to re-run any time
bunx expo run:android                    # builds + installs + launches on your connected device/emulator
```

First build compiles the whole native project (several minutes — Gradle + native model libraries); later builds are fast. If `expo run:android` can't find a device, run `adb devices` first. Metro (the JS bundler) stays running in this terminal and hot-reloads on save.

### iPhone (a trial, on a Mac)

ADR-0011 still parks an iPhone release; this only puts the app on your own phone. What to check once it is there:
`docs/records/mobile_test.md` § "iPhone trial (macOS port)".

**You need** a Mac set up as in § 0b, full Xcode from the App Store with its iOS component (Xcode > Settings >
Components), `brew install cocoapods`, a cable, and an Apple ID. A free Apple ID is enough, but the app then stops
opening after 7 days (last step).

**The first time:**

1. **Sign in to Xcode.** Xcode > Settings > Apple Accounts, add your Apple ID. Then Manage Certificates > **+** >
   Apple Development. A certificate appears in the list; close the window.
2. **Connect the iPhone** to the Mac with the cable and unlock it. Tap **Trust** on the phone and type its passcode.
3. **Turn on Developer Mode** on the phone: Settings > Privacy & Security > Developer Mode. The phone restarts and asks
   once more. If the row isn't there, open Xcode with the phone connected and look again.
4. **Make the Xcode project.** In Terminal, from the repository's folder:

   ```bash
   bun install
   cd apps/mobile
   export TESSERACT_IOS_BUNDLE_ID=com.yourname.tesseract   # your own id: Apple gives each one to a single Apple account
   bunx expo prebuild --platform ios --no-install   # writes ios/, which is gitignored: never edit it by hand
   cd ios && pod install && open Tesseract.xcworkspace
   ```

5. **Choose who signs the app.** In Xcode, click Tesseract at the top of the left column, then the Tesseract target, then
   Signing & Capabilities. Tick "Automatically manage signing" and choose your team (your own name).
6. **Set it to Release.** Product > Scheme > Edit Scheme > Run > Build Configuration > Release. A Debug build only works
   while the Mac serves its code.
7. **Install.** Pick your iPhone in the bar at the top of the window and press Run (⌘R). The first build is slow. If the
   Mac asks for a password to use the certificate, it is your Mac's own password.
8. **Trust yourself on the phone.** The first time, the phone refuses to open the app. Go to Settings > General > VPN &
   Device Management, tap your Apple ID under Developer App, then Trust. The phone needs internet for this.
9. **Open Tesseract** and allow the camera, the local network and the microphone when it asks for each.
10. **Pair it.** On the computer, Settings → Phone sync → Show pairing code; scan it with the phone and approve it on the
    computer. Without Tailscale, turn on "Allow sync over local Wi-Fi" there first.
11. **Memos** recorded on the iPhone are always written out by the computer, so there is nothing to choose.

**Later:** after a code change, or when the 7 days are over, connect the phone and press Run again (step 7). Repeat step 4
only if packages or `app.config.ts` changed. **Don't delete the app from the phone to renew it:** iOS deletes its data
with it, and with that every note that hasn't synced yet.

**For developers:** without `TESSERACT_IOS_BUNDLE_ID` the app's id is `com.v3sper.tesseract.dev`, which belongs to the Apple
account that used it first; Xcode tells anyone else it "cannot be registered". Use the same id every time you repeat step 4. A different id
is a different app, with its own empty data. The iOS 27 SDK stops an app that starts without a scene; Expo 56 still does,
so `plugins/withIosSceneLifecycle.ts` adds one until SDK 58.

**Not on an iPhone:** speech models on the phone, sharing from other apps, attaching files, and work while the app is
closed. Their native modules are Android-only and answer "not available". List: `docs/records/KNOWN_ISSUES.md`
§ "iPhone trial".

### Phone sync — Tailscale prerequisite (optional, for syncing away from home)

The app **does not and cannot install Tailscale for you** — that needs your own Tailscale login (browser auth) and an admin install, so it's a manual, one-time step. Tesseract only *detects* an already-running Tailscale (ADR-0009).

- **Install Tailscale on both the laptop and the phone, signed into the SAME account** (one tailnet) — https://tailscale.com/download. Then desktop Settings → Phone sync shows the laptop's `100.x` address and the phone can sync from any network. The in-app Phone-sync pane has a step-by-step walkthrough that mirrors this.
- **Skip it if you only sync at home:** when phone and laptop are on the same WiFi, sync falls back to the local network automatically — but Windows Firewall must allow inbound on the sync port (7414 by default); allow the prompt the first time you enable Phone sync.

---

## 3. AI model setup (desktop — one-time, needed for Sync/generative/captioning/image-embedding)

Not needed just to open the app and use Notes/Inbox — only for Sync (v0.4+), AI titles/tags/captions (v0.5+), and image-space duplicate detection (v0.7.5). Mobile's models (Whisper, Qwen3-1.7B) download from **inside the app** (Settings screen, v0.12) — nothing to place by hand there.

1. **`llama-server` binary** (desktop generative/embedding runtime) — two options:
   - **In-app:** Settings (⚙️) → AI models → "Download recommended" fetches it (latest llama.cpp Windows-Vulkan build) into `{app_data}/bin/` automatically, then continues on to the model files below. Easiest — no PowerShell, no restart needed.
   - **Manual, build-time:**
     ```powershell
     pwsh scripts/fetch-llama-server.ps1        # vulkan build
     ```
     Drops `llama-server.exe` + DLLs into `apps/desktop/src-tauri/resources/bin/`. Restart `bun run dev` after fetching it.
2. **Model files** — download from Settings (⚙️) inside the running app once `llama-server` is in place (the "Download recommended" button above does both steps in one click): Text embedding (EmbeddingGemma-300m, ~330MB), Generative (Qwen3-8B Q4_K_M, ~5GB), Captioning (SmolVLM2-2.2B, ~2.2GB), Image embedding (SigLIP2 base/256 ONNX, ~186MB, optional). Downloads resume if interrupted.
3. **Image embedding** (SigLIP2) is the one slot that needs no `llama-server` — it runs in-process via ONNX Runtime (the `ort` crate fetches its own runtime binary on first `cargo build`, needs network access once).

---

## 4. Typecheck, lint, test

```powershell
# From repo root — typechecks apps/desktop, apps/mobile, brand/ and scripts/
bun run typecheck

# ESLint over both apps + `cargo clippy -- -D warnings` over the Rust core
bun run lint

# Full automated suite: cargo test --lib (Rust) + bun test (apps/desktop,
# packages/shared, scripts) + jest (mobile TS)
bun run test
```

**Two generated-output gates that are easy to forget, and both fail a release if stale:**

```powershell
bun run tokens:check   # apps/*/styles/tokens.css + index.html's boot block (ADR-0017)
bun run brand:check    # all 48 icon files (ADR-0040)
```

Run them with `typecheck` and `lint` before cutting anything. `bun run tokens` and
`bun run brand` regenerate; nothing either writes may be hand-edited.

Run one suite alone:

```powershell
bun run test:rust     # cargo test --lib, from apps/desktop/src-tauri
bun run test:ts       # bun test, apps/desktop
bun run test:mobile   # jest, apps/mobile
```

`test:ts` covers **three** directories — `apps/desktop`, `packages/shared` and `scripts` —
and the list is spelled out in three places (`test:ts`, `run-tests.ts`, `ci.yml`) that must
stay equal. Leave one behind and a directory silently drops out of the suite with nothing
failing; that is exactly how `scripts/` stayed untested until v0.27.1.

Filter to one version phase (every test name/title is prefixed `v0_1_` … `v0_8_5_` … `v0_26_`):

```powershell
cd apps/desktop/src-tauri
cargo test --lib v0_7_        # only v0.7's Rust tests
```

**Never run bare `bun test`, `cargo test`, or `jest`** — they skip the `docs/records/Errors_Test.md` failure log. Always use `bun run test` (or the `test:*` variants above, which do call the right underlying tool). A failed run appends the test name/phase/error excerpt to `docs/records/Errors_Test.md`; a clean run only updates its one-line status header.

### API smoke test (desktop's local HTTP surface, no phone needed)

```powershell
# v0.21 (ADR-0032): there is no shared token in config.json any more. The script pairs
# itself like a phone would — Settings > Phone sync > "Show pairing code", then:
pwsh scripts/api-smoke.ps1 -Code <the code printed under the QR>
# ...and click Approve on the desktop within 90s. It leaves a device row named
# "api-smoke" (revoke it in Settings; it counts against maxDevices).

# To reuse a token from a previous run instead, skipping the pairing steps:
$env:TESSERACT_TOKEN = "<token printed by an earlier run>"
pwsh scripts/api-smoke.ps1
```

This script is **the only automated exercise the axum layer ever gets** — the HTTP surface
is outside the unit suite by policy — so it is worth running when anything under
`src-tauri/src/server/` changes. Since v0.27 it also covers `POST /devices/me/sync-report`
and `GET /devices/me/commands`, and the long-poll step asserts the request actually *parks*
for 20s or more rather than answering fast: a quick empty answer would mean it is not
parking, which turns the presence signal into a lie.

### Cutting a release

```powershell
# --local takes NO version: it builds whatever `bun run bump` last committed.
# Passing one is refused (v0.28.3) — it used to be silently ignored, so
# `--local 0.12.3` built 0.12.2.
bun run release --local             # signed installer + latest.json, publish by hand
bun run release --local --android   # ...and the APK, built in WSL2 (20-40 min)
bun run release --git   <version>   # push the tag, let CI build and publish
bun run release --all   <version>   # local rehearsal first, then the CI cut
```

One entry point since v0.27.1; `docs/ops/release-flow.md` says which to use when, and
`docs/ops/releases-master.md` owns the version counters. **`<version>` is always the
*release* version** — never `bun run bump 0.26.0` because `ROADMAP.md` says v0.26.
`--all` needs `pwsh` 7 on PATH, not Windows PowerShell 5.1.

---

## 5. Reset / start fresh

**Desktop:**
```powershell
Remove-Item -Recurse -Force "$env:USERPROFILE\TesseractVault"
Remove-Item -Recurse -Force "$env:APPDATA\com.v3sper.tesseract"
bun run dev   # vault picker returns
```

**Desktop on a Mac:** `bash scripts/uninstall-macos.sh` asks about each part, so say yes only to the settings (and to the
Vault, if you mean to lose its notes).

**Mobile:** uninstall and reinstall the app (its `op-sqlite` DB lives in app-private storage, gone on uninstall). Re-pairing: desktop Settings → Phone sync → **Re-pair** (rotates the token, invalidates the old QR).

---

## 6. Troubleshooting

| Symptom | Fix |
|---|---|
| `bun: command not found: tsc` when running scripts from root | Expected — root `typecheck` delegates via `bun run --filter`. Use `bun run typecheck`, not raw `tsc`. |
| `cargo` not recognized | See §0 — add `%USERPROFILE%\.cargo\bin` to PATH or open a new terminal. |
| First `bun run dev` seems stuck | Compiling Rust (bundled SQLite is large) — a couple minutes on the first build only. |
| Mac: `bun install` or the phone tests stop because `node` is missing | `brew install node` (§ 0b). |
| Mac: a dialog looks stuck open | The window is on another Space, where WebKit pauses the closing animation. Bring it to the front. |
| Linker / MSVC errors on `cargo build` | Install "Desktop development with C++" (MSVC build tools). |
| First `cargo build`/`cargo check` is slow or fails to fetch something | The `ort` crate's build script downloads a prebuilt ONNX Runtime (+ DirectML) binary from Microsoft on first build — needs network access once, then it's cached. Check for a proxy/firewall blocking it if it fails outright. |
| Dragging files onto the desktop Inbox shows a 🚫 cursor, nothing happens | You're running from an **Administrator** terminal — Windows UIPI blocks drag-drop from non-elevated Explorer into an elevated process. Run `bun run dev` from a normal terminal; nothing here needs admin. |
| `expo run:android` can't find a device | `adb devices` first — must show `device` (accept the USB debugging prompt on the phone) not `unauthorized`/empty. |
| Mobile QR scan says "couldn't reach the desktop" | Desktop's Settings → Phone sync must be enabled; see the **Phone sync — Tailscale prerequisite** note in §2. Same-WiFi = allow inbound port 7414 in Windows Firewall; away from home = Tailscale must be installed + signed into the same account on both devices. |
| Phone sync pane shows Tailscale "Not detected" | Expected if Tailscale isn't installed/running — the app can't set it up (needs your login). Follow the in-pane walkthrough (or §2). Sync still works on the same WiFi via the LAN fallback without it. |
