# Search results render on a separate, ephemeral canvas, disconnected from Sync

A broad or question-shaped Search query renders matching Objects on a distinct, dashed-bordered Search Results Canvas — never inserted into the user's real Sync-managed canvas layout. It disappears on navigating away or running a new search, unless the user explicitly saves it as a Saved Search, which then persists independently of Sync and Collections.

## Considered Options

- Rendering results directly into the main canvas — rejected: would force Sync to reconcile ad-hoc query-generated boxes against AI-classified Collections, and would clutter the user's intentional layout every time they searched for something.

## Consequences

Sync never has to deal with query-generated boxes. Saved Searches are a parallel, lightweight persistence mechanism that never interacts with Collections or Pinning.

## Revision (v0.9 planning)

Dropped the "Saved Search" persistence mechanism this ADR originally specified (a `saved_search` Canvas kind + stored query, kept independent of Collections forever). In practice there was no real need for a *second* parallel persistence concept: "saving" a search now means **File as Collection** (CONTEXT.md) — create a real `user`-created Collection and place the currently-included results into it via the exact same `assign_to_collection` call a manual Canvas-box drag already makes (ADR-0002 pinning applies identically). This isn't the "rendering results directly into the main canvas" option this ADR rejected above — that option was a *live* query re-rendered into the managed canvas, which really would force Sync to reconcile against it. Filing is a one-time snapshot: normal Collection from that point on, including being open to gaining new members through later Sync passes like any other Collection, since Sync already treats every Collection's centroid as computed from its current members regardless of how they got there.

Consequence: `canvases.kind` never needs a `saved_search` value, and no `query_json` column is needed on `canvases` — a search's query text is preserved separately as **Search History** (CONTEXT.md), disconnected from any canvas or results state. The Search Results Canvas itself remains exactly as ephemeral as this ADR originally specified — it just has no saved form of its own anymore.
