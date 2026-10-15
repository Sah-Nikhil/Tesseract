<#
The Android half of a local release: hands the signed APK build to WSL2 and copies
the result back to Windows. Extracted from local-release.ps1 in v0.28.3 so that
`bun run release --local --android` can reach it too — a Windows host cannot run
assembleRelease natively (CMake object-path limit, lightningcss), so WSL2 is not a
convenience here, it is the only way. Two entry points, one implementation: adding a
second copy of this orchestration is how the two halves start disagreeing about which
repo, which keystore, or which version was built.

Standalone by design: it dot-sources release.secrets.ps1 itself rather than inheriting
$WslDistro/$WslRepoPath from a caller, so release.ts can invoke it directly.

Prereqs: the version is bumped, committed AND pushed to main — the WSL repo syncs from
origin/main, so an unpushed bump fails the version check by design (exit 11).

Usage:
  .\scripts\local-android.ps1 -Version 0.12.3 -ReleaseDir C:\...eleases0.12.3
#>

param(
  [Parameter(Mandatory = $true)][string]$Version,
  [Parameter(Mandatory = $true)][string]$ReleaseDir
)

$ErrorActionPreference = "Stop"

function Step($msg) { Write-Host "`n=== $msg ===" -ForegroundColor Cyan }
function Fail($msg) { Write-Host "FAILED: $msg" -ForegroundColor Red; exit 1 }

$secretsPath = Join-Path $PSScriptRoot "release.secrets.ps1"
if (-not (Test-Path $secretsPath)) {
  Fail "scripts/release.secrets.ps1 missing. Copy scripts/release.secrets.example.ps1 and fill it in."
}
. $secretsPath

foreach ($p in @($AndroidKeystorePath, $AndroidPropertiesPath)) {
  if (-not (Test-Path $p)) { Fail "Required file not found: $p" }
}

# The caller owns the directory; this script only writes the APK into it.
$releaseDir = $ReleaseDir
New-Item -ItemType Directory -Force -Path $releaseDir | Out-Null

# --- Android APK, built in WSL2 -------------------------------------------------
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
# v0.31.38: release:android writes the checksum beside the APK in THIS checkout, so it
# comes back too — 0.16.1's releases folder had the APK and no SHA256SUMS-android.txt.
cp "releases/v__VERSION__/SHA256SUMS-android.txt" "__RELEASE_DIR_WIN__"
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
if (-not (Test-Path (Join-Path $releaseDir "SHA256SUMS-android.txt"))) {
  Fail "SHA256SUMS-android.txt did not land in $releaseDir"
}
