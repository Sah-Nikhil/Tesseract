# 0023 — A box owns its layout; pinning is what holds a card

**Status:** accepted (2026-07-28), superseding two earlier cuts made the same day (see Revisions). **Extended by [ADR-0029](0029-an-unaimed-card-lands-under-the-content.md)** (an unaimed card lands under the content) **and [ADR-0038](0038-a-locked-box-is-not-a-pinned-object.md)** (a locked box, v0.24.9). *(Pointer added 2026-09-24.)* Refines [ADR-0002](0002-primary-collection-and-pinning.md) by splitting one flag into two concerns. Constrained by [ADR-0001](0001-canvas-is-the-atomicity-boundary.md) (a box renders a Collection; it is not a container of its own) and by v0.17 §7.2 / D14 (a box is an Inbox rendering).

## Context

v0.15.3 gave a Collection box auto-**grow**: file more into it than fits and it gets bigger. Nothing ever made it smaller, and nothing arranged what was inside it, so a box was a high-water mark rather than a container.

The first attempt at the inverse (v0.18.4) read `objects.pinned` to decide which members it was allowed to move. That reading is wrong, and it made the feature do nothing at all in the app while its own tests passed.

`pinned` (ADR-0002 / D7) means **Sync must never re-file this Object** — the user owns its *membership*. Dragging a card into a box has always set it, and has to: without it the next Sync is free to cluster the card straight back out of the box you just dropped it in. But that means every card in a hand-filled box is pinned, so reading `pinned` as "the user owns this card's *position*" left the box full of cards it was forbidden to arrange.

The two claims are genuinely different. "This card belongs in this box, don't re-file it" and "this card belongs at *this spot inside* the box, don't move it" are made by different gestures, and only the first is what dropping a card into a box asserts.

## Decision

**`pinned` keeps its ADR-0002 meaning, `objects.box_placed` owns layout, and one gesture sets it: pinning.**

| | `pinned` | `box_placed` |
|---|---|---|
| Claim | membership is the user's | this spot inside the box is the user's |
| Set by | any manual filing (unchanged) | **the Pin action, and nothing else** |
| Cleared by | un-pinning (unchanged) | un-pinning, or leaving the box |
| Read by | Sync's re-filing pass | `layout_box`'s arrange step |

A card dropped into a box is `pinned = 1, box_placed = 0`: yours by membership, the box's by layout. That combination is what one flag could not express.

They are set together by `set_pinned`, so the user sees a single control. Inside a box, "Pin" means *hold this card here* and the box works around it; loose on the canvas it keeps its original meaning, *Sync must not re-file this*. The card menu and the pin glyph both read `box_placed` for a card in a box, because `pinned` is 1 for every filed card and showing that would put a pin on every card in every box.

### The box lays itself out on every membership change

`layout_box` runs on add, on remove, on pin/unpin, on restore, and inside Sync's `materialize`. Unpinned members flow into a grid; pinned ones are left exactly where they are and the box sizes around them. `x`/`y` of the box itself are never touched (D10) — a box only ever tightens toward its own top-left corner.

### A drag is a drag, not a claim

An earlier cut inferred placement from position: a drag that ended inside the card's own box marked it held forever. Rejected — dragging is how you move a card, and a gesture you make constantly should not silently make a permanent decision you can't see. A plain drag now grows the box if the card sticks out (grow-only, so nothing else moves) and changes nothing else; the next layout pass returns an unpinned card to the grid.

### Cards fill a row, then wrap. No shape rule.

An earlier cut chose the column count whose resulting box was closest to square, which stacked two cards vertically and made the box's proportions change every time the count did. Rejected: cards fill a row up to `MAX_COLS` (4, the count `materialize` has always used) and then wrap, so width is predictable and stable.

### The box hugs its cards

Box sizing used Sync's 300×200 canvas cell. A card is 240 wide and a note card ~110 tall, so a box was roughly 40% dead space, and a `MIN_BOX_W/H` of 480×360 meant a box holding one card was sized for four. Layout now reserves the real 240px card width plus a 20px gap, a per-type nominal height (`nominal_card_h` — an image card is 250, a note 120), and rows as tall as their tallest card. The floor is one card's footprint. `CELL_W`/`CELL_H` survive only for laying loose Objects out on open canvas, where breathing room is the point.

### One layout engine

`materialize` used to grid boxes itself at a fixed 4 columns of 300×200 cells and only ever grow them, so Sync and a drag-and-drop produced visibly different boxes for the same contents. It now calls `layout_box` too. It keeps its own cursor for *placing* a brand-new box on the canvas, which is a different question from how big the box should be.

`ensure_box_fits` survives as the deliberately conservative path — grow-only, moves nothing — for events the user didn't perform on the canvas: a mobile push landing on a filed Object, an approved import placement, an Insight action, and a plain drag.

## Consequences

- **Existing boxes re-flow once.** Migration 0009 backfills `box_placed = 0` for every row. Backfilling `1` to preserve appearances would reproduce this bug permanently for every box that exists today. No card leaves its box and nothing is deleted; pin anything whose exact spot matters.
- **Sync re-flows boxes too, now.** Since `materialize` shares the engine, a Sync pass tidies every box it touches. Pinned cards are still left alone, so the escape hatch is the same one.
- **Nominal heights are a fiction, just a better one.** A card's real height is content-driven and unknowable before layout. `nominal_card_h` rounds up per type, so an unusually tall card can still overlap the row below it. Measuring for real means the client reporting heights — a bigger change, deferred. **Amended v0.24.7 (see Revisions):** each figure is now an upper bound derived from the stylesheet rather than an estimate, so the fiction is bounded — it can be too generous, never too small.
- **`box_placed` is desktop-only.** A box is an Inbox rendering (D14) and mobile has no canvas, so there is no mobile migration and it is optional on the shared TS type — unlike v0.18.2's `comment`, which had to ship on both sides in the same release.
- **Undo does not restore a layout.** Undoing a drag-out re-files the card and re-lays the box, but other members were re-flowed and stay where the pass put them.

## Revisions

- **v0.24.7 (constants, not rules):** every figure in `nominal_card_h` is now an upper bound read off the stylesheet that draws the card, replacing v0.19.1's per-type estimates. No decision here changes. Recorded because the *direction* of the error was the lesson: v0.19.1 was correcting "the box is way bigger than its cards" and rounded the budgets toward the cards, which is the wrong way to be wrong. `layout_box` spends the same number twice — on the row cursor and, through `measure_members`, on the box's own height — so an under-estimate does not merely crowd the row below, it shortens the box and the last row hangs out of the bottom with nothing to catch it. An over-estimate costs a gap. The two mistakes are not symmetrical and the constants should never again be tuned as though they were. `MIN_BOX_H` is now derived from the note bound rather than repeating it.
- **v0.19 (first cut):** set `box_placed` from any drag ending inside the card's own box, chose the squarest column split, and kept the 300×200 cell and 480×360 floor. Rejected by the user on all three counts: a drag should not be a permanent claim, squareness produced odd shapes, and the box was visibly much bigger than its contents.
- **v0.18.4 (before that):** read `pinned` for layout. Shipped with passing tests and did nothing observable, because the tests encoded the same wrong concept — recorded here because "green suite, broken feature" is the failure mode this ADR exists to prevent recurring.
