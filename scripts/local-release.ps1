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

# v0.30.12: Cargo builds into CARGO_TARGET_DIR when it is set (relative to src-tauri,
# where Tauri runs Cargo). Same rule as nsisBundleDir in scripts/lib/release-utils.ts.
$srcTauri = Join-Path $Root "apps\desktop\src-tauri"
$targetDir = if ($env:CARGO_TARGET_DIR) { [IO.Path]::GetFullPath($env:CARGO_TARGET_DIR, $srcTauri) } else { Join-Path $srcTauri "target" }
$nsisDir = Join-Path $targetDir "release\bundle\nsis"
# Match $Version exactly. The bundle dir keeps every locally-built release, and a
# "-First 1" pick sorts alphabetically — it would happily pair this release's
# installer with an OLDER release's signature, which the updater then rejects.
$sigFile = Get-ChildItem $nsisDir -Filter "Tesseract_${Version}_x64-setup.exe.sig" | Select-Object -First 1
if (-not $sigFile) { Fail "No Tesseract_${Version}_x64-setup.exe.sig found in $nsisDir" }
Copy-Item $sigFile.FullName $releaseDir
Write-Host "Copied $($sigFile.Name) -> $releaseDir"

# --- 2. Android APK (WSL2) -----------------------------------------------------
# v0.28.3: extracted to local-android.ps1 so `bun run release --local --android`
# reaches the same orchestration instead of attempting a native Windows build that
# cannot work. One implementation, two entry points — a second copy is how the two
# would start disagreeing about which repo, keystore or version was built.
Step "Android: building signed APK in WSL2"
& (Join-Path $PSScriptRoot "local-android.ps1") -Version $Version -ReleaseDir $releaseDir
if ($LASTEXITCODE -ne 0) { Fail "Android build failed (exit $LASTEXITCODE) — see output above." }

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

# --- 3b. Release notes (v0.37.1 round 11, ADR-0059) ----------------------------
# The paired-update notice the CI release page carries (release.yml's `body`), from the same
# file, so a release published by hand says it too. `--notes-file` puts it above the generated
# notes. Not an asset: the `gh release create` below never lists it.
Step "Writing release-notes.md"
$notes = [IO.File]::ReadAllText((Join-Path $PSScriptRoot "release-sync-notice.md"), [Text.Encoding]::UTF8)
# UTF-8 without a byte-order mark, in Windows PowerShell 5.1 too (its Set-Content adds one).
[IO.File]::WriteAllText((Join-Path $releaseDir "release-notes.md"), $notes, (New-Object Text.UTF8Encoding $false))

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
    --notes-file releases\v$Version\release-notes.md ``
    --generate-notes

Run the docs/ops/local_release.md §6 verification checklist before announcing.
Push the git tag later (or never) if/when you want release.yml to also run.
"@
