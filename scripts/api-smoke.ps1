# v0.10 §8: scripted API smoke test against a running desktop app (localhost only —
# Tailscale/LAN reachability, the Firewall prompt, and mDNS discovery from a second
# device need your machine, see KNOWN_ISSUES.md §v0.10).
#
# Usage:
#   1. Launch the app, Settings > Phone sync > enable it, click "Show pairing code".
#   2. pwsh scripts/api-smoke.ps1 -Code <the code printed under the QR> [-Port 7414]
#   3. Click Approve on the desktop when it asks. You have 90 seconds.
#
# v0.21 (ADR-0032) changed how this script authenticates, and the change is the point.
# There used to be one shared token in config.json that anything could read; there is
# no such value any more, so this pairs like a real phone would — which also makes the
# script the only automated exercise of `POST /pair`, the newest and least-tested
# surface in the app. (The Rust suite deliberately doesn't cover the axum layer; see
# apps/desktop/src-tauri/CLAUDE.md.)
#
# It leaves a real device row behind, named "api-smoke". Revoke it in Settings when
# you're done — and note it counts against `maxDevices`, so a few runs will hit the cap.

param(
  [int]$Port = 7414,
  [string]$Code
)

$ErrorActionPreference = "Stop"
$base = "http://localhost:$Port"

function Step($name, [scriptblock]$body) {
  Write-Host "== $name ==" -ForegroundColor Cyan
  & $body
  Write-Host "  ok" -ForegroundColor Green
}

# --- Pair (v0.21) ---------------------------------------------------------------
# `-Code` is optional so an already-issued token can be reused across runs without
# burning a device slot each time; the pairing path is the default because it is what
# needs testing.
if ($env:TESSERACT_TOKEN) {
  Write-Host "Using `$env:TESSERACT_TOKEN (skipping the pairing step)." -ForegroundColor Yellow
} else {
  if (-not $Code) {
    throw "Pass -Code <pairing code> (Settings > Phone sync > Show pairing code), or set `$env:TESSERACT_TOKEN to a token from a previous run."
  }

  Step "POST /pair (unauthenticated) -> waits for desktop approval" {
    Write-Host "  Click Approve on the desktop now — this blocks for up to 90s." -ForegroundColor Yellow
    $body = @{ code = $Code; deviceName = "api-smoke"; platform = "android" } | ConvertTo-Json
    # -TimeoutSec past the server's own 90s cap so its answer wins the race.
    $r = Invoke-RestMethod "$base/pair" -Method Post -ContentType "application/json" -Body $body -TimeoutSec 120
    if (-not $r.token) { throw "pair response had no token" }
    if (-not $r.deviceId) { throw "pair response had no deviceId" }
    $env:TESSERACT_TOKEN = $r.token
    Write-Host "  paired as deviceId=$($r.deviceId) (revoke it in Settings when done)"
  }

  Step "POST /pair with the same code again -> 409 (single-use, ADR-0032 D4)" {
    $body = @{ code = $Code; deviceName = "api-smoke-second"; platform = "android" } | ConvertTo-Json
    try {
      Invoke-RestMethod "$base/pair" -Method Post -ContentType "application/json" -Body $body -TimeoutSec 120 | Out-Null
      throw "expected 409, the second claim succeeded — a photographed QR would still work"
    } catch {
      $status = $_.Exception.Response.StatusCode.value__
      if ($status -ne 409) { throw "expected 409, got $status" }
    }
  }

  Step "POST /pair with a bogus code -> 401" {
    $body = @{ code = "00000000000000000000000000000000"; deviceName = "nope"; platform = "ios" } | ConvertTo-Json
    try {
      Invoke-RestMethod "$base/pair" -Method Post -ContentType "application/json" -Body $body -TimeoutSec 120 | Out-Null
      throw "expected a rejection, the request succeeded"
    } catch {
      $status = $_.Exception.Response.StatusCode.value__
      # 401 wrong code; 409/410 if the active code was already consumed above.
      if ($status -notin @(401, 409, 410)) { throw "expected 401/409/410, got $status" }
    }
  }
}

$authHeaders = @{ Authorization = "Bearer $env:TESSERACT_TOKEN" }

Step "GET /health (with token)" {
  $r = Invoke-RestMethod "$base/health" -Headers $authHeaders
  if (-not $r.ok) { throw "health.ok was false" }
  if (-not $r.vaultId) { throw "health.vaultId missing" }
  Write-Host "  vaultId=$($r.vaultId) pendingJobs=$($r.pendingJobs)"
}

Step "GET /health (no token) -> 401" {
  try {
    Invoke-RestMethod "$base/health" -ErrorAction Stop | Out-Null
    throw "expected 401, request succeeded"
  } catch {
    if ($_.Exception.Response.StatusCode.value__ -ne 401) { throw }
  }
}

Step "GET /health (wrong token) -> 401" {
  try {
    Invoke-RestMethod "$base/health" -Headers @{ Authorization = "Bearer wrong" } -ErrorAction Stop | Out-Null
    throw "expected 401, request succeeded"
  } catch {
    if ($_.Exception.Response.StatusCode.value__ -ne 401) { throw }
  }
}

Step "GET /objects?since=0 (full corpus, paginated envelope)" {
  $r = Invoke-RestMethod "$base/objects?since=0&limit=500" -Headers $authHeaders
  if ($null -eq $r.serverTime) { throw "serverTime missing from envelope" }
  Write-Host "  $($r.objects.Count) object(s), serverTime=$($r.serverTime), nextCursor=$($r.nextCursor)"
}

Step "POST /objects (idempotent upsert)" {
  $id = [guid]::NewGuid().ToString()
  $now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  $body = @{
    id = $id; type = "note"; title = "api-smoke"; content = "hello from api-smoke.ps1"
    source = "capture_stream"; createdAt = $now; modifiedAt = $now
  } | ConvertTo-Json
  $r1 = Invoke-RestMethod "$base/objects" -Method Post -Headers $authHeaders -ContentType "application/json" -Body $body
  $r2 = Invoke-RestMethod "$base/objects" -Method Post -Headers $authHeaders -ContentType "application/json" -Body $body
  if ($r1.id -ne $r2.id) { throw "repeat POST produced a different id" }

  $since = $now - 1
  $pull = Invoke-RestMethod "$base/objects?since=$since&limit=500" -Headers $authHeaders
  if (-not ($pull.objects | Where-Object { $_.id -eq $id })) { throw "pushed object not visible in the next pull" }
  Write-Host "  upserted $id, idempotent, visible in next pull"

  $script:smokeObjectId = $id
  $script:smokeModifiedAt = $r1.modifiedAt
}

Step "PATCH /objects/:id (fresh modifiedAt applies; stale -> 409)" {
  $patch = @{ title = "api-smoke (edited)"; modifiedAt = $script:smokeModifiedAt } | ConvertTo-Json
  $updated = Invoke-RestMethod "$base/objects/$($script:smokeObjectId)" -Method Patch -Headers $authHeaders -ContentType "application/json" -Body $patch
  if ($updated.title -ne "api-smoke (edited)") { throw "title did not update" }

  try {
    Invoke-RestMethod "$base/objects/$($script:smokeObjectId)" -Method Patch -Headers $authHeaders -ContentType "application/json" -Body $patch -ErrorAction Stop | Out-Null
    throw "expected 409 on stale modifiedAt, request succeeded"
  } catch {
    if ($_.Exception.Response.StatusCode.value__ -ne 409) { throw }
  }
  Write-Host "  fresh PATCH applied, stale PATCH rejected with 409"
}

Step "PATCH deleted=true -> appears in next pull with deletedAt set; GET /tombstones is reachable" {
  $current = Invoke-RestMethod "$base/objects?since=0&limit=500" -Headers $authHeaders
  $row = $current.objects | Where-Object { $_.id -eq $script:smokeObjectId }
  $patch = @{ deleted = $true; modifiedAt = $row.modifiedAt } | ConvertTo-Json
  Invoke-RestMethod "$base/objects/$($script:smokeObjectId)" -Method Patch -Headers $authHeaders -ContentType "application/json" -Body $patch | Out-Null

  $pull = Invoke-RestMethod "$base/objects?since=$($row.modifiedAt - 1)&limit=500" -Headers $authHeaders
  $deleted = $pull.objects | Where-Object { $_.id -eq $script:smokeObjectId }
  if (-not $deleted.deletedAt) { throw "soft-deleted object missing deletedAt in the pull" }

  Invoke-RestMethod "$base/tombstones?since=0" -Headers $authHeaders | Out-Null
  Write-Host "  soft-delete visible via PATCH+pull; /tombstones reachable"
}

Step "GET /collections, GET /insights?status=pending" {
  Invoke-RestMethod "$base/collections" -Headers $authHeaders | Out-Null
  Invoke-RestMethod "$base/insights?status=pending" -Headers $authHeaders | Out-Null
}

Step "POST /sync/run" {
  $r = Invoke-RestMethod "$base/sync/run" -Method Post -Headers $authHeaders
  Write-Host "  filed=$($r.filed) newClusters=$($r.newClusters) loose=$($r.loose)"
}

# --- v0.11 D8/D11 amendments (added while building the mobile client — see
# KNOWN_ISSUES.md §v0.10/§v0.11) ---

Step "POST /objects with no canvasId -> lands on the Inbox (v0.11 D8)" {
  $id = [guid]::NewGuid().ToString()
  $now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  $body = @{
    id = $id; type = "note"; title = "api-smoke (D8)"; content = "from the phone"
    source = "capture_stream"; createdAt = $now; modifiedAt = $now
  } | ConvertTo-Json
  $r = Invoke-RestMethod "$base/objects" -Method Post -Headers $authHeaders -ContentType "application/json" -Body $body
  if (-not $r.canvasId) { throw "canvasId-less push should land on the Inbox, got null" }
  if ($null -eq $r.canvasX -or $null -eq $r.canvasY) { throw "expected a grid position on the Inbox" }
  Write-Host "  landed on canvasId=$($r.canvasId) at ($($r.canvasX), $($r.canvasY))"
  $script:d8ObjectId = $id
}

Step "GET /tags, POST/DELETE /objects/:id/tags (v0.11 D11)" {
  $before = Invoke-RestMethod "$base/tags" -Headers $authHeaders
  $tagName = "api-smoke-tag-$([guid]::NewGuid().ToString().Substring(0,8))"
  $tag = Invoke-RestMethod "$base/objects/$($script:d8ObjectId)/tags" -Method Post -Headers $authHeaders -ContentType "application/json" -Body (@{ name = $tagName } | ConvertTo-Json)
  if ($tag.name -ne $tagName) { throw "tag name did not round-trip" }

  $after = Invoke-RestMethod "$base/tags" -Headers $authHeaders
  if ($after.Count -ne $before.Count + 1) { throw "expected exactly one new tag" }

  Invoke-RestMethod "$base/objects/$($script:d8ObjectId)/tags/$($tag.id)" -Method Delete -Headers $authHeaders | Out-Null
  Write-Host "  tag added ($tagName) and removed"
}

Step "GET /objects/:id/relationships (v0.11 D11, read-only)" {
  $r = Invoke-RestMethod "$base/objects/$($script:d8ObjectId)/relationships" -Headers $authHeaders
  if ($null -eq $r.outgoing -or $null -eq $r.incoming) { throw "expected outgoing/incoming arrays" }
  Write-Host "  outgoing=$($r.outgoing.Count) incoming=$($r.incoming.Count)"
}

Write-Host "`nAll scripted checks passed." -ForegroundColor Green
Write-Host "Not covered here (need a second device): Tailscale/LAN reachability, the Windows Firewall prompt, mDNS discovery, and attachment PUT/GET (needs a real file — see docs/plans/v0.10-desktop-backend.md §8 items 6/8)."
