# Capture history and reversal in Tesseract

Research date: 14 November 2026. This is a product and engineering assessment, not an implementation decision. The Commonplace observations come from the [phone research](commonplace-phone.md). Tesseract observations come from the code and decisions linked below; this review did not run a new Tesseract device test.

## The useful idea

A person should be able to answer three questions after Tesseract organizes something:

1. What changed, and which Object or user action caused it?
2. What will be put back if I reverse that change?
3. Will my later edits survive?

A history that answers only the first question is useful even without an Undo button. A trustworthy reversal needs more information and stronger safeguards. The two can be researched separately.

**Recommendation:** explore a narrow, local history of Sync filing and Tag changes first. Show changes for a completed run and link each one to the affected Object. Treat safe reversal as a separate experiment, with a preview and conflict checks. Do not promise a general undo for every edit or delete a capture and everything attributed to it.

## What Commonplace actually showed

The phone tests showed a capture detail linking to created content, and a page-specific instruction added an ingredient to a recipe. The deletion confirmation said that deleting a capture could delete created pages and restore changed pages, and could lose later edits. The tested deletion confirmation showed **zero pages created and zero pages restored**. A later test designed to change a disposable page and delete its capture stayed in `Filing`; no rollback was performed. We do not know how Commonplace handles later edits, dependencies, conflicts or source links during a real rollback. [Observed dialog](commonplace-assets/phone/23-delete-capture.png); [test and limits](commonplace-phone.md#home-scenario-and-rollback-attempt-14-november-2026).

## What Tesseract already has

- **Capture Stream is a view of Objects.** A bubble is not a separate message with a permanent list of side effects. The user can open the Object elsewhere. This matters if a future system calls something a "capture": it must define whether that means the Object, a user action, or an AI operation. [ADR-0007](../../adr/0007-capture-stream-is-a-view-not-a-model.md), [domain glossary](../../../CONTEXT.md).
- **The desktop has a limited undo stack.** `undo.ts` keeps up to 50 callbacks in memory, checks the current view, and loses them when the process ends. Board and Custom Canvas register selected actions. A failing callback is consumed. This is useful session undo, not durable per-Object history. [Undo implementation](../../../apps/desktop/src/lib/undo.ts), [Board call sites](../../../apps/desktop/src/screens/Board.tsx).
- **Trash restores deleted Objects for 15 days.** Restore clears the deletion mark and updates the content clock. Purge is different: it permanently removes the Object and writes a tombstone for devices. A restored Object may be laid out again in its Collection; this is not a historical snapshot of every prior edit. [Trash implementation](../../../apps/desktop/src-tauri/src/trash.rs), [ADR-0014](../../adr/0014-trash-with-tombstones.md).
- **Sync returns counts, not a described before-and-after history.** `SyncSummary` contains counts such as filed, tagged, named and awaiting embeddings. The desktop first runs an algorithmic pass, then an asynchronous generative tail, then queues an Insights scan. Do not assume the whole run is one atomic database transaction or that every change has one capture as its cause. [Sync implementation](../../../apps/desktop/src-tauri/src/sync/mod.rs).
- **Insights already records proposals and decisions.** Approving an Insight applies its action and marks it approved in one database transaction. That protects against an approved-but-unapplied state; it does not by itself prove that each applied action has a durable, complete inverse. [Insight actions](../../../apps/desktop/src-tauri/src/insights/actions.rs).
- **There is a whole-Vault backup.** The backup code snapshots the database and copies attachments into an external backup folder. It is recovery for a Vault, not a selective reversal of one change while retaining later work. [Backup implementation](../../../apps/desktop/src-tauri/src/backup.rs).
- **Device Sync Report means something else.** It is what a phone reports about its last device sync and pending work. Avoid using that term for the history of a desktop Sync pass. [Domain glossary](../../../CONTEXT.md).

The inspected Object, Tag, Collection, relationship and attachment tables hold current state; the inspected `SyncSummary`, undo stack and Insight records do not establish a complete durable journal of before-and-after values across all writes. This is not a claim that no other subsystem stores any historical information. [Initial schema](../../../apps/desktop/src-tauri/src/db/migrations/0001_init.sql), [Sync](../../../apps/desktop/src-tauri/src/sync/mod.rs), [undo](../../../apps/desktop/src/lib/undo.ts).

## A concrete example

1. You capture a note about a camera. It is one Object in the Inbox.
2. You start Sync. It files the Object into `Photography` and adds the AI Tag `camera`.
3. The history says: "Filed in Photography" and "Added camera". Each row opens the actual Object. It identifies the Sync run and, when available, the input used for the decision. It does not invent a reason the system did not record.
4. You remove `camera` and add your own Tag `travel`. Later you request reversal of the Sync run.
5. A preview detects the later Tag change. It must not restore an old entire Object and erase `travel`, or silently re-add `camera`. It should leave conflicting changes alone and explain what needs review.

A more subtle case is a field changing from A to B, then back to A. Comparing only its present value with A cannot establish that nobody edited it. A reversal design needs a way to detect intervening writes, such as a suitable per-field revision or history, and must define what it means when the same value was deliberately set again. `modified_at` alone is not a complete history of classification changes; see below.

If a Sync-created Collection has gained other Objects or has been renamed, reversing the original filing must not automatically delete that Collection or those later changes. If the Object was Purged, a history entry must not promise it can be resurrected. If it is still in Trash, the user should see that status and choose an appropriate action rather than have a hidden restore happen as a side effect.

## Options and tradeoffs

| Option | What it can offer | What it does not solve |
|---|---|---|
| Run summary with Object links | Shows what a particular Sync actually changed, with small storage cost if only the relevant before/after facts are retained. | Cannot safely undo a change unless enough prior state, affected relationships and intervening edits are known. A count-only summary is not enough. |
| Per-operation change records with before and after values | Can explain and selectively reverse a bounded set of operations. Each record can name an operation, Object, field, source and prior/new state. | Every covered writer must record its changes. It needs conflict detection, retention, migrations, privacy rules and tests. It cannot account for uninstrumented writes. |
| Object versions or snapshots | Can show an older state and allow users to compare it with the current state. | Restoring a whole version can overwrite later unrelated edits. Storage grows with content and attachments; a version needs more than a database row if it promises to restore files. |
| Full event-sourced Vault | Can reconstruct state from events if all operations are captured and replay rules remain available. | It is a major architecture change, with replay, migration, privacy and cross-device consequences. It is not required to show a Sync history or test one guarded inverse. |

These are research options, not established costs or a chosen design. SQLite's [session extension](https://www.sqlite.org/sessionintro.html) can capture and invert certain table changesets, and it reports conflicts when expected old values do not match. It is disabled by default in SQLite builds, does not capture virtual tables, and requires declared primary keys; patchsets do not preserve old values for updates. Tesseract uses `sqlite-vec` virtual tables and separate attachment files, so this extension would not be a complete Vault undo system. Its availability in the actual build and its fit need measurement. Treat it as an experiment, not a recommendation to add a dependency.

SQLite [transactions](https://www.sqlite.org/transactional.html) provide atomicity for writes within a transaction. They do not provide a user-facing history after commit, and they do not make separate attachment file operations atomic with database writes. A history entry and its covered mutation would need to succeed or fail together. For multi-step asynchronous work, define the operation boundary and represent partial completion honestly; current Sync has an algorithmic pass followed by an async generative tail.

## The constraints that make reversal difficult

- **Preserve the user's intent.** Pinning, Filing, Placement and Tag opt-outs are different claims. A reversal must not silently clear a later Pin, turn a hand-filed Object back over to Sync, or remove an opt-out. [ADR-0024](../../adr/0024-filing-is-not-pinning.md), [domain glossary](../../../CONTEXT.md).
- **Use the right clock.** `modified_at` represents content edits. Filing uses `synced_at` so that the phone learns about a change without changing the Object's Timeline date. Both clocks are inputs to the pull watermark. A new history or inverse must respect that distinction and the current mobile-sync contract. [ADR-0028](../../adr/0028-the-pull-cursor-is-not-the-edit-clock.md), [filing writer](../../../apps/desktop/src-tauri/src/commands/canvas.rs).
- **Protect offline edits.** The mobile sync code can accept the server version on a conflict and drop the local edit under the current last-write-wins contract. A later selective inverse introduces another write and must not be advertised as conflict-safe merely because the desktop preview was safe. Design and test the case where a phone edits offline before the reversal and reconnects afterward. [Mobile sync](../../../apps/mobile/src/api/sync.ts), [server patch handling](../../../apps/desktop/src-tauri/src/server/handlers.rs).
- **Separate primary data from derived data.** An inverse may need to refresh search indexes, embeddings, Collection layout and AI jobs. Blindly restoring old vectors or a full database snapshot could restore stale derived state. Any design must explicitly map which data is authoritative and which is recomputed.
- **Attachments and permanent deletion need clear boundaries.** SQLite transaction guarantees do not automatically cover files. A history retaining old text or attachment copies can also preserve material the user thought was deleted. Decide retention, backup inclusion, user-visible deletion, Purge interaction and storage bounds before retaining content. Do not undermine the existing Purge and tombstone contract.
- **Multiple changes may not have one cause.** A Sync run can reassign many Objects and name Collections after the main pass. One natural-language instruction could eventually affect multiple Objects, but Tesseract does not yet implement that Commonplace-style feature. A history should identify the operation that actually made each recorded change rather than fabricate a single causal chain.

## A useful experiment

1. On a disposable Vault, create a few distinguishable notes and capture their current Collection, Tags and source metadata. Run Sync and record the outcome. Compare a proposed change list to the actual database and visible board. Check the no-change and partial-processing cases.
2. Prototype a **read-only** detail view for one Sync run. Show the affected Object, previous and new Collection or Tag, the recorded operation and whether the Object still exists. Test whether a person can find and explain an unexpected filing. Do not add an Undo button until the inverse is proven.
3. In a separate prototype, implement one narrow inverse such as removing an AI-added Tag or restoring a prior automatically assigned Collection. Define the exact protected fields and intervening-write rule. Preview conflicts; skip or ask about conflicted items rather than overwrite them.
4. Exercise later user Tag edits, Pinning, manual Filing, another Sync, a renamed or deleted Collection, an Object in Trash or Purged, a failed write, process interruption, and an offline phone edit before reconnect. Verify the board, Folder view, search and phone converge on the intended result. Confirm that one failed inverse does not claim a complete success.
5. Measure history size, the time to build a run summary and preview, and the effect on Sync and device propagation. Agree on retention and Purge semantics before storing full content. If a trial cannot reliably preserve later work, ship the read-only explanation without reversal.

Open product choices include how long the history lasts, which actions appear, whether a user can reverse a whole run or only a field, whether history is available on the phone, and what users see when later changes conflict. Each needs a decision backed by the prototype; this note makes none.
