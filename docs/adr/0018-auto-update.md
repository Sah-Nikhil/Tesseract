# 0018 — In-app auto-update for both apps

**Status:** accepted (2026-07-18). Extends [ADR-0015](0015-release-and-distribution.md), which deferred both mechanisms below; this settles them. **Amended 2026-10-17:** mobile OTA updates are turned off (see the end of this file); the desktop updater and the mobile APK check stand.

## Context

Every release rebuilds a Windows NSIS installer and an Android APK and publishes them to a single GitHub Release (`vX.Y.Z`, one tag, both apps — ADR-0015). Until now the user updated by hand: download the new installer/APK, uninstall the old app, reinstall. That manual step is the whole motivation here — the apps should detect and pull their own updates from the same GitHub Release the pipeline already produces. No new hosting, no new distribution channel.

Two properties of the existing setup shape the design:

- **The Android APK is sideload-only** (no Play Store — ADR-0015). So there's no store update mechanism to lean on; the app must check and fetch itself.
- **The mobile app has on-device native modules** (`llama.rn`, `whisper.rn`) that change between some — but not most — releases. A JS-only change (UI, logic, a new screen) is far more common than a native change. That split is exactly what over-the-air (OTA) JS updates are for, *provided* an OTA patch is never delivered to an incompatible native runtime.

## Decision

Three mechanisms, all reading the existing tag → CI → GitHub Release pipeline. No self-hosted update server.

### Desktop — Tauri updater plugin

`tauri-plugin-updater` + `tauri-plugin-process`. On launch (and from a Settings button) the app fetches `latest.json` from `releases/latest/download/`, compares versions, and if newer downloads the signed NSIS installer, **verifies its signature against a pubkey baked into `tauri.conf.json`**, runs it, and relaunches. The installer updates in place — no uninstall.

- A dedicated **updater signing keypair** (`tauri signer generate`, separate from any code-signing cert) is the trust anchor: the private key + password are GitHub Actions secrets (`TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`); the pubkey is committed. Without the matching signature the app refuses an update — this is what stops a tampered `latest.json` from pushing arbitrary code.
- `bundle.createUpdaterArtifacts: true` makes `tauri build` emit the detached `.sig`. `latest.json` itself is **not** produced by `tauri build`; the `publish` CI job assembles it from the `.sig` and the versioned asset URL. (We deliberately do **not** use `tauri-action`'s release feature — it would create its own release and conflict with the both-builds-must-pass gate in ADR-0015's `publish` job.)

### Mobile — two layers

1. **OTA (EAS Update / `expo-updates`)** for JS-bundle changes on the same native runtime. Delivered silently: `expo-updates` auto-fetches on launch and applies on the next cold start. The CI `publish-ota` job runs `eas update --branch production` after the GitHub Release publishes.
2. **APK check (GitHub Releases API)** for native changes. The app compares its installed version to the latest release `tag_name`; if the release is newer it opens the release's `.apk` asset URL and hands off to Android's download manager + system installer.

**runtimeVersion policy = `fingerprint`.** `expo-updates` hashes the native project. Change only JS → same fingerprint → the OTA is delivered. Bump `llama.rn`/`whisper.rn`/any native dep → the fingerprint changes automatically → old installs correctly do **not** receive that OTA (it targets a different runtime); they get the new APK instead. The user never tracks "is this native or not" by hand — the fingerprint encodes it. This is the safety property that makes silent OTA acceptable: an OTA can never land on a runtime it wasn't built against.

### Delivery UX

- **Desktop:** silent on launch, but *prompt* before installing (a toast with "Install & Restart") — installing restarts the app, so we never do it under the user.
- **Mobile OTA:** fully silent — fetch on launch, apply next cold start.
- **Both:** a manual **"Check for updates"** button in Settings that reports *both* outcomes ("up to date" / "update available") and surfaces errors. On mobile it checks the GitHub release (native) first, then OTA.

## Considered Options

- **In-app APK install-intent on mobile** (download the APK inside the app, fire an Android `INSTALL_PACKAGE` intent via a FileProvider) — rejected in favour of opening the release URL. The intent path needs a `REQUEST_INSTALL_PACKAGES` permission, a FileProvider `content://` URI, and has real per-Android-version nuance that can't be verified without a device. Opening the URL lets Android's own download manager + installer handle it: zero native surface, verifiable by inspection. The valuable part (detecting that an update exists) is unaffected. Revisit for a smoother in-app flow if the URL hand-off proves clunky in practice.
- **Manual `runtimeVersion` string** (bump a hand-set `"1"` only when native changes) — rejected for `fingerprint`. Simpler machinery, but forgetting to bump it after a native change pushes an OTA that crashes old installs. Fingerprint can't be forgotten; it matches the user's stated mental model ("I won't touch native often").
- **`tauri-action` for the desktop release** — rejected (see above): its release-creation conflicts with the existing both-builds-gated `publish` job. We keep the artifact-upload flow and generate `latest.json` ourselves.
- **A self-hosted update server / static host** — rejected: GitHub Releases already hosts every artifact; `releases/latest/download/latest.json` is a stable URL and `u.expo.dev` hosts OTA. No reason to run infra (consistent with ADR-0009/0013's no-server posture).
- **OTA on desktop too** (ship a JS-only Tauri update without a new installer) — not pursued: Tauri's model is whole-installer replacement, and the desktop has no native/JS split worth optimizing. The installer updater covers everything.

## Consequences

- **The updater signing key is a second unrecoverable asset**, alongside the Android release keystore (ADR-0015). Lose the private key or password and the desktop app can no longer verify updates — existing installs would stop auto-updating until manually replaced with a build carrying a new pubkey. Back both up in the password manager next to the keystore.
- **Three new GitHub secrets** gate the pipeline: `TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`, `EXPO_TOKEN`. The desktop build **hard-fails** without the first two (it can't sign); the OTA job is `continue-on-error` and simply skips without `EXPO_TOKEN`, so the core release still ships.
- **A release still ships both apps together** (ADR-0015) — that's unchanged. OTA adds a *fourth* delivery path (JS-only, mobile) layered on top; it never replaces a full release, only rides along after one.
- **EAS Update requires a one-time channel↔branch link** (`production` channel → `production` branch) and the `EXPO_TOKEN` secret before the first OTA can publish. Until that's done the `publish-ota` job no-ops. See `docs/ops/git-release.md`.
- **The mobile OTA native binding is CI/device-verified only.** `expo-updates` config was wired by editing the committed native project (not a `prebuild --clean`); the fingerprint runtime handshake with `u.expo.dev` can only be confirmed on a real CI build + device. The APK checker and both desktop paths are verifiable without a release. See `docs/records/KNOWN_ISSUES.md`.

## Amendment, 2026-10-17: OTA updates are turned off

**Decision.** Mobile layer 1 above (OTA through EAS Update and `expo-updates`) is removed. Layer 2,
the APK check against GitHub Releases, becomes the phone's only update path. The desktop's Tauri
updater is unchanged. Built in [v0.32.2](../plans/v0.32.2-signed-ota-updates.md): `expo-updates`
is uninstalled, the manifest's `expo.modules.updates.*` entries and app.json's `updates` /
`runtimeVersion` are gone, and `release.yml` has no `publish-ota` job.

**Why.**

- **OTA bundles are unsigned.** The only signature on the phone's update chain is the APK's
  (the release keystore, ADR-0015). An OTA bundle is checked against nothing, so anyone who can
  publish to the EAS project (the Expo account, the `EXPO_TOKEN` secret, or a change to
  `release.yml`'s `publish-ota` job) can push JavaScript to every installed phone on that runtime
  version. That JavaScript is what pairs, encrypts and decides which desktop key to trust, so it
  would undo the planned v0.32 goal that only the paired keys can read the sync.
  `docs/ops/security_findings.md` already listed it.
- **Signing them costs more than they are worth here.** EAS Update code signing needs a paid Expo
  plan (Production or Enterprise); the account is on the free tier and no upgrade is planned.
  Signing without EAS means running a self-hosted server that speaks the `expo-updates` protocol
  and keeping a code-signing certificate, which is the "self-hosted update server" this ADR
  rejected, now for a sideloaded single-user app.
- **The APK path already carries every release**, signed, and the in-app check finds it. OTA only
  saved a reinstall for JS-only changes, and in practice it rarely delivered even that: it was
  inert for 0.5.2 to 0.8.2 (`docs/records/KNOWN_ISSUES.md` § "OTA was inert from the day it was
  'set up'"), the CI job has failed since 0.15.0 ("runtime version policies are not supported"),
  and 0.16.0 and 0.16.1 shipped no OTA at all.

**Consequences.**

- Every phone change, JS-only ones included, ships as a signed APK with a version bump, and
  reaches the phone through Settings' "Check for updates" (the GitHub release's `.apk` URL). A
  phone hotfix now costs a release.
- The "Tesseract Test" app already ran with OTA off (`expo.modules.updates.ENABLED` false,
  `docs/ops/paired-test-runs.md`); from v0.32.2 on there is no flag to set.
- The `EXPO_TOKEN` secret (deleted from GitHub 2026-10-17) and the EAS `production` channel are
  no longer needed. The `runtimeVersion` policy discussion above (fingerprint, then
  `appVersion`) and the "fourth delivery path" consequence become history.
- Phones stop asking `u.expo.dev` only once they install an APK built without `expo-updates`.
  Until then, installed phones still accept an unsigned bundle published for their version.
- `scripts/lib/no-ota-updates.test.ts` fails if the dependency, an import, a manifest entry,
  app.json's keys or a publish step comes back.
