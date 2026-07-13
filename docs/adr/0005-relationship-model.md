# Relationships are typed edges, created three ways, AI-inferred ones gated by Insights

Relationship types: `relatedTo` (default), `partOf`, `blocks`, `duplicateOf`, `mentions`. Created via a wikilink typed in a Note, a connector arrow drawn on a Canvas, or an explicit "link to..." picker — all three produce the same underlying edge type immediately. AI-inferred relationships never bypass this: they land as an Insight requiring approval before becoming a real edge, per ADR-0003's Sync/Insights boundary.

## Revision (v0.6)

The connector-arrow mechanism is **deferred**, not built. Two reasons converged during v0.6 planning: (1) it assumed the v0.3 Excalidraw-as-Inbox bridge, which v0.3's post-implementation revision replaced with a custom DOM board that has no arrow-drawing primitive — building it now means inventing a new SVG-line affordance from scratch, not reusing an existing pattern; (2) with Collections/boxes already bounding related Objects spatially, it's genuinely open whether arrows add enough over wikilink/picker to be worth that new affordance. v0.6 ships with **two** creation mechanisms (wikilink, picker); revisit arrows as a standalone decision once there's evidence the other two are insufficient. Typed-edge model and the "AI never bypasses Insights" rule are unaffected.

## Consequences

Typed edges (rather than one generic "related to") are what make graph queries like "show me everything blocked by X" and reliable duplicate detection (`duplicateOf` as a distinct type from a loose `relatedTo`) possible.
