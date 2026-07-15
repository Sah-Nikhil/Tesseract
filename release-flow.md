# Release flow — bump & push

The exact steps to cut a release. One version, one tag, both apps. CI does the
building. For the *why* behind the pipeline (Android-on-CI, keystore, artifacts)
see [`git-release.md`](git-release.md) and
[`docs/adr/0015-release-and-distribution.md`](docs/adr/0015-release-and-distribution.md).

## TL;DR

```bash
bun run bump <major.minor.patch>   # e.g. bun run bump 0.2.0
# then run the git commands it prints
```

That's the whole flow. The rest of this file explains each step.

---

## Step 1 — bump the version

```bash
bun run bump 0.2.0
```

This runs `scripts/bump-version.ts`, which writes the new version into **all 7
places** it lives, so nothing drifts:

- `apps/desktop/package.json`
- `apps/desktop/src-tauri/tauri.conf.json`
- `apps/desktop/src-tauri/Cargo.toml`
- `apps/desktop/src-tauri/Cargo.lock`
- `apps/mobile/package.json`
- `apps/mobile/app.json`
- `apps/mobile/android/app/build.gradle` (`versionName` **and** the derived
  `versionCode` = `major*1_000_000 + minor*1_000 + patch`, e.g. `0.2.0` → `2000`)

Guards that will stop you early (each exits non-zero, changes nothing):

- **Bad format** — must be `major.minor.patch`, minor/patch each `< 1000`.
- **Not monotonic** — refuses a `versionCode` that isn't strictly greater than the
  current one (catches re-running the same version, or going backwards).

> **Always bump with this command.** Hand-editing a version file, or tagging without
> bumping, is exactly what makes CI's preflight fail with
> `tag vX does not match apps/desktop/package.json version`.

## Step 2 — run the git commands it prints

After bumping, the script prints the exact commands to finish — copy-paste them.
For a normal new version they are:

```bash
git add -A
git commit -m "Release v0.2.0"
git push origin main
git tag -a v0.2.0 -m "Release v0.2.0"
git push origin v0.2.0
```

**Pushing the tag is what triggers the release.** `.github/workflows/release.yml`
runs on the `v*` tag: preflight (typecheck + full test suite + the tag/version match
check) → build desktop (Windows NSIS installer) → build mobile (signed Android APK) →
publish a GitHub Release with both artifacts. The release publishes **only if both
builds pass** — a red mobile build blocks the whole thing, desktop included.

## Step 3 — watch CI

Open the Actions tab; the run is named for the tag. When it goes green, the GitHub
Release with the installer + APK is live. If preflight fails on the version-match
check, you skipped Step 1 — bump properly and re-tag (see below).

---

## If the tag already exists (re-tagging)

If you already pushed the tag before bumping (or need to re-cut the same version),
the bump script detects the existing tag and instead prints the **force-move** path:

```bash
git add -A
git commit -m "Release v0.2.0"
git push origin main
git tag -f -a v0.2.0 -m "Release v0.2.0"   # move the tag onto the new commit
git push origin v0.2.0 --force
```

⚠️ Force-pushing a tag rewrites the tag GitHub already saw and **re-triggers CI**. If
a GitHub Release for that version was already created, **delete that release (and any
draft assets) first** on the Releases page, or the re-run may fail to recreate it.

---

## Notes

- Package manager is **bun** — never `npm run`.
- Desktop builds fine locally on Windows; Android is CI-only (path-length + lightningcss
  walls on Windows — see `git-release.md`). So the normal path is always bump → tag →
  let CI build, not a local build.
- The signing keystore is the one unrecoverable asset — back up
  `apps/mobile/android/app/tesseract-release.keystore` and its passwords in a password
  manager (details in `git-release.md`).
