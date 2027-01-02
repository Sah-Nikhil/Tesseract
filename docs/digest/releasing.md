# Releasing — one page

Sources: `docs/ops/releases-master.md` (the mode switch), `docs/ops/local_release.md` (manual build),
`docs/ops/git-release.md` (CI build), `docs/ops/release-flow.md`. Read those before an actual release; this
is the shape.

## One version, two pipelines

`bun run bump <version>` rewrites every copy of the version at once: desktop
`package.json`, `tauri.conf.json`, `Cargo.toml`, mobile `package.json`, `app.json`,
and `build.gradle`'s `versionCode`/`versionName` (until v0.32.2 also the manifest's
`EXPO_RUNTIME_VERSION`). `versionCode = major*1e6 + minor*1e3 + patch` and is strictly
increasing, so a bump cannot be walked back.

**Always the release version, never a working-tree phase number.**

## Two modes

**A — local.** Bump, commit, push `main` (WSL's Android build fetches that commit), do
**not** push a tag, run `bun run release --local --android` (or `.\scripts\local-release.ps1
-Version <v>`), work the `docs/ops/local_release.md` §6 checklist, then `gh release create` by
hand. Since v0.28.3 the local path signs the installer, writes the `.sig` and `latest.json`,
and builds the APK in WSL itself. Costs no Actions minutes; ties
up the machine for the 20–40 minute Android build; easy to forget the publish step — and a
build that skips it reaches nobody through the updater.

**B — CI.** Bump, commit, push `main`, then `git tag -a v<version>` and push the tag —
that push is the entire trigger. CI runs preflight → desktop + mobile + mac in parallel →
publish (creates the Release and assembles `latest.json`). The **only** way to get
the macOS build, which is best-effort and never blocks the release.

Switching between them needs no version reservation. The one real collision is
republishing the same version through the other pipeline: `gh release create` errors,
while CI's publish silently overwrites. Bump a patch instead.

## What actually happened here

Pushed tags, i.e. CI-built and published: `v0.7.0`, `v0.8.0`, `v0.8.2`, `v0.9.0`,
`v0.10.1`, `v0.11.0`, `v0.12.0`, `v0.12.1`, **`v0.13.1`, `v0.14.0`**. `v0.14.1` is pushed but
unpublished: GitHub refused its CI run over billing.
Local-only, tagged here and never pushed: `v0.8.1`, `v0.8.3`, `v0.9.1`, `v0.9.2`, `v0.9.3`,
`v0.9.4`. **Six builds have no tag at all** — `0.9.5`, `0.12.2`, `0.12.3` and `0.12.4`, cut
locally with nothing naming them; `0.10.0`, which was bumped and pushed to `main` but died
in the local build before the tag step (`powershell` 5.1 vs `pwsh`); and `0.13.0`, bumped and
pushed and replaced four minutes later by 0.13.1. Checked against `git tag -l`,
`git ls-remote --tags origin` and `gh release list` on 2026-09-26.

**0.20.0 is the newest published Release** (2026-12-26), built locally like 0.16.1 and 0.17.0. The
table in `docs/ops/releases-master.md` says what each one holds. The rest of this section is as
of 2026-09-26, when 0.14.0 was the newest. 0.14.1 exists only in `releases/v0.14.1/`: **GitHub has refused every Actions job since
2026-09-25 12:15 UTC over billing**, so its tag push built nothing, and CI hasn't checked
anything merged since then either. 0.12.2–0.12.4 were cut locally and reach an installed copy
only by hand. The phone's
0.12.3 was installed that way. The 0.9.1–0.9.5 gap was never published and its artifacts are
now gone from `releases/` too. And the phone side of a release still does not travel by
updater at all: `latest.json` carries `windows-x86_64` only, so an APK reaches a phone by hand
or not at all.

## Traps that have each cost a release

- **`android/` is committed and hand-patched.** An `expo prebuild --clean` would wipe three
  hand edits: the ABI pin, the release signing block, and the splash plugin config.
- **The local path must run `bun install --frozen-lockfile`.** It didn't until 2026-08-15,
  so the APK was built against whatever `node_modules` was lying around — and autolinking
  reads `node_modules`, so the result compiles clean and crashes at runtime.
- **OTA was inert for roughly eight releases** (no `EXPO_RUNTIME_VERSION` in the manifest;
  expo-updates fell through to `DisabledUpdatesController` with only a `logger.warn`), then
  failed in CI from 0.15.0. v0.32.2 removed OTA altogether: no bundle was ever verified.
- **The Mac `.dmg` is ad-hoc-signed, not notarized.** Open it once, then System Settings → Privacy & Security →
  Open Anyway (right-click → Open stopped working in macOS 15).
- **Android release signing regressed once** and shipped debug-signed builds. Verify the
  signature as part of the checklist, not by assumption.
- **`bun run release --local` could not sign at all until v0.28.3** — it failed sixty seconds
  after a successful compile. It now checks for the key before building.
- **Tauri's installer kills any running `desktop.exe`, by name** (v0.30.2). Never run a
  Tesseract installer, test or real, beside another `desktop.exe` you care about. Renaming
  the binary is an open decision (`KNOWN_ISSUES.md` § v0.30.2).

## Before calling a release done

`bun run typecheck && bun run lint` · `bun run test` · `bun run tokens:check` ·
`bun run brand:check` ·
then the manual checklists — `docs/records/user_test.md` for desktop, `docs/records/mobile_test.md` for the phone.
The suite settles arithmetic; the checklists are where a claim actually gets settled.
