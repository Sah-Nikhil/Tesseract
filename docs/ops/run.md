# Run — command reference (desktop + mobile)

Every command needed to install, run, build, and test Tesseract. This is the "just tell me the command" doc — for *what to click and check once it's running*, see [`docs/records/user_test.md`](../records/user_test.md) (desktop) and [`docs/records/mobile_test.md`](../records/mobile_test.md) (mobile).

---

## 0. Prerequisites (one-time, both apps)

| Tool | Check it's there | If missing |
|---|---|---|
| **Bun** ≥ 1.3 | `bun --version` | https://bun.sh |
| **Rust** (stable, MSVC) | `cargo --version` | https://rustup.rs |
| **WebView2** | ships with Windows 11 | https://developer.microsoft.com/microsoft-edge/webview2 |
| **MSVC build tools** | needed by Rust on Windows | "Desktop development with C++" in Visual Studio Build Tools |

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

### Phone sync over iroh (v0.32 test builds)

The phone pairs to the desktop's key and sends sync traffic through iroh. Direct LAN and
tailnet paths are address hints inside iroh. The n0 relay helps test builds connect when a
direct path is unavailable. A release carrying v0.32 waits for our own relay (ADR-0055).

- **Tailscale is optional.** If both devices already use the same tailnet, its address gives
  iroh another direct path. The app does not install or configure Tailscale.
- **Pairing asks nothing about Windows Firewall.** The installer adds no inbound rule. On the
  tested network, iroh reached a direct path through desktop outbound hole punching without
  one. Settings → Phone sync → Direct connections offers optional **Allow** for a faster first
  sync after the phone app opens. It adds a program-scoped, private-network UDP rule after UAC.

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

### API smoke test (iroh test desktop, no phone needed)

```powershell
# Show a fresh Pairing Code on the test desktop, then pass its key, code and address.
pwsh -ExecutionPolicy Bypass -File scripts/api-smoke.ps1 -EndpointId <desktop-key> -Code <pairing-code> -Addr <ip:port>
# Compare short codes and approve the api-smoke Device on the desktop.
```

The script uses `examples/iroh_smoke.rs` and disconnects its Device when it finishes.
See `docs/ops/paired-test-runs.md` for `-KeepDevice -KeyFile <path>` and later `-Token <token>`
runs. It exercises the axum layer over iroh. Since v0.27 it also covers
`POST /devices/me/sync-report`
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

**Mobile:** uninstall and reinstall the app (its `op-sqlite` DB lives in app-private storage, gone on uninstall). Re-pairing: desktop Settings → Phone sync → **Re-pair** (rotates the token, invalidates the old QR).

---

## 6. Troubleshooting

| Symptom | Fix |
|---|---|
| `bun: command not found: tsc` when running scripts from root | Expected — root `typecheck` delegates via `bun run --filter`. Use `bun run typecheck`, not raw `tsc`. |
| `cargo` not recognized | See §0 — add `%USERPROFILE%\.cargo\bin` to PATH or open a new terminal. |
| First `bun run dev` seems stuck | Compiling Rust (bundled SQLite is large) — a couple minutes on the first build only. |
| Linker / MSVC errors on `cargo build` | Install "Desktop development with C++" (MSVC build tools). |
| First `cargo build`/`cargo check` is slow or fails to fetch something | The `ort` crate's build script downloads a prebuilt ONNX Runtime (+ DirectML) binary from Microsoft on first build — needs network access once, then it's cached. Check for a proxy/firewall blocking it if it fails outright. |
| Dragging files onto the desktop Inbox shows a 🚫 cursor, nothing happens | You're running from an **Administrator** terminal — Windows UIPI blocks drag-drop from non-elevated Explorer into an elevated process. Run `bun run dev` from a normal terminal; nothing here needs admin. |
| `expo run:android` can't find a device | `adb devices` first — must show `device` (accept the USB debugging prompt on the phone) not `unauthorized`/empty. |
| Mobile QR scan says "couldn't reach the desktop" | Confirm Phone sync is enabled and the QR is fresh. Check the desktop's bound UDP port and the relay URL in Settings. On the same Wi-Fi, the QR's direct-address hint can work without the relay while that address remains valid; v0.32.3 adds offline discovery after an IP change. |
| Phone sync pane shows Tailscale "Not detected" | Tailscale is optional in v0.32. Pair and sync through iroh without it. |
