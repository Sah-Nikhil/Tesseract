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
#
# v0.32 D13: it never touches the firewall either. The harness swaps the hooks'
# `TESSERACT_FIREWALL_EXEC` for one that writes the elevated command line to a log in the
# temp work folder, and the preprocessed script is checked for `ExecShell` before anything
# runs, so a broken override fails here instead of raising a UAC prompt.

$ErrorActionPreference = "Stop"

$root = Split-Path -Parent $PSScriptRoot
$hooks = Join-Path $root "apps\desktop\src-tauri\installer-hooks.nsh"
$harness = Join-Path $PSScriptRoot "nsis-hook-harness\harness.nsi"
$makensis = Join-Path $env:LOCALAPPDATA "tauri\NSIS\makensis.exe"
if (-not (Test-Path $makensis)) { throw "makensis not found at $makensis - run a tauri build once first" }

$work = Join-Path ([System.IO.Path]::GetTempPath()) "tesseract-hook-harness-$([guid]::NewGuid())"
New-Item -ItemType Directory -Path $work | Out-Null
$exe = Join-Path $work "harness.exe"
$firewallLog = Join-Path $work "firewall.log"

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

function FirewallLog {
  if (Test-Path $firewallLog) { @(Get-Content $firewallLog) } else { @() }
}

function HasValue([string] $key, [string] $value) {
  $null -ne (Get-ItemProperty -Path $key -Name $value -ErrorAction SilentlyContinue)
}

$failures = 0
function Check([string] $label, [bool] $ok) {
  if ($ok) { Write-Host "  ok    $label" } else { Write-Host "  FAIL  $label"; $script:failures++ }
}

$enabledBytes = [byte[]](0x02, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0)
# What Task Manager writes on "Disable": 0x03 then a FILETIME, so the last 8 bytes are not zero.
$disabledBytes = [byte[]](0x03, 0, 0, 0, 0x5a, 0x1c, 0x2e, 0x7d, 0x4b, 0x2f, 0xdb, 0x01)

# What the hooks would elevate for the harness's $INSTDIR, quoted exactly as
# `server::firewall::allow_command` quotes it. $SYSDIR is GetSystemDirectory, as here.
$sys = [Environment]::SystemDirectory
$program = 'C:\Program Files (x86)\Harness & Co\desktop.exe'
$rule = "Tesseract hook harness"
$delete = "advfirewall firewall delete rule name=`"$rule`" dir=in program=`"$program`" protocol=UDP"
$add = "advfirewall firewall add rule name=`"$rule`" dir=in action=allow program=`"$program`" enable=yes protocol=UDP profile=private"
$installLine = "runas $sys\cmd.exe /d /v:off /s /c `"`"$sys\netsh.exe`" $delete & `"$sys\netsh.exe`" $add`""
$uninstallLine = "runas $sys\netsh.exe $delete"

try {
  # Preprocess only, then refuse to build if any instruction that can start a process
  # survived: the harness must record the firewall commands, never run
  # them. Any Exec* instruction, a process-running plugin, or a System::Call into a
  # process or shell API fails here, so a new hook that runs netsh some other way than
  # TESSERACT_FIREWALL_EXEC is caught. (The hooks' own System::Call reads the registry.)
  $ppo = Join-Path $work "harness.ppo.nsi"
  & $makensis "/V2" "/DOUTFILE=$exe" "/DHOOKS=$hooks" "/DFIREWALL_LOG=$firewallLog" "/PPO" $harness | Set-Content $ppo
  if ($LASTEXITCODE -ne 0) { throw "makensis /PPO failed ($LASTEXITCODE)" }
  $runs = '\bExec(Wait|Shell|ShellWait)?\b|\b(nsExec|ExecDos|ExecCmd|ShellExecAsUser|StdUtils|UAC)::|\bSystem::Call\b.*\b(ShellExecute\w*|CreateProcess\w*|WinExec)\b'
  $live = Select-String -Path $ppo -Pattern "^\s*(?![;#]).*($runs)"
  if ($live) { throw "harness would run a real command: $($live.Line)" }

  & $makensis "/V2" "/DOUTFILE=$exe" "/DHOOKS=$hooks" "/DFIREWALL_LOG=$firewallLog" $harness
  if ($LASTEXITCODE -ne 0) { throw "makensis failed ($LASTEXITCODE)" }

  Write-Host "Install -> one elevated cmd: scoped delete, then add"
  Reset
  Run @("/POSTINSTALL")
  $log = @(FirewallLog)
  Check "exactly one elevated command" ($log.Count -eq 1)
  Check "cmd deletes then adds for the installed program" ($log.Count -eq 1 -and $log[0] -ceq $installLine)
  if ($log.Count -ne 1 -or $log[0] -cne $installLine) { Write-Host "    expected: $installLine"; $log | ForEach-Object { Write-Host "    recorded: $_" } }
  Remove-Item $firewallLog -ErrorAction SilentlyContinue

  Write-Host "Install with /UPDATE -> no firewall command (no UAC prompt on an in-app update)"
  Reset
  Run @("/POSTINSTALL", "/UPDATE")
  Check "no elevated command" (@(FirewallLog).Count -eq 0)
  Remove-Item $firewallLog -ErrorAction SilentlyContinue

  Write-Host "Uninstall -> the scoped delete"
  Reset
  Run @()
  $log = @(FirewallLog)
  Check "exactly one elevated command" ($log.Count -eq 1)
  Check "netsh deletes this program's rule" ($log.Count -eq 1 -and $log[0] -ceq $uninstallLine)
  if ($log.Count -ne 1 -or $log[0] -cne $uninstallLine) { Write-Host "    expected: $uninstallLine"; $log | ForEach-Object { Write-Host "    recorded: $_" } }
  Remove-Item $firewallLog -ErrorAction SilentlyContinue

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
  Remove-Item $firewallLog -ErrorAction SilentlyContinue
  Run @("/UPDATE")
  Check "no marker" (-not (Test-Path $marker))
  Check "firewall rule not deleted" (@(FirewallLog).Count -eq 0)
  Check "Run value kept" (HasValue $runKey $name)
  Check "StartupApproved value kept" (HasValue $approvedKey $name)
}
finally {
  if (Test-Path $base) { Remove-Item $base -Recurse -Force }
  if (Test-Path $markerDir) { Remove-Item $markerDir -Recurse -Force }
  if (Test-Path $work) { Remove-Item $work -Recurse -Force }
}

if ($failures -gt 0) { Write-Host "$failures check(s) failed"; exit 1 }
Write-Host "all installer-hook checks passed"
