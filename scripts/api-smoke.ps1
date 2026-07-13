# v0.10 §8: scripted API smoke test against a running desktop app (localhost only —
# Tailscale/LAN reachability, the Firewall prompt, and mDNS discovery from a second
# device need your machine, see KNOWN_ISSUES.md §v0.10).
#
# Usage:
#   1. Launch the app, Settings > Phone sync > enable it, copy the token shown in the
#      QR pane (or read apiToken straight out of config.json).
#   2. $env:TESSERACT_TOKEN = "<token>"
#   3. pwsh scripts/api-smoke.ps1 [-Port 7414]

param(
  [int]$Port = 7414
)

$ErrorActionPreference = "Stop"
if (-not $env:TESSERACT_TOKEN) {
  throw "Set `$env:TESSERACT_TOKEN to the pairing token first (Settings > Phone sync)."
}
$base = "http://localhost:$Port"
$authHeaders = @{ Authorization = "Bearer $env:TESSERACT_TOKEN" }

function Step($name, [scriptblock]$body) {
  Write-Host "== $name ==" -ForegroundColor Cyan
  & $body
  Write-Host "  ok" -ForegroundColor Green
}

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
