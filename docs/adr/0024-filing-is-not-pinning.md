# 0024 — Filing is not pinning; tagging is not pinning

**Status:** accepted (2026-07-29). Amends [ADR-0002](0002-primary-collection-and-pinning.md), whose single `pinned` flag this ADR splits, and completes the separation [ADR-0023](0023-a-box-owns-its-layout-placement-is-separate-from-pinning.md) began. Constrained by [ADR-0003](0003-sync-vs-insights-boundary.md) (Sync mutates, Insights only suggest).

## Context

ADR-0002 gave `objects.pinned` one job: *the user has decided about this Object's classification, so Sync must leave it alone.* Every manual gesture set it — filing a card into a box, moving one in the Folder view, adding a tag, removing a tag, approving an Import Review. That was deliberate, and for two years' worth of releases nobody noticed that the flag was answering two different questions with one bit:

- (a) **"Who chose this Object's Collection?"** — if the user did, Sync must not re-file it.
- (b) **"Is Sync allowed to look at this Object at all?"** — tag suggestions, re-layout, re-classification.

Because every gesture wrote the flag, the user could never buy (a) without also buying (b). Three consequences, all reported from real use:

1. **Dragging a card out of a box stranded it.** `assign_to_collection_core(id, None)` runs on that gesture and set `pinned = 1` alongside `primary_collection_id = NULL`. The card was now in no Collection *and* permanently invisible to Sync. It would never be filed again, never re-tagged, never clustered — with no visible indication and no way back except finding the card and un-pinning it by hand.
2. **Curating tags silently opted an Object out of AI filing.** `add_tag`/`remove_tag` set `pinned = 1`. Editing one tag on a note — the most ordinary thing a person does in this app — took it out of Sync forever. The only warning was a toast reading "Tag added · pinned".
3. **The explicit Pin control was therefore meaningless.** Every path led to the pinned state, so the one gesture that was *supposed* to mean "I have decided about this card" asserted nothing the user hadn't already asserted by accident.

The user's framing: *"this renders the 'pin here' completely useless."* Correct. A flag that everything sets is not a control.

## Decision

**`pinned` means one thing: the user pressed Pin. `set_pinned` is its only writer.** Every other claim gets its own, narrower record.

| | `pinned` | `filed_by_user` | `box_placed` | `object_tag_optouts` |
|---|---|---|---|---|
| Claim | Sync, leave this Object alone entirely | the user chose this Object's Collection | the user chose this card's spot inside its box | the user removed this tag from this Object |
| Set by | **the Pin action, and nothing else** | filing: canvas drop, Folder move, File as Collection, Import Review approval | the Pin action (unchanged, ADR-0023) | `remove_tag` |
| Cleared by | un-pinning | leaving the Collection | un-pinning, or leaving the box | adding the same tag back by hand |
| Read by | Sync's re-filing pass, tag-candidate query, `layout_box` | Sync's re-filing pass | `layout_box`'s arrange step | every `source='ai'` tag write |

A card dropped into a box is now `filed_by_user = 1, pinned = 0, box_placed = 0`: **its Collection is yours, its position is the box's, and Sync is still watching it.** That combination is what one flag could not express, and it is the ordinary state of a hand-filed card.

### Leaving a Collection restores the Object to Sync

`filed_by_user` follows the membership exactly — 1 when filing, 0 when clearing. That symmetry is the fix. Dragging a card out of a box no longer strands it; it hands the card back, and the next Sync files it wherever it actually belongs. The Board's toast says so ("Removed from box · Sync manages it again") because it is a real change in what happens next.

### Tagging is curation, not a verdict on Sync

Tag edits no longer pin. But once they don't, an Object the user just removed `#ferrari` from is an ordinary Sync candidate again, and the next tag pass would put `#ferrari` straight back — a loop worse than the pin it replaced. So a **removal is remembered**: `remove_tag` writes an `object_tag_optouts` row, and `insert_ai_tag` — the single write path for every `source='ai'` tag — skips any pair it finds there. Re-adding the tag by hand deletes the opt-out; the user changed their mind, and the AI is allowed an opinion again.

Scoped per (object, tag): removing a tag from one note says nothing about the next one.

### Hand-filing does not silence tag suggestions

A filed Object still feeds Collection centroids, still gets tag proposals, and is still arranged by its box. Filing something should not cost you the AI — that is the whole premise of separating the two flags. Only an explicit Pin silences everything.

This is *softened*, not absolute: `TAG_SPARSE_THRESHOLD = 2` already excludes any Object with two or more tags from the candidate query, so in practice suggestions only reach filed Objects that are nearly untagged. On top of that there are two off switches, ANDed: `VaultConfig.suggest_tags_for_filed` (Vault-wide) and `collections.suggest_tags` (per-Collection, so one noisy box doesn't force a global choice). Both default on.

### The mobile-draft tag wipe had to be narrowed

v0.12 D5 replaces a mobile-drafted Object's ungrounded draft tags wholesale — `DELETE FROM object_tags WHERE object_id = ?`. That was only safe because `add_tag_core` pinned, which kept any user-tagged Object out of the candidate query entirely. With tagging no longer pinning, the unscoped delete would destroy tags a person typed by hand onto a voice memo. It is now scoped to `source <> 'user'`, which keeps D5's intent (ungrounded drafts are replaced) without overruling a human.

### Approving an Import Review is filing, not pinning

`apply_import_placement` wrote `pinned = 1`. Approving an Import Review means "yes, this Collection is right for these notes" — a filing decision. It never meant "and never let the AI look at them again", but `pinned` was the only column available. It writes `filed_by_user` now, which matters most for imports: a freshly imported batch is exactly the population that benefits from tag suggestions.

## Consequences

- **Migration 0010 rewrites `pinned` for every row**, via `pinned = box_placed`. Since ADR-0023, `box_placed` has had exactly one writer (`set_pinned`), so it is the only durable record in the schema of an *explicit* human pin. Filed cards keep their box and rejoin Sync; tag-pinned and stranded Objects are freed. Accepted loss: an Object explicitly pinned while loose on the Inbox *before* 0009 existed has no `box_placed` record to recover and un-pins here. Nothing is deleted and no card changes canvas position.
- **Vaults will see Sync do more.** Objects that were quietly frozen — some for many releases — become live candidates again on the first pass after upgrading. That is the intended repair, but it means the first Sync after 0010 may move more than usual. Called out in `docs/records/user_test.md` and `docs/records/KNOWN_ISSUES.md`.
- **`pinned` is now genuinely rare**, so the pin glyph and the Inspector's pin row mean something. The Inspector distinguishes the two states explicitly ("Filed here by you — Sync won't move it, but still suggests tags"), because otherwise a filed card and a pinned card look identical: both sit in a box.
- **`filed_by_user` is desktop-only**, like `box_placed`. Filing is a canvas/Folder gesture and mobile has neither, so there is no mobile migration and the field is optional on the shared TS type. Mobile continues to carry `pinned` alone, whose narrowed meaning it already matches.
- **Deleting a Collection clears `filed_by_user` in both branches**, regardless of `unpin_members`. The claim names a Collection that no longer exists; keeping it would recreate the stranding this ADR removes, under a different column name. `unpin_members` now governs only `pinned`.
- **The suggestion switches are narrower than they read.** Because of `TAG_SPARSE_THRESHOLD`, turning `suggest_tags_for_filed` off changes behaviour only for filed Objects carrying 0 or 1 tags. The Settings copy says so rather than implying a broader effect.
- **Tag merges drop opt-outs for the losing tag.** `object_tag_optouts.tag_id` cascades on delete, so merging or deleting a tag removes its opt-out rows. Acceptable: the tag the user objected to no longer exists as a distinct thing.

## What this does not change

- Sync still mutates Tags directly during a pass (CONTEXT.md, ADR-0003) — tag suggestions are not Insights and have no approval step. The opt-out record exists precisely because those writes are unattended.
- A box still owns its members' layout (ADR-0023). Pinning is still the only way to claim a spot inside a box.
- An Object may still belong to many Collections via Tags while having exactly one Primary Collection (ADR-0002). Only *who decides* the Primary Collection has changed.
