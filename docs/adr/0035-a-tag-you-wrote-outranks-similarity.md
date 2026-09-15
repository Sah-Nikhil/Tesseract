# 0035 — A tag you wrote outranks similarity; a drag outranks a tag

**Status:** accepted (2026-08-10, built v0.21.4). Written 2026-09-15, a month after the code, by the plan/ADR audit — the number was reserved at build time and v0.24 deliberately took 0036 rather than close the gap. Completes the loop [ADR-0031](0031-a-collection-stamps-its-name-as-a-tag.md) opened (a Collection stamps its name as a Tag) and **amends it**. Constrained by [ADR-0024](0024-filing-is-not-pinning.md) (filing is not pinning — which is why the AI's own tags are excluded here) and [ADR-0008](0008-ai-layer-architecture.md) (classical ML only in the classification path).

## Context

Sync's classification read exactly one input: the 768-d text embedding. A note tagged `f1`, with an `F1` Collection sitting in the same Vault, was assigned by cosine similarity like anything else — the strongest signal the user had given about where that note belonged was invisible to the code that decides where it goes.

ADR-0031 had already established the other direction: filing an Object into a Collection stamps that Collection's name onto it as a plain Tag. So the vocabulary and the filing were already linked — one way. Reading the link in reverse was the missing half, and without it the two halves disagreed in a way that was worse than either alone: v0.21.4's own failing test caught that dragging a card *out* of a box did nothing, because the stamp left behind by dragging it *in* re-filed it on the next Sync. v0.19.4's "leaving a box hands the card back to Sync" had quietly stopped being true.

Three ADRs each describe one edge of the rule and none of them states the order:

- **0024** says filing is not pinning, and that the AI may file but never pin.
- **0031** says membership writes vocabulary.
- **0023/0019.4** say a drag is the user speaking about placement.

What was never written down is what happens when two of them point at different Collections.

## Decision

**Three signals can decide where an Object is filed, and they have a fixed precedence:**

| Rank | Signal | Where it lives |
|---|---|---|
| 1 | **A drag** — the user physically moved the card | `membership_is_users`; a dragged card never reaches the classification loop at all |
| 2 | **A tag you wrote** whose name matches a Collection name | `sync::tag_filing_target`, ahead of centroid similarity |
| 3 | **Centroid similarity** in the mean-centred space | the ordinary `algorithmic_pass` (v0.19.6) |

And one signal is **excluded entirely**: a tag with `source = 'ai'` files nothing, ever.

### The four rules that follow from it

- **Matching is normalised on both sides.** `tag_filing_target` runs the tag name and the Collection name through `normalize_tag` before comparing. This is not tidiness — it is what makes the rule round-trip against the app's own writes, because ADR-0031's stamp kebab-cases `Project Ideas` into `project-ideas` and an exact-string match would fail against it.
- **`'user'` and `'import'` both count; `'ai'` does not.** An Obsidian tag is the user's vocabulary too. The tag suggester deciding where things live would be the AI filing by the back door, which is precisely the separation ADR-0024 exists to keep.
- **Several matching tags break the tie on similarity.** Of the Collections the user's tags name, the Object goes to whichever it actually sits closest to, in the same centred space as the rest of the pass. A Collection with no members has no centroid and therefore no score; it can still win, but only unopposed, with ties resolving on the lower id (uuidv7 ⇒ the older Collection) so a pass is reproducible.
- **It never sets `filed_by_user`.** The rule is re-derived on every pass, so deleting the tag returns the Object to ordinary assignment. That is what keeps rank 2 genuinely below rank 1: a tag cannot fight a drag, because a dragged card never reaches the loop.

### The amendment to ADR-0031

**Un-filing an Object now removes that Collection's stamp** (`tags::remove_collection_tag`, wired into `assign_to_collection_core`'s `None` branch). ADR-0031 said leaving a Collection keeps the tag, on the grounds that vocabulary is a separate axis from membership. That was defensible while a tag did nothing; it stopped being tenable the moment a tag caused filing, because the stamp then re-filed the Object the user had just removed.

**A move A → B still keeps both stamps.** That is the half of ADR-0031 that stands: the user has said the Object is about A *and* about B, and only the membership moved.

## Consequences

- The user gets **direct, reversible control over filing** for the first time. Everything else in Sync is inference the user can only correct after the fact, one card at a time; typing a tag that names a Collection is a statement about where a thing goes, and deleting that tag withdraws it.
- **Sync stays the only mutator** (ADR-0003). This changes what classification reads, not who writes.
- **A known residual, deliberately not widened:** an Object moved A → B → out keeps A's stamp and will be re-filed into A. Reaching it needs a move-then-remove sequence. The obvious fix — "remove every Collection-name stamp on un-file" — would delete vocabulary for Collections the user never said anything about, which is a worse failure than the one it fixes. Recorded at the call site.
- **This is not `docs/plans/tags-as-a-clustering-signal.md`.** That parked proposal would let tags influence *what Collections exist* — how clusters are discovered. This ADR only lets a tag choose among Collections that already exist. The two can coexist; the parked one still needs its own ADR because it changes what a Collection is computed from, which is a domain-model decision rather than a precedence one.

## Verification

7 tests (`v0_21_4_*`), including end-to-end through `algorithmic_pass`: the tag wins over a strictly closer centroid, deleting it hands the Object back to similarity, and an `'ai'` tag files nothing. **No Sync has ever run against a real Vault with any of this** — the precedence order is settled arithmetic; whether it produces filing a person agrees with is not.
