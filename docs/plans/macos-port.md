# macOS port: from a fresh MacBook to an installed, working Tesseract

**Status (2026-12-25):** code for steps 1, 3b and 4 written on a Mac (branch `Nishant/macDev`); the
app has **not been opened on a Mac yet**. See [Progress](#progress-2026-12-25). Continuing on another Mac?
Start with [macos-port-handoff.md](macos-port-handoff.md).
**Phase number:** none yet. Take the next free one when work starts (v0.40 to v0.43 are already
claimed by other branches and drafts).
**ADR:** ADR-0019 needs an amendment (step 1). Take the next free number in `CLAUDE.md` for anything new.
**Schema / HTTP API:** no change expected.
**Target:** Apple Silicon, macOS 13.3 or later. No Intel build (ADR-0019).

## Goal

A person with an Apple Silicon MacBook can clone the repository, build Tesseract, install it in
`/Applications`, set up the local AI models from inside the app, and use it as they would on
Windows. Later releases carry a Mac build that updates itself.

## Read first

| Document | What it settles |
|---|---|
| [ADR-0019](../adr/0019-macos-apple-silicon-ci-build.md) | Apple Silicon only, ad-hoc signed, no paid Apple account, a Mac failure never blocks a release |
| [ADR-0026](../adr/0026-os-state-lives-in-the-os-app-behaviour-lives-in-config.md) | Launch at login lives in the OS; closing the window on a Mac |
| [launch-at-startup.md](launch-at-startup.md) § "Phase 3 — macOS" | The older plan for the menu bar, login and Gatekeeper. Step 5 below carries it out |
| [one-tap-ai-setup.md](one-tap-ai-setup.md) | The AI installer. It says macOS "needs a verified runtime installer"; step 3 is that |
| [KNOWN_ISSUES](../records/KNOWN_ISSUES.md) § "macOS (Apple Silicon)", § v0.36 "Exits that don't save open editors first" | Known Mac gaps |
| [git-release.md](../ops/git-release.md), [paired-test-runs.md](../ops/paired-test-runs.md) | The release workflow; test builds that leave the real app alone |
| `CLAUDE.md`, `apps/desktop/CLAUDE.md`, `apps/desktop/src-tauri/CLAUDE.md` | Rules for every change |

**What changed since those were written:**

- They assume no Mac exists. There is one now, so a local build is possible, and it is the
  shortest way to an installed app. An app built on the Mac itself is not quarantined, so
  Gatekeeper should not stop it.
- They say "right-click → Open" gets past Gatekeeper. **From macOS 15 it does not**
  ([Apple](https://developer.apple.com/news/?id=saqachfa)). Open the app once, then go to System
  Settings → Privacy & Security → **Open Anyway** ([Apple](https://support.apple.com/en-us/102445)).
- They say CI has never produced a Mac build. v0.16.0 has one: the `.dmg`, the updater archive and
  a `darwin-aarch64` entry in `latest.json`.

## Where the Mac stands today

"Checked" means read in the code or in the published file. It does not mean run on a Mac.

| Area | State | Step |
|---|---|---|
| Rust core and window | v0.16.0 compiled for arm64 in CI. Everything since then (libopus and CMake, note history, v0.37) has never been compiled on macOS: v0.17.0's workflow was cancelled before its Mac job. | 1 |
| Rust tests and clippy | Run only on Windows. Expect some Windows-only failures and unused-code warnings. | 1 |
| Local AI engines | **Blocked.** Both downloads are pinned to Windows files, so the buttons fetch a Windows program and then fail. One-tap setup is off (`cfg!(windows)` in `ai/setup.rs`). | 3 |
| Model files | Work as they are. GGUF, ggml `.bin` and ONNX files are the same on every system. | 3 |
| Image similarity | Runs inside the app on ONNX Runtime. The app only registers Windows' DirectML, so expect the processor on a Mac. | 3 |
| Keyboard shortcuts | Defaults are `Ctrl+…`, not ⌘ (`lib/shortcuts.ts`). | 4 |
| ⌘Q and Dock → Quit | Skip the "save open editors first" path; about 600 ms of typing can be lost. | 4 |
| Closing the window | Quits the app, so the phone can no longer reach it. | 4 |
| Menu bar icon | Always the light glyph, so nearly invisible on a light menu bar (`tray.rs`, `taskbar_is_light` returns `false`). | 4 |
| Launch at login | Wired (`MacosLauncher::LaunchAgent`), never run. | 5 |
| Phone sync | The server is not platform-specific. Wi-Fi discovery needs macOS's Local Network permission. | 5 |
| Backup to a USB drive | Finds drives marked removable; the USB-SSD and "same disk as the Vault" checks are Windows-only (`backup.rs`). | 5 |
| Updates | v0.17.0's `latest.json` has no Mac entry, so there is nothing for an installed Mac app to update to. | 6 |

## Progress, 2026-12-25

Written on a MacBook Air (M1, 8 GB, macOS 14.8.9). "Checked" here means compiled and tested, not
seen working on screen.

| Part | State |
|---|---|
| Build | `cargo clippy --lib -- -D warnings` passes on macOS. Typecheck, ESLint, the TypeScript suite (1,190) and the mobile suite (1,274) pass. **The Rust suite has not finished a run on macOS yet.** |
| Quit (step 4.2) | `src/macos.rs` adds `applicationShouldTerminate:` to the app delegate, so ⌘Q, Dock → Quit and log-out go through `close::request`. Not tried. |
| Close button, Dock, menu bar (4.3, 4.4) | ✕ always hides on a Mac, a Dock click shows the window (`RunEvent::Reopen`), the menu bar icon is a template image and its click opens the menu. Not tried. |
| Shortcuts and wording (4.1, 4.5) | `shortcutsFor(mac)`: Ctrl becomes ⌘, Alt+1 to 6 becomes ⌘1 to 6. Shown as ⇧⌘N. Tested for both platforms, not tried in the window. |
| AI setup (3b) | `desktop-macos.json`, `.tar.gz` unpacking that keeps links and run permission, real free disk space, setup on for Apple Silicon. No engine or model has been downloaded through the app. |
| `whisper-server` (D4) | **Changed from the recommendation:** it is compiled by `bun run whisper:macos` and carried inside the app (`tauri.bundle.macos.conf.json`, `externalBin`) instead of downloaded, because hosting it needs a published release. `otool -L` shows macOS libraries only; minimum macOS 13.3. |
| Backup (5.5) | Disk images are not offered as drives, and a drive on the Vault's own disk is refused. Not tried with a real drive. |
| Packaging (2, 5.2, 6.1) | `bun run build:macos`, minimum macOS 13.3, `Info.plist` for the local network, `macos.yml` for pull requests. No bundle has been built yet. |

**Next:** run `bun run test:rust` and fix Mac failures; open the app with a new empty Vault and work
through steps 1.4 and 4; install the AI through the app and measure memory (step 3a); build, install
and check step 5; then amend ADR-0019 and add the "macOS port" section to `user_test.md`.

**Keep the checkout, the test Vault and the models out of Documents and Desktop.** With iCloud Drive on,
macOS uploaded gigabytes of `target/` and turned files inside `.git` into online-only placeholders.

## Decisions for the user

The recommendation is the default. Work can start without answers: only D1 is needed before real
notes go on the Mac, and D2 before step 6.

| # | Question | Recommendation |
|---|---|---|
| **D1** | Does the Mac replace the Windows desktop, or is it for testing? `CONTEXT.md` says one user has one Vault, and nothing syncs two desktops. | Test on a **copy** of the Vault, with the phone still paired to Windows. Move for good later, or not at all. **Never open one Vault from both computers**, a cloud folder included. |
| **D2** | Pay for Apple's Developer Program (about $99 a year)? ADR-0019 says no. | Stay with no. Local builds don't need it. Look again if step 5 shows macOS asking for the same permissions after every update, or refusing to start the app at login. |
| **D3** | What does the red close button do? | Hide the window and keep running, as Mac apps do. The Dock icon brings it back, ⌘Q quits. ADR-0026 left this open for the Mac pass. |
| **D4** | How does the Mac get `whisper-server`? Nobody publishes one (step 3). | Build it from the pinned source in CI and host it as a pinned, hash-checked download, like every other engine. |

## Step 0. Prepare the MacBook

```bash
xcode-select --install                      # Apple's compiler; full Xcode is only needed for iOS
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
curl -fsSL https://bun.sh/install | bash
brew install cmake                          # libopus is compiled from source (ADR-0056)
```

Open a new terminal, then clone. The repository pins its own Rust version in `rust-toolchain.toml`.

```bash
git clone https://github.com/Sah-Nikhil/tesseract.git && cd tesseract
bun install                                 # keep the lockfile unchanged; also fetches phone libraries
cmake --version && cargo --version && bun --version
```

Write down the chip, memory and macOS version (`system_profiler SPHardwareDataType`, `sw_vers`):
step 3 depends on them. The CMake environment variable and Visual Studio parts of
[run.md](../ops/run.md) § 0 are for Windows only.

Work on a branch and merge through a pull request. Three open v0.40 pull requests change some of the
same files, so read "Working beside v0.40" below before step 3b.

## Step 1. Build it and open it

```bash
bun run dev                                 # first build is slow
```

1. Fix what stops the build. Keep Windows behaviour identical: put Mac code behind
   `#[cfg(target_os = "macos")]`, and never delete a Windows branch to make the Mac compile.
2. Run `bun run typecheck`, `bun run lint` and `bun run test`. A test that only makes sense on
   Windows gets `#[cfg(windows)]`; a test that found a real Mac bug gets a fix.
3. Create a **new, empty Vault** in a plain folder such as `~/TesseractTest`. Avoid iCloud Drive,
   Desktop and Documents: macOS guards them, and iCloud can move the database away mid-write.
4. Check without AI: a note, a drawing, a photo dropped from Finder, paste, a canvas, text search,
   a restart. The app window is Safari's engine here, not Chrome's, so look closely at the editor,
   drawings, and playing `.m4a` and WhatsApp `.ogg` audio.

The app's own data goes to `~/Library/Application Support/com.v3sper.tesseract/` (config, models,
engines). The Vault is wherever it was created.

**Done when** the app opens, survives a restart, and typecheck, lint and tests pass on both the Mac
and Windows. Amend ADR-0019 in the same change: a local Mac build now exists.

## Step 2. Install it on this MacBook

A normal build signs the update archive and needs the private updater key, which stays in CI. Turn
that off for a local build:

```bash
cat > /tmp/tesseract-local.json <<'JSON'
{ "bundle": { "createUpdaterArtifacts": false } }
JSON
bun --cwd=apps/desktop run tauri build --target aarch64-apple-darwin \
  --config src-tauri/tauri.bundle.conf.json --config /tmp/tesseract-local.json
```

`tauri.bundle.conf.json` must stay in the command: it bundles the third-party licences (ADR-0056).
If this Tauri version refuses two `--config` flags, merge the two files into one.

```bash
cd apps/desktop/src-tauri/target/aarch64-apple-darwin/release/bundle
codesign --verify --deep --strict --verbose=2 macos/Tesseract.app
open dmg/                                   # open the .dmg, drag Tesseract into Applications
```

Install from the `.dmg` rather than running from the build folder: launch at login and updates both
depend on the app's final place.

In the same step, set the minimum macOS version. v0.16.0 declares 10.13, which is wrong: the
program itself needs 11.0 and the AI engine 13.3. Add this to `tauri.macos.conf.json`, under
`bundle.macOS`:

```json
"minimumSystemVersion": "13.3"
```

**Done when** Tesseract opens from `/Applications` after a reboot, with the test Vault intact.

**Installing a downloaded build instead.** The only published one is
[v0.16.0](https://github.com/Sah-Nikhil/Tesseract/releases/tag/v0.16.0). It is behind `main` and has
no working AI setup. Check it with `shasum -a 256 -c SHA256SUMS-macos.txt`, open it once, then use
Open Anyway. Don't point it at a Vault that a newer version has opened.

## Step 3. The AI engines

This is the main work. The app runs two separate programs and one built-in library:

| Engine | Used for | Mac source | Speed-up |
|---|---|---|---|
| `llama-server` | search, titles, tags, image captions | llama.cpp publishes it for the same release Windows is pinned to, `b11247` | Metal |
| `whisper-server` | voice transcription | **Nobody publishes it.** whisper.cpp's releases have only a library for Xcode, and Homebrew's formula builds with the server turned off | Metal, once we build it |
| ONNX Runtime | image similarity | already inside the app | processor at first |

### 3a. Prove the engines by hand first

Do this before changing code. It answers whether the plan works on this Mac at all.

```bash
AI="$HOME/Library/Application Support/com.v3sper.tesseract"
mkdir -p "$AI/bin/llama" "$AI/bin/whisper" && mkdir -p ~/tsr-engines && cd ~/tsr-engines

curl -LO https://github.com/ggml-org/llama.cpp/releases/download/b11247/llama-b11247-bin-macos-arm64.tar.gz
shasum -a 256 llama-b11247-bin-macos-arm64.tar.gz
# ebf1ccab751a0a972dfb06225bc716174dffb0cf780206c03802e620b21f96e0  (11,763,801 bytes)
tar xzf llama-b11247-bin-macos-arm64.tar.gz
cp -R llama-b11247/. "$AI/bin/llama/"       # -R keeps the links between the libraries

git clone --depth 1 --branch b5130 https://github.com/ggml-org/whisper.cpp
cmake -S whisper.cpp -B whisper-build -DCMAKE_BUILD_TYPE=Release \
  -DCMAKE_OSX_ARCHITECTURES=arm64 -DCMAKE_OSX_DEPLOYMENT_TARGET=13.3 \
  -DBUILD_SHARED_LIBS=OFF -DGGML_NATIVE=OFF -DGGML_OPENMP=OFF \
  -DGGML_METAL=ON -DGGML_METAL_EMBED_LIBRARY=ON -DWHISPER_BUILD_TESTS=OFF
cmake --build whisper-build --config Release --target whisper-server -j
otool -L whisper-build/bin/whisper-server   # only /usr/lib and /System/Library may appear
cp whisper-build/bin/whisper-server "$AI/bin/whisper/"
```

- **Keep the two folders apart.** Both programs carry their own `ggml`, and sharing a folder broke
  them on Windows (v0.28.1).
- Stay on `b5130` for whisper. The app's transcription settings and language check were measured on it.
- `GGML_NATIVE=OFF` lets a program built on one chip run on an older one.

Restart Tesseract. `models_host::*_server_path` finds the two programs, so the model rows in Settings →
AI models can now be downloaded one at a time. Then test each slot and confirm in Activity Monitor → GPU that
the server uses the graphics cores. If a server exits at once, the reason is in Insights →
Background work.

**Measure memory.** The settings were tuned for a laptop with a separate 8 GB graphics card. A Mac
shares one memory between everything, and Qwen3-8B needs about 5 GB for its weights plus about
1.2 GB for its two request slots (`GENERATIVE_PARALLEL` in `ai/chat.rs`). Record, for each slot:
memory in use, memory pressure, and seconds per title, caption and minute of audio. If
8 GB Macs swap, use one slot on macOS, or a smaller model through the table planned for v0.41.
Change `-np` and `-c` together, never one alone.

### 3b. Teach the app to install them

1. **A Mac catalogue**, `packages/shared/ai-setup/desktop-macos.json`: the same five models as
   Windows, and Mac entries for the two engines. **The text and image models must be identical**:
   they define the Vault's search space. Choose the file by platform in `ai/catalog.rs`. Test both
   catalogues on every platform, since CI's Rust tests run on Windows. Two current checks assume
   Windows (`-x64.zip` file names, the NVIDIA choice).

   The `llama-server` entry is ready to use:

   ```json
   {
     "runtime": "llama-server",
     "variant": "metal",
     "requires": null,
     "release": "b11247",
     "filename": "llama-b11247-bin-macos-arm64.tar.gz",
     "url": "https://github.com/ggml-org/llama.cpp/releases/download/b11247/llama-b11247-bin-macos-arm64.tar.gz",
     "bytes": 11763801,
     "sha256": "ebf1ccab751a0a972dfb06225bc716174dffb0cf780206c03802e620b21f96e0"
   }
   ```

2. **Unpack `.tar.gz`** beside today's `.zip` (`extract_server_zip` in `ai/download.rs`). `tar` and
   `flate2` are already in `Cargo.lock`. Keep the staging-then-swap behaviour and add:
   - keep the server and every `*.dylib`. Flattening is safe: the programs look for libraries in
     their own folder (`@loader_path`, checked);
   - keep the **links** (`libggml.0.dylib` → `libggml.0.25.3.dylib`), or the server won't start.
     Accept a link only if it names a plain file in the same folder; refuse absolute paths and `..`;
   - set the server's **run permission** (0755);
   - copy bytes unchanged. Each file is ad-hoc signed, and an edited one is killed at launch.
3. **Build and host `whisper-server`** (D4): a script (`scripts/build-whisper-server-macos.ts`)
   using 3a's flags, run by a manual workflow on `macos-latest`. Check `otool -L`, the minimum
   macOS version and `codesign --verify`, then pack it as `.tar.gz` with whisper.cpp's MIT licence.
   Publish it as a **pre-release that is not marked latest**, with a tag that does not start with `v`
   (`engines-macos-1`). The Windows updater and the phone's update check both read
   `releases/latest`, so an engine release marked latest would break updates for everyone, and a
   `v*` tag starts the release workflow. Put its address, size and hash in the catalogue.
4. **Turn setup on for Apple Silicon**: `cfg!(windows)` twice in `ai/setup.rs`,
   `supportsOneTapAiSetup` in `lib/platform.ts`, and the "Windows" wording in `ai/download.rs`.
   Free disk space reads as unlimited off Windows (`free_space_bytes`); make it real, or the
   space check passes on a full disk.
5. **Image similarity:** ship on the processor. Core ML is a later option, and only if its vectors
   match the processor's (cosine 0.999 or better on 50 real images); otherwise old and new images
   stop being comparable.
6. Run `bun run downloads:check` and `bun run notices`, and update
   [models.md](../ops/models.md) and [run.md](../ops/run.md) § 3.

**Tests that must be able to fail:** both catalogues parse and offer the same embedding models; an
archive with links unpacks with the links and run permission intact; a link pointing outside is
refused; a failed unpack leaves the old engine working.

**Done when**, on a clean app-data folder with no hand-placed files, one tap installs everything and
each of the five slots completes a real job on Metal (image similarity: on the processor).

## Step 4. Behave like a Mac app

1. **Shortcuts.** Defaults become ⌘ on macOS: `Meta+K`, `Meta+N`, `Meta+,` and so on. Give
   `shortcuts.ts` the platform as a parameter so both sets are tested. Show ⌘ ⌥ ⇧ in
   `formatCombo`, which was left for this. Reserve ⌘Q, ⌘W, ⌘H, ⌘M, ⌘C, ⌘V, ⌘X and ⌘A. Replace fixed
   text such as "New note (Ctrl+N)" in `Notes.tsx`. ⌥1 to ⌥6 need a check: ⌥ types symbols on a Mac.
2. **Quit safely.** ⌘Q, the app menu's Quit, Dock → Quit and shutting down must go through
   `close::request`, so open editors save. Test by typing and pressing ⌘Q at once.
3. **Close button** (D3): hide the window, show it again on a Dock click (`RunEvent::Reopen`), and
   keep the rule that the window is never hidden if the tray failed to build. Leave Windows'
   `closeToTray` alone.
4. **Menu bar icon:** use macOS template images, which follow the menu bar by themselves. Icons
   are generated, so change `brand/` and run `bun run brand`.
5. **Wording:** "Download for Windows" (Tailscale) and "If Windows asks about firewall access" in
   `Settings.tsx`.

**Done when** the list above has been worked through on the Mac, and Windows still behaves as before.

## Step 5. System features

1. **Launch at login.** Finish `launch-at-startup.md` items 16 to 18: the file in
   `~/Library/LaunchAgents/`, that it points at `/Applications`, and a real log out and in. Its exit rule
   asks for a notarized build; test the local one first and record what happens.
2. **Phone sync.** Tailscale: the address must be found when the app is opened from Finder, which
   does not see the terminal's `PATH`; the interface scan should cover it. Wi-Fi: add
   `NSLocalNetworkUsageDescription` and `NSBonjourServices` (`_tesseract._tcp`) in
   `src-tauri/Info.plist`. Discovery needs that permission; accepting the phone's connection does not
   ([Apple](https://developer.apple.com/documentation/technotes/tn3179-understanding-local-network-privacy)).
   Pair with the **test** phone app, not the real one.
3. **Permissions after a rebuild.** Apple tracks this permission by the app's signature and
   recommends an Apple-issued identity for it. An ad-hoc signature changes with every build, so
   macOS may ask again each time. Install two builds in a row and write down what it asks. This decides D2.
4. **Sleep.** With the lid closed the phone cannot sync. Check it recovers on waking.
5. **Backup** to a USB stick and a USB SSD: found, and refused when it holds the Vault.

**Done when** each item has a recorded result, including the ones that fail.

## Step 6. Releases

1. **Check Mac builds before a release.** Add a separate `macos.yml` workflow (manual, and on pull
   requests that touch the desktop) running clippy, the Rust tests and a build. The runners are free
   for public repositories. **Don't add the job to `ci.yml`:** the release waits for every check on its
   commit, so a Mac failure would block Windows and Android, which ADR-0019 forbids. If it
   ever runs on `main`, add its name to `ignore-checks` in `release.yml`.
2. **Every release needs its Mac files.** `bun run release --local` cannot make them, so a locally
   published release leaves Macs behind, as v0.16.1 and v0.17.0 did. Publish through CI, or add a
   way to attach the Mac files and the `darwin-aarch64` entry afterwards.
3. **No Mac entry in `latest.json`:** check what "Check for updates" says, and make it a plain
   sentence if it is an error.
4. **Test a real update** from one release to the next: the engines stop, notes are kept, the app
   restarts, and note whether macOS asks for approval again.
5. **Verify the published files**: `.dmg`, `.app.tar.gz`, `.sig`, checksums, `latest.json`.

**Done when** a Mac on one published release has updated itself to the next.

## Working beside v0.40

Pull requests #65 to #67 change `ai/setup.rs`, `ai/download.rs`, `ai/slots.rs` and `lib.rs`, which step 3 also
changes. Steps 0 to 2 and 3a can start now; **start 3b after they merge**, then re-read these files.

v0.40 also adds a third engine, for Hindi, built for Windows only. The code already expects a Mac
without it: setup doesn't offer the model there, and Hindi memos stay with Whisper. Building that engine
for macOS is separate later work, not part of this plan.

## Order and checks

| Step | Result | Needs |
|---|---|---|
| 0–2 | Installed app, no AI | nothing |
| 3a | AI proven by hand, memory measured | 1 |
| 3b | AI set up inside the app | 3a, v0.40 merged, D4 |
| 4 | Feels like a Mac app | 1, D3 |
| 5 | Phone, login, backup | 2 |
| 6 | Self-updating releases | 3b, 4, D2 |

Each step is its own pull request. Add its checks to `docs/records/user_test.md` under "macOS port", with the
Mac model and macOS version, and tick only what was seen on the Mac. Passing tests do not
count as a Mac check, and any change to shared code also needs the Windows checks.

**Not in this plan:** Intel Macs, the App Store, iPhone ([ios-eas-lane.md](ios-eas-lane.md)), syncing
two desktops, and the Hindi engine.
