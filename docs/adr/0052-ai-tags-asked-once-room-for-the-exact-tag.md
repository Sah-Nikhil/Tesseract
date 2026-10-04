# 0052 — AI tags: asked once per version, room for the exact tag, a word isn't proof

**Status:** accepted (2026-10-04). Plan: `docs/plans/v0.31.26-ai-tags-asked-once.md`. Builds on
v0.31.18's margin gate and AI cap and on v0.31.23's re-tag jobs; partly reverses v0.15 Part C's
"at most 1 new tag".

## Context

After v0.31.18, 17% of AI tags on a hand-judged sample were unrelated (target under 10%). The
2026-10-03 test found three causes: Sync re-asked the same sparse Objects every time (and
overwrote what a Rebuild chose), weak existing tags filled the three places before the model's one
exact new tag, and a tag whose name is a word in the note scored high because of the word alone.
The user chose among alternatives in chat on 2026-10-04.

## Decision

1. **The model is asked about an Object once per version of its text.** The desktop records the
   `embedded_hash` it last asked about (`objects.ai_tags_seen_hash`); Sync skips the Object until
   an edit changes that hash. Rebuild and Re-tag always ask. Rejected: asking fewer per Sync (still
   repeats and still overwrites) and never re-asking (an edited note would never get new tags).
2. **Existing tags must fit more clearly, and one place is kept for a new tag**; a second new tag
   is allowed only when fewer than two existing tags fit. Rejected: reserving two places every time,
   because new tags are mostly used once and existing tags are what link notes together.
3. **A tag whose name appears in the note is judged with that word removed** (the note re-embedded
   without it). Very short notes, where removing a word leaves too little, need a higher margin
   instead. Rejected: leaving it (project names repeat across a real Vault) and the higher margin
   alone (cheaper, but a word still counts as evidence).

## Consequences

- One desktop-only column, no backfill: every sparse Object is asked once more after the upgrade,
  then left alone until edited. Syncs get faster.
- More new tag names than v0.15 allowed; the test counts them.
- A tag pass embeds a few extra texts (only for word-match picks), with the embedder that is
  already loaded.
- The numbers (the margin, the short-note line, the extra margin) are tuned on the hand labels and
  live in `sync/config.rs`.

## Amendment, 2026-10-05

The first test minted 110 new tag names, 40 junk. Decision 2 changes: **at most one new tag per
Object again** (v0.15 Part C was right), still with a place kept for it, and **a proposed new name
that means nearly the same as an existing tag reuses that tag** (compared by embedding), gated like
any existing pick.

## Amendment, 2026-10-05: partial word matches (1S) and the margin

After a simulation on the real Vault (`KNOWN_ISSUES.md` § "2026-10-05 real-Vault simulation"), the user
chose: a tag sharing **some but not all** of its words with the note needs `TAG_LITERAL_EXTRA_MARGIN`
more (`WordMatch::Partial`), without masking; `TAG_OBJECT_MARGIN` goes to 0.09. Hiding common words
(1M) was rejected: on the real Vault they are project names, and hiding them dropped correct tags.
