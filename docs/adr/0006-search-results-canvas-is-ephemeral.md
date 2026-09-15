# 0006 — Search results render on a separate, ephemeral canvas, disconnected from Sync

**Status:** accepted (2026-07-13). Status line added 2026-09-15 by the plan/ADR audit; the date is this file's first commit. ADRs 0001–0017 predate the `Status` / `## Context` / `## Decision` / `## Consequences` shape the numbered ADRs from 0018 on all follow — their bodies are left as written.

A broad or question-shaped Search query renders matching Objects on a distinct, dashed-bordered Search Results Canvas — never inserted into the user's real Sync-managed canvas layout. It disappears on navigating away or running a new search, unless the user explicitly saves it as a Saved Search, which then persists independently of Sync and Collections.

## Considered Options

- Rendering results directly into the main canvas — rejected: would force Sync to reconcile ad-hoc query-generated boxes against AI-classified Collections, and would clutter the user's intentional layout every time they searched for something.

## Consequences

Sync never has to deal with query-generated boxes. Saved Searches are a parallel, lightweight persistence mechanism that never interacts with Collections or Pinning.

## Revision (v0.9 planning)

Dropped the "Saved Search" persistence mechanism this ADR originally specified (a `saved_search` Canvas kind + stored query, kept independent of Collections forever). In practice there was no real need for a *second* parallel persistence concept: "saving" a search now means **File as Collection** (CONTEXT.md) — create a real `user`-created Collection and place the currently-included results into it via the exact same `assign_to_collection` call a manual Canvas-box drag already makes (ADR-0002 pinning applies identically). This isn't the "rendering results directly into the main canvas" option this ADR rejected above — that option was a *live* query re-rendered into the managed canvas, which really would force Sync to reconcile against it. Filing is a one-time snapshot: normal Collection from that point on, including being open to gaining new members through later Sync passes like any other Collection, since Sync already treats every Collection's centroid as computed from its current members regardless of how they got there.

Consequence: `canvases.kind` never needs a `saved_search` value, and no `query_json` column is needed on `canvases` — a search's query text is preserved separately as **Search History** (CONTEXT.md), disconnected from any canvas or results state. The Search Results Canvas itself remains exactly as ephemeral as this ADR originally specified — it just has no saved form of its own anymore.

## Revision 2 (v0.17)

`canvases.kind` gains a second value, **`'custom'`** — the Custom Canvas (ADR-0020). The CHECK is now `('inbox','custom')`.

This does not reopen the v0.9 revision above. That revision's claim was narrow and still stands: **search never needs a `kind`**. `'search_results'` and `'saved_search'` remain values that never become rows — the search board is rendered client-side from a fresh query each time, and "saving" a search files its results into a real Collection, not into a canvas. Nothing about a query produces a persisted surface.

`'custom'` is the opposite case on every axis, which is why it earns a row where those two didn't: it is user-created and explicitly named, it is genuinely persistent (it survives navigation and relaunch, and its contents are real `objects` rows referencing it by FK), and it has an owner — a host Object, 1:1 via `object_ext_canvas`. A canvas kind is warranted exactly when there is durable per-canvas state to key on; a search has none, a Custom Canvas has all of it.

`'inbox'` remains the one **Sync-managed** Canvas (ADR-0003) — "more than one kind of Canvas" is not "more than one Canvas Sync touches."
