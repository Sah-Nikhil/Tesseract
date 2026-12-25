# Release flow — two commands, one version

One version, one tag, both apps. There are exactly two ways to cut a release and
they share every check:

| | command | builds | publishes |
|---|---|---|---|
| **CI release** | `bun run release --git <version>` | GitHub Actions | a GitHub Release and the updater manifest |
| **Local release** | `bun run release --local` | this machine | nothing |
| **Both** | `bun run release --all <version>` | this machine *and* Actions | same as `--git` — the local build is a rehearsal |

For the *why* behind the pipeline (Android-on-CI, keystore, artifacts) see
[`docs/ops/git-release.md`](git-release.md) and
[`docs/adr/0015-release-and-distribution.md`](../adr/0015-release-and-distribution.md).
For the **signed** local build (updater `.sig`, APK out of WSL2) see
[`docs/ops/local_release.md`](local_release.md) and `scripts/local-release.ps1` — that is a
third, heavier path and `--local` is not a replacement for it.

---

## The CI release

```bash
bun run release --git 0.9.6
```

That is the whole flow. The script refuses before it writes anything, then does
each step in an order that cannot race:

1. **Refuses early.** `gh` not logged in; not on `main`; `main` not level with
   `origin/main`; uncommitted changes outside the version files; the tag already
   exists locally or on the remote. Nothing has been written at this point.
2. **Bumps** — `bun run bump <version>`, see below.
3. **Preflight** — `typecheck`, `lint`, `tokens:check`, `brand:check`, `downloads:check` (v0.37: every
   pinned model and runtime URL answers an anonymous `HEAD`; needs the network, local only), `test`.
   All five, after the bump, because they read the new version. A failure stops
   here, with nothing committed and nothing pushed.
4. **Commits and pushes** `Release v0.9.6` to `main` — only the version files.
5. **Waits for a CI run to exist** on that commit (up to 3 minutes), then tags
   and pushes the tag.

Step 5 is the one worth understanding. `release.yml`'s preflight **refuses a tag
whose commit never ran CI** — it used to run a reduced set of checks inline
instead, which could only ever cover the Linux-able layer and so reported a
release as checked while the entire Rust core went untested. Pushing the commit
and the tag in the same breath can land the tag first; waiting is what makes that
impossible.

If the script dies after the push, it prints the exact commands to finish by hand.

### What happens on the tag

`.github/workflows/release.yml` runs: preflight (tag/version match, then it waits
for **every** `ci.yml` job to pass on that exact commit) → the Windows installer,
the Android APK and the best-effort macOS app in parallel → publish. The release
publishes only if the Windows and Android builds pass; macOS is
`continue-on-error` and can never block it.

**The Hindi speech engine (v0.40).** Both release paths compile it before the Windows installer
(`bun scripts/build-speech-server.ts`, about four minutes): `build-desktop` on the runner and
`release-desktop.ts` here. The script makes one exe for processors with AVX2 and one for every other
64-bit PC, and stops the release if either cannot start, computes wrongly, cannot use a folder named in
Devanagari (as a Windows user name can be), needs a DLL that a fresh Windows lacks, or contains
instructions its PCs may not have. The notices step inside `tauri build` refuses a Windows installer
without both. `ci.yml`'s "Hindi speech engine (Windows)" runs the same script when the engine's sources
change and once a day, so a broken build shows before a tag.

Each artefact ships with its checksum file — `SHA256SUMS.txt`,
`SHA256SUMS-android.txt`, `SHA256SUMS-macos.txt` — verifiable with
`sha256sum -c`. The `.sig` files and `latest.json` are the in-app updater's
(ADR-0018), not something to download by hand.

## The local release

```bash
bun run release --local
```

Same preflight, then builds into `releases/v<version>/` with checksum files, and
prints the `docs/plans/v1.0-polish.md` §5.5 smoke-test checklist. **It pushes
nothing and writes no tag**, so `release.yml` (tag-triggered) never fires.

**On Windows it builds the desktop installer only.** A local Windows
`assembleRelease` is not merely discouraged, it is impossible — the CMake
object-path limit and lightningcss both wall it, with no local workaround
(`docs/ops/git-release.md`, "Why Android builds on CI"). Run the same command *inside
WSL2* and it builds the APK too, which is what `scripts/local-release.ps1`
does for you.

Flags, all local-only — `release --git` refuses every one of them:

- `--skip-preflight` — when you have just run the suite by hand.
- `--allow-debug-signing` — build the APK without a release keystore. The result
  is **not distributable**: it carries a different signing certificate from every
  install already out there, so nobody can upgrade onto it.
- `--android` / `--no-android` — override the platform default above, in either
  direction. `--android` on Windows re-tests the wall without editing anything.

This build is **unsigned** for the updater, so it writes no `latest.json`. Use
`scripts/local-release.ps1` when you need the signed pair.

`bun run release:desktop` and `bun run release:android` are the same two steps
individually.

## Both at once

```bash
bun run release --all 0.9.6
```

`--git` with a **signed** local build wedged between the push and the tag. It is
`docs/ops/releases-master.md`'s mode D as one command:

1. `--git`'s refusals, plus three of its own, all before anything is written:
   Windows host, `scripts/release.secrets.ps1` present, and **`pwsh` on PATH**.
   Those come **first**, because the expensive half runs after a push and finding
   a missing prerequisite then would strand a bump on `main` — which is exactly
   what happened on the first real run.
2. Bump, preflight, commit, push `main` — same as `--git`.
3. **`scripts/local-release.ps1`**: signed installer here, signed APK out of WSL2,
   `latest.json` assembled. 20–40 minutes, foreground.
4. Only if that succeeds: wait for CI, tag, push the tag.

The order is forced, not chosen. The WSL half fetches `origin/main` into its own
checkout and refuses if the version there isn't the one being built, so the bump
**must** be pushed before it runs. And the rehearsal sits before the tag because
the tag is the point of no return — pushing it starts a publish, and a rehearsal
after that is a post-mortem.

If the local build fails, the bump is on `main` and no tag was written, so nothing
published. The script prints both ways out: rerun the local half alone, or skip it
and tag the commit that is already there.

**It does not build macOS.** Tauri cannot cross-compile to macOS from Windows. On a
Mac, `bun run build:macos` makes a `.dmg` (`docs/ops/run.md` § 0b), but a release's
Mac file comes from CI's `build-desktop-mac` — best-effort there, and unable to block the
release either way. `--all` gets you Windows + Android locally, all three from CI.

**The local artefacts are not what ships.** CI rebuilds from the same commit and
publishes its own; don't `gh release create` the local ones on top. They are there
to smoke-test while CI runs.

**Every `.ps1` here needs PowerShell 7 (`pwsh`), not Windows PowerShell 5.1.** 5.1
reads a script with no byte-order mark as ANSI, so a single em dash inside an error
string is enough to stop the file parsing, with three errors that point nowhere
near the cause. All four `scripts/*.ps1` now carry a BOM so 5.1 can read them too,
and a test enforces that, but `--all` still pins `pwsh` and refuses without it.

---

## Step 1 in detail — the bump

```bash
bun run bump 0.2.0
```

`scripts/bump-version.ts` writes the new version into **all 8 places** it lives (7 files),
so nothing drifts:

- `apps/desktop/package.json`
- `apps/desktop/src-tauri/tauri.conf.json`
- `apps/desktop/src-tauri/Cargo.toml`
- `apps/desktop/src-tauri/Cargo.lock`
- `apps/mobile/package.json`
- `apps/mobile/app.json`
- `apps/mobile/android/app/build.gradle` (`versionName` **and** the derived
  `versionCode` = `major*1_000_000 + minor*1_000 + patch`, e.g. `0.2.0` → `2000`)

Until v0.32.2 the list also had `AndroidManifest.xml` (`EXPO_RUNTIME_VERSION`, which
decided which installs an OTA update reached). OTA updates were removed then.

That same list is `BUMP_COMMIT_FILES` in `scripts/lib/release-utils.ts`, which is
what `release --git` stages and what it allows to be dirty. A test asserts the two
stay equal; if you teach the bump a new file, add it there in the same edit.

Guards that stop you early (each exits non-zero, changes nothing):

- **Bad format** — must be `major.minor.patch`, minor/patch each `< 1000`.
- **Not monotonic** — refuses a `versionCode` that isn't strictly greater than the
  current one (catches re-running the same version, or going backwards).
- **Anchor drift** — each of the 9 edits must match exactly once, so a file that
  changed shape fails the bump instead of being silently skipped.

> **Always bump with this command** (`release --git` does). Hand-editing a version
> file, or tagging without bumping, is exactly what makes release preflight fail
> with `tag vX does not match the repo version`.

## Step 2 in detail — watching CI

Open the Actions tab; the run is named for the tag. When it goes green the GitHub
Release with the installer, APK and `latest.json` is live.

`ci.yml` also runs on every push and PR to `main`, on a daily schedule and on
demand (`workflow_dispatch`). The daily run is there for what breaks with no
commit behind it. Its jobs are the release gate, so **adding a job to `ci.yml`
gates releases from the moment it lands** — and a skipped job is not a success.

---

## If the tag already exists (re-tagging)

`release --git` refuses outright. Re-cutting a version is a deliberate, manual
act:

```bash
git tag -f -a v0.2.0 -m "Release v0.2.0"   # move the tag onto the new commit
git push origin v0.2.0 --force
```

⚠️ Force-pushing a tag re-triggers CI. If a GitHub Release for that version was
already created, **delete that release (and any draft assets) first** on the
Releases page, or the re-run may fail to recreate it.

---

## Notes

- Package manager is **bun** — never `npm run`.
- The Rust toolchain is pinned in `rust-toolchain.toml` and must stay in step with
  the `dtolnay/rust-toolchain@` refs in both workflows. Clippy runs with
  `-D warnings`, so an unpinned toolchain lets a new Rust release fail CI with no
  commit behind it.
- Desktop builds fine locally on Windows. Android cannot: two Windows-host walls
  (CMake object-path length, lightningcss) block `assembleRelease` with no local
  fix, and neither occurs under Linux — see `docs/ops/git-release.md`. CI or WSL2, always.
- The signing keystore is the one unrecoverable asset — back up
  `apps/mobile/android/app/tesseract-release.keystore` and its passwords in a
  password manager (details in `docs/ops/git-release.md`).
