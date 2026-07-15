# Release setup: one repo-wide version, local scripts first, GitHub Actions dormant until pushed

Tesseract ships two apps (desktop Tauri installer, Android APK) from one monorepo, so they share a single version number and a single release tag (`vX.Y.Z`) rather than independent `desktop-v*`/`mobile-v*` lineages — a release always covers both. The version lives in 6 files kept in sync by `scripts/bump-version.ts`: `apps/desktop/package.json`, `apps/desktop/src-tauri/tauri.conf.json`, `apps/desktop/src-tauri/Cargo.toml` (+ `Cargo.lock`), `apps/mobile/package.json`, `apps/mobile/app.json`, `apps/mobile/android/app/build.gradle`. Android's `versionCode` is derived rather than hand-maintained: `major*1_000_000 + minor*1_000 + patch`, monotonic as long as semver only ascends (enforced by the bump script).

Local release scripts (`scripts/release-desktop.ts`, `release-android.ts`, `release-all.ts`, invoked via `bun run release*`) are the primary path today — this repo has no GitHub remote yet. `.github/workflows/ci.yml` and `release.yml` are written and committed but dormant: they activate the moment the repo is pushed to GitHub and the 4 Android signing secrets are set. See `git-release.md` for the full step-by-step for both paths.

## Revision (2026-07-15, first real release): CI is now the primary path for Android

The "local scripts first, GitHub dormant" framing above is superseded. The repo is now on GitHub, `ci.yml`/`release.yml` are live, and the 4 signing secrets are set. Concretely, for the **Android APK, GitHub Actions (Linux) is now the only working path** — the local `assembleRelease` on Windows hits two platform walls that don't exist on Linux and aren't worth fixing locally: CMake's 250-char object-path limit under bun's `.bun` store (a deep repo root overflows it), and a `lightningcss` native-binary failure parsing `global.css`. Both are diagnosed in `KNOWN_ISSUES.md` § v0.1.0. **Desktop still builds locally** on Windows (`bun run release:desktop`) and is the documented fallback for a desktop-only cut. The canonical release is now: `bun run bump` → commit → push a `v*` tag → `release.yml` builds both and publishes, gated so nothing publishes unless *both* builds pass.

Two operational refinements landed with this (see `git-release.md` "Gotchas"): `build-mobile` frees ~20 GB of unused runner toolchains and builds **arm64-v8a only** (`reactNativeArchitectures` in `android/gradle.properties`), because full multi-ABI native builds exhaust the runner's disk; and the versionCode monotonicity guard had to be temporarily overridden for the deliberate 0.13.0 → 0.1.0 renumber (safe only because nothing had shipped). The EAS-deferred rationale below still holds; `apps/mobile/eas.json` exists but is a stub, not a working profile.

## Considered Options

- Separate versions per app (`desktop-v*`, `mobile-v*` tags) — rejected: more ceremony for a solo dev, no independent-release requirement exists yet.
- Bundle `llama-server.exe` into the Windows installer for a fully offline first run — rejected: keeps the installer small (~30-50MB vs 150MB+), and a bundled Vulkan binary risks GPU mismatch; the in-app "Download all defaults" runtime-fetch path already exists and resolves `{app_data}/bin` first.
- `tauri.conf.json`'s `bundle.targets: "all"` (NSIS + MSI) — rejected in favor of `["nsis"]` only: halves bundle time, and NSIS is Tauri's updater-compatible recommended Windows target; reverting is a one-line config change if MSI is ever needed.
- EAS cloud build for Android now — deferred: local Gradle keeps CI/local builds free and matches the repo's already-bare (ejected) Android workflow. Signing lives entirely in `apps/mobile/android/keystore.properties` (gitignored) + one `build.gradle` conditional, so switching to EAS later is just `eas credentials` uploading the same keystore + adding `eas.json` — no Gradle rework.
- Tauri auto-updater — deferred: no `plugins.updater` config exists yet; releases are manually downloaded from GitHub Releases for now. Revisit alongside EAS once there's more than one active install to keep current.

## Consequences

- A release always ships both apps together, even if only one changed — acceptable at this scale; revisit if desktop/mobile cadences diverge significantly.
- The Android release APK is sideload-only (no Play Store submission configured); losing `apps/mobile/android/app/tesseract-release.keystore` means future releases can't update existing installs under the same signing identity — back it up (see `git-release.md`).
- `apps/mobile/android/app/build.gradle`'s release `signingConfig` falls back to the debug keystore with a loud warning if `keystore.properties` is absent, so `assembleRelease` never hard-fails in dev — but the local release scripts (`release-android.ts`) refuse to proceed without an explicit `--allow-debug-signing` flag, so an unshippable build can't accidentally reach `releases/`.
