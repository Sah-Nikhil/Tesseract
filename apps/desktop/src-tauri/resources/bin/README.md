# Bundled binaries

Everything in this folder goes into the installer (`bundle.resources`). Only this file is committed.

## The Hindi speech engine (v0.40, Windows)

`speech-server-avx2.exe` and `speech-server-x64.exe` write Hindi memos. They are built from
`apps/desktop/native/speech-server`, and the app starts the first where the processor has AVX2 and
the second everywhere else.

```powershell
# from the repo root; about four minutes, needs CMake (docs/ops/run.md § 0)
bun scripts/build-speech-server.ts
```

- `release.yml` and `bun run release:desktop` run it before every installer, and a bundled Windows
  build without both files stops with an error.
- `bun run dev`, `cargo` and `--no-bundle` builds work without them; the Hindi engine is then not
  available in that build.
- The Mac app has no Hindi engine, and its build stops if these files are here.

## llama-server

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
  they're bundled via `tauri.conf.json` → `bundle.resources`. An installer build refuses them,
  because they carry no licence notice (`unexpectedBinaries`); remove them first.

`models_host::llama_server_path` checks the runtime (`{app_data}/bin/`) copy first,
then falls back to this folder.

The **embedding model** (EmbeddingGemma `.gguf`) does NOT go here — it's hand-placed
or downloaded per-slot in app-data (`{app_data}/models/<slot>/`), kept out of the
Vault and out of the bundle because it's multi-GB and re-downloadable (D8). Manage it
from the app's Settings screen — the screen no longer displays the per-slot folder
path directly.
