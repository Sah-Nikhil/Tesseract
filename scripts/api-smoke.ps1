# v0.10 §8: scripted API smoke test against a running desktop app (localhost only —
# Tailscale/LAN reachability, the Firewall prompt, and mDNS discovery from a second
# device need your machine, see docs/records/KNOWN_ISSUES.md §v0.10).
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
  [string]$Code,
  # v0.30.2: with the local-network fallback off (the default since v0.24.11) the server
  # binds the Tailscale address only, so `localhost` finds nothing. Pass that address.
  [string]$HostName = "localhost",
  # v0.30.3: skip the final self-revoke, so $env:TESSERACT_TOKEN stays reusable.
  [switch]$KeepDevice
)

$ErrorActionPreference = "Stop"
$base = "http://${HostName}:$Port"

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

# v0.37.1 (ADR-0059; device run F1, 2026-12-16): every data route answers 426 to a request that
# doesn't name the sync protocol, so the script sends it like a phone does. The number and the
# header name are read from `packages/shared/src/sync-protocol.ts`, the one place they are written
# (`scripts/lib/sync-protocol.test.ts` keeps the desktop's copy equal), so a protocol bump never
# needs a second edit here.
$syncProtocolSource = Get-Content -Raw (Join-Path $PSScriptRoot "..\packages\shared\src\sync-protocol.ts")
$protocolMatch = [regex]::Match($syncProtocolSource, "export const SYNC_PROTOCOL = (\d+);")
$headerMatch = [regex]::Match($syncProtocolSource, "export const SYNC_PROTOCOL_HEADER = '([^']+)';")
if (-not $protocolMatch.Success -or -not $headerMatch.Success) {
  throw "could not read SYNC_PROTOCOL and SYNC_PROTOCOL_HEADER from packages/shared/src/sync-protocol.ts"
}
$authHeaders = @{
  Authorization = "Bearer $env:TESSERACT_TOKEN"
  $headerMatch.Groups[1].Value = $protocolMatch.Groups[1].Value
}
Write-Host "Sync protocol $($protocolMatch.Groups[1].Value) ($($headerMatch.Groups[1].Value))."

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
    # v0.30.2: the 401 names the refusing Vault, so a phone can tell "revoked" from
    # "a different Vault is on this address" and keep its credential in the second case.
    if (-not $_.Exception.Response.Headers.Contains("x-tesseract-vault-id")) {
      throw "401 is missing the x-tesseract-vault-id header"
    }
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

Step "GET /objects/:id/versions (v0.35, ADR-0055): the pushed note has one phone version; 404s; 401 without a token" {
  # ADR-0055 amendment: refused with the search token while the cleartext fallback is on.
  try {
    $versions = Invoke-RestMethod "$base/objects/$($script:smokeObjectId)/versions" -Headers $authHeaders -ErrorAction Stop
  } catch {
    if ($_.Exception.Response.StatusCode.value__ -eq 403 -and "$($_.ErrorDetails.Message)" -match "lan-fallback-is-cleartext") {
      Write-Host "  403 lan-fallback-is-cleartext: allowLanFallback is on, history is refused (expected). Turn it off to run the rest." -ForegroundColor Yellow
      $script:historyRefused = $true
      return
    }
    throw
  }
  if ($versions.versions.Count -lt 1) { throw "a note pushed with content has no version" }
  $v = $versions.versions[0]
  if ($v.source -ne "phone") { throw "expected source 'phone' for a pushed note, got '$($v.source)'" }
  if ($null -ne $v.content) { throw "the list must not carry bodies" }
  $one = Invoke-RestMethod "$base/objects/$($script:smokeObjectId)/versions/$($v.id)" -Headers $authHeaders
  if ($one.content -ne "hello from api-smoke.ps1") { throw "version body does not match what was pushed" }
  if ($one.contentFormat -ne "tiptap") { throw "contentFormat missing or wrong" }
  foreach ($url in @("$base/objects/no-such-object/versions", "$base/objects/$($script:smokeObjectId)/versions/no-such-version")) {
    try {
      Invoke-RestMethod $url -Headers $authHeaders -ErrorAction Stop | Out-Null
      throw "expected 404 from $url, request succeeded"
    } catch {
      if ($_.Exception.Response.StatusCode.value__ -ne 404) { throw }
    }
  }
  try {
    Invoke-RestMethod "$base/objects/$($script:smokeObjectId)/versions" -ErrorAction Stop | Out-Null
    throw "expected 401 without a token, request succeeded"
  } catch {
    if ($_.Exception.Response.StatusCode.value__ -ne 401) { throw }
  }
  Write-Host "  $($versions.versions.Count) version(s), newest from the phone; unknown ids 404; no token 401"
}

Step "POST /objects/:id/versions/:versionId/restore (ADR-0055 amendment): stale -> 409; fresh -> restored row" {
  if ($script:historyRefused) { Write-Host "  skipped: history refused on the cleartext fallback" -ForegroundColor Yellow; return }
  $first = (Invoke-RestMethod "$base/objects/$($script:smokeObjectId)/versions" -Headers $authHeaders).versions[-1]
  $edit = @{ content = "edited before the restore"; modifiedAt = $script:smokeModifiedAt } | ConvertTo-Json
  $edited = Invoke-RestMethod "$base/objects/$($script:smokeObjectId)" -Method Patch -Headers $authHeaders -ContentType "application/json" -Body $edit
  $url = "$base/objects/$($script:smokeObjectId)/versions/$($first.id)/restore"
  try {
    $stale = @{ modifiedAt = $edited.modifiedAt - 1 } | ConvertTo-Json
    Invoke-RestMethod $url -Method Post -Headers $authHeaders -ContentType "application/json" -Body $stale -ErrorAction Stop | Out-Null
    throw "expected 409 on a stale modifiedAt, request succeeded"
  } catch {
    if ($_.Exception.Response.StatusCode.value__ -ne 409) { throw }
  }
  $fresh = @{ modifiedAt = $edited.modifiedAt } | ConvertTo-Json
  $row = Invoke-RestMethod $url -Method Post -Headers $authHeaders -ContentType "application/json" -Body $fresh
  if ($row.content -ne "hello from api-smoke.ps1") { throw "restore did not bring back the first version's body" }
  if ($null -eq $row.tags) { throw "the restored row lacks tags (GET /objects shape)" }
  $top = (Invoke-RestMethod "$base/objects/$($script:smokeObjectId)/versions" -Headers $authHeaders).versions[0]
  if ($top.source -ne "restore") { throw "the replaced body was not kept as a 'restore' version" }
  $script:smokeModifiedAt = $row.modifiedAt
  Write-Host "  stale restore 409; fresh restore returned the old body; replaced body kept as 'restore'"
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
# docs/records/KNOWN_ISSUES.md §v0.10/§v0.11) ---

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

# --- v0.25 GET /search (ADR-0037) --------------------------------------------------
# This is the only automated exercise the route gets: the Rust suite covers the three
# decisions it makes as pure functions, but the axum layer itself needs a live
# AppHandle and is untested by policy (apps/desktop/src-tauri/CLAUDE.md).
#
# The D6 gate is the reason this branches. `allowLanFallback` defaults to ON, so on a
# stock setup the correct answer is 403 and a 200 would be the bug — the whole point of
# the gate is that a typed query never crosses the cleartext LAN. Turn the fallback off
# in Settings > Phone sync (needs Tailscale running) to exercise the 200 path.

Step "GET /health reports lanFallbackEnabled (v0.25 D6)" {
  $r = Invoke-RestMethod "$base/health" -Headers $authHeaders
  if ($null -eq $r.lanFallbackEnabled) {
    throw "health.lanFallbackEnabled missing — the phone reads this to refuse remote search BEFORE composing one"
  }
  $script:lanFallback = [bool]$r.lanFallbackEnabled
  Write-Host "  lanFallbackEnabled=$($script:lanFallback)"
}

Step "GET /search (no token) -> 401" {
  try {
    Invoke-RestMethod "$base/search?q=test" -ErrorAction Stop | Out-Null
    throw "expected 401, request succeeded — a new route must inherit the auth middleware"
  } catch {
    if ($_.Exception.Response.StatusCode.value__ -ne 401) { throw }
  }
}

Step "GET /search (wrong token) -> 401 (ADR-0032: the device lookup filters revoked_at IS NULL)" {
  try {
    Invoke-RestMethod "$base/search?q=test" -Headers @{ Authorization = "Bearer wrong" } -ErrorAction Stop | Out-Null
    throw "expected 401, request succeeded"
  } catch {
    if ($_.Exception.Response.StatusCode.value__ -ne 401) { throw }
  }
}

if ($script:lanFallback) {
  Step "GET /search while the LAN fallback is ON -> 403 (v0.25 D6, a refusal not a warning)" {
    try {
      Invoke-RestMethod "$base/search?q=api-smoke" -Headers $authHeaders -ErrorAction Stop | Out-Null
      throw "expected 403 — remote search must be refused over the cleartext LAN until v0.22 lands ADR-0033"
    } catch {
      $status = $_.Exception.Response.StatusCode.value__
      if ($status -ne 403) { throw "expected 403, got $status" }
    }
    Write-Host "  refused, as it should be. Turn the fallback off in Settings to test the 200 path."
  }
} else {
  Step "GET /search (authenticated, fallback off) -> ranked ids + the mode that ran" {
    $r = Invoke-RestMethod "$base/search?q=api-smoke&limit=10" -Headers $authHeaders
    if ($null -eq $r.ids) { throw "response had no ids array" }
    if ($r.mode -notin @("hybrid", "keyword")) { throw "mode was '$($r.mode)', expected hybrid|keyword" }
    if ($r.ids.Count -gt 10) { throw "limit was not honoured: got $($r.ids.Count) ids for limit=10" }
    # D3: `mode` is what RAN. With no embedding slot installed this is `keyword`, and
    # that is correct — `run_search` degrades rather than erroring.
    Write-Host "  $($r.ids.Count) id(s), mode=$($r.mode)"
  }

  Step "GET /search with an empty q -> empty ids, not the whole Vault" {
    $r = Invoke-RestMethod "$base/search?q=" -Headers $authHeaders
    if ($r.ids.Count -ne 0) { throw "a blank query returned $($r.ids.Count) ids — the phone would render the entire Vault" }
  }

  Step "GET /search clamps a hostile limit" {
    $r = Invoke-RestMethod "$base/search?q=api-smoke&limit=99999" -Headers $authHeaders
    if ($r.ids.Count -gt 500) { throw "limit clamp did not apply" }
  }
}

Step "GET /objects/:id/relationships (v0.11 D11, read-only)" {
  $r = Invoke-RestMethod "$base/objects/$($script:d8ObjectId)/relationships" -Headers $authHeaders
  if ($null -eq $r.outgoing -or $null -eq $r.incoming) { throw "expected outgoing/incoming arrays" }
  Write-Host "  outgoing=$($r.outgoing.Count) incoming=$($r.incoming.Count)"
}

# --- v0.27 the device's own routes (ADR-0042) --------------------------------------
# Same reason the /search block above exists: the Rust suite covers the decisions these
# routes make as pure functions, but the axum layer needs a live AppHandle and is
# untested by policy (apps/desktop/src-tauri/CLAUDE.md). These are the newest routes in
# the app, and the only automated exercise either of them gets.

Step "POST /devices/me/sync-report (no token) -> 401" {
  try {
    Invoke-RestMethod "$base/devices/me/sync-report" -Method Post -ContentType "application/json" -Body "{}" -ErrorAction Stop | Out-Null
    throw "expected 401, request succeeded — a new route must inherit the auth middleware"
  } catch {
    if ($_.Exception.Response.StatusCode.value__ -ne 401) { throw }
  }
}

Step "GET /devices/me/commands (no token) -> 401" {
  try {
    Invoke-RestMethod "$base/devices/me/commands" -ErrorAction Stop | Out-Null
    throw "expected 401, request succeeded"
  } catch {
    if ($_.Exception.Response.StatusCode.value__ -ne 401) { throw }
  }
}

Step "POST /devices/me/sync-report (authenticated) -> 200, and the row is this caller's" {
  # There is deliberately no device id in the body: the handler takes it from the
  # authenticated caller alone, so there is nothing here that could address another
  # phone's row. Check it in Settings > Phone sync — this device ("api-smoke") should
  # now read "2 waiting" rather than "never synced".
  $body = @{ pendingObjects = 2; pendingAttachments = 0; status = "ok" } | ConvertTo-Json
  Invoke-RestMethod "$base/devices/me/sync-report" -Method Post -Headers $authHeaders -ContentType "application/json" -Body $body | Out-Null
}

Step "POST /devices/me/sync-report stores a failure string verbatim" {
  # D7: this is the only diagnostic the phone has, so the desktop must not summarise
  # it. Settings > Phone sync and the Inbox pill should both now show this sentence.
  $body = @{ pendingObjects = 1; pendingAttachments = 1; status = "api-smoke: a deliberate failure string" } | ConvertTo-Json
  Invoke-RestMethod "$base/devices/me/sync-report" -Method Post -Headers $authHeaders -ContentType "application/json" -Body $body | Out-Null
}

Step "POST /devices/me/sync-report clamps an oversized status instead of storing it" {
  # The clamp is at 500 chars and is unobservable over HTTP — what this checks is that
  # a long-but-legal body is ACCEPTED rather than rejected or crashing the handler.
  # Look at the pill's popover afterwards: the text must be cut, not the row empty.
  $long = "x" * 2000
  $body = @{ pendingObjects = 0; pendingAttachments = 0; status = $long } | ConvertTo-Json
  Invoke-RestMethod "$base/devices/me/sync-report" -Method Post -Headers $authHeaders -ContentType "application/json" -Body $body | Out-Null
}

Step "POST /devices/me/sync-report rejects a body past its own 4KB limit -> 413" {
  # Its own limit, not the 210MB attachment one — an oversized report must not be
  # buffered just because the attachment route on the same router may be.
  $body = @{ pendingObjects = 0; pendingAttachments = 0; status = ("y" * 8192) } | ConvertTo-Json
  try {
    Invoke-RestMethod "$base/devices/me/sync-report" -Method Post -Headers $authHeaders -ContentType "application/json" -Body $body -ErrorAction Stop | Out-Null
    throw "expected 413 — the route-level body limit did not apply"
  } catch {
    $status = $_.Exception.Response.StatusCode.value__
    if ($status -ne 413) { throw "expected 413, got $status" }
  }
}

Step "PUT /attachments/:id streams a file to the Vault, and GET brings it back" {
  # v0.31.21: the route streams the body to a `.part` file and renames it into place, so
  # this checks the whole path — bytes in, row written, bytes out — with a real file, which
  # is why it was listed as not covered here until now. Needs an Object to hang off.
  $objId = (New-Guid).ToString()
  $objBody = @{ id = $objId; type = "note"; title = "api-smoke attachment host"; content = "x"; source = "mobile"; createdAt = 1; modifiedAt = 1 } | ConvertTo-Json
  Invoke-RestMethod "$base/objects" -Method Post -Headers $authHeaders -ContentType "application/json" -Body $objBody | Out-Null

  $attId = (New-Guid).ToString()
  $bytes = [byte[]](1..2048 | ForEach-Object { $_ % 251 })
  $put = Invoke-RestMethod "$base/attachments/$attId`?objectId=$objId" -Method Put -Headers $authHeaders -ContentType "application/octet-stream" -Body $bytes
  if (-not $put.filePath) { throw "no filePath in the answer" }

  $tmp = Join-Path $env:TEMP "api-smoke-$attId.bin"
  Invoke-WebRequest "$base/attachments/$attId" -Headers $authHeaders -OutFile $tmp | Out-Null
  $back = [System.IO.File]::ReadAllBytes($tmp)
  Remove-Item $tmp -Force
  if ($back.Length -ne $bytes.Length) { throw "got $($back.Length) bytes back, sent $($bytes.Length)" }
  if (Compare-Object $back $bytes) { throw "the bytes that came back are not the bytes that went up" }
}

Step "PUT /attachments with a traversal in the id -> 400, before anything is written" {
  # v0.18's stress test, now checked on the route: `attachment_dest` refuses the id
  # before a single byte is read (v0.31.21), so a hostile id costs no disk at all.
  $objId = (New-Guid).ToString()
  try {
    Invoke-RestMethod "$base/attachments/..%5C..%5Cevil`?objectId=$objId" -Method Put -Headers $authHeaders -ContentType "application/octet-stream" -Body ([byte[]](1, 2, 3)) -ErrorAction Stop | Out-Null
    throw "expected 400 — the id was accepted"
  } catch {
    $status = $_.Exception.Response.StatusCode.value__
    # 400 from the handler; a router that normalises the path first answers 404, which is
    # also a refusal and also fine. Anything 2xx is the bug.
    if ($status -ne 400 -and $status -ne 404) { throw "expected 400 or 404, got $status" }
  }
}

Step "GET /devices/me/commands BLOCKS, then returns an empty list (the long-poll parks)" {
  # The whole point of the route. A fast empty answer means it is not parking, which
  # would turn the desktop's presence signal into a lie and make "Sync now" useless.
  # While this is parked, Settings > Phone sync shows "api-smoke" as connected.
  $sw = [System.Diagnostics.Stopwatch]::StartNew()
  $r = Invoke-RestMethod "$base/devices/me/commands" -Headers $authHeaders -TimeoutSec 60
  $sw.Stop()
  if ($null -eq $r.commands) { throw "response had no commands array" }
  if ($r.commands.Count -ne 0) { throw "expected an empty list; got $($r.commands -join ',')" }
  if ($sw.Elapsed.TotalSeconds -lt 20) {
    throw "returned after $([math]::Round($sw.Elapsed.TotalSeconds,1))s — it is not parking, it is answering immediately"
  }
  Write-Host "  parked for $([math]::Round($sw.Elapsed.TotalSeconds,1))s, then returned empty"
}

# --- v0.31.11 the transcription mode (ADR-0050) ------------------------------------
# The desktop holds the setting and serves it on /health; the phone may change it. The
# Rust suite covers the body validation as a pure function; these steps are the only
# exercise of the route itself. Watch Settings > AI models > Voice memos while this
# runs: the Select should follow each change without a reload, then end where it began.

Step "GET /health reports transcriptionMode, never the retired both (v0.31.11, v0.37.2)" {
  $r = Invoke-RestMethod "$base/health" -Headers $authHeaders
  # v0.37.2 (ADR-0061): two values; a desktop on v0.37.2 or later never serves "both".
  if ($r.transcriptionMode -notin @("phone", "desktop")) {
    throw "health.transcriptionMode was '$($r.transcriptionMode)', expected phone|desktop"
  }
  $script:transcriptionMode = $r.transcriptionMode
  Write-Host "  transcriptionMode=$($script:transcriptionMode)"
}

Step "PUT /settings/transcription-mode (no token) -> 401" {
  try {
    Invoke-RestMethod "$base/settings/transcription-mode" -Method Put -ContentType "application/json" -Body '{"mode":"phone"}' -ErrorAction Stop | Out-Null
    throw "expected 401, request succeeded — a new route must inherit the auth middleware"
  } catch {
    if ($_.Exception.Response.StatusCode.value__ -ne 401) { throw }
  }
}

Step "PUT /settings/transcription-mode with anything but a known mode -> 400, nothing written" {
  foreach ($bad in @('{"mode":"laptop"}', '{"mode":"Desktop"}', '{"mode":1}', '{}', 'not json')) {
    try {
      Invoke-RestMethod "$base/settings/transcription-mode" -Method Put -Headers $authHeaders -ContentType "application/json" -Body $bad -ErrorAction Stop | Out-Null
      throw "expected 400 for body $bad, request succeeded"
    } catch {
      $status = $_.Exception.Response.StatusCode.value__
      if ($status -ne 400) { throw "expected 400 for body $bad, got $status" }
    }
  }
  $r = Invoke-RestMethod "$base/health" -Headers $authHeaders
  if ($r.transcriptionMode -ne $script:transcriptionMode) {
    throw "a refused body changed the mode to '$($r.transcriptionMode)'"
  }
}

Step "PUT /settings/transcription-mode -> 200 with the winner, /health serves it back, then restored" {
  $other = if ($script:transcriptionMode -eq "desktop") { "phone" } else { "desktop" }
  try {
    # v0.31.22: answers 200 with the value that won ({mode, changedAt}), not 204. A PUT with
    # no changedAt is stamped now, so it is the newest change and wins.
    $r = Invoke-WebRequest "$base/settings/transcription-mode" -Method Put -Headers $authHeaders -ContentType "application/json" -Body (@{ mode = $other } | ConvertTo-Json) -TimeoutSec 10
    if ($r.StatusCode -ne 200) { throw "expected 200, got $($r.StatusCode)" }
    $won = $r.Content | ConvertFrom-Json
    if ($won.mode -ne $other) { throw "the answer says '$($won.mode)' won, expected '$other'" }
    $h = Invoke-RestMethod "$base/health" -Headers $authHeaders
    if ($h.transcriptionMode -ne $other) { throw "health still says '$($h.transcriptionMode)' after setting '$other'" }
  } finally {
    # Put the user's own setting back even when a check above threw.
    Invoke-WebRequest "$base/settings/transcription-mode" -Method Put -Headers $authHeaders -ContentType "application/json" -Body (@{ mode = $script:transcriptionMode } | ConvertTo-Json) -TimeoutSec 10 | Out-Null
  }
  $h = Invoke-RestMethod "$base/health" -Headers $authHeaders
  if ($h.transcriptionMode -ne $script:transcriptionMode) { throw "the mode was not restored to '$($script:transcriptionMode)'" }
  Write-Host "  $($script:transcriptionMode) -> $other -> $($script:transcriptionMode)"
}

Step "PUT /settings/transcription-mode {mode: both} from an older phone -> 200 phone, then restored (v0.37.2)" {
  # ADR-0061: a phone older than v0.37.2 may still send the retired "both". It is a newest-wins
  # write of "phone", answered with what is stored, so that phone adopts Phone; never a 400.
  try {
    $r = Invoke-WebRequest "$base/settings/transcription-mode" -Method Put -Headers $authHeaders -ContentType "application/json" -Body '{"mode":"both"}' -TimeoutSec 10
    if ($r.StatusCode -ne 200) { throw "expected 200, got $($r.StatusCode)" }
    $won = $r.Content | ConvertFrom-Json
    if ($won.mode -ne "phone") { throw "the answer says '$($won.mode)', expected 'phone'" }
    $h = Invoke-RestMethod "$base/health" -Headers $authHeaders
    if ($h.transcriptionMode -ne "phone") { throw "health says '$($h.transcriptionMode)' after a both PUT, expected 'phone'" }
  } finally {
    Invoke-WebRequest "$base/settings/transcription-mode" -Method Put -Headers $authHeaders -ContentType "application/json" -Body (@{ mode = $script:transcriptionMode } | ConvertTo-Json) -TimeoutSec 10 | Out-Null
  }
  $h = Invoke-RestMethod "$base/health" -Headers $authHeaders
  if ($h.transcriptionMode -ne $script:transcriptionMode) { throw "the mode was not restored to '$($script:transcriptionMode)'" }
  Write-Host "  both -> phone, restored to $($script:transcriptionMode)"
}

Step "PUT /settings/partial-accept-after: 401 without a token, 400 for a bad value, 200 with the winner, then restored (v0.37)" {
  try {
    Invoke-RestMethod "$base/settings/partial-accept-after" -Method Put -ContentType "application/json" -Body '{"value":"1h"}' -ErrorAction Stop | Out-Null
    throw "expected 401, request succeeded"
  } catch {
    if ($_.Exception.Response.StatusCode.value__ -ne 401) { throw }
  }
  $h0 = Invoke-RestMethod "$base/health" -Headers $authHeaders
  $saved = $h0.partialAcceptAfter
  if (-not $saved) { throw "/health carries no partialAcceptAfter" }
  foreach ($bad in @('{"value":"2h"}', '{"value":1}', '{}', 'not json')) {
    try {
      Invoke-RestMethod "$base/settings/partial-accept-after" -Method Put -Headers $authHeaders -ContentType "application/json" -Body $bad -ErrorAction Stop | Out-Null
      throw "expected 400 for body $bad, request succeeded"
    } catch {
      $status = $_.Exception.Response.StatusCode.value__
      if ($status -ne 400) { throw "expected 400 for body $bad, got $status" }
    }
  }
  $other = if ($saved -eq "1h") { "3d" } else { "1h" }
  try {
    $r = Invoke-WebRequest "$base/settings/partial-accept-after" -Method Put -Headers $authHeaders -ContentType "application/json" -Body (@{ value = $other } | ConvertTo-Json) -TimeoutSec 10
    if ($r.StatusCode -ne 200) { throw "expected 200, got $($r.StatusCode)" }
    $won = $r.Content | ConvertFrom-Json
    if ($won.value -ne $other) { throw "the answer says '$($won.value)' won, expected '$other'" }
    $h = Invoke-RestMethod "$base/health" -Headers $authHeaders
    if ($h.partialAcceptAfter -ne $other) { throw "health still says '$($h.partialAcceptAfter)'" }
  } finally {
    Invoke-WebRequest "$base/settings/partial-accept-after" -Method Put -Headers $authHeaders -ContentType "application/json" -Body (@{ value = $saved } | ConvertTo-Json) -TimeoutSec 10 | Out-Null
  }
  Write-Host "  $saved -> $other -> $saved"
}

Step "PUT /settings/hindi-script: 401 without a token, 400 for a bad value, 200 with the winner, then restored (v0.37.1)" {
  try {
    Invoke-RestMethod "$base/settings/hindi-script" -Method Put -ContentType "application/json" -Body '{"value":"latin"}' -ErrorAction Stop | Out-Null
    throw "expected 401, request succeeded"
  } catch {
    if ($_.Exception.Response.StatusCode.value__ -ne 401) { throw }
  }
  $h0 = Invoke-RestMethod "$base/health" -Headers $authHeaders
  $saved = $h0.hindiScript
  if (-not $saved) { throw "/health carries no hindiScript" }
  foreach ($bad in @('{"value":"Latin"}', '{"value":"roman"}', '{}', 'not json')) {
    try {
      Invoke-RestMethod "$base/settings/hindi-script" -Method Put -Headers $authHeaders -ContentType "application/json" -Body $bad -ErrorAction Stop | Out-Null
      throw "expected 400 for body $bad, request succeeded"
    } catch {
      $status = $_.Exception.Response.StatusCode.value__
      if ($status -ne 400) { throw "expected 400 for body $bad, got $status" }
    }
  }
  $other = if ($saved -eq "latin") { "devanagari" } else { "latin" }
  try {
    $r = Invoke-WebRequest "$base/settings/hindi-script" -Method Put -Headers $authHeaders -ContentType "application/json" -Body (@{ value = $other } | ConvertTo-Json) -TimeoutSec 10
    if ($r.StatusCode -ne 200) { throw "expected 200, got $($r.StatusCode)" }
    $won = $r.Content | ConvertFrom-Json
    if ($won.value -ne $other) { throw "the answer says '$($won.value)' won, expected '$other'" }
    $h = Invoke-RestMethod "$base/health" -Headers $authHeaders
    if ($h.hindiScript -ne $other) { throw "health still says '$($h.hindiScript)'" }
  } finally {
    Invoke-WebRequest "$base/settings/hindi-script" -Method Put -Headers $authHeaders -ContentType "application/json" -Body (@{ value = $saved } | ConvertTo-Json) -TimeoutSec 10 | Out-Null
  }
  Write-Host "  $saved -> $other -> $saved"
}

Step "GET/PUT /romanize-overrides: 401 without a token, the list, a merge that answers the list (v0.37.1 round 3)" {
  try {
    Invoke-RestMethod "$base/romanize-overrides" -ErrorAction Stop | Out-Null
    throw "expected 401, request succeeded"
  } catch {
    if ($_.Exception.Response.StatusCode.value__ -ne 401) { throw }
  }
  $list = Invoke-RestMethod "$base/romanize-overrides" -Headers $authHeaders
  if ($null -eq $list.overrides) { throw "no overrides list" }
  # An empty merge changes nothing and answers the same list (no test spelling is left behind).
  $body = @{ overrides = @() } | ConvertTo-Json
  $after = Invoke-RestMethod "$base/romanize-overrides" -Method Put -Headers $authHeaders -ContentType "application/json" -Body $body
  if (@($after.overrides).Count -ne @($list.overrides).Count) { throw "an empty merge changed the list" }
  Write-Host "  $(@($list.overrides).Count) spelling(s)"
}

Step "DELETE /devices/me (no token) -> 401 (v0.30.3)" {
  try {
    Invoke-RestMethod "$base/devices/me" -Method Delete -ErrorAction Stop | Out-Null
    throw "expected 401, request succeeded"
  } catch {
    if ($_.Exception.Response.StatusCode.value__ -ne 401) { throw }
  }
}

# v0.30.3: the phone's Disconnect, and deliberately the LAST step: it revokes the token
# every step above used. It also means a run no longer leaves a live "api-smoke" device
# counting toward the limit. Pass -KeepDevice to skip it and reuse $env:TESSERACT_TOKEN.
if (-not $KeepDevice) {
  Step "DELETE /devices/me -> 204, and the same token is refused afterwards" {
    $r = Invoke-WebRequest "$base/devices/me" -Method Delete -Headers $authHeaders -TimeoutSec 10
    if ($r.StatusCode -ne 204) { throw "expected 204, got $($r.StatusCode)" }
    try {
      Invoke-RestMethod "$base/health" -Headers $authHeaders -ErrorAction Stop | Out-Null
      throw "the token still works after the device revoked itself"
    } catch {
      if ($_.Exception.Response.StatusCode.value__ -ne 401) { throw }
    }
  }
}

Write-Host "`nAll scripted checks passed." -ForegroundColor Green
Write-Host "Not covered here (need a second device): Tailscale/LAN reachability, the Windows Firewall prompt, and mDNS discovery. Attachment PUT/GET is covered since v0.31.21; the 210MB refusal is not (it would mean sending 210MB)."
if ($KeepDevice) {
  Write-Host "This run left a sync report on the 'api-smoke' device, so the Inbox pill and Settings > Phone sync will describe it as failing until you disconnect it. That is the check: read the pill, then disconnect." -ForegroundColor Yellow
} else {
  Write-Host "The 'api-smoke' device disconnected itself at the end, so Settings > Phone sync lists it as revoked. That row is the check that the phone-side Disconnect reaches the desktop." -ForegroundColor Yellow
}
Write-Host "Also not covered here: whether a desktop 'Sync now' reaches a real phone (v0.27 D6) — that needs the phone, see docs/records/user_test.md section v0.27."
if ($script:lanFallback) {
  Write-Host "Also not covered this run: GET /search's 200 path — the LAN fallback is on, so it correctly refused. Turn it off in Settings > Phone sync (needs Tailscale) and re-run." -ForegroundColor Yellow
}
