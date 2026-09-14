# Fetch a llama.cpp Windows build and place llama-server.exe + its DLLs into the
# app's bundled-binaries folder (apps/desktop/src-tauri/resources/bin).
#
# Usage:   pwsh scripts/fetch-llama-server.ps1 [variant]
#   variant = vulkan (default) | cpu | cuda
#
# vulkan works on the RTX 4060 without installing the CUDA toolkit. Use `cuda` for
# max speed only if you have the CUDA runtime; `cpu` as a last resort.

$ErrorActionPreference = "Stop"
$variant = if ($args.Count -ge 1) { $args[0] } else { "vulkan" }

$dest = Join-Path $PSScriptRoot "..\apps\desktop\src-tauri\resources\bin"
New-Item -ItemType Directory -Force $dest | Out-Null

$headers = @{ "User-Agent" = "tesseract-fetch" }
Write-Host "Querying latest llama.cpp release…"
$rel = Invoke-RestMethod "https://api.github.com/repos/ggml-org/llama.cpp/releases/latest" -Headers $headers

$asset = $rel.assets | Where-Object { $_.name -match "bin-win-$variant-x64" } | Select-Object -First 1
if (-not $asset) {
  $names = ($rel.assets | ForEach-Object { $_.name }) -join "`n  "
  throw "No 'bin-win-$variant-x64' asset in $($rel.tag_name). Available:`n  $names"
}

$zip = Join-Path $env:TEMP $asset.name
Write-Host "Downloading $($asset.name)…"
Invoke-WebRequest $asset.browser_download_url -OutFile $zip -Headers $headers

$tmp = Join-Path $env:TEMP "llama-extract"
Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
Expand-Archive $zip -DestinationPath $tmp

$files = Get-ChildItem -Recurse $tmp -Include llama-server.exe, *.dll
if (-not ($files | Where-Object { $_.Name -eq "llama-server.exe" })) {
  throw "llama-server.exe not found in the downloaded archive."
}
$files | ForEach-Object { Copy-Item $_.FullName $dest -Force }

Write-Host "Done. Placed $($files.Count) file(s) in:`n  $dest" -ForegroundColor Green
Write-Host "Next: place an EmbeddingGemma .gguf in {app_data}\models\text\ (see the app's Settings)."
