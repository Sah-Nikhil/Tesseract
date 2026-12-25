# v0.30.2 - exercises installer-hooks.nsh for real: compiles it with the makensis Tauri
# downloads, runs it against a scratch HKCU key, and checks what it wrote and deleted.
#
#   pwsh -File scripts/test-installer-hooks.ps1
#
# Not part of `bun run test`: it needs Tauri's NSIS under %LOCALAPPDATA%\tauri\NSIS
# (present after any `tauri build` on this machine) and it writes to HKCU. It never
# touches the real Run key - the harness points the macros at
# HKCU\Software\TesseractHookHarness and the marker at
# %APPDATA%\com.v3sper.tesseract-hookharness.vault, and both are removed at the end.

$ErrorActionPreference = "Stop"

$root = Split-Path -Parent $PSScriptRoot
$hooks = Join-Path $root "apps\desktop\src-tauri\installer-hooks.nsh"
$harness = Join-Path $PSScriptRoot "nsis-hook-harness\harness.nsi"
$makensis = Join-Path $env:LOCALAPPDATA "tauri\NSIS\makensis.exe"
if (-not (Test-Path $makensis)) { throw "makensis not found at $makensis - run a tauri build once first" }

$work = Join-Path ([System.IO.Path]::GetTempPath()) "tesseract-hook-harness-$([guid]::NewGuid())"
New-Item -ItemType Directory -Path $work | Out-Null
$exe = Join-Path $work "harness.exe"

$base = "HKCU:\Software\TesseractHookHarness"
$runKey = "$base\Run"
$approvedKey = "$base\Approved"
$name = "HarnessApp"
$markerDir = Join-Path $env:APPDATA "com.v3sper.tesseract-hookharness.vault"
$marker = Join-Path $markerDir "autostart-on-reinstall"

function Reset {
  if (Test-Path $base) { Remove-Item $base -Recurse -Force }
  if (Test-Path $markerDir) { Remove-Item $markerDir -Recurse -Force }
  New-Item -Path $runKey -Force | Out-Null
  New-Item -Path $approvedKey -Force | Out-Null
}

function Run([string[]] $argv) {
  $p = Start-Process -FilePath $exe -ArgumentList $argv -Wait -PassThru
  if ($p.ExitCode -ne 0) { throw "harness exited $($p.ExitCode)" }
}

function HasValue([string] $key, [string] $value) {
  $null -ne (Get-ItemProperty -Path $key -Name $value -ErrorAction SilentlyContinue)
}

$failures = 0
$engines = @()
function Check([string] $label, [bool] $ok) {
  if ($ok) { Write-Host "  ok    $label" } else { Write-Host "  FAIL  $label"; $script:failures++ }
}

$enabledBytes = [byte[]](0x02, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0)
# What Task Manager writes on "Disable": 0x03 then a FILETIME, so the last 8 bytes are not zero.
$disabledBytes = [byte[]](0x03, 0, 0, 0, 0x5a, 0x1c, 0x2e, 0x7d, 0x4b, 0x2f, 0xdb, 0x01)

try {
  & $makensis "/V2" "/DOUTFILE=$exe" "/DHOOKS=$hooks" $harness
  if ($LASTEXITCODE -ne 0) { throw "makensis failed ($LASTEXITCODE)" }

  Write-Host "Run value, no StartupApproved value -> marker (auto-launch counts absent as enabled)"
  Reset
  New-ItemProperty -Path $runKey -Name $name -Value "C:\x\desktop.exe --minimized" | Out-Null
  Run @()
  Check "marker written" (Test-Path $marker)
  Check "marker holds the Run command" ((Get-Content $marker -Raw) -eq "C:\x\desktop.exe --minimized")
  Check "Run value deleted" (-not (HasValue $runKey $name))

  Write-Host "Run value + approved StartupApproved -> marker"
  Reset
  New-ItemProperty -Path $runKey -Name $name -Value "C:\x\desktop.exe" | Out-Null
  New-ItemProperty -Path $approvedKey -Name $name -PropertyType Binary -Value $enabledBytes | Out-Null
  Run @()
  Check "marker written" (Test-Path $marker)
  Check "StartupApproved value deleted" (-not (HasValue $approvedKey $name))

  Write-Host "Run value + disabled in Task Manager -> no marker"
  Reset
  New-ItemProperty -Path $runKey -Name $name -Value "C:\x\desktop.exe" | Out-Null
  New-ItemProperty -Path $approvedKey -Name $name -PropertyType Binary -Value $disabledBytes | Out-Null
  Run @()
  Check "no marker" (-not (Test-Path $marker))
  Check "Run value deleted" (-not (HasValue $runKey $name))

  Write-Host "No Run value -> no marker"
  Reset
  Run @()
  Check "no marker" (-not (Test-Path $marker))

  Write-Host "/UPDATE -> hooks do nothing"
  Reset
  New-ItemProperty -Path $runKey -Name $name -Value "C:\x\desktop.exe" | Out-Null
  New-ItemProperty -Path $approvedKey -Name $name -PropertyType Binary -Value $enabledBytes | Out-Null
  Run @("/UPDATE")
  Check "no marker" (-not (Test-Path $marker))
  Check "Run value kept" (HasValue $runKey $name)
  Check "StartupApproved value kept" (HasValue $approvedKey $name)

  # v0.40: two copies of ping under the engine's name, one in the "install folder" and one elsewhere.
  Write-Host "A running speech engine -> only the one in the install folder is stopped"
  Reset
  $install = Join-Path $work "Install Folder"
  $bin = Join-Path $install "resources\bin"
  $other = Join-Path $work "elsewhere"
  New-Item -ItemType Directory -Path $bin, $other | Out-Null
  $ping = Join-Path $env:SystemRoot "System32\ping.exe"
  foreach ($file in "$bin\speech-server-avx2.exe", "$bin\speech-server-x64.exe", "$other\speech-server-avx2.exe") {
    Copy-Item $ping $file
    $engines += @(Start-Process -FilePath $file -ArgumentList "-n", "120", "127.0.0.1" -WindowStyle Hidden -PassThru)
  }
  Start-Sleep -Milliseconds 500
  Check "all three run before the hook" (@($engines | Where-Object { -not $_.HasExited }).Count -eq 3)
  Run @("/ENGINE=$install")
  Check "avx2 engine stopped" $engines[0].HasExited
  Check "x64 engine stopped" $engines[1].HasExited
  Check "the same name in another folder still runs" (-not $engines[2].HasExited)
  $freed = $true
  try { Remove-Item "$bin\speech-server-avx2.exe", "$bin\speech-server-x64.exe" -Force } catch { $freed = $false }
  Check "both files can be replaced at once" $freed
  Check "the app was asked to close first" ((Get-ItemProperty $base).Asked -eq "tesseract-hookharness.exe")
}
finally {
  foreach ($p in $engines) { if (-not $p.HasExited) { $p.Kill(); $p.WaitForExit() } }
  if (Test-Path $base) { Remove-Item $base -Recurse -Force }
  if (Test-Path $markerDir) { Remove-Item $markerDir -Recurse -Force }
  if (Test-Path $work) { Remove-Item $work -Recurse -Force }
}

if ($failures -gt 0) { Write-Host "$failures check(s) failed"; exit 1 }
Write-Host "all installer-hook checks passed"
