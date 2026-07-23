<#
Local, no-CI release: builds the signed desktop installer, hands off to WSL2 for
the signed Android APK, assembles the updater manifest, and stops there — it never
pushes a git tag and never publishes, so GitHub Actions (release.yml, tag-triggered
only) never fires. Publish yourself with `gh release create` when you're ready.

Prereqs (see local_release.md): version already bumped (`bun run bump <version>`)
and committed/pushed to main; scripts/release.secrets.ps1 filled in (copy from
release.secrets.example.ps1); WSL2 Ubuntu toolchain set up per KNOWN_ISSUES.md.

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
$sigFile = Get-ChildItem $nsisDir -Filter "*-setup.exe.sig" | Select-Object -First 1
if (-not $sigFile) { Fail "No .sig file found in $nsisDir" }
Copy-Item $sigFile.FullName $releaseDir
Write-Host "Copied $($sigFile.Name) -> $releaseDir"

# --- 2. Android APK (WSL2) -----------------------------------------------------
Step "Android: syncing WSL2 repo + copying signing material"

function ToWslPath($winPath) {
  (wsl -d $WslDistro -- wslpath -u $winPath).Trim()
}

$wslKeystoreSrc = ToWslPath $AndroidKeystorePath
$wslPropsSrc = ToWslPath $AndroidPropertiesPath

wsl -d $WslDistro -- bash -c "cd $WslRepoPath && git fetch origin && git checkout main && git merge --ff-only origin/main"
if ($LASTEXITCODE -ne 0) { Fail "WSL repo sync failed — resolve manually (wsl -d $WslDistro, cd $WslRepoPath, git status)." }

$wslVersion = (wsl -d $WslDistro -- bash -c "grep -m1 '\"version\"' $WslRepoPath/apps/mobile/package.json | grep -oE '[0-9]+\.[0-9]+\.[0-9]+'").Trim()
if ($wslVersion -ne $Version) { Fail "WSL repo is at version $wslVersion after sync, not $Version. Push your bump commit to origin/main first." }

wsl -d $WslDistro -- bash -c "cp '$wslKeystoreSrc' $WslRepoPath/apps/mobile/android/app/tesseract-release.keystore"
wsl -d $WslDistro -- bash -c "cp '$wslPropsSrc' $WslRepoPath/apps/mobile/android/keystore.properties"

Step "Android: building signed APK (this can take 20-40 minutes)"
wsl -d $WslDistro -- bash -c "source ~/env.sh && cd $WslRepoPath && bun run release:android --skip-preflight"
if ($LASTEXITCODE -ne 0) { Fail "release:android failed in WSL." }

Step "Android: verifying release signature"
$apkWslPath = "$WslRepoPath/releases/v$Version/Tesseract_${Version}_android.apk"
$verifyScript = 'source ~/env.sh && APKSIGNER=$(ls "$ANDROID_HOME"/build-tools/*/apksigner | tail -1) && "$APKSIGNER" verify --print-certs "$1"'
$verifyOutput = wsl -d $WslDistro -- bash -c $verifyScript _ $apkWslPath
Write-Host $verifyOutput
if ($verifyOutput -match "CN=Android Debug") {
  Fail "APK is DEBUG-signed, not release-signed — keystore.properties wasn't picked up. Check the WSL copy step above."
}

Write-Host "Copying APK back to Windows..."
$wslReleaseDirWin = ToWslPath $releaseDir
wsl -d $WslDistro -- bash -c "cp $WslRepoPath/releases/v$Version/*.apk '$wslReleaseDirWin'"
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

Run the local_release.md §6 verification checklist before announcing.
Push the git tag later (or never) if/when you want release.yml to also run.
"@
