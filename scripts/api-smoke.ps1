# v0.10 section 8: scripted API smoke test against a running desktop app.
#
# v0.32 (ADR-0055): the desktop serves nothing but iroh now, so `curl` and
# Invoke-RestMethod can't reach it. Every step lives in the Rust client
# `apps/desktop/src-tauri/examples/iroh_smoke.rs`, which pairs as a throwaway device
# and talks to the desktop over the same transport the phone uses (one HTTP/1.1 request
# per QUIC stream). This script builds and runs it. Add a step THERE for every new route.
#
# Run it against a TesseractTest desktop (docs/ops/paired-test-runs.md), never the real
# install.
#
# Usage:
#   1. Launch the test desktop, Settings > Phone sync > enable it, "Show pairing code".
#   2. pwsh scripts/api-smoke.ps1 -EndpointId <desktop key> -Code <pairing code> `
#        [-Addr <ip:port>, <ip:port>] [-Relay <relay url>]
#      The pairing pane shows all of these: they are what the QR carries.
#   3. Approve on the desktop when it asks, checking the short code matches the one this
#      prints. You have 90 seconds.
#
# The device disconnects itself at the end (DELETE /devices/me), so Settings lists an
# "api-smoke" row as revoked. -KeepDevice skips that; with -KeyFile the throwaway key is
# kept, and the printed token works again next run via -Token (or $env:TESSERACT_TOKEN),
# because a token only works from the key it paired with.

param(
  [Parameter(Mandatory = $true)]
  [string]$EndpointId,
  [string]$Code,
  [string[]]$Addr = @(),
  [string]$Relay,
  [string]$KeyFile,
  [string]$Token = $env:TESSERACT_TOKEN,
  [switch]$KeepDevice
)

$ErrorActionPreference = "Stop"
$manifest = Join-Path $PSScriptRoot "..\apps\desktop\src-tauri\Cargo.toml"

$smokeArgs = @("--endpoint-id", $EndpointId)
if ($Code) { $smokeArgs += @("--code", $Code) }
foreach ($a in $Addr) { $smokeArgs += @("--addr", $a) }
if ($Relay) { $smokeArgs += @("--relay", $Relay) }
if ($KeyFile) { $smokeArgs += @("--key-file", $KeyFile) }
if ($Token) {
  if (-not $KeyFile) { throw "-Token needs the -KeyFile its device paired with." }
  $smokeArgs += @("--token", $Token)
}
if ($KeepDevice) { $smokeArgs += "--keep-device" }
if (-not $Code -and -not $Token) {
  throw "Pass -Code <pairing code> (Settings > Phone sync > Show pairing code), or -Token with -KeyFile from an earlier -KeepDevice run."
}

cargo run --quiet --example iroh_smoke --manifest-path $manifest -- @smokeArgs
if ($LASTEXITCODE -ne 0) { throw "iroh_smoke failed (exit $LASTEXITCODE)" }
