# 0001 — Canvas, not Note, is the atomicity boundary for Objects

**Status:** accepted (2026-07-13). Status line added 2026-09-15 by the plan/ADR audit; the date is this file's first commit. ADRs 0001–0017 predate the `Status` / `## Context` / `## Decision` / `## Consequences` shape the numbered ADRs from 0018 on all follow — their bodies are left as written.

Objects — independently tagged, related, AI-summarized, and movable by Sync — exist only for things placed directly on a Canvas (including a Note itself). Content embedded inside a Note's body (inline images, drawings, tables) is part of that Note's content, not an independent Object, mirroring Apple Notes. We chose this over "every embed is its own Object" because that would let Sync silently pull an image out of a note's body into its own category, breaking the "1:1 Apple Notes" behavior the note editor is required to have.

## Consequences

Embedded images inside a Note still get OCR/captioning so the parent Note is searchable by their contents, but they never appear independently in search results, Collections, or the graph. If a user drags that same image onto a Canvas instead, it becomes a first-class Object at that point.

## Revision (v0.17)

**Nothing here changes.** Recorded explicitly because v0.17's Custom Canvas (ADR-0020) looks like it moves the boundary and does not.

- **The boundary is still the Canvas.** A Custom Canvas is an Object that hosts a Canvas; its children sit *directly on that Canvas*, so they are Objects by this ADR's original rule, not by an exception to it. What nests is **Canvases, not Objects inside Objects** — there is no containment relation between the host Object and its children, only the same `objects.canvas_id` membership an Inbox card has. "Placed directly on a Canvas" was always the test; it now has more than one Canvas to be true of.
- **A checklist inside a text card on a Custom Canvas is still not an Object.** A text card there is a `note` Object rendered with an inline editor; ticking a checkbox inside its body edits that Note's content, exactly as in the Notes screen. A standalone todo *card* placed on the surface is a `task` Object. Same visual, different model — and this ADR is what decides which is which.
- **Ink strokes are still not Objects.** Freehand drawn on a Custom Canvas (sub-phase b) persists as that Canvas's `scene_json`, not as rows in `objects`. A scribble was never *placed* on the canvas as an item; v0.3 settled this for the Inbox and the same reasoning carries.

The only thing v0.17 adds is that "a Canvas" is no longer synonymous with "the Inbox".
