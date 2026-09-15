# 0004 — Object Types are a fixed, code-defined enum, not user-extensible

**Status:** accepted (2026-07-13). Status line added 2026-09-15 by the plan/ADR audit; the date is this file's first commit. ADRs 0001–0017 predate the `Status` / `## Context` / `## Decision` / `## Consequences` shape the numbered ADRs from 0018 on all follow — their bodies are left as written.

The v1 set is: Note, Voice Memo, PDF, Image, Video, Bookmark, Website, Canvas Drawing, Task, Project, Contact, Idea, Code Snippet, Research Paper. Every type shares a common base schema (Tags, backlinks, AI summary, AI-generated title, created/modified dates, source, attachments, relationships); a few types add their own type-specific fields (e.g. Task: status + due date; Contact: email/phone/handle; Project: a curated list of member Objects).

## Considered Options

- Fully user-definable custom types with arbitrary fields — rejected: real flexibility is already provided by Tags and Collections, so open-ended types would add significant schema-validation and UI complexity for little additional expressiveness.

## Consequences

Adding a new Object Type later is a code change, not a runtime or user action.

## Revision (v0.17)

The set gains a 15th type, **`custom_canvas`** — a named freeform surface that is itself an Object and hosts a Canvas (ADR-0020). The set is still fixed, still code-defined, and still not user-extensible; the "Considered Options" rejection above is unaffected.

### What the type-add actually cost

This ADR predicted "a code change." The honest figure, recorded so the next type-add is estimated from a real number rather than that sentence: adding one string to the enum required **rebuilding a 22-column table with 8 FK dependants, 4 indexes and 3 triggers feeding a rowid-keyed external-content FTS index — on desktop *and* on mobile, in the same release**. SQLite cannot `ALTER` a `CHECK`, so the 14-value `objects.type` CHECK could only be changed by a full table rebuild, and shipping desktop's rebuild without mobile's would mean the phone's next pull hits a constraint failure and wedges its sync loop permanently (it throws before the cursor advances, so every retry re-pulls the same page).

### So the DB CHECK was removed, not widened

`objects.type` now has **no CHECK constraint at all**. The rebuild had to happen once regardless; removing the constraint costs exactly the same as widening it, and it means no future Object Type ever needs a migration on either app.

Enforcement moved to the layer this ADR already said owns it — the code. `commands::objects::OBJECT_TYPES` is the enum, and `validate_object_type` is called by **both** write funnels, `insert_object` and `upsert_object_core`. Every write passes through one of them, including the phone's `POST /objects`.

**This is strictly more coverage than before, not less.** Rust types the column as a bare `String` and the shared TypeScript `ObjectType` union is compile-time only — it does not constrain JSON arriving over HTTP. So an Object Type pushed from the phone previously reached SQL with no runtime guard except that CHECK, and a bad one surfaced as `CHECK constraint failed: objects` with no indication of the offending value. It now fails at the funnel with a message that names it.

`canvases.kind` **keeps** its CHECK, and the contrast is the rule of thumb: constrain in SQL when the value set is genuinely closed, small, and every value drives behaviour (two kinds, and `ensure_inbox` selects on one of them); enforce in code when the set is an application-level enum expected to grow. `sync_jobs.job_type` also keeps its CHECK — job types never cross the network boundary, so a typo'd enqueue is a development-time bug, not a wedge risk.

