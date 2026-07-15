# Releasing Tesseract

One version, one tag, both apps. Desktop = Windows NSIS installer. Mobile = signed
Android release APK (sideload). See `docs/adr/0015-release-and-distribution.md`
for why the pipeline is shaped this way.

## One-time setup

### 1. Generate the Android release keystore (once, ever)

```
cd apps/mobile/android/app
keytool -genkeypair -v -storetype JKS -keystore tesseract-release.keystore \
  -alias tesseract -keyalg RSA -keysize 2048 -validity 10000
```

Then create `apps/mobile/android/keystore.properties` (gitignored, sits next to
`app/`, not inside it):

```properties
storeFile=tesseract-release.keystore
storePassword=<the password you set above>
keyAlias=tesseract
keyPassword=<the key password you set above>
```

**Back this keystore up somewhere durable (password manager, encrypted drive).**
Losing it means you can no longer sign updates for anyone who already installed
an APK built with it — they'd need to uninstall and reinstall from scratch.

If `keystore.properties` is missing, `assembleRelease` still runs but signs with
the debug keystore (a loud Gradle warning, and `release-android.ts` refuses to
copy the result to `releases/` unless you pass `--allow-debug-signing`).

## Cutting a release locally (no GitHub needed)

```
bun run bump 0.13.0        # syncs the version across all 6 files + versionCode
git add -A && git commit -m "Release v0.13.0"
bun run release             # preflight (typecheck + full test suite) + both builds
```

Artifacts land in `releases/v0.13.0/`:
- `Tesseract_0.13.0_x64-setup.exe`
- `Tesseract_0.13.0_android.apk`

Run each app's build alone with `bun run release:desktop` / `bun run release:android`
(each accepts `--skip-preflight` to skip the typecheck+test gate, e.g. when you
just ran it via the other script; android also accepts `--allow-debug-signing`).

After the artifacts are built, work through the smoke checklist printed at the
end of `bun run release` (mirrors `docs/plans/v1.0-polish.md` §5.5) before
calling a release good — install the installer, sideload the APK, exercise
pairing/sync/models/voice memo.

## Going GitHub

1. Create a **private** GitHub repo (no need to make it public — release binaries
   are attached to Releases either way).
2. `git remote add origin <url>` then `git push -u origin main`.
3. Gradle's executable bit can get lost when a repo is pushed from Windows:
   ```
   git update-index --chmod=+x apps/mobile/android/gradlew
   git commit -m "Restore gradlew executable bit"
   git push
   ```
   (`release.yml` also `chmod +x`s it defensively, but this avoids relying on that.)
4. Add 4 repo secrets (Settings → Secrets and variables → Actions):
   - `ANDROID_KEYSTORE_BASE64` — the keystore file, base64-encoded:
     ```powershell
     [Convert]::ToBase64String([IO.File]::ReadAllBytes("apps/mobile/android/app/tesseract-release.keystore")) | Set-Clipboard
     ```
     (paste from clipboard into the GitHub secret value)
   - `ANDROID_KEYSTORE_PASSWORD` — same as `storePassword` in `keystore.properties`
   - `ANDROID_KEY_ALIAS` — `tesseract`
   - `ANDROID_KEY_PASSWORD` — same as `keyPassword` in `keystore.properties`
5. Cut a release:
   ```
   git tag v0.13.0
   git push origin v0.13.0
   ```
   `.github/workflows/release.yml` builds both artifacts and publishes a GitHub
   Release with auto-generated notes.
6. If Actions fails or you'd rather not wait, fall back to the local build +
   manual upload:
   ```
   bun run release
   gh release create v0.13.0 releases/v0.13.0/* --generate-notes
   ```

`.github/workflows/ci.yml` runs typecheck + tests on every push/PR to `main` once
the repo is on GitHub — no secrets required for that one.

## Future: EAS and auto-update (not set up yet)

- **EAS build**: you already have an Expo account. Migration is additive —
  `eas credentials` can import the same `tesseract-release.keystore` so existing
  installs keep updating under the same signing identity, then add `eas.json`
  with a `production` profile. No `build.gradle` changes needed; the local
  `keystore.properties` path and EAS's credential store are independent.
- **Tauri auto-updater**: needs a signing keypair (`tauri signer generate`), a
  `plugins.updater` block in `tauri.conf.json` (endpoints + pubkey), and a
  `latest.json` manifest published alongside each release (GitHub Releases can
  host this directly). Until then, users re-download the installer manually from
  the Releases page.
