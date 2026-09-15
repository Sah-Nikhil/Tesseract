# 0007 — Mobile's Capture Stream is a filtered rendering of existing Objects, not a new data model

**Status:** accepted (2026-07-13). Status line added 2026-09-15 by the plan/ADR audit; the date is this file's first commit. ADRs 0001–0017 predate the `Status` / `## Context` / `## Decision` / `## Consequences` shape the numbered ADRs from 0018 on all follow — their bodies are left as written.

The chat-styled mobile capture surface (text/voice input bar plus a permanent scrollback) does not introduce a "chat message" entity. Each bubble is a live view into a real Object, filtered to Objects created via that surface — which guarantees rendering fidelity, since desktop-originated PDFs or complex Canvas content never enter through it. AI "reply" bubbles are the same Sync outcome or Insight suggestion surfaced elsewhere in the app, not a special chat-only interaction.

## Consequences

No parallel sync logic or duplicate storage for "messages." One Object graph, multiple renderings (Canvas, Folder, Timeline, Capture Stream) — Capture Stream is functionally Timeline, filtered to stream-of-origin, bubble-rendered, with an input bar attached.
