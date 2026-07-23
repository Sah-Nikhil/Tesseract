# Copy this file to scripts/release.secrets.ps1 (gitignored) and fill in real values.
# Loaded by scripts/local-release.ps1 — never commit the filled-in copy.

$DesktopKeyPath      = "C:\path\to\tesseract-updater.key"
$DesktopKeyPassword  = "<password you set when running: bun run tauri signer generate>"

$AndroidKeystorePath    = "$PSScriptRoot\..\apps\mobile\android\app\tesseract-release.keystore"
$AndroidPropertiesPath  = "$PSScriptRoot\..\apps\mobile\android\keystore.properties"

$WslDistro    = "Ubuntu-24.04"
$WslRepoPath  = "~/tesseract"   # must be inside the WSL filesystem, never /mnt/c
