# Releasing — one page

Sources: `docs/ops/releases-master.md` (the mode switch), `docs/ops/local_release.md` (manual build),
`docs/ops/git-release.md` (CI build), `docs/ops/release-flow.md`. Read those before an actual release; this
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
`docs/ops/local_release.md` §6 checklist, then `gh release create` by hand. The OTA push is manual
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

Pushed tags, i.e. CI-built and published: `v0.7.0`, `v0.8.0`, `v0.8.2`, `v0.9.0`,
**`v0.10.1`, `v0.11.0`**.
Local-only, tagged here and never pushed: `v0.8.1`, `v0.8.3`, `v0.9.1`, `v0.9.2`, `v0.9.3`,
`v0.9.4`. **Two builds have no tag at all** — `0.9.5`, whose artifacts sit in `releases/`
with nothing naming them, and `0.10.0`, which was bumped and pushed to `main` but died in
the local build before the tag step (`powershell` 5.1 vs `pwsh`), leaving no
`releases/v0.10.0/` either. Checked against `git tag -l` on 2026-09-15.

**Corrected 2026-09-15: publishing resumed.** This page said "the newest published Release
is 0.9.0" for a month, and that stopped being true on 2026-09-14. **0.11.0 is the newest
published Release**, so the desktop auto-updater is live again after the 0.9.1–0.9.5 gap,
which was never published and never will be. Anything built in mode A that is meant to reach
an installed copy still needs the manual `gh release create`. And the phone side of a release
still does not travel by updater at all: `latest.json` carries `windows-x86_64` only, so an
APK reaches a phone by hand or not at all — including 0.11.0's, which is the first one to
contain v0.24.8, v0.24.10 and v0.26.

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
then the manual checklists — `docs/records/user_test.md` for desktop, `docs/records/mobile_test.md` for the phone.
The suite settles arithmetic; the checklists are where a claim actually gets settled.
