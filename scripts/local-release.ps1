<#
Local, no-CI release: builds the signed desktop installer, hands off to WSL2 for
the signed Android APK, assembles the updater manifest, and stops there — it never
pushes a git tag and never publishes, so GitHub Actions (release.yml, tag-triggered
only) never fires. Publish yourself with `gh release create` when you're ready.

Prereqs (see docs/ops/local_release.md): version already bumped (`bun run bump <version>`)
and committed/pushed to main; scripts/release.secrets.ps1 filled in (copy from
release.secrets.example.ps1); WSL2 Ubuntu toolchain set up per docs/records/KNOWN_ISSUES.md.

Usage:
  .\scripts\local-release.ps1 -Version 0.3.5
  .\scripts\local-release.ps1 -Version 0.3.5 -SkipPreflight
#>

param(
  [Parameter(Mandatory = $true)][string]$Version,
  [switch]$SkipPreflight
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot

function Step($msg) { Write-Host "`n=== $msg ===" -ForegroundColor Cyan }
function Fail($msg) { Write-Host "FAILED: $msg" -ForegroundColor Red; exit 1 }

# --- 0. Secrets + version sanity ---------------------------------------------
$secretsPath = Join-Path $PSScriptRoot "release.secrets.ps1"
if (-not (Test-Path $secretsPath)) {
  Fail "scripts/release.secrets.ps1 missing. Copy scripts/release.secrets.example.ps1 and fill it in."
}
. $secretsPath

$pkgVersion = (Get-Content (Join-Path $Root "apps\desktop\package.json") -Raw | ConvertFrom-Json).version
if ($pkgVersion -ne $Version) {
  Fail "apps/desktop/package.json is at $pkgVersion, not $Version. Run 'bun run bump $Version' (and commit/push) first."
}

foreach ($p in @($DesktopKeyPath, $AndroidKeystorePath, $AndroidPropertiesPath)) {
  if (-not (Test-Path $p)) { Fail "Required file not found: $p" }
}

$releaseDir = Join-Path $Root "releases\v$Version"
New-Item -ItemType Directory -Force -Path $releaseDir | Out-Null

# --- 1. Desktop installer -----------------------------------------------------
Step "Desktop: building signed installer"
$env:TAURI_SIGNING_PRIVATE_KEY = Get-Content $DesktopKeyPath -Raw
$env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = $DesktopKeyPassword

Push-Location $Root
$desktopArgs = @("run", "release:desktop")
if ($SkipPreflight) { $desktopArgs += "--skip-preflight" }
bun @desktopArgs
$desktopExit = $LASTEXITCODE
Pop-Location
Remove-Item Env:\TAURI_SIGNING_PRIVATE_KEY, Env:\TAURI_SIGNING_PRIVATE_KEY_PASSWORD -ErrorAction SilentlyContinue
if ($desktopExit -ne 0) { Fail "release:desktop exited $desktopExit" }

$nsisDir = Join-Path $Root "apps\desktop\src-tauri\target\release\bundle\nsis"
# Match $Version exactly. The bundle dir keeps every locally-built release, and a
# "-First 1" pick sorts alphabetically — it would happily pair this release's
# installer with an OLDER release's signature, which the updater then rejects.
$sigFile = Get-ChildItem $nsisDir -Filter "Tesseract_${Version}_x64-setup.exe.sig" | Select-Object -First 1
if (-not $sigFile) { Fail "No Tesseract_${Version}_x64-setup.exe.sig found in $nsisDir" }
Copy-Item $sigFile.FullName $releaseDir
Write-Host "Copied $($sigFile.Name) -> $releaseDir"

# --- 2. Android APK (WSL2) -----------------------------------------------------
# Every WSL step below runs as ONE bash script file, not a `wsl -- bash -c "..."`
# one-liner: wsl.exe reconstructs a shell command line from its arguments before
# handing them to the distro, and that reparse mangles embedded quotes/backslashes
# (hit twice already — a path's backslashes got eaten, then a version-check line's
# nested quotes broke bash's own parsing). Writing a real .sh file sidesteps the
# Windows<->WSL argument bridge entirely: every value below is substituted into
# plain text by PowerShell before the file is ever written, so nothing crosses
# that boundary as a shell-reparsed argument.

function ToWslPath($winPath) {
  # Pure-PowerShell conversion (no wsl.exe round-trip) for the same reason.
  # GetFullPath also resolves any ..\ segments (e.g. scripts\..\apps\...).
  $full = [System.IO.Path]::GetFullPath($winPath)
  $drive = $full.Substring(0, 1).ToLower()
  $rest = $full.Substring(2) -replace '\\', '/'
  "/mnt/$drive$rest"
}

$wslKeystoreSrc = ToWslPath $AndroidKeystorePath
$wslPropsSrc = ToWslPath $AndroidPropertiesPath
$wslReleaseDirWin = ToWslPath $releaseDir
$apkName = "Tesseract_${Version}_android.apk"

# Exit codes: 10 = repo sync failed, 11 = version mismatch after sync,
# 12 = APK came out debug-signed, 13 = dependency install failed. Anything else
# = whatever the failing command (bun/gradlew/cp) returned, under `set -e`.
$androidScript = @'
#!/usr/bin/env bash
set -euo pipefail
source ~/env.sh
cd __WSL_REPO_PATH__

echo "=== Android: syncing WSL2 repo + copying signing material ==="
if ! git fetch origin || ! git checkout main || ! git merge --ff-only origin/main; then
  exit 10
fi

WSLVER=$(grep -m1 '"version"' apps/mobile/package.json | grep -oE '[0-9]+\.[0-9]+\.[0-9]+')
if [ "$WSLVER" != "__VERSION__" ]; then
  echo "WSL repo is at version $WSLVER after sync, not __VERSION__." >&2
  exit 11
fi

# The WSL repo is long-lived and only ever `git merge`d, so node_modules is
# whatever the last manual install left behind. CI installs before every build
# (release.yml's build-mobile); this path did not, and the failure was silent:
# settings.gradle's expoAutolinking.useExpoModules() enumerates native modules
# from node_modules, so a native dep added on main produced an APK that compiled
# clean and crashed at runtime the first time JS reached for it. The embedded
# bundle (export:embed) reads the same tree.
# --frozen-lockfile on purpose: a release must build the LOCKED tree, and if
# package.json and bun.lock disagree we want the build to stop, not to silently
# resolve something new that CI would never produce.
echo "=== Android: installing dependencies (--frozen-lockfile) ==="
if ! bun install --frozen-lockfile; then
  exit 13
fi

cp "__KEYSTORE_SRC__" apps/mobile/android/app/tesseract-release.keystore
cp "__PROPS_SRC__" apps/mobile/android/keystore.properties

echo "=== Android: building signed APK (this can take 20-40 minutes) ==="
bun run release:android --skip-preflight

echo "=== Android: verifying release signature ==="
APKSIGNER=$(ls "$ANDROID_HOME"/build-tools/*/apksigner | tail -1)
VERIFY_OUT=$("$APKSIGNER" verify --print-certs "releases/v__VERSION__/__APK_NAME__")
echo "$VERIFY_OUT"
if echo "$VERIFY_OUT" | grep -q "CN=Android Debug"; then
  exit 12
fi

echo "Copying APK back to Windows..."
cp "releases/v__VERSION__/__APK_NAME__" "__RELEASE_DIR_WIN__"
'@
$androidScript = $androidScript -replace "`r`n", "`n"
$androidScript = $androidScript.Replace("__WSL_REPO_PATH__", $WslRepoPath)
$androidScript = $androidScript.Replace("__VERSION__", $Version)
$androidScript = $androidScript.Replace("__KEYSTORE_SRC__", $wslKeystoreSrc)
$androidScript = $androidScript.Replace("__PROPS_SRC__", $wslPropsSrc)
$androidScript = $androidScript.Replace("__APK_NAME__", $apkName)
$androidScript = $androidScript.Replace("__RELEASE_DIR_WIN__", $wslReleaseDirWin)

$androidScriptWinPath = Join-Path $env:TEMP "tesseract-local-release-android.sh"
[System.IO.File]::WriteAllText($androidScriptWinPath, $androidScript)
$androidScriptWslPath = ToWslPath $androidScriptWinPath

wsl -d $WslDistro -- bash $androidScriptWslPath
$androidExit = $LASTEXITCODE
Remove-Item $androidScriptWinPath -ErrorAction SilentlyContinue

switch ($androidExit) {
  0  { }
  10 { Fail "WSL repo sync failed — resolve manually (wsl -d $WslDistro, cd $WslRepoPath, git status)." }
  11 { Fail "WSL repo is at the wrong version after sync — push your bump commit to origin/main first." }
  12 { Fail "APK is DEBUG-signed, not release-signed — keystore.properties wasn't picked up. Check the WSL copy step above." }
  13 { Fail "bun install --frozen-lockfile failed in WSL — bun.lock and package.json disagree, or the install errored. Do NOT work around it with a plain 'bun install': the lockfile is what makes this APK match what CI would build." }
  default { Fail "Android WSL build script failed (exit $androidExit) — see output above." }
}

if (-not (Test-Path (Join-Path $releaseDir "Tesseract_${Version}_android.apk"))) {
  Fail "APK did not land in $releaseDir"
}

# --- 3. Updater manifest -------------------------------------------------------
Step "Assembling latest.json"
$sig = (Get-Content (Join-Path $releaseDir "*-setup.exe.sig") -Raw).Trim()
$exeName = "Tesseract_${Version}_x64-setup.exe"
$date = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")
$manifest = @{
  version  = $Version
  pub_date = $date
  platforms = @{
    "windows-x86_64" = @{
      signature = $sig
      url = "https://github.com/Sah-Nikhil/tesseract/releases/download/v$Version/$exeName"
    }
  }
} | ConvertTo-Json -Depth 5
Set-Content (Join-Path $releaseDir "latest.json") $manifest -Encoding utf8

# --- 4. Summary -----------------------------------------------------------------
Step "Done — artifacts in releases\v$Version"
Get-ChildItem $releaseDir | Format-Table Name, Length

Write-Host "`nNothing was pushed or published. This deliberately does NOT push the git tag," -ForegroundColor Yellow
Write-Host "so release.yml (tag-push-triggered) never runs. To publish manually:" -ForegroundColor Yellow
Write-Host @"

  gh release create v$Version ``
    releases\v$Version\Tesseract_${Version}_x64-setup.exe ``
    releases\v$Version\Tesseract_${Version}_android.apk ``
    releases\v$Version\latest.json ``
    --generate-notes

Run the docs/ops/local_release.md §6 verification checklist before announcing.
Push the git tag later (or never) if/when you want release.yml to also run.
"@
