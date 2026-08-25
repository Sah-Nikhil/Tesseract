# Releasing — one page

Sources: `releases-master.md` (the mode switch), `local_release.md` (manual build),
`git-release.md` (CI build), `release-flow.md`. Read those before an actual release; this
is the shape.

## One version, two pipelines

`bun run bump <version>` rewrites every copy of the version at once: desktop
`package.json`, `tauri.conf.json`, `Cargo.toml`, mobile `package.json`, `app.json`,
`build.gradle`'s `versionCode`/`versionName`, and `AndroidManifest.xml`'s
`EXPO_RUNTIME_VERSION`. `versionCode = major*1e6 + minor*1e3 + patch` and is strictly
increasing, so a bump cannot be walked back.

**Always the release version, never a working-tree phase number.**

## Two modes

**A — local.** Bump, commit, push `main` (WSL's Android build fetches that commit), do
**not** push a tag, run `.\scripts\local-release.ps1 -Version <v>`, work the
`local_release.md` §6 checklist, then `gh release create` by hand. The OTA push is manual
too. Costs no Actions minutes; ties up the machine for the 20–40 minute Android build; easy
to forget the publish step.

**B — CI.** Bump, commit, push `main`, then `git tag -a v<version>` and push the tag —
that push is the entire trigger. CI runs preflight → desktop + mobile + mac in parallel →
publish (creates the Release and assembles `latest.json`) → OTA. The **only** way to get
the macOS build, which is best-effort and never blocks the release.

Switching between them needs no version reservation. The one real collision is
republishing the same version through the other pipeline: `gh release create` errors,
while CI's publish silently overwrites. Bump a patch instead.

## What actually happened here

Pushed tags, i.e. CI-built and published: `v0.7.0`, `v0.8.0`, `v0.8.2`, `v0.9.0`.
Local-only, tagged but never pushed: `v0.8.1`, `v0.8.3`, `v0.9.1`, `v0.9.2`, `v0.9.3`.

**So the newest published Release is 0.9.0, three behind the working tree.** Anything built
in mode A that is meant to reach an installed copy needs the manual `gh release create`;
without it the auto-updater never sees it. Corrected 2026-08-18: this page used to say 0.9.1
and 0.9.2 shipped no APK — 0.9.2 and 0.9.3 each built one (`releases/v<version>/
Tesseract_<version>_android.apk`). The phone side of a release still does not travel by
updater, though: `latest.json` carries `windows-x86_64` only, so an APK reaches a phone by
hand or not at all.

## Traps that have each cost a release

- **`android/` is committed and hand-patched.** An `expo prebuild --clean` would wipe three
  hand edits: the ABI pin, the release signing block, and the splash plugin config.
- **The local path must run `bun install --frozen-lockfile`.** It didn't until 2026-08-15,
  so the APK was built against whatever `node_modules` was lying around — and autolinking
  reads `node_modules`, so the result compiles clean and crashes at runtime.
- **OTA needs `EXPO_RUNTIME_VERSION` in the manifest.** It was missing for roughly eight
  releases; expo-updates fell through to `DisabledUpdatesController` with a `logger.warn`
  and no other signal. Policy is `appVersion`, so an OTA reaches only installs on the same
  version string — that cost was accepted deliberately.
- **The Mac `.dmg` is ad-hoc-signed, not notarized.** Right-click → Open, once per install.
- **Android release signing regressed once** and shipped debug-signed builds. Verify the
  signature as part of the checklist, not by assumption.

## Before calling a release done

`bun run typecheck && bun run lint` · `bun run test` · `bun run tokens:check` ·
`bun run brand:check` ·
then the manual checklists — `user_test.md` for desktop, `mobile_test.md` for the phone.
The suite settles arithmetic; the checklists are where a claim actually gets settled.
