# 0045 — An empty surface says why it is empty

**Status:** accepted (2026-09-22). Applies [ADR-0030](0030-a-failed-job-must-say-why-and-say-it-unprompted.md)'s rule — *a failed job says why, unprompted* — to a surface that is empty rather than failed, which 0030 never covered. Does not amend [ADR-0003](0003-sync-vs-insights-boundary.md): the Insights *term* still means suggestions only, and this ADR is careful about the difference between the term and the screen. Built in v0.30, planned in `docs/plans/v0.30-an-empty-feed-says-why.md`.

## Context

`screens/Insights.tsx` rendered this whenever the feed had nothing in it:

> No suggestions right now — Insights scans after each Sync, or hit Refresh to scan now.

That sentence has two readings and the screen could not tell you which applied. Either the scan ran and found nothing, or nothing has been scanned yet — because the queue is backed up, a model is missing, or `embed_text` is failing on every drain. It asserted the first while the second was frequently true, and the advice it gave ("hit Refresh") is useless in the second case: re-running a scan over a corpus that has no embeddings yet produces the same nothing, faster.

**The Rust core already treats this exact ambiguity as a defect worth engineering against.** From `apps/desktop/src-tauri/CLAUDE.md`:

> `SyncSummary.awaiting_embedding` (counted from `sync_jobs`, not from missing embedding rows) is the only thing distinguishing a stalled drain from an idle vault.

That field exists for one reason: to keep "nothing to do" and "not done yet" apart. The distinction was made carefully in the core and then never carried up to the one screen where a person meets its consequence.

The compensations for that gap were visible in the code. `App.tsx:511` carried a badge on the **gear** icon with this comment above it:

> v0.20.5: a permanently-failed job used to be invisible unless you happened to open Settings → Job queue and read it. `--warn`, not `--primary`: this is the Insights badge's shape but not its meaning — that one counts suggestions waiting for you, this one is something broken.

A badge that exists because a readout lives somewhere nobody goes, conceding in writing that it borrowed another badge's shape without its meaning. Two identically-shaped badges on two rail icons is the symptom; the queue's address is the cause.

## Decision

**A surface that is empty must say which kind of empty it is, using state it can already reach.**

Three parts, in the order a person meets them:

### The readout moves to where the question is asked

A job queue is **state**, not configuration. Everything else in Settings is a preference or a one-off action; the queue was the one page that was neither. It becomes a **Background work** panel beside the Insights feed — adjacent, not above, because the panel explains the feed's state and stacking it on top would push an already-empty feed further down, which is the bug.

Settings loses the page outright. Two homes for one readout is how they drift, and this repo has paid for that shape twice already (`MARK_DP`/`0.4507`, `tray::sync_summary_line` against the Board's toast).

### The empty state names its own cause, in precedence order

Broken, then waiting, then genuinely idle. The sentence reads from the same two queries the panel does, so the two cannot disagree — and the original "hit Refresh" advice now appears in the one state where it is true.

### One badge, by precedence, never a sum

The rail carries a single badge, on Insights: `--warn` with the failure count when any job has permanently failed, `--primary` with the pending-suggestion count otherwise. Broken outranks waiting. The gear's badge is deleted.

**It is deliberately not additive.** Four failed jobs plus three waiting suggestions is a seven that describes nothing. A badge is a number a person reads in a quarter of a second; a number that is the sum of two unrelated quantities is worse than no number, because it looks precise.

## What this does not license

**A job is never an Insight.** CONTEXT.md reserves Insights for suggestions the user approves or dismisses, which never mutate an Object. A labelled panel beside the feed blurs nothing. What would blur it is rendering a job as a card with approve/dismiss affordances, or counting failures in the Insights pending total. Both are forbidden here so that a later change has to argue with this paragraph rather than drift past it.

**The term and the screen are different things.** CONTEXT.md defines the *term* Insights; it does not reserve the *screen*. This ADR extends what the screen reports and changes nothing about what the word means.

## Consequences

- **The generalisation is the point, and it is not about this screen.** Any surface that can be empty for more than one reason owes the reader the reason: an empty Search result, an empty Timeline filter, an empty Collection, a Capture Stream with nothing in it. Each of those can be empty because there is nothing, or because something upstream has not run. Where the distinction is already computable — and `awaiting_embedding` shows how cheaply it usually is — rendering the ambiguous sentence is now a defect, not a default.
- **A compensating badge is a symptom to read, not a feature to keep.** The gear badge was a correct local fix for a wrong global placement. When the placement was fixed the badge became redundant, which is the test: a badge that exists to make up for where something lives should disappear when that thing moves. A second badge of the same shape as an existing one is the signal to check for this.
- **Two surfaces now read the queue, so its queries became shared hooks.** `useQueueSummary`/`useFailedJobs` in `lib/queries.ts`, at the 5s drain cadence the Settings page used, deliberately distinct from the 30s badge polls — a badge needs a number that is roughly right, a panel being watched while jobs move has to keep up with them.
- **Nothing new is computed.** No migration, no schema change, no new route, no new Tauri command. Every number this renders was already queryable; the phase moves where they are rendered and deletes one place that rendered them. A phase that added a data path to relocate a readout would have misunderstood itself.
- **The deep links had to move with it, including one in Rust.** The failed-jobs toast, the Inspector's "Background work failed" panel and the OS notification body all named "Settings → Job queue". The plan scoped this to `apps/desktop/src` and the notification string is in `jobs/mod.rs`; it was changed anyway, because a notification that directs the user to a screen that no longer exists is the same class of defect as the sentence this ADR is about.
- **The cost is width.** Three columns at the default 1100px window leave the feed about 432px with the Inspector open. Checked on 2026-09-22 against the widest card the feed can draw: usable, with Object titles truncating. If it ever stops being usable the fallback is hiding the panel while the Inspector is open — the panel has a floor at 280px, the feed does not.

## Changed in v0.40.4 (2026-12-25)

The user found the feed, with the panel always beside it, too much like a list of chores.

- **Insights is now a list of names and one suggestion.** Background work is closed until its line in the top right corner is pressed:
  "7 didn't finish", or "3 in progress" when nothing failed, and nothing at all when the queue is done.
- **What this ADR asks for still holds.** The empty page names its own cause in the same order, the badge is unchanged, a job is still
  never an Insight, and a failure is still said without being asked: the line, the badge and the Inbox's pill all name it. The reason is
  one press away. The pill and the toast open it directly.
- **The width problem is gone.** Only one side panel is open at a time.
