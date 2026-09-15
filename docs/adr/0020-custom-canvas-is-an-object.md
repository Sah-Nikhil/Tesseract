# 0020 — A Custom Canvas is an Object that hosts a Canvas

**Status:** accepted (2026-07-26). Adds a second Canvas kind without touching [ADR-0001](0001-canvas-is-the-atomicity-boundary.md)'s atomicity boundary or [ADR-0003](0003-sync-vs-insights-boundary.md)'s Sync/Insights split; extends [ADR-0004](0004-fixed-object-type-enum.md)'s fixed enum by one type (see that ADR's v0.17 Revision for what the addition cost) and [ADR-0006](0006-search-results-canvas-is-ephemeral.md)'s `canvases.kind` set by one value.

## Context

Tesseract has exactly one Canvas: the Inbox. Everything a person captures competes for that single surface, and the only way to group anything is a Collection box — which Sync owns and may re-draw. There is no "give this project its own board" affordance, and `canvases.kind` was deliberately a one-value CHECK because an earlier draft of the schema had invented a second canvas with no decision behind it (`IMPLEMENTATION_PLAN.md`'s note above the `canvases` DDL records the correction).

So a second Canvas needs an actual decision, and the load-bearing question is not "can there be two canvases" but **what a second Canvas *is* in the domain model**. Three things have to stay true at once:

- The Inbox must remain the single Sync-managed surface. Sync mutating a hand-arranged project board would make the feature worse than useless (ADR-0003: Sync is the only mutating process, and it is scoped to the Inbox by CONTEXT.md's own definition).
- Whatever lands on the new surface must stay a real Object — searchable, taggable, in the graph, in the Timeline. The failure mode to avoid is the surface becoming an opaque blob (a scene JSON with contents nothing else can see), which is exactly what ADR-0001 exists to prevent for Note bodies.
- The new surface must be reachable, nameable, deletable, and restorable through mechanisms that already exist, rather than growing a parallel lifecycle.

## Decision

**A Custom Canvas is an Object (`type='custom_canvas'`) that hosts a `canvases` row of `kind='custom'`.** It renders as a card on the Inbox like any other Object; opening it shows a full-screen surface whose contents are ordinary `objects` rows with `canvas_id` pointing at the hosted Canvas.

### A Canvas may itself be an Object; the atomicity boundary is unchanged

ADR-0001 says Objects exist for things placed *directly on a Canvas*. A Custom Canvas card sits directly on the Inbox, so it is an Object by that rule — no exception is being carved. Its children sit directly on *its* Canvas, so they are Objects by the same rule. What nests is **Canvases**, not Objects-inside-Objects: there is no containment relation between a host Object and its children, only the ordinary `objects.canvas_id` membership every Inbox card already has. A checklist inside a text card on a Custom Canvas is still not an Object, and ink is still not an Object, for exactly the reasons ADR-0001 gives (see its v0.17 Revision).

### The Inbox remains the one Sync-managed Canvas — as an invariant, not a patch list

**Sync and every automatic placement mechanism operate on Inbox Objects only.** That is the durable rule; the SQL predicates that implement it are an implementation detail that will move as the code moves. Concretely it means: no automatic process may read a Custom Canvas child's geometry, and no automatic process may write a Custom Canvas child's `canvas_x/y`, `canvas_id`, or `primary_collection_id`. This protects [ADR-0002](0002-primary-collection-and-pinning.md) (a Pinned Object's placement is the user's, never re-decided) and [ADR-0003](0003-sync-vs-insights-boundary.md) (Sync is the only mutating process, and it is opt-in and explicit) at the one place they are newly reachable: box-geometry helpers that previously never needed a canvas predicate, because there was only ever one canvas to be on.

Two deliberate asymmetries fall out and are correct:

- **A Custom Canvas child MAY have a Primary Collection.** Filing it from the Folder view is allowed — it appears in that Folder like any other member. It is simply not *rendered* inside that Collection's Inbox box, because Collection boxes are an Inbox concept (`collections` has no `canvas_id`). Blocking the assignment instead would make Folders lie about what they contain, which is worse.
- **Insights stays unscoped.** It sees Custom Canvas children and may suggest duplicates or relationships involving them. ADR-0003 already makes this safe: Insights only ever suggests. Only the mutating *approval* paths need the Inbox guard.

### `object_ext_canvas` is the 1:1 mapping

The host Object ↔ hosted Canvas link is a per-type extension table (`object_ext_canvas`), following the existing `object_ext_task`/`object_ext_contact` pattern ADR-0004 established, rather than a new column on `objects` or an id smuggled into `content`. `canvas_id` is **UNIQUE**, so one Canvas has exactly one host Object and an orphaned Canvas is a constraint violation rather than silent state. A real `canvases` row must exist because `objects.canvas_id` is a foreign key to it — that constraint is what forces the join table rather than a virtual "canvas" that only exists in the UI.

`objects` gains **no new column** this phase. Its column list is interpolated positionally into most queries, and appending to it is the bug class that silently broke every image card in v0.13; keeping the count at 22 makes that failure structurally unreachable here.

### Nesting is allowed, with a hard depth cap of 2

Inbox → Custom Canvas → Custom Canvas, and no deeper. `depth` is stored on `object_ext_canvas` and enforced in Rust. Unbounded nesting makes the breadcrumb unbounded and back-navigation ambiguous, and it is the one shape that could become a containment *cycle* if a future "move this Object to another Canvas" action ships. A cap is cheap to relax later and expensive to retrofit.

## Considered Options

- **A Custom Canvas as a Collection with a spatial view** — rejected. A Collection is a *grouping defined by shared Tags* (CONTEXT.md), owned and re-decided by Sync; a Custom Canvas is a hand-arranged surface Sync must never touch. Overloading one concept onto the other would put the two under a single `collections` row with contradictory ownership rules, and would make "delete this board" and "delete this category" the same action.
- **A Custom Canvas as scene JSON on one Object** (an Excalidraw-style blob in `content`) — rejected as the primary failure mode this decision exists to avoid. Its contents would be invisible to Search, Tags, Timeline, and the graph, which is precisely the "opaque blob" outcome; ADR-0001 accepts that tradeoff for a *Note body* because Apple-Notes parity requires it, and there is no equivalent forcing reason here.
- **A `canvases` row with no host Object** (a canvas list in the rail, unattached) — rejected. It would need its own naming, deletion, trash, restore, and sync-visibility story, all parallel to the Object lifecycle that already provides them. Making it an Object means Rename, Move to Trash, Restore, Search, and the phone's pull all work with no new mechanism.
- **Unbounded nesting** — rejected for the breadcrumb/back-nav/cycle reasons above; a cap of 2 covers the actual use ("a project board, with a sub-board per phase") and can be raised without a migration.
- **Collection boxes and a Sync button on the Custom Canvas toolbar** — rejected, and deliberately not rendered rather than rendered-and-disabled. Both would advertise behaviour the data model cannot serve here, and a Sync button on a surface Sync must not touch is an actively dangerous affordance.

## Consequences

- **The Object Type set grew for the first time since v0.1, and it cost more than ADR-0004 implied.** That ADR predicted "a code change"; the honest figure is a rebuild of a 22-column table with 8 FK dependants, 4 indexes and 3 triggers feeding a rowid-keyed external-content FTS index, on desktop *and* mobile in the same release. It is recorded in ADR-0004's v0.17 Revision so the next type-add is estimated from the real number — and the same Revision records why the `objects.type` CHECK was removed rather than widened, which is what makes the *next* one cheap.
- **The Inbox scoping rule is now a real invariant with a real blast radius.** Before this phase, "all Objects" and "Inbox Objects" were the same set, so no query needed to distinguish them. Every automatic-placement helper written from here on has to state which set it means. The rule is stated above precisely so it survives the next refactor of the code that currently implements it.
- **Children are ordinary Objects everywhere else, and that is the whole payoff.** Search, Timeline, Folders, Tags, the Inspector graph, and the phone's sync pull all see them with no per-surface special-casing — the opposite of what an embedded-scene design would have produced. The phone renders a `custom_canvas` Object as a card with an "Open on desktop" state; there is no mobile canvas UI and none is planned (ADR-0011).
- **`search_canvas_members` stays dead schema.** Membership is `objects.canvas_id`, one mechanism, identical to the Inbox. Do not repurpose that table for Custom Canvas membership.
- **Two follow-on decisions are reserved, not made here.** Sub-phase (b) — freehand ink and connector arrows as a native SVG overlay rather than an embedded Excalidraw — is **ADR-0021**. Sub-phase (c) — embedded web content as a locally cached preview rather than a live iframe — is **ADR-0022**. Neither is built, so neither ADR is written; the numbers are held so the plan's references resolve.
- **Nothing in this decision has been exercised in a GUI.** As of 2026-07-26 sub-phase (a) is code-complete with tests green — migration, surface extraction, shared types, commands, screen, navigation stack, scoping, recursive delete — and not one of those flows has been clicked through. See `docs/records/KNOWN_ISSUES.md` § v0.17.
