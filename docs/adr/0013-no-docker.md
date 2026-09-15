# 0013 — No Docker for the desktop app

**Status:** accepted (2026-07-13). Status line added 2026-09-15 by the plan/ADR audit; the date is this file's first commit. ADRs 0001–0017 predate the `Status` / `## Context` / `## Decision` / `## Consequences` shape the numbered ADRs from 0018 on all follow — their bodies are left as written.

Docker was considered earlier for running Sync/Insights/model inference in a container on the laptop, but is dropped now that the desktop app is a proper native Tauri app (ADR-0010). Docker's value — reproducible deployment across unknown machines, isolating independently-scaled services — doesn't apply to a native app running on one person's own laptop. It would actively hurt one thing that matters here: GPU access. CUDA passthrough for the RTX 4060 into a Docker container on Windows requires WSL2, Docker Desktop, and the NVIDIA container toolkit — real friction for no benefit, when the Tauri app can spawn `llama-server`/`whisper-server` as plain native subprocesses and get full, unmediated GPU access directly.

## Consequences

The Rust core (ADR-0010) manages subprocesses directly rather than orchestrating containers.
