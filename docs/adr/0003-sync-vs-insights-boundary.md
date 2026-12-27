# 0003 — Sync mutates, Insights only ever suggests

**Status:** accepted (2026-07-13). Amended by [ADR-0066](0066-the-organiser-sorts-again-when-something-happens.md): the user can let Sync also run by itself after a change. Status line added 2026-09-15 by the plan/ADR audit; the date is this file's first commit. ADRs 0001–0017 predate the `Status` / `## Context` / `## Decision` / `## Consequences` shape the numbered ADRs from 0018 on all follow — their bodies are left as written.

The "AI organizes my stuff" concept is split into two processes with a hard boundary. Sync is explicit and button-triggered, and is the only process allowed to mutate an Object's Primary Collection, Tags, or Collections. Insights (aka Nudges) runs continuously/in the background and only ever surfaces suggestions (duplicates, related Objects, "this belongs to Startup X") that the user must approve before anything actually changes.

## Consequences

A background process can never silently touch a Pinned Object or reorganize the Vault without consent. All autonomous mutation goes through the one auditable, user-invoked Sync action; Insights is purely additive and reversible by simply dismissing a suggestion.
