# 0028 — The mobile pull cursor is not the edit clock

**Status:** accepted (2026-08-01). Corrects a mechanism introduced by [ADR-0009](0009-laptop-only-backend-for-v1.md) (laptop-only backend, `GET /objects?since=`) and relied on by [ADR-0014](0014-trash-with-tombstones.md) and [ADR-0027](0027-deletion-markers-in-the-capture-stream.md). Interacts with [ADR-0024](0024-filing-is-not-pinning.md) (filing is its own claim, separate from pinning).

## Context

Since v0.10 the phone has learned about desktop changes through exactly one query:

```sql
SELECT ... FROM objects WHERE modified_at > ?1 ORDER BY modified_at ASC LIMIT ?2
```

`modified_at` was doing two unrelated jobs at once, and nobody noticed because for a long time they agreed:

1. **The content clock.** `commands/objects.rs`'s list query orders by `list_pinned DESC, modified_at DESC` — that is the Timeline, the Notes list, Folders' Recent shelf and Search results. It is also the date rendered on a folder row. It answers *"when did this Object last change?"*
2. **The sync watermark.** It answers *"has the phone seen the current state of this row?"*

Those are different questions, and filing is exactly where they come apart. Filing an Object changes nothing about the Object — not its text, not its title, not its type. It changes where it lives. So no writer of `primary_collection_id` touched `modified_at`, and every one of them was right not to:

| writer | gesture |
|---|---|
| `assign_to_collection_core` | drag a card into a box, or Folders → "Move to…" |
| `sync/mod.rs`'s apply loop | Sync filing everything currently unfiled |
| `merge_collections_core` | members repointed from loser to survivor |
| `delete_collection_core` | members returned to Unfiled |

The consequence was that filing on the laptop moved no clock the phone reads. The row never re-entered the `?since=` window, and the phone kept whatever membership that Object had the last time somebody edited its *text*. The Folder view's counts and its contents both drifted — permanently, and in one direction, because every Sync run files more Objects and widens the gap. **Re-syncing could not repair it**: the rows were invisible to the cursor by construction, so there was no state the user could get into where the phone would catch up.

The same mechanism silently disabled a repair path that the code believed it had. Mobile's `upsertFromServer` nulls `primary_collection_id` when the referenced Collection isn't local yet, with the comment *"the next cycle repairs it once the collection genuinely lands"*. No cycle ever could — repair needed a bump that was never coming. Rows nulled during v0.15's FK-crash era have been Unfiled on the phone ever since.

This was reported as "the numbers don't match, and the content in the folders too".

### Why not simply bump `modified_at` when filing

It is a four-line change and it is the wrong one. It resolves the ambiguity by collapsing the two jobs into the wrong one: filing an Object would mark it edited. A Sync pass files dozens of Objects at once, so **every Sync run would reshuffle the Timeline, the Notes list, Recent and Search to the top, and re-date every affected row in the UI**. The user would trade a stale phone for a desktop whose sense of "recent" is destroyed by a background job. The Object did not change; only the phone needs to hear about it.

### Why not a change-log table

A proper `changes(object_id, seq)` journal is the textbook answer and is what this would become at multi-writer scale. It is over-built here: there is exactly one server (ADR-0009), one writer per Vault in practice, and no requirement to know *what* changed — only that something mobile-visible did. A journal would add a table, a write on every mutation, a compaction policy, and a second thing to keep in sync, to answer a question one integer already answers.

## Decision

**`modified_at` is the content clock. `synced_at` is the second clock — "mobile-visible state changed here, without the content changing". The pull watermark is the later of the two, and no read path may use either column alone as a cursor.**

```
SYNC_WATERMARK = MAX(modified_at, synced_at)
```

### D1 — The watermark is an expression, not a third column

`list_since_core` filters and orders on `MAX(modified_at, synced_at)`, backed by an expression index of the same shape (migration 0012). The alternative — a `watermark` column maintained by every writer — was rejected because there are ~20 `modified_at` write sites across capture, patch, import, trash and restore, and a design that needs all of them updated will miss one. A missed one is invisible until a user notices their phone is weeks stale, which is precisely the failure being fixed.

The chosen shape means **every existing `modified_at` bump keeps working untouched**, and a new write that changes mobile-visible state without a content edit opts in by setting `synced_at` alone.

### D2 — The migration backfills nothing

`synced_at INTEGER NOT NULL DEFAULT 0`, and no `UPDATE`. `MAX(modified_at, 0)` is `modified_at`, so no existing row's watermark moves and no phone re-downloads the Vault on upgrade. Seeding `synced_at = modified_at` would be a no-op today and would destroy that equivalence the first time anything read the two columns apart. There is a test asserting the absence of the backfill.

### D3 — Filing writes a strictly increasing watermark

`next_watermark` returns `max(now_ms(), current_max + 1)` rather than `now_ms()`. A Sync pass files dozens of Objects inside one millisecond; the pull pages with an exclusive `>`, so a page boundary landing in the middle of a tied group would drop the rest of that group forever.

A filing burst can therefore run slightly ahead of wall clock. That is the safe direction and is chosen deliberately: the phone stores `serverTime` as its durable cursor, so those rows ride one extra pull next cycle and upsert idempotently. **Re-pulling a row costs nothing; skipping one is the bug.**

### D4 — The pull cursor is a composite `(watermark, id)` pair

`GET /objects` takes `sinceId` alongside `since` and returns `nextCursorId` alongside `nextCursor`. A page that ends inside a group of rows sharing one watermark resumes *within* that group instead of stepping over the remainder.

D3 makes ties unreachable for filing writes, but this is not redundant: a bulk Obsidian import stamps hundreds of rows with one `modified_at`, and that data already exists in every Vault. The tie was a latent row-loss bug in the pull that predates this ADR by ten versions.

**An absent `sinceId` keeps `since` strictly exclusive.** That is the durable contract — a client persists `serverTime` and begins each run with no tiebreaker — and it is also what makes an older phone build behave exactly as it did before. The tie clause is opt-in, reached only while paging within one run.

### D5 — The phone never persists the tiebreaker

Only `serverTime` is stored, as before. It sits above every watermark the run just read, so the next run legitimately starts with no tiebreaker. `sinceId` is intra-run pagination state and is reset every run.

## Consequences

- **Filing now propagates**, and does so without re-dating anything. The desktop's four `modified_at`-ordered surfaces are unaffected by Sync.
- **Existing drift self-heals on the first sync after upgrade** for any Object filed from then on, but *not* retroactively: an Object filed months ago has a `synced_at` of 0 and a `modified_at` the phone has already seen, so it stays stale until something touches it. Re-running Sync on the desktop is the repair — it rewrites `primary_collection_id` for every unfiled-by-user Object and stamps a fresh watermark on each. This is stated in KNOWN_ISSUES and in the release's manual checklist because it is not obvious.
- **`synced_at` is not a wall clock and must never be rendered.** It can lead `now_ms()` (D3) and is 0 for most rows. Nothing in either UI reads it; the date on a folder row stays `modified_at`.
- **A new mobile-visible write must decide which clock it moves.** Content edit → `modified_at`, as today. Anything else the phone renders → `synced_at`. Anything the phone does not render → neither, which is why canvas position (§5.3's position-only fast path) still bumps nothing.
- The ambiguity this removes is the same *shape* as ADR-0024's: one field carrying two claims, where every gesture that meant one bought the other. That is now the third time in this codebase (0023 layout-vs-pinning, 0024 filing-vs-pinning, 0028 content-vs-sync), and it is worth treating as a smell rather than a coincidence.

## Amendment, 2026-10-11 (ADR-0053, v0.31.30): tag links

The rule above, "anything else the phone renders → `synced_at`", was not applied to tag links.
The phone renders them (the memo bubble since v0.30.6, Browse's Tags since v0.31.30), and no
writer of `object_tags` moved either clock, so a pinned or hand-filed Object kept its old tags on
the phone for good. ADR-0053 makes every tag-link writer move `synced_at`, and **sets D2 aside for
tag links**: migration 0022 moves the watermark of every live tagged Object once, so every paired
phone re-pulls them. Filing (D2's original subject) still has no backfill.
