# 0031 — A Collection stamps its name as a Tag when it takes an Object

**Status:** accepted (2026-08-01). **Amended by [ADR-0035](0035-a-tag-you-wrote-outranks-similarity.md)** (built v0.21.4): un-filing an Object now removes that Collection's stamp, so § "Leaving a Collection keeps the Tag" and the last Consequences bullet no longer hold. A move from one Collection to another still keeps both stamps. *(Pointer added 2026-09-24; the body below is unchanged.)* Extends [ADR-0024](0024-filing-is-not-pinning.md), whose `filed_by_user` / `object_tag_optouts` split this ADR builds on directly. Constrained by [ADR-0003](0003-sync-vs-insights-boundary.md) (Sync mutates, Insights only suggest) and [ADR-0028](0028-the-pull-cursor-is-not-the-edit-clock.md) (a non-content write moves `synced_at`, never `modified_at`).

## Context

CONTEXT.md defines a **Collection** as "a named grouping of Objects, **usually defined by one or more shared Tags**". In the schema it was nothing of the kind: `objects.primary_collection_id` is a foreign key, and putting an Object in a Collection wrote no Tag anywhere. The two systems described the same intent and shared no data.

That gap is invisible until you filter. Tags and Collections are separate axes in every filtering surface:

- `FilterBar` (Search, Timeline) has a **Tag** chip and a **Collection** chip, compiled independently by the `FilterSpec` engine.
- The Folder view's **Tags** tab lists members by Tag.
- Mobile filters by Tag; it has no Canvas and no boxes.

So a note dragged into the "Formula 1" box was findable as a Collection member and invisible to every Tag-shaped query. The user's report was about capture: new cards arriving in the Inbox could not be caught by the same Tag filter that catches everything else they had labelled by hand, even though they had already made the filing decision that says what the thing is.

The naive fix — "filter by Collection instead" — is wrong for two reasons. A Collection is *one* Primary Collection per Object (ADR-0002) whereas Tags are multi-valued, so Collection membership can never express what a Tag expresses. And mobile has no Collection-shaped filter at all.

## Decision

**Filing an Object into a Collection stamps that Collection's name onto it as an ordinary Tag.**

"Ordinary" is the load-bearing word. A **Collection Tag** (CONTEXT.md) is a plain `object_tags` row with `source = 'user'`. There is no new column, no new provenance value, no marker of any kind. The instant it exists it is indistinguishable from a Tag typed by hand, which is what lets every existing reader — rename, merge, delete, strip, opt-out, the mobile pull, the Tags tab — keep working with no knowledge that this feature exists.

### Who stamps, and who has to ask first

| Path | Behaviour |
|---|---|
| Drag a card into a Canvas box | stamps directly |
| Folder view "Move to…" | stamps directly |
| File as Collection (search) | stamps directly |
| Approve an Import Review | stamps directly |
| **Sync's own filing** | **raises a `collection_tag` Insight; nothing is written until approved** |

The first four are the four gestures CONTEXT.md lists under **Filing** — all of them route through `assign_to_collection_core`, except Import Review, which is handled in `apply_import_placement`. They stamp outright because they are already the user's decision; asking for confirmation of a thing the user just did by hand is a dialog, not a suggestion.

**Sync is different, and the difference is not caution — it is a loop.** A Collection is defined by its shared Tags. Sync assigns a Primary Collection by comparing an Object's embedding against Collection centroids, and `suggest_tags_pass_scoped` reads the Tag vocabulary. If Sync both chose the Collection *and* wrote its name back as a Tag, the next pass would read a label Sync itself invented as evidence for the grouping that produced it. The centroid would reinforce its own guess with no user input anywhere in the cycle, and the more wrong a cluster was the more confidently it would describe itself. Routing Sync's filings through an approval keeps ADR-0003's line where it already is: **Sync mutates placement; vocabulary changes hands only on a yes.**

### The Tag opt-out outranks a filing

`object_tag_optouts` already records "the user removed this Tag from this Object, so no unattended write may put it back" (ADR-0024). A filing is exactly such a write, and it honours the opt-out — and, unlike `add_tag_core`, **does not clear it**.

That asymmetry is deliberate. Typing a Tag by hand is a statement *about that Tag*, so it lifts the opt-out: the user changed their mind. Dragging a card into a box is a statement about *where the Object lives*; inferring a vocabulary reversal from it would resurrect a deleted Tag every time the card moved. Leaving the row standing also makes the escape hatch permanent and teachable: **remove the Tag once and no future filing re-adds it.**

### Leaving a Collection keeps the Tag

`filed_by_user` follows membership exactly (ADR-0024) and the Tag deliberately does not. Filing releases a *claim*; vocabulary is a separate axis. Two reasons:

1. A silent Tag deletion on a drag is data loss the user cannot see, and the same drag cannot distinguish a Collection Tag from an identically-named Tag they typed themselves — because by design nothing distinguishes them.
2. A card moved from A to B carrying both names is usually right. It *was* in A.

The cost is Tag accumulation on much-moved Objects. Accepted, because the remedy is one click on the Inspector's tag ✕, which additionally records the opt-out that stops it coming back.

### Dismissing a `collection_tag` Insight writes opt-outs

Every other Insight kind dismisses by flipping `status`, because its detector re-derives the same `dedupe_key` on the next scan and `INSERT OR IGNORE` swallows it. This kind cannot use that mechanism: the key covers a *hash of the set of Objects proposed*, batched one card per Collection. The moment Sync files one more Object into that Collection the set changes, the key changes, and a fresh card would re-ask about every Object the user just declined.

So dismissal writes one `object_tag_optouts` row per (Object, Tag) pair shown. It is the answer the schema already has for "not this Tag on this Object" — the same row the Inspector's tag ✕ writes — and the detector filters on it. The dismissal is therefore durable, scoped to exactly what was on screen, and liftable by typing the Tag by hand. The button says "Never for these" rather than "Dismiss", because it has to survive being read literally.

## Consequences

- **Migration 0013 backfills.** Every Object with a `primary_collection_id` gains its Collection's name as a Tag, respecting existing opt-outs and skipping trashed rows. Without it the feature only helps Objects filed from today onward, and the Vault the user actually has stays unfilterable by the Collections they already built. Deliberately *not* scoped to `filed_by_user = 1`: the backfill reconciles state that already exists, and every membership standing at upgrade time has survived every Sync pass since it was made.
- **The backfill bumps `synced_at`, one distinct value per row.** Tags ride the pull (`list_since_core` attaches them), so a backfill that moved no clock would be invisible to the phone forever — the exact failure ADR-0028 exists to describe. Distinct rather than shared because a phone build sending no `sinceId` still pages on a strictly-exclusive `since`, and a tied group split across a page boundary loses its remainder.
- **`insights.kind` is rebuilt a second time** (0003 was the first) to admit `collection_tag`. SQLite cannot ALTER a CHECK constraint. `insights` is the one table for which copy/drop/rename is safe — nothing references it by FK and no trigger touches it — so 0007's implicit-cascade hazard does not apply.
- **The Tag vocabulary will grow by roughly the number of Collections in use.** That is the point, not a side effect, but it means the Tags tab is now partly a mirror of the Folder tree. Merging a Collection Tag into another Tag is an ordinary tag merge and is not reflected back into the Collection.
- **Renaming a Collection does not rename or re-stamp the Tag.** The Tag is a snapshot taken at filing time. Coupling the two would mean a Collection rename silently mutating a Tag that other Objects may carry for unrelated reasons, and a rename that collides with an existing Tag would trigger a merge across Objects that were never in that Collection. Objects filed *after* the rename get the new name; the old Tag stays where it is. This is a real rough edge and is recorded in KNOWN_ISSUES.
- **Pinned Objects are excluded from the detector.** Pinning means "never re-file it, **never propose Tags for it**" (CONTEXT.md). A `collection_tag` card is exactly the kind of proposal Pinning exists to silence.
- **`dismiss_core` is no longer uniformly a status flip.** It branches on kind. A kind added later gets the plain path unless it opts in.
- **The `dedupe_key` digest is FNV-1a, not `DefaultHasher`.** The digest is persisted, and `DefaultHasher`'s output is explicitly not stable across Rust releases — a toolchain bump would silently re-open every card the user had dismissed.

## What this does not change

- Nothing about **Pinning**, **Filing** or **Placement**. ADR-0024's three claims are untouched; this ADR adds no fourth claim, because a Collection Tag is not a claim at all — it is data, and the user may delete it like any other Tag.
- **A Collection is still not its Tag.** Membership remains `primary_collection_id`; the Tag is a second, independent record that happens to share a name. Deleting the Tag does not unfile the Object, and unfiling does not delete the Tag.
- **Sync still mutates Tags directly** during its own tag-suggestion pass (ADR-0024's closing note). That pass is unattended and unchanged. What is new is that Sync's *filing* does not write Tags, which is a narrower statement.
- **Mobile gains no new schema.** It has no local `insights` table and no filing gesture; it receives Collection Tags as ordinary pulled tags.
