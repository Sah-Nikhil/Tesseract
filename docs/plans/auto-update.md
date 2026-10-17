# Plan — In-app auto-update (both apps)

Standalone infra plan (not a roadmap phase). Settles the two mechanisms ADR-0015
deferred. Canonical decisions: [ADR-0018](../adr/0018-auto-update.md).

**Historical plan.** v0.32.2 removed mobile OTA updates and the `EXPO_TOKEN` secret. The
instructions below record the original build; follow
[v0.32.2](v0.32.2-signed-ota-updates.md) for the current mobile update path.

## Goal

Both apps detect and install their own updates from the existing GitHub Release,
so the user never again manually uninstalls/reinstalls to update.

## Exit criteria

- Desktop: launching an old build against a newer GitHub Release surfaces an
  "Update available" prompt; installing it updates in place and relaunches.
- Mobile: a JS-only release reaches existing installs over-the-air with no
  reinstall; a native release is offered as a new APK download.
- Both: Settings → "Check for updates" reports up-to-date vs. available and
  errors, on demand.

## Prereqs (one-time — see `docs/ops/git-release.md`)

1. **Desktop updater keypair** — generated (`bunx tauri signer generate`). Pubkey
   is committed in `tauri.conf.json`. Set two GitHub secrets from the generated key:
   - `TAURI_SIGNING_PRIVATE_KEY` — the full contents of the private key file.
   - `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` — its password.
   **Back the private key + password up in the password manager** (second
   unrecoverable asset after the Android keystore).
2. **EAS Update** — `EXPO_TOKEN` secret (Expo account → access token), and a
   one-time channel↔branch link:
   ```
   cd apps/mobile
   bunx eas-cli@latest update:configure          # if not already reconciled
   bunx eas-cli@latest channel:create production  # links channel 'production' → branch 'production'
   ```

## Scope

**In:** Tauri updater plugin (desktop); `expo-updates` OTA + GitHub-API APK check
(mobile); `latest.json` generation + OTA publish in CI; a manual check in both
Settings screens.

**Out:** desktop OTA (Tauri is whole-installer only — ADR-0018); in-app Android
install-intent (opens the release URL instead — ADR-0018); iOS (far-future,
ADR-0011); delta/patch installers; staged rollouts.

## Decision table

| Question | Decision | Why |
|---|---|---|
| Desktop update transport | `tauri-plugin-updater` → `latest.json` on GitHub Release | First-party, signature-verified, NSIS-compatible (ADR-0015 already chose NSIS for this) |
| Desktop update trust | Dedicated updater keypair; pubkey committed, privkey in CI secret | Stops a tampered manifest pushing arbitrary code |
| Mobile JS updates | EAS Update (`expo-updates`), channel `production` | Seamless no-reinstall path for the common (JS-only) case |
| Mobile native updates | GitHub Releases API version check → open APK URL | Sideload-only; no store; URL hand-off avoids fragile install-intent |
| runtimeVersion policy | `fingerprint` | Auto-scopes OTA to the matching native runtime; can't be forgotten |
| Desktop UX | silent check, prompt before install | Install restarts the app |
| Mobile OTA UX | fully silent, apply next cold start | JS swap is invisible and safe on the same runtime |
| Manual check | button in both Settings screens | The literal ask ("a 'check for updates' thing") |

## Work breakdown (done)

**Desktop**
- `Cargo.toml`: `tauri-plugin-updater`, `tauri-plugin-process` (cfg(desktop) in `lib.rs`).
- `tauri.conf.json`: `plugins.updater` (endpoint + pubkey), `bundle.createUpdaterArtifacts`.
- `capabilities/default.json`: `updater:default`, `process:allow-restart`.
- `src/lib/updater.ts`: launch (silent-prompt) + manual (reports both) checks.
- `App.tsx`: launch check. `screens/Settings.tsx`: "About" page + button.

**Mobile**
- `app.json`: `runtimeVersion.policy = fingerprint`, `updates` block (`u.expo.dev/<projectId>`).
- `AndroidManifest.xml`: `ENABLED=true`, `EXPO_UPDATE_URL`, channel headers meta-data.
- `src/lib/semver.ts` (+ `.test.ts`): pure version compare, isolated for unit test.
- `src/lib/updates.ts`: OTA (`expo-updates`) + GitHub-API APK check.
- `_layout.tsx`: silent OTA on launch. `settings.tsx`: "About" row + button.

**CI (`release.yml`)**
- `build-desktop`: signing env on `tauri build`; upload `.sig` alongside the installer.
- `publish`: generate `latest.json` from the `.sig` + versioned asset URL.
- `publish-ota`: `eas update --branch production` after publish (`continue-on-error`).

## Verification

- Desktop: `bun --cwd apps/desktop run typecheck`; `cargo build --lib` in
  `src-tauri`. Runtime update loop needs an actual older-vs-newer Release pair —
  cut one test release, install it, cut a second, confirm the prompt. (Manual;
  see `docs/records/user_test.md`.)
- Mobile: `bun --cwd apps/mobile run typecheck`; `bunx jest src/lib/semver.test.ts`.
- Mobile OTA/APK: **CI + device only** — the fingerprint handshake with
  `u.expo.dev` and the APK-URL hand-off can't be exercised in this environment.
  See `docs/records/KNOWN_ISSUES.md` and `docs/records/mobile_test.md`.

## Risks

- **Lost updater key** → desktop installs can't verify updates until manually
  replaced with a new-pubkey build. Mitigation: password-manager backup.
- **runtimeVersion fingerprint mismatch** between the APK build env and the
  `eas update` publish env would silently drop OTAs. Both run in CI on Linux, so
  they should match — confirm on the first release that an OTA actually lands.
- **First release is the real test** of the mobile native config; treat the next
  cut as the acceptance gate for OTA (desktop + APK check are lower-risk).
