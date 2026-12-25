# Local release — signed desktop `.exe` + signed Android `.apk`, no CI

How to cut a complete, properly signed release entirely on this machine, when GitHub
Actions is unavailable (private repo, metered minutes) or you just want the artifacts in
hand. CI (`docs/ops/git-release.md`) remains the canonical path for tagged releases — this is the
manual equivalent, and it produces the same three assets:

| Asset | Built where | Purpose |
|---|---|---|
| `Tesseract_<ver>_x64-setup.exe` | Windows | Desktop installer |
| `latest.json` | Windows (written by `release:desktop` since v0.28.3; by hand before that) | Desktop auto-update manifest (ADR-0018) — **without it, installed apps never see the update** |
| `Tesseract_<ver>_android.apk` | WSL2 Ubuntu | Android app |

Android **cannot** be built on the Windows host — two Windows-only walls (CMake object-path
limit, lightningcss) block it. WSL2 clears both. See `docs/records/KNOWN_ISSUES.md` § "Local Android
builds via WSL2" for why and for first-time setup.

**No macOS asset here.** A release's Apple Silicon `.dmg` (ADR-0019) builds on GitHub Actions'
`macos-latest` runner (`build-desktop-mac` in `release.yml`) — Tauri can't cross-compile to
macOS from Windows. On a Mac, `bun run build:macos` makes one for your own use (`run.md` § 0b).
A local-only release (this file) never produces a Mac artifact; if you need one, that's
`docs/ops/releases-master.md`'s mode B or D (the git/CI path), not this one.

---

## 0. Prerequisites — the two unrecoverable secrets

Both live outside git, in your password manager. Neither can be read back out of GitHub
Actions secrets, so the password manager is the only copy.

### Desktop updater key
`TAURI_SIGNING_PRIVATE_KEY` (the whole `.key` file contents) + its password. The matching
**public** key is committed in `apps/desktop/src-tauri/tauri.conf.json`. Lose the private
key and every installed desktop app stops being able to verify updates until you ship a
new build carrying a new pubkey — which each user must install manually.

Regenerating (only if truly lost):
```powershell
cd apps\desktop
bun run tauri signer generate -w tesseract-updater.key -p <password>
# paste the printed pubkey into tauri.conf.json > plugins.updater.pubkey
```

### Android release keystore
`apps/mobile/android/app/tesseract-release.keystore` + `apps/mobile/android/keystore.properties`
(both gitignored). Lose these and you can never update anyone who installed a prior APK —
they must uninstall and reinstall.

Regenerating (only if truly lost):
```bash
cd apps/mobile/android/app
keytool -genkeypair -v -storetype JKS -keystore tesseract-release.keystore \
  -alias tesseract -keyalg RSA -keysize 2048 -validity 10000
```
then `apps/mobile/android/keystore.properties` (next to `app/`, **not** inside it):
```properties
storeFile=tesseract-release.keystore
storePassword=<store password>
keyAlias=tesseract
keyPassword=<key password>
```

> **Free do-over, for now.** Because of the signing regression fixed in v0.15.3
> (`docs/records/KNOWN_ISSUES.md` § "Android release-signing regression"), **no APK ever shipped was
> actually release-signed** — every one was debug-signed. So if the keystore is lost,
> regenerating today costs nothing. That stops being true the moment you ship one
> genuinely release-signed APK. Back it up before you do.

---

## 1. Bump the version (Windows, repo root)

One version drives both apps and the tag.

```powershell
bun run bump 0.4.0
```

Syncs 7 files (desktop `package.json`, `tauri.conf.json`, `Cargo.toml`, `Cargo.lock`;
mobile `package.json`, `app.json`, `android/app/build.gradle`) — 8 edits in all, since
build.gradle takes two. (Until v0.32.2 it also rewrote the manifest's
`EXPO_RUNTIME_VERSION`; OTA updates were removed then.) That list is mirrored as
`BUMP_COMMIT_FILES` in `scripts/lib/release-utils.ts`, which is what
`bun run release --git` stages; a test asserts the two stay equal.
It also writes Android `versionName` + `versionCode`, where
`versionCode = major*1_000_000 + minor*1_000 + patch` (0.4.0 → `4000`). It refuses to run
if the new versionCode isn't strictly greater than the current one, and hard-fails if any
anchor pattern doesn't match exactly once.

Then commit and tag — the Android build in WSL pulls this commit, so it must be pushed:

```powershell
git add -A
git commit -m "Release v0.4.0"
git push origin main
git tag -a v0.4.0 -m "Release v0.4.0"
git push origin v0.4.0
```

> Pushing the tag also triggers `release.yml` if you have Actions minutes. Harmless if it
> fails or is skipped — this guide doesn't depend on it. To avoid triggering CI entirely,
> tag locally and push the tag later.

---

## 2. Desktop installer (Windows PowerShell)

```powershell
$env:TAURI_SIGNING_PRIVATE_KEY = Get-Content C:\path\to\tesseract-updater.key -Raw
$env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = "<password>"

bun run release:desktop
```

Runs preflight (typecheck, lint, `tokens:check`, `brand:check`, `downloads:check` — every pinned
model and runtime URL must answer an anonymous request, so a private repo's 401 cannot ship —
the full test suite), then
the Tauri NSIS build, then copies the installer to
`releases/v0.4.0/Tesseract_0.4.0_x64-setup.exe` and writes its SHA-256 into
`releases/v0.4.0/SHA256SUMS.txt` — the same file a CI release publishes, verifiable with
`sha256sum -c`. Add `--skip-preflight` if you just ran the tests. Budget ~20 minutes; the
first build ever also downloads onnxruntime binaries (needs network).

**Third-party notices (v0.36.1, ADR-0056).** `release:desktop` runs
`tauri build --config src-tauri/tauri.bundle.conf.json`. That config's `beforeBuildCommand`
runs `scripts/third-party-notices.ts` first, which writes `THIRD_PARTY_NOTICES.txt` and
`.json` into `apps/desktop/src-tauri/` (gitignored) from every crate and JS package the
installer ships, and then bundles both files as resources. Settings → About → Third-party
licences reads the JSON. **Never run a bare `tauri build` for a release:** it ships libopus
with no BSD-3 notice and the licence view shows an error. `bun run notices` writes the files
on their own, e.g. to look at them or to try the view in `bun run dev`. The build also needs
CMake for libopus (`docs/ops/run.md` § 0).

**The Hindi speech engine (v0.40).** `release:desktop` first compiles two programs into
`apps/desktop/src-tauri/resources/bin/` (`scripts/build-speech-server.ts`, about four minutes more)
and stops if either fails its checks (`release-flow.md`). A `tauri build` by hand with the bundle
config stops with "resources/bin/ has no speech-server-…" until that script has run.

The env vars only exist in that shell — close it and they're gone, which is the point.
*Since v0.28.3 they are optional:* `loadSigningEnv` reads them first (CI's source, which a
local file never overrides) and otherwise dot-sources `scripts/release.secrets.ps1` through
`pwsh`, and it refuses **before** the build rather than failing sixty seconds after it. Pass
`--unsigned` to build an installer with no `.sig` and no `latest.json` on purpose.

### The signature file — copied automatically since v0.28.3

*Corrected 2026-09-24; this heading said "`release:desktop` does not copy it".* Since v0.28.3
`scripts/release-desktop.ts` copies the detached `.sig` beside the installer and writes
`latest.json` (§4) itself. The manual copy below is only for a build made before that, or with
`tauri build` run by hand:

```powershell
copy apps\desktop\src-tauri\target\release\bundle\nsis\*-setup.exe.sig releases\v0.4.0\
```

The signature covers file *bytes*, not the filename, so it stays valid after the rename.

---

## 3. Android APK (WSL2)

First time only: follow `docs/records/KNOWN_ISSUES.md` § "Local Android builds via WSL2" to install the
userspace toolchain (JDK 17, Node 22, bun, SDK/NDK) and create `~/env.sh`. Two rules that
save an hour each: the repo must live in `$HOME`, never `/mnt/c`; and WSL needs its memory
raised in `%USERPROFILE%\.wslconfig` (`[wsl2] memory=10GB`, `swap=8GB`) or the OOM killer
takes Gradle mid-bundle **with no `BUILD FAILED` marker** — it just stops.

```bash
wsl -d Ubuntu-24.04
source ~/env.sh
cd ~/tesseract

git fetch origin && git checkout v0.4.0     # the tag you just pushed
bun install --frozen-lockfile               # ALWAYS — see below
```

**Always install, never "only if deps changed."** This used to say the latter and
`local-release.ps1` skipped it entirely, which is silent rather than loud:
`settings.gradle`'s `expoAutolinking.useExpoModules()` enumerates native modules from
`node_modules`, so a native dependency added on main yields an APK that compiles clean
and crashes the first time JS reaches for the missing module. The embedded bundle
(`export:embed`) reads the same tree. `local-release.ps1` now runs this itself (exit
code 13 if it fails); the step stays here for the by-hand path. Use
`--frozen-lockfile`, not a bare `bun install` — a release must build the **locked**
tree, the one CI would have built.

Copy the signing material in (it's gitignored, so it never arrives via git):

```bash
cp /mnt/c/path/to/tesseract-release.keystore apps/mobile/android/app/
cp /mnt/c/path/to/keystore.properties        apps/mobile/android/
```

Build:

```bash
bun run release:android --skip-preflight
```

`--skip-preflight` is **mandatory here** — preflight runs `bun run test`, which includes
`cargo test`, and Rust isn't installed in WSL (nor needed; the desktop half builds on
Windows). Output: `releases/v0.4.0/Tesseract_0.4.0_android.apk`, plus its
`SHA256SUMS-android.txt` (its own filename, not `SHA256SUMS.txt`, because the desktop
installer's sums file already holds that name in the same directory).

`bun run release --local --skip-preflight` is the same thing plus the desktop build, and
it builds the APK here because WSL reports a non-Windows platform — on the Windows host
the Android half is skipped instead of failing at the CMake path wall.

Run it as a **foreground command in an interactive terminal**. Background-launched builds
don't survive in WSL (`nohup`/`setsid` don't help), and a cold build takes 20–40 minutes.

### Verify it's genuinely release-signed

Never skip this — the regression that shipped debug-signed APKs was invisible without it:

```bash
# build-tools version varies with what the SDK pulled in — resolve it rather than pinning
APKSIGNER=$(ls "$ANDROID_HOME"/build-tools/*/apksigner | tail -1)
"$APKSIGNER" verify --print-certs releases/v0.4.0/Tesseract_0.4.0_android.apk
```

The certificate DN must be **yours**, not `CN=Android Debug`. If you see the debug cert,
`keystore.properties` wasn't found — Gradle also prints a loud warning in that case.

Copy the APK out to Windows:

```bash
cp releases/v0.4.0/Tesseract_0.4.0_android.apk /mnt/c/Users/<you>/Downloads/
```

---

## 4. Assemble the updater manifest (`latest.json`)

CI generates this, and **since v0.28.3 so does `release:desktop`** (signed builds only). The
by-hand version below stays for a build that predates that or skipped the script. **Without
this file desktop auto-update silently does nothing** — the app polls
`releases/latest/download/latest.json` and finds a 404.

The `url` must be the final GitHub asset URL, so it embeds the tag and the renamed `.exe`.
From the repo root in PowerShell:

```powershell
$ver = "0.4.0"
$sig = Get-Content releases\v$ver\*-setup.exe.sig -Raw
$exe = "Tesseract_${ver}_x64-setup.exe"
$date = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")
@"
{
  "version": "$ver",
  "pub_date": "$date",
  "platforms": {
    "windows-x86_64": {
      "signature": "$($sig.Trim())",
      "url": "https://github.com/Sah-Nikhil/tesseract/releases/download/v$ver/$exe"
    }
  }
}
"@ | Set-Content releases\v$ver\latest.json -Encoding utf8
Get-Content releases\v$ver\latest.json
```

Sanity-check the printed JSON: `signature` is a long base64 blob (not empty), and the
`url` tag segment matches the tag you pushed.

---

## 5. Publish the GitHub Release

```powershell
gh release create v0.4.0 `
  releases\v0.4.0\Tesseract_0.4.0_x64-setup.exe `
  releases\v0.4.0\Tesseract_0.4.0_android.apk `
  releases\v0.4.0\latest.json `
  --notes-file releases\v0.4.0\release-notes.md `
  --generate-notes
```

`release-notes.md` is written by `local-release.ps1` from `scripts/release-sync-notice.md`, the
paired-update notice the CI release page carries too (ADR-0059: a release that changes the sync
protocol must tell the user to update the desktop and every paired phone together). With
`--generate-notes`, gh puts it above the generated notes. It is not an asset.

Upload the `.exe` under exactly the filename referenced in `latest.json` — a mismatch
breaks auto-update with no visible error. The `.sig` itself doesn't need uploading (its
contents are embedded in `latest.json`).

The in-app Android update check matches **any** asset ending in `.apk`, so the
`Tesseract_<ver>_android.apk` name is fine.

### No OTA step (removed in v0.32.2)

Until v0.32.2 this section published a JS-only OTA update with `eas-cli update`. That
path is gone: `expo-updates` is uninstalled and every phone update arrives as the signed
APK above (ADR-0018, amended 2026-10-17). A JS-only phone fix now needs a release.
Phones still on an APK that carries `expo-updates` (0.16.1 and earlier) keep asking
`u.expo.dev` until they install a newer APK, so **don't publish an EAS update for them
either**: nothing verifies who made it.

---

## 6. Verification before announcing

- [ ] `apksigner verify --print-certs` shows **your** cert, not the debug cert (step 3)
- [ ] Installer runs; app opens an existing Vault without re-onboarding
- [ ] `latest.json` `url` exactly matches the uploaded `.exe` asset name
- [ ] APK sideloads onto the phone
- [ ] Pairing / sync / voice memo smoke pass (`docs/records/mobile_test.md`, `docs/records/user_test.md`)

> **Install-over-update will fail once.** Every previously shipped APK was debug-signed,
> so Android refuses to install this correctly-signed one over it ("App not installed —
> conflicts with an existing package"). Uninstall first. Nothing is lost — the desktop
> Vault is the source of truth (ADR-0009). One-time cost, at this release only.

---

## Troubleshooting

| Symptom | Cause / fix |
|---|---|
| `tauri build` fails complaining about a private key | `TAURI_SIGNING_PRIVATE_KEY` not set in *this* shell. `tauri.conf.json` has `createUpdaterArtifacts: true`, so signing isn't optional. |
| Android build stops silently, no `BUILD FAILED` | OOM killer. Raise WSL memory (`.wslconfig`), then `wsl --shutdown`. Confirm with `dmesg \| grep -i "killed process"`. Also check for stale daemons: `./gradlew --stop`. |
| `ninja: manifest 'build.ninja' still dirty` | You're building on Windows, or from `/mnt/c` inside WSL. The repo must be in the WSL filesystem. The `subst` drive workaround is disproven — see `docs/records/KNOWN_ISSUES.md`. |
| `release:android` refuses to copy the APK | `keystore.properties` missing → it would be debug-signed. Add the file, or pass `--allow-debug-signing` for a throwaway test build only. |
| `node not found` in WSL | `source ~/env.sh` first. Ubuntu's `.bashrc` returns early for non-interactive shells, so scripted calls don't inherit PATH. |
| Desktop app never offers an update | `latest.json` missing from the release, or its `url` doesn't match the uploaded asset name. |
| `bun run bump` refuses | The new versionCode isn't greater than the current one. Versions must only ascend. |
| "Expected Tesseract_<ver>_x64-setup.exe in ...\src-tauri\target\..." after a good build | `CARGO_TARGET_DIR` is set, so Cargo built elsewhere (`D:\cargo-target` on the main machine). The scripts read it since v0.30.12; for a by-hand copy (§2), look in `$env:CARGO_TARGET_DIR\release\bundle\nsis`. |

## See also

- `docs/ops/git-release.md` — the CI release path, one-time secret setup, disaster recovery
- `docs/records/KNOWN_ISSUES.md` § "Local Android builds via WSL2" — full WSL setup and the traps
- `docs/adr/0015-release-and-distribution.md` — why one version drives both apps
- `docs/adr/0018` / `docs/plans/auto-update.md` — updater design
