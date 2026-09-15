# 0010 — Desktop app is Tauri, not Electron or fully native; Rust core stays thin

**Status:** accepted (2026-07-13). Status line added 2026-09-15 by the plan/ADR audit; the date is this file's first commit. ADRs 0001–0017 predate the `Status` / `## Context` / `## Decision` / `## Consequences` shape the numbered ADRs from 0018 on all follow — their bodies are left as written.

The desktop app is built with Tauri: a React/TypeScript frontend (reusing/forking Excalidraw for the Canvas) wrapped in Tauri's native shell, which uses the OS's own webview instead of bundling Chromium. This was chosen over Electron primarily for RAM/disk footprint — the laptop already carries local LLM inference (ADR-0008) on top of the UI, and 16GB of system RAM is a real constraint (ADR-0009), so avoiding an extra bundled Chromium+Node runtime matters more here than in a typical app. It was chosen over a fully native app (and over a plain unwrapped web app) because OS-level integration is required regardless — a system tray/background worker indicator, and detecting external-drive connection for backup (ADR-0009) — and because Excalidraw's canvas is a mature, MIT-licensed, React-based library not worth reimplementing from scratch in a native toolkit.

The Rust "core" layer stays thin: it handles IPC commands, spawning `llama-server`/`whisper-server` as native subprocesses for on-device AI inference (rather than compiling llama.cpp/whisper.cpp bindings directly into the app), drive-connect detection, and the tray icon. The vast majority of the app — including all UI and the Canvas — is TypeScript/React, matching the primary language the app is being built in.

## Considered Options

- Electron — more mature ecosystem (Obsidian is built this way), but meaningfully heavier on RAM/disk, which is a real cost given local model inference already shares that budget.
- Fully native (per-OS) — rejected: would require reimplementing an Excalidraw-grade infinite canvas from scratch, a large, avoidable scope increase for a solo build.
- Plain web app with no shell — rejected: can't do OS-level tray/background-worker/drive-detection integration that the backup and Sync/Insights flows depend on.

## Consequences

Rust is a bounded, small surface (subprocess management, IPC, OS integration) rather than a full app rewrite — appropriate given TypeScript is the primary language of the project.

## Refinement (v0.3): where Excalidraw is actually used

Original wording above said "reusing/forking Excalidraw for the Canvas." Clarified during v0.3 implementation:

- The **Inbox** is a **bulletin board**, not Excalidraw. It only *visually resembles* an infinite canvas (pan/zoom, free spatial placement of Object cards) — it has **no drawing tools**. It is a small **custom DOM surface** so that cards can be real DOM/React (rich note previews, real image thumbnails, drawing thumbnails, native double-click / right-click), which Excalidraw's `<canvas>`-based element model cannot host.
- **Excalidraw is the editor for a `Canvas Drawing` Object.** The full drawing tool (shapes, text, freehand, pan) lives inside a `canvas_drawing` Object; its scene JSON is stored in that Object's `content`. Making a sketch = creating/opening one of these.
- Investigated reusing Excalidraw's lower-level packages (`@excalidraw/math`, `@excalidraw/element`, …) for the board: they're published only at unstable hash-pinned prereleases and are canvas-element/geometry logic, not a composable viewport — so no reuse there. The genuine reuse is the full `<Excalidraw/>` component (drawing editor) and its stable `exportToSvg`/`exportToBlob` exports (drawing-card thumbnails). Forking Excalidraw remains rejected.

## Note (v0.17)

**Excalidraw's footprint is unchanged by the Custom Canvas phase.** ADR-0020 adds a second Canvas kind, and the v0.3 Refinement above applies to it verbatim: a Custom Canvas is a bulletin board built on the same custom DOM surface as the Inbox (the extraction of that surface into a shared `<CanvasSurface>` is what makes the second one possible), and Excalidraw still runs in exactly one place — inside a `canvas_drawing` Object's editor. A drawing placed on a Custom Canvas is the same `canvas_drawing` Object it would be on the Inbox.

Sub-phase (b)'s freehand ink and connector arrows are deliberately **not** an embedded Excalidraw layer either — that decision, and the reasons the v0.3 fork trigger applies to it, belong to ADR-0021 (reserved, not yet written). Either way this ADR gains no new Excalidraw surface, and the fork remains rejected.
