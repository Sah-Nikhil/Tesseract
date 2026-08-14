# ADR-0037: The phone sends a query, not a corpus

- **Status:** Accepted
- **Date:** 2026-08-14
- **Working-tree version:** v0.25 (provisional — see the plan's header note)
- **Supersedes:** nothing. **Amends:** v0.11 D10's "mobile search is local FTS5,
  keyword-only" — that stays true as the *fallback*, not as the whole story.

> **Number note.** 0033 is reserved (v0.22 encrypted transport), 0034 is reserved
> (v0.23 — a mobile draft is a title), **0035 is reserved for v0.21.4's tag
> ownership rule**, and 0036 is written (the mobile surface system). This ADR takes
> **0037** and leaves 0035 free. Do not close that gap by renumbering.

## Context

Mobile search is `db/queries.ts`'s `searchObjects`: one SQLite FTS5 `MATCH` over
`title`, `ai_title`, `ai_summary`, `content_text`, ranked by `bm25()`. There is no
vector half and never has been — `src/ai/embeddings.ts` throws outright
(`embedText: implemented in M5`), EmbeddingGemma is a gated download deferred to
M5, and `prompts/moldPrompt.ts` carries an explicit instruction not to "fix" this
by shipping tag embeddings to the phone.

So the phone can find an Object that *spells* what you typed, and cannot find one
that merely *means* it. The desktop can do both.

The obvious repair — put the embedder on the phone — is the exact thing v0.23 is
in the middle of **removing**. That phase exists because a 1.83GB model producing
two fields made a 90-second memo take 5–10 minutes end to end on real hardware.
Adding a second model to close a search gap would spend the win twice over, and
EmbeddingGemma is gated behind an HF token the phone has no way to hold.

The desktop already runs an authenticated HTTP API the phone talks to — `/objects`,
`/collections`, `/insights`, `/tombstones`, `/sync/run` — with `/pair` as the only
unauthenticated route (ADR-0032). Adding a search route is a small extension of a
surface that exists, not a new architecture.

### The shape that was proposed and rejected

The first framing was "stream temporary data to the desktop, which serves results
back". That inverts the cheap direction. The phone **already holds every Object**
— that is what Sync is for — so shipping content up to a machine that also already
holds it means paying twice for a comparison neither side needed the payload to
make. It also invents a class of data with no owner: a temporary corpus on the
desktop that something has to clean up, that survives a crash, and that has no
answer to "what happens if the phone disconnects mid-upload".

## Decision

**Semantic search executes on the desktop. The phone sends a query string and
receives ranked Object ids. Nothing else crosses the wire.**

Four consequences follow directly, and they are the decision as much as the
sentence above is:

1. **The phone materialises its own rows.** An id list is resolved against the
   local SQLite the phone already syncs. The response body is a few hundred bytes
   and contains no Object content, no titles and no snippets.
2. **A missing id is skipped, never rendered.** The desktop can rank an Object the
   phone has not pulled yet — the cursor is `(watermark, id)` and lags (ADR-0028).
   A ranked id with no local row is dropped from the result list silently. It is
   not an error, and it must not render as a blank row.
3. **Unreachable desktop degrades to local FTS, and the UI says which mode ran.**
   Never a spinner that never ends, never a silent downgrade. This is the same
   rule `run_search` already follows on the desktop, where a missing embedding slot
   returns `vector_used: false` rather than an error, and the same family as
   ADR-0030's "a failed background job must say why, unprompted".
4. **Remote search is a read. It writes nothing on either side.** No search history
   sync, no result caching, no "recently searched from phone" state. The desktop's
   `search_history` table stays a desktop concern.

### Why not just ship FTS improvements to the phone instead

Considered, and it is a genuinely good cheap win — the phone's `searchObjects`
quotes every token, so `meet` cannot match `meeting`, and a one-character change
fixes that. It is in the plan. But it is not a substitute: prefix matching still
requires the word to be *present*. "that thing about pricing objections" finds
nothing by any lexical method if the note says "customers pushed back on cost".

## Consequences

**The phone's search quality now depends on a machine being awake.** That is not
new — ADR-0013 already made the laptop the backend for v1, and Sync has the same
dependency — but search is *interactive* in a way a background pull is not. A user
taps the toggle and waits. This is why the fallback is mandatory rather than nice,
and why the mode is displayed rather than inferred.

**A cold embedder is seconds, not milliseconds.** `ensure_embedder` spawns
`llama-server` on demand and `kill_if_idle` reaps it, so the first remote search
after an idle period pays a model load. Verified on 2026-08-14: with the desktop
running and no search in recent history, nothing was listening on the embedding
port. The UI must be honest about this rather than appearing hung.

**It rides whatever transport v0.22 lands and must not pre-empt it.** ADR-0033 is
reserved for encrypting the local-network fallback, which is cleartext today. A
search query is more revealing than the object sync already crossing that wire —
it is a sentence the user typed about what they are looking for. **Until v0.22,
remote search is refused when `allowLanFallback` is true.** It does not warn and
proceed; it falls back to local FTS and says so.

**Every auth lookup on the new route filters `revoked_at IS NULL`.** ADR-0032's
standing rule. A route that forgets silently re-authenticates every device ever
revoked, and a new route is exactly where that gets forgotten.

**This ADR is blocked on the desktop ranker being correct.** v0.24.3 fixed a vector
half that had no relevance predicate at all and therefore returned the entire vault
for every query; its threshold is still an unswept estimate. Shipping a phone
toggle that proxies an untuned ranker does not add semantic search to the phone, it
adds a second surface displaying the same wrong answer — and one that is harder to
diagnose, because a failure there could be the route, the transport, the id
resolution, or the ranker. The plan makes the sweep a prerequisite, not a
follow-up.

## Alternatives considered

- **Embeddings on the phone (M5's original shape).** Rejected above: it re-spends
  v0.23's win and needs a gated model download.
- **Desktop returns full Objects.** Rejected: the phone has them, the payload is
  large over a phone link, and it creates a second materialisation path that can
  disagree with `rowToObject` about what an Object looks like.
- **Desktop returns ids *and* scores, phone re-ranks.** Rejected as premature. The
  fuse already ranks; a second ranking on the phone is a place for the two to
  drift. Revisit only if the phone gains a local signal worth fusing in.
- **Proxy the whole search, keyword half included.** Rejected: the local FTS half
  works offline and is instant. Sending a literal search to another machine to get
  an answer the phone could compute makes the common case worse to make the rare
  case uniform.
