# 0063 — The Inbox shows found ties before they are approved

**Status:** accepted (2026-12-26, the user's decisions). Builds on
[ADR-0003](0003-sync-vs-insights-boundary.md) and [ADR-0005](0005-relationship-model.md). Built as v0.44.

## Context

Relationships the AI proposes waited in the Insights feed, away from the notes they are about. On the
Inbox nothing showed which cards or boxes belong together.

## Decision

- **A found tie shows at once, marked as waiting.** Clicking a card or a box shows its ties, approved
  and waiting. At rest there are no lines. A waiting tie changes nothing until it is approved, so
  ADR-0003 holds.
- **No second system.** A waiting tie is a pending `relationship_suggestion` Insight; an approved one is
  a Relationship. The Insights screen, the Inspector and the Inbox read the same rows. A tie between
  two boxes is worked out from the notes in them and never stored.
- **A line says three things:** its ends the direction, its stroke the strength, a word the kind. When
  the direction isn't known, it is drawn both ways.
- **A removed tie never comes back.** The pair keeps one dismissed row, whichever way round it is found.
- **"Remove all" also takes the AI ties the user approved, with one Undo.** Ties made by hand are never
  touched.
- **"Tie" is the word on the screen; Relationship stays the word in the data and the code.**

## Consequences

- Whoever writes these Insights must use the one dedupe key (`IMPLEMENTATION_PLAN.md` § v0.44), or a
  removed pair can return.
- Strength, direction, kind and reason are stored with the Relationship (migration 0036). Older rows and
  those made by hand have none, and are drawn from their type.
- The phone shows no ties. The change is additive, so the sync protocol (ADR-0059) isn't raised.
- The engine that finds richer ties isn't in the app yet. Until it is, the app's own scan makes
  suggestions without these details.
