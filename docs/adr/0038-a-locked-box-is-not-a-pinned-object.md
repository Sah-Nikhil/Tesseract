# 0038 — A locked box is not a pinned Object

**Status:** accepted (2026-08-17). Extends [ADR-0023](0023-a-box-owns-its-layout-placement-is-separate-from-pinning.md) (a box owns its layout) with the user's way to say *no it doesn't*. Constrained by [ADR-0002](0002-primary-collection-and-pinning.md) / [ADR-0024](0024-filing-is-not-pinning.md), which is why it does not use the word "pinned", and by [ADR-0001](0001-canvas-is-the-atomicity-boundary.md) (a box renders a Collection; it is not a container of its own).

## Context

ADR-0023 gave a box its own layout engine and made it run on every membership change, every pin/unpin, every restore and every Sync pass. That was right — a box that only grew was a high-water mark rather than a container — but it left the user with exactly one escape hatch, per card: pin it (`box_placed`).

Per-card pinning is the wrong grain for "I have arranged this whole box the way I want it". It costs one gesture per member, it has to be repeated for every card added afterwards, and KNOWN_ISSUES § v0.19.1 already records two complaints that fall out of having no coarser option: *an unpinned card you drag inside a box snaps back later, not immediately* (the drag is respected until the next pass, so the jump arrives detached from the action that caused it), and *Sync now re-flows boxes too* (a pass tidies every box it touches, not just the ones you edited).

There is also a second, unrelated defect that this ADR fixes alongside, because it has the same root — a box and its members are separate rows in absolute canvas coordinates and nothing tied them together. Moving a box moved only the box's row, sliding the frame off its own cards. On an unlocked box the next layout pass hid it; on a box with pinned cards, or (now) a locked one, the cards simply stayed behind.

## Decision

**A Collection box carries `layout_locked`, and it is a claim on the layout engine, not on Sync.**

### It is not called "pinned", and that is load-bearing

CONTEXT.md spends three terms on "the user made a claim about this thing" — **Pinning**, **Filing**, **Tag opt-out** — and all three share two properties: they are scoped to an **Object**, and **Sync** is who must respect them. Quick Open's entry (v0.20) already had to make this argument once and says so outright: *"Avoid: … pinned folder (especially 'pinned' — see Pinning, which means something much stronger and applies to Objects)"*.

This claim is scoped to a **box** and its audience is `layout_box`. Sync is not told anything by it: a locked box's members are still re-filed, still tagged, still counted into centroids exactly as before. Calling it `pinned` would put a fourth meaning on a word that ADR-0024 exists because it already carried two.

| | `objects.pinned` | `objects.box_placed` | `collections.layout_locked` |
|---|---|---|---|
| Scope | one Object | one Object, inside one box | one box |
| Claim | Sync, leave this alone entirely | this spot inside the box is mine | this box's arrangement is mine |
| Read by | Sync's re-filing and tagging passes | `layout_box`'s arrange step | `layout_box`, before it starts |

### Locked means "nothing unprompted rearranges it" — not "nothing changes"

The line is **who asked**, not what changes. Everything the user does by hand still works; only the automatic pass steps back. Concretely, a locked box:

- **still accepts new members.** It falls through to `ensure_box_fits`, the grow-only path — so a card filed into it lands where it landed and the box widens if it sticks out. Falling through to *nothing* was rejected: a box that refuses to grow around its own contents is the v0.15.3 bug, and "locked" should not mean "broken".
- **still lets a card be dragged inside it, and the drag now stands.** This is the direct answer to v0.19.1's snap-back complaint. There is no next layout pass, so nothing takes the card back.
- **still moves when dragged**, carrying its members (below).
- **is still tidied by the explicit "Tidy up now" menu item**, which calls `layout_box_core` and runs straight through the lock. A click the user just made outranks a preference the user set earlier, and a lock with no way back would be a trap — the same reasoning that gives `strip_ai_tags_core` its manual entry point.

### Moving a box moves what is in it

`update_collection_bounds` translates every member by the corner's delta, in one transaction with the bounds write. Three properties are deliberate:

- **Every member, held or flowing.** A pinned card claims a spot *inside the box* (ADR-0023), not a spot on the canvas; carrying the box out from under it would break precisely what pinning protects.
- **Inbox-scoped**, through the same `box_members` predicate layout uses — a Custom Canvas child with a Primary Collection here lives at its own board's coordinates (v0.17 §7.2 / D14).
- **A pure resize translates nothing.** Same corner, no delta, so the resize handles are unaffected.

### The upgrade lays every box out once

`layout_box` runs on membership changes, never on read and never on launch, so v0.24.7's card-height correction reached no existing box: the fix shipped in release 0.9.3 and every box in the Vault kept the old engine's too-short height, which is indistinguishable from the fix not having shipped. `db::open` now calls `relayout_all_boxes` once, keyed off the `user_version` the file arrived with (< 16). It respects the lock, which is free on the launch it first runs — 0016 defaults every row to unlocked — and correct if it is ever reached for again.

It is deliberately **not** a migration. `layout_box` is Rust; re-deriving its arithmetic in SQL is exactly how the two would drift, which is the failure ADR-0023's "one layout engine" section exists to prevent.

## Consequences

- **A locked box's cards can overlap.** Nothing arranges them, so nothing stops the user putting two cards on top of each other or leaving a card half outside — the box grows around it rather than tidying it. That is the deal, and the way out is one menu click.
- **Locking is invisible by construction**, which is why the box label carries a lock glyph. Without it, "why isn't this one tidying?" has no answer anywhere on screen — the same argument that gave `box_placed` its pin glyph on a card.
- **`layout_locked` is desktop-only.** No mobile migration, not in the sync payload, optional on the shared TS type — a box is an Inbox rendering (D14) and mobile has no canvas. Same posture as `box_placed` (0009) and `quick_open_rank` (0011).
- **Locking does not tidy on the way in.** It freezes what is there. A lock that laid the box out first would make the arrangement you were trying to keep the one you lost; "arrange it once" and "keep it arranged" stay two menu items on purpose.
- **A box now has a right-click menu at all.** It previously opened the Rename dialog outright — the only thing on the canvas whose right-click was a single action. Rename is the first entry, so the old gesture still leads to the old place. Delete and Merge deliberately stay in the Folders screen, which is where the member count and the merge target are visible.
- **Two v0.19.1 known issues are downgraded rather than closed.** The snap-back and Sync's re-flow both now have an answer, but only for a user who finds the lock; the defaults are unchanged.
