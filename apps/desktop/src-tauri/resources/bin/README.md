# Bundled binaries

The app spawns a **`llama-server`** (llama.cpp) for text embeddings, generation, and
captioning (v0.4/v0.5, ADR-0008/0010). This binary is **not committed** — it's large
and GPU/platform-specific. Two ways to get it in place:

- **In-app (recommended):** Settings → AI models → "Download recommended" (or the "Download engine" banner) fetches
  the latest llama.cpp Windows-Vulkan release at runtime and places it in
  `{app_data}/bin/` — no PowerShell needed.
- **Build-time, this folder:**
  ```powershell
  # from the repo root
  pwsh scripts/fetch-llama-server.ps1
  ```
  Downloads the same build and places `llama-server.exe` plus its required DLLs
  here. In `tauri dev` the app finds them here directly; in a packaged build
  they're bundled via `tauri.conf.json` → `bundle.resources`.

`models_host::llama_server_path` checks the runtime (`{app_data}/bin/`) copy first,
then falls back to this folder.

The **embedding model** (EmbeddingGemma `.gguf`) does NOT go here — it's hand-placed
or downloaded per-slot in app-data (`{app_data}/models/<slot>/`), kept out of the
Vault and out of the bundle because it's multi-GB and re-downloadable (D8). Manage it
from the app's Settings screen — the screen no longer displays the per-slot folder
path directly.
