# Tags as a clustering signal — deferred, not rejected

**Status:** **deferred by decision, 2026-07-30.** Not scheduled. This file exists so the idea and its measurements survive; picking it up later should not mean re-deriving any of this.
**Would depend on:** v0.19.6 (mean-centred similarity — the metric this would blend with), ADR-0008 (classical ML only in the classification path), ADR-0024 (`source='user'` vs `source='ai'` provenance, which is what makes this safe)
**Would need:** an ADR. It changes what a Collection *is* computed from, which is a domain-model decision, not a tuning one.

---

## 1. The idea

> *"can we base the clustering on the basis of user defined tags too? (like it factors in user defined tags to create the containers?)"*

Sync currently discovers Collections from embedding geometry alone. The user's hand-applied Tags — the single strongest signal in the Vault about what belongs with what — are not consulted.

## 2. Why it is the right instinct

CONTEXT.md already defines a Collection this way:

> **Collection**: A named grouping of Objects, **usually defined by one or more shared Tags** — sometimes AI-inferred (e.g. "Formula 1"), sometimes user-defined.

So this is not a new concept being bolted on. **The code is the thing that drifted**: it implements Collections purely as embedding clusters, and CONTEXT.md has said "defined by shared Tags" the whole time. Any implementation of this is closing a gap between the code and the settled domain language, which is the easiest kind of change to justify.

It is also the only proposal on the table that gives the user *direct control* over filing. Everything else in Sync is inference the user can only correct after the fact, one card at a time.

## 3. Why it was deferred

Measured on the real Vault, 2026-07-30, 21 Objects:

```
power-rangers 1   agentic-development 1   app-ideas 1   whisprflow 1
openai 1          job-board 1             remote-jobs 1
claude code   1 user (+2 ai)              hackerhut   1 user (+6 ai)
```

**Nine user tags. All nine on exactly one Object.** Tag-driven clustering would have produced **zero** Collections. It could not have fixed the problem that prompted it (four Tesseract Objects failing to form a box) — that was a similarity-metric problem, fixed in v0.19.6 by mean-centring.

The signal has to exist before it can be used. Revisit when the Vault has user tags spanning three or more Objects.

## 4. The trap to avoid

The `tesseract` tag *did* sit on three memos, which would have cleared `MIN_CLUSTER_SIZE`. It is `source='ai'` — written by the phone's molding pass.

**Do not feed AI-applied tags into clustering.** They are produced by the same pipeline whose output the clustering is meant to structure, so errors compound into box geometry rather than staying contained as a wrong label. Concretely, on 2026-07-29 the HackerHut logo was auto-tagged `security` and `otp`; under a naive implementation those tags would have started pulling Collection boundaries around. `source='user'` only — the provenance column ADR-0024 introduced is exactly what makes this decidable.

## 5. Three designs, with the tradeoff

| | Mechanism | For | Against |
|---|---|---|---|
| **A. Hybrid distance** | `d = α·(centred cosine distance) + (1−α)·(Jaccard distance over user tags)` | Degrades perfectly: with no user tags it is exactly today's behaviour, and every hand-applied tag sharpens it. Stays inside ADR-0008 (still classical ML). One mechanism to reason about. | `α` is a third tuned constant with no obvious prior. Effect is diffuse — hard for the user to predict what a single tag will do. |
| **B. Tag-seeded Collections** | A `source='user'` tag on ≥ `MIN_CLUSTER_SIZE` Objects becomes a Collection outright, before DBSCAN sees them | The most predictable thing possible: *tag three things `#tesseract`, get a tesseract box*. Literally CONTEXT.md's definition. No new constant. | Blunt. A cross-cutting label (`#todo`, `#reference`) used across unrelated topics also becomes a box, and boxes are spatial and exclusive in a way tags are not. |
| **C. Both** | B seeds, A handles the remainder | Most capable, most faithful to the domain model. | Two interacting mechanisms. When a card lands somewhere surprising, "which one did that?" becomes the first question — and this repo's history says that question is expensive. |

**Recommendation if picked up: B first, alone.** It is testable, explainable to the user in one sentence, and adds no tuned constant. A is a better *model* but its benefit is invisible next to the mean-centring fix that already landed, and its α needs a corpus to tune against that this Vault does not yet have.

## 6. Open questions for whoever picks this up

- **Does a tag-seeded Collection outrank an embedding-discovered one?** Two mechanisms can claim the same Object, and `primary_collection_id` is singular (ADR-0002). The user's own tag should presumably win, but that needs stating.
- **What happens when the tag is removed from an Object?** Does it leave the box? `filed_by_user` (ADR-0024) does follow membership exactly, so there is precedent for "the claim follows the gesture" — but a tag-seeded box whose seed tag is deleted from every member is a Collection with no definition left.
- **Does this interact with `object_tag_optouts`?** An opt-out says "not this tag on this Object". If tags define Collections, an opt-out is also saying "not this Collection" — which may be more than the user meant when they removed a label.
- **Does a Collection get named after its seed tag?** That would skip the generative naming step for these, which is cheaper and more predictable. Probably yes.
- **Should this apply on mobile?** Mobile has no Collection UI at all today, and no filing gesture (KNOWN_ISSUES § v0.19.4). Almost certainly desktop-only, like `filed_by_user`.
