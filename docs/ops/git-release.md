# Releasing Tesseract

One version, one git tag, both apps. Desktop = Windows NSIS installer, built on
Windows. Mobile = signed Android release APK (sideload), built on **Linux via
GitHub Actions** — not locally on Windows (see "Why Android builds on CI"). See
`docs/adr/0015-release-and-distribution.md` for why the pipeline is shaped this way,
and `docs/records/KNOWN_ISSUES.md` § v0.1.0 for the full diagnosis behind the notes below.

## The pipeline in one picture

**`bun run release --git <ver>`** is the single entry point since v0.27.1 — it bumps,
commits, pushes, **waits for a CI run to exist on that commit**, and only then pushes the
`v<ver>` tag, which starts `.github/workflows/release.yml`:

- **preflight** (ubuntu): typecheck + full test suite, and asserts the tag matches
  `apps/desktop/package.json`'s version.
- **build-desktop** (windows): Tauri NSIS installer.
- **build-mobile** (ubuntu): `assembleRelease` → signed APK. The build itself is the
  composite action `.github/actions/android-apk`, which this job runs restore-only
  (v0.30.5).
- **build-desktop-mac** (macos): Tauri aarch64 `.dmg` + updater artifact. **Best-effort
  (`continue-on-error`)** — a Mac build failure never blocks the release; **ad-hoc-signed
  only**, no notarization (ADR-0019); reuses the *same* Tauri updater secrets as
  build-desktop (no new secret). CI-only — there's no local Mac build path at all.
- **publish**: a GitHub Release with both **required** artifacts + auto-generated notes —
  **only if the Windows AND Android builds succeed.** A red mobile build blocks the whole
  release, desktop included (self-protecting: a broken APK can't ship a half-release). The
  Mac artifact rides along if `build-desktop-mac` produced one, and is skipped silently if
  it didn't; `latest.json` gains a `darwin-aarch64` key **conditionally** for the same reason.

One more workflow runs on the same push, outside release.yml:
**`android-cache.yml`** runs the same Android build on `main` when the pushed head commit
starts `Release v`, and saves the Gradle home and ccache there, the one scope a later tag can
read. It warms the *next* release, never the one it runs beside. Run it by hand
(`workflow_dispatch`) to warm without a release. See the Gotchas below.

So the normal release is one command. **Do not hand-roll bump → commit → tag → push any
more** (this line described that until 2026-09-15): release.yml now **refuses a tag whose
commit never ran CI**, rather than falling back to a reduced inline check that could never
cover the Rust core — so a tag pushed in the same breath as its commit is rejected, and
waiting for that run is exactly what `--git` does for you.

Three other things v0.27.1 changed in this gate, all invisible until they bite:

- **preflight's wait gained an `ignore-checks` list**, because it had been waiting on the
  very jobs that `needs:` it. Each name must match a job's `name:` exactly and may contain
  no comma. Since v0.30.5 it also names `android-cache.yml`'s job, which lands on the same
  commit, and `scripts/lib/release-workflow-caches.test.ts` fails if the list and the jobs
  ever disagree.
- **`cargo clippy` moved ahead of `cargo test`** in its job — it had been the step *after*,
  so a red test hid a clippy failure entirely.
- **`tokens:check`, `brand:check` and the whole `brand` workspace joined CI.** They were in
  no job at all.

The Rust toolchain is pinned to **1.98.1** in `rust-toolchain.toml` and in both workflows
(first pinned at 1.96.1, the build `stable` resolved to at the time; bumped 2026-09-26).
`cargo fmt --check` is **deliberately absent**: the tree is not formatted.

**Both workflows have now actually run.** ci.yml and release.yml went green on the `v0.11.0`
push (2026-09-15, runs `34919254699` and `34919475583`). Until then nothing in this file's
CI half had ever been executed by GitHub.

## Why Android builds on CI, not locally on Windows

A full `assembleRelease` on Windows hits two platform walls that simply don't exist on
Linux, so the Android APK is a CI artifact, not a local one:

- **CMake path length** — bun's `.bun/<pkg>@<ver>+<hash>/node_modules/...` layout plus a
  deep repo root pushes native object-file paths past CMake's 250-char limit, ending in
  `ninja: error: manifest 'build.ninja' still dirty`. **The `subst`-a-short-drive-letter
  workaround previously written here (`subst T: C:\Programming\SELF\01MonoRepos`, build
  from `T:\tesseract`) was re-tested during the v0.15.3 Android-signing fix and does
  NOT actually work** — Gradle/the JVM resolves the substituted drive back to the real
  underlying path before CMake generates object paths, so the same "still dirty" error
  recurs identically, still referencing the long `C:\Programming\...` path. No other
  local workaround is known; treat local Windows `assembleRelease` as **not possible**,
  full stop — use CI, or the lighter-weight `gradlew signingReport` (no native compile,
  only needs the project to *configure*) if you just need to sanity-check signing
  config without a full build.
- **lightningcss** — `react-native-css` → `lightningcss` fails to parse the (perfectly
  valid) Tailwind-v4 `apps/mobile/src/global.css` under bun's store on Windows
  (`failed to deserialize; expected an object-like struct named Specifier`). It's a
  Windows native-binary issue with no local fix; it does not occur on Linux.

Desktop builds fine locally on Windows. Android cannot be built on the Windows host —
but **WSL2 is a working local alternative**: both walls above are properties of the
Windows host, not the project, and neither occurs under Linux. See
`docs/records/KNOWN_ISSUES.md` § "Local Android builds via WSL2" for the full setup (userspace
JDK/Node/SDK — WSL sudo needs a password; the repo must live in `$HOME`, never
`/mnt/c`; and raise WSL's default memory or the OOM killer takes Gradle mid-bundle
with no error marker). Short version, once set up:

```bash
wsl -d Ubuntu-24.04
source ~/env.sh && cd ~/tesseract
bun run release:android --skip-preflight   # --skip-preflight is mandatory: no Rust in WSL
cp releases/v*/Tesseract_*.apk /mnt/c/Users/<you>/Downloads/
```

Useful when GitHub Actions minutes are exhausted (this repo is private, so Actions
minutes are metered). CI remains the canonical path for tagged releases.

## One-time setup (already done — kept here for reference / disaster recovery)

### Android release keystore — DONE
Generated and wired: `apps/mobile/android/app/tesseract-release.keystore` +
`apps/mobile/android/keystore.properties` (gitignored, holds the store/key passwords
that `build.gradle` reads to sign release builds).

**Back both the keystore file and its passwords up in a password manager.** Neither is
in git. A lost signing key means you can never ship an update to anyone who installed a
prior APK — they'd have to uninstall and reinstall. It's the one unrecoverable asset here.

To regenerate from scratch (only if truly lost — this invalidates every prior install):
```
cd apps/mobile/android/app
keytool -genkeypair -v -storetype JKS -keystore tesseract-release.keystore \
  -alias tesseract -keyalg RSA -keysize 2048 -validity 10000
```
then recreate `apps/mobile/android/keystore.properties` (sits next to `app/`, not inside):
```properties
storeFile=tesseract-release.keystore
storePassword=<the password you set above>
keyAlias=tesseract
keyPassword=<the key password you set above>
```
If `keystore.properties` is missing, `assembleRelease` still runs but debug-signs (loud
Gradle warning; `release-android.ts` refuses to copy the result unless you pass
`--allow-debug-signing`).

### GitHub Actions secrets — DONE
`release.yml`'s build-mobile job materializes the keystore from 4 repo secrets
(Settings → Secrets and variables → Actions). Re-add only if the repo is recreated:
- `ANDROID_KEYSTORE_BASE64` — the keystore file, base64-encoded:
  ```powershell
  [Convert]::ToBase64String([IO.File]::ReadAllBytes("apps\mobile\android\app\tesseract-release.keystore")) | Set-Clipboard
  ```
- `ANDROID_KEYSTORE_PASSWORD` / `ANDROID_KEY_ALIAS` (`tesseract`) / `ANDROID_KEY_PASSWORD`
  — the same values as in `keystore.properties`.

## Cutting a release

```powershell
bun run release --git 0.2.0
```

One command. It bumps all 9 version sites, runs the full preflight, commits and pushes
`Release v0.2.0` to `main`, **waits for ci.yml to start on that commit**, and only then
pushes the tag — which is what triggers `release.yml`. See `docs/ops/release-flow.md` for each
step and every way it refuses.

> **Push the tag after CI has started, never with the commit.** `release.yml`'s preflight
> refuses a tag whose commit has no CI run at all, so the two-pushes-at-once shape that
> used to be documented here is a race. `release --git` is what removes the race; doing
> it by hand means watching the Actions tab before you tag.

Watch the Actions run. When both builds pass, a GitHub Release appears with the installer,
the APK, `latest.json` and a checksum file per artefact. Then work the smoke checklist
(mirrors `docs/plans/v1.0-polish.md` §5.5) before calling it good: install the installer,
sideload the APK, exercise pairing / sync / models / voice memo.

**Re-running a failed release:** `release --git` refuses a tag that already exists, on
purpose — re-cutting a version is a manual act. Fix it, commit, then move the tag onto
the new commit: `git tag -d v0.2.0; git push origin :refs/tags/v0.2.0; git tag v0.2.0;
git push origin v0.2.0`. (Safe while the release hasn't published — publish only fires when
both builds pass.)

### Local cut (no CI needed)
```powershell
bun run release --local                                  # preflight + build → releases/v<ver>/
gh release create v0.2.0 releases\v0.2.0\* --generate-notes
```
On the Windows host that builds the **installer only**, with its `SHA256SUMS.txt`: the
Android half is skipped because `assembleRelease` cannot run here (see "Why Android
builds on CI" above). Run the identical command inside WSL2 and it builds the APK too,
or pass `--android` to attempt it anyway.

`bun run release:desktop` and `bun run release:android` are those two steps individually.
All of them accept `--skip-preflight` (skip the typecheck+lint+test gate; **required under
WSL**, which has no Rust toolchain for `cargo test`); the Android ones also take
`--allow-debug-signing`. None of it is signed for the updater — that is
`scripts/local-release.ps1` and `docs/ops/local_release.md`.

## Gotchas (learned the hard way — see docs/records/KNOWN_ISSUES.md § v0.1.0)

- **versionCode only ever goes up.** `bump` derives the Android versionCode from semver
  (`0.2.0` → `2000`) and *refuses* to bump to a value ≤ the current one — Android won't
  install an APK whose versionCode is lower than what's already installed. To deliberately
  renumber downward (only safe if nothing has shipped yet), temporarily set the current
  `versionCode` in `apps/mobile/android/app/build.gradle` below your target, then run `bump`.
- **Native modules must match React Native.** `@10play/tentap-editor` 0.7.4 wouldn't compile
  against RN 0.85 (the RN that Expo 56 pins) — its ViewManager Kotlin called removed APIs.
  Fixed by bumping tentap to 1.0.1. When RN moves, expect to bump native modules (tentap,
  reanimated, worklets, op-sqlite, …) with it.
- **CI disk + ABIs.** Android native builds (NDK + `llama.rn`/`whisper.rn` `.so` libs) exhaust
  the runner's ~14 GB, so build-mobile frees ~20 GB of unused toolchains first and builds
  **arm64-v8a only** (`reactNativeArchitectures` in `apps/mobile/android/gradle.properties`).
  arm64-v8a covers every modern phone; add `armeabi-v7a` back only if you need 32-bit devices.
  Nobody sideloads x86. **`expo prebuild` silently resets this line back to the 4-ABI default**
  (`armeabi-v7a,arm64-v8a,x86,x86_64`) — if a release build suddenly balloons in time/memory or
  the APK grows, check this line first and re-pin it to `arm64-v8a`.
- **A tag cannot read another tag's cache (v0.30.5).** GitHub scopes a cache to the ref that
  saved it; a run on a tag reads its own tag's caches and the default branch's, nothing else.
  So a cache `release.yml` saves is invisible to every later release, and until v0.30.5 the
  Android build restored nothing at all: 38m50s cold, every time. Two rules follow:
  **`release.yml` only restores** (`actions/cache/restore`, `save-if: false` on rust-cache,
  `save-caches: "false"` to the Android action), and **anything a release should start warm
  from must be saved by a run on `main`**, which is what ci.yml does for Rust and bun and
  `android-cache.yml` does for Gradle and ccache. The static test named above enforces the
  first. To check the second is working, read `android-cache`'s "ccache statistics" step:
  zero calls means the launcher never reached CMake.
- **Gradle JVM memory.** `org.gradle.jvmargs` in `gradle.properties` is bumped to
  `-Xmx4096m -XX:MaxMetaspaceSize=2048m` — the New-Architecture codegen + the full Expo module
  graph overran a 512m Metaspace cap with `OutOfMemoryError: Metaspace` on ubuntu-latest. If it
  recurs after adding more native modules, raise Metaspace further or set `org.gradle.parallel=false`
  (slower, but fewer concurrent worker JVMs each holding class metadata).
- **gradlew exec bit.** Pushing from Windows can drop gradlew's `+x` bit; `release.yml` chmods
  it defensively, but if a fresh clone can't run it:
  `git update-index --chmod=+x apps/mobile/android/gradlew`.
- **Release signing wiring — same trap class as the ABI pin above.** `expo prebuild --clean`
  regenerates `apps/mobile/android/app/build.gradle` wholesale, which silently drops the
  `keystore.properties`-loading block (found regressed once already — see docs/records/KNOWN_ISSUES.md §
  "Android release-signing regression"). Symptom: `assembleRelease` succeeds but the release
  buildType is debug-signed (check with `apksigner verify --print-certs` — a debug-signed APK's
  cert CN is `CN=Android Debug, O=Android`). If a prebuild is ever re-run, re-apply the
  conditional `signingConfigs.release` + release buildType wiring described above, same as
  re-pinning the ABI line.
- **Splash screen — third of the same trap class (v0.24.4).** The splash lives in four
  hand-edited native files: `res/values/styles.xml` (`Theme.App.SplashScreen`, parented to
  androidx's `Theme.SplashScreen`), `res/values{,-night}/colors.xml`
  (`splashscreen_background`), `MainActivity.kt` (`SplashScreenManager.registerOnActivity`
  with `setTheme(R.style.AppTheme)` left commented out), and the vector drawables in
  `res/drawable{,-night}/splashscreen_logo.xml`. Unlike the two traps above, `app.config.ts`
  now carries an `expo-splash-screen` plugin entry that reproduces all of it, so a prebuild
  *should* regenerate rather than regress — but it regenerates from
  `apps/mobile/assets/splash/`, and it will delete `res/drawable-night/` and rewrite
  `res/drawable/ic_launcher_background.xml` on the way. Symptom of a regression: a white
  launch screen, or Expo's placeholder chevron instead of the Tesseract mark. That was the
  state of this project from scaffold until v0.24.4.
- **Every job "fails" in about 2 seconds with no log: that is billing, not the build
  (2026-09-25).** GitHub refuses to start a job when "recent account payments have failed or
  your spending limit needs to be increased"; `gh run view <id>` shows it as an annotation and
  `--log-failed` finds nothing. It hit every run from 2026-09-25 12:15 UTC on, including
  0.14.1's release, which is tagged but published nothing. Fix it in GitHub → Settings →
  Billing & plans, then `gh run rerun <id>`; until then only the local cut below publishes.

`.github/workflows/ci.yml` runs typecheck + tests on every push/PR to `main` — no secrets
required for that one.

## Auto-update (ADR-0018 — wired; needs 3 secrets before first use)

Both apps now self-update from the GitHub Release the pipeline already produces —
see [`docs/adr/0018-auto-update.md`](../adr/0018-auto-update.md) and
[`docs/plans/auto-update.md`](../plans/auto-update.md). Three secrets must be set
in the repo (Settings → Secrets and variables → Actions) before the update paths work:

### Desktop updater signing — `TAURI_SIGNING_PRIVATE_KEY` + `..._PASSWORD`
The keypair is generated; the **pubkey is committed** in `tauri.conf.json`. The
private key + password are what CI uses to sign each installer so the app can
verify it. **Back both up in the password manager** — this is a *second*
unrecoverable asset alongside the Android keystore (lose it and desktop installs
can't verify updates until manually replaced with a new-pubkey build).

- `TAURI_SIGNING_PRIVATE_KEY` — the full contents of the generated private key file.
- `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` — the password set when generating it.

To regenerate from scratch (invalidates auto-update for every prior desktop install —
they'd need a manual reinstall of a build carrying the new pubkey):
```powershell
cd apps/desktop
bun run tauri signer generate -w tesseract-updater.key -p <password>
# put the printed pubkey into tauri.conf.json > plugins.updater.pubkey,
# then set the two secrets above from the .key file + password. Do NOT commit the .key.
```

The **desktop build hard-fails without these two** (it can't sign). `build-desktop`
passes them into `tauri build`; `createUpdaterArtifacts` emits the `.sig`; the
`publish` job assembles `latest.json` (the manifest the app polls at
`releases/latest/download/latest.json`).

### Mobile OTA — `EXPO_TOKEN` + one-time channel link
JS-only changes ship over-the-air via EAS Update (`u.expo.dev`), so most releases
don't need an APK reinstall. Native changes (llama.rn/whisper.rn) bump the
`fingerprint` runtimeVersion automatically and are offered as a new APK instead.

- `EXPO_TOKEN` — an Expo account access token (expo.dev → Account → Access tokens).
- One-time channel setup (needs the token / an `eas login`):
  ```
  cd apps/mobile
  bunx eas-cli@latest update:configure           # reconcile native config if needed
  bunx eas-cli@latest channel:create production   # channel 'production' → branch 'production'
  ```

The OTA publish job (`publish-ota`) runs *after* the GitHub Release publishes and is
**`continue-on-error`** — until `EXPO_TOKEN` + the channel exist it simply skips, and
the core release (installer + APK) still ships. The mobile OTA native binding is
**verified on the first real CI release + a device** — see `docs/records/KNOWN_ISSUES.md`.
