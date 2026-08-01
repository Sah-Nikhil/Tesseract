# 0029 — An unaimed card lands under the content, not at the canvas origin

**Status:** accepted (2026-08-01). Extends [ADR-0023](0023-a-box-owns-its-layout-placement-is-separate-from-pinning.md) (a box owns its layout; placement is separate from pinning) with the case where *nothing* owns the layout, and is constrained by [ADR-0024](0024-filing-is-not-pinning.md) (placement must never imply filing). The arrival path it fixes is the Capture Stream's ([ADR-0007](0007-capture-stream-is-a-view-not-a-model.md)).

## Context

Three things create a card on a Canvas, and only one of them has a viewport:

1. A **Canvas screen** — the Board's toolbar, a paste onto the Board, a file drop. The user is
   looking at a specific place, and `lib/spawn.ts`'s `useSpawnPoint` spawns at the viewport
   centre, spiralling to the nearest free slot (v0.18.3).
2. A **create from elsewhere in the desktop app** — `Ctrl+N` from the Notes screen, the global
   paste handler. No viewport exists to aim with.
3. An **arrival from the phone** — a Capture Stream push. The phone does not know Canvas
   geometry and is not meant to; `ensure_inbox` backfills any Object with a NULL `canvas_id`
   into a slot on the desktop's behalf (v0.11 D8).

Cases 2 and 3 both aimed at the canvas's top-left corner: `GRID_X0/GRID_Y0 = (100, 100)` in
Rust, and a hardcoded `{ x: 100, y: 100 }` in `defaultSpot`. That is a reasonable answer for
about a week. A Canvas has no bounds and no scroll limits, so its content migrates: boxes get
made and dragged, cards get pulled out of the way, and the working area drifts down and to the
right. On a real Vault three weeks old the live content sat at y 560–1710 with two Collection
boxes spanning x 18–1086 — so every phone capture and every `Ctrl+N` note materialised several
hundred pixels **above** everything the user could see. Reported as "it always gets attached to
the origin location".

The second, quieter half: the spiral avoided *cards* and knew nothing about **box rects**. A
card can therefore be placed inside a Collection box it is not a member of. It then reads as
filed — it is drawn inside the frame — while `primary_collection_id` is still NULL, and nothing
on either screen distinguishes the two states.

## Decision

**A placement nobody aimed at is anchored to the canvas's live content, and never overlaps a
Collection box.**

- `spawn_anchor_of(cards, boxes)` returns a **fresh row under the existing content**: left-aligned
  with the content's left edge, one card-height below its bottom edge, measured over every card
  *and* every box on that canvas. An empty canvas returns `GRID_X0/GRID_Y0`, which is what the
  corner always meant.
- `free_spot_avoiding(desired, occupied, blocked)` spirals from there, treating box rects as
  blocked as well as cards as occupied.
- Both paths call the **same Rust function**. `next_spawn_spot` is a Tauri command so that
  `defaultSpot` (case 2) gets the same answer `ensure_inbox` gives an arrival (case 3).
- **Case 1 is unchanged and keeps its own spiral in TypeScript.** A Canvas screen has better
  information than the anchor — the user's viewport — and landing inside a box there is a
  *feature*: `fileIfInsideBox` files the card, making the appearance true (v0.15.3).

## Consequences

- New arrivals group together in the one place on the canvas guaranteed to be empty, adjacent
  to the work rather than on top of it. Combined with fit-on-arrival (v0.19.8), a phone capture
  is in frame the next time the Board is opened.
- The canvas grows **downward** over time, one arrivals row at a time. This is accepted: a
  canvas is unbounded, the auto-fit follows the content, and the alternative (reusing gaps
  higher up) puts new material where the user has already stopped looking.
- Geometry is now duplicated in two languages rather than three places: the spiral exists in
  `commands/canvas.rs` and `lib/spawn.ts` (as it did), but the *anchor* rule — the part that
  reads Vault state — exists only in Rust.
- The anchor reads every card and box on the canvas per placement. At personal-Vault scale
  that is two scans of a few hundred rows on a keystroke the user just pressed, and `ensure_inbox`
  was already doing the card half of it for its occupancy list.
- **No unaimed placement can put a card inside a box again.** Filing stays something the user
  does by dragging onto a box, or Sync does by assignment — never something a placement the user
  did not make implies (ADR-0024).
