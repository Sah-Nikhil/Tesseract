# Bundled binaries

The app spawns a bundled **`llama-server`** (llama.cpp) from here for text embeddings
(v0.4, ADR-0008/0010). This binary is **not committed** — it's large and
GPU/platform-specific. Populate it once:

```powershell
# from the repo root
pwsh scripts/fetch-llama-server.ps1
```

That downloads a llama.cpp Windows build and places `llama-server.exe` plus its
required DLLs in this folder. In `tauri dev` the app finds them here directly; in a
packaged build they're bundled via `tauri.conf.json` → `bundle.resources`.

The **embedding model** (EmbeddingGemma `.gguf`) does NOT go here — it's hand-placed
in app-data (`{app_data}/models/text/`), kept out of the Vault and out of the bundle
because it's multi-GB and re-downloadable (D8). See the app's Settings screen for the
exact path.
