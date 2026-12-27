# 0064 — Sync groups notes by several clues, not by one distance

**Status:** accepted (2026-12-27, the user's decision). Changes how Sync finds groups (`IMPLEMENTATION_PLAN.md` § v0.4);
[ADR-0002](0002-primary-collection-and-pinning.md), [ADR-0003](0003-sync-vs-insights-boundary.md) and
[ADR-0024](0024-filing-is-not-pinning.md) stand. Built as v0.45.

## Context

Sync compared one vector per note and chained neighbours together (DBSCAN). Real notes are a few words long, so most stayed
loose and the rest fell into mixed boxes. On six sets of 112–161 notes with known answers it put 37% of the notes in a box and
scored 0.12 (F1 on who belongs together).

## Decision

- **Three clues are added up for every pair of notes:** their meaning, read twice by the small model (the vector Search uses,
  and a second reading made for sorting); a map of 152 everyday topics; and names a few notes share.
- **Groups are joined by the average over all their notes**, best pair first. A chain of near neighbours is no longer a group.
- **A note already in a box is judged by the same average.** It moves only to a box that is clearly better.
- **Everything runs on the computer, with the small embedding model the app already needs.** The large model only words a
  box's name, as before; without it the box is named after its topic.
- **What the user decided stays decided.** Filed and Pinned Objects, and a tag that names a Collection, are handled as before.
- **A box that grows pushes its neighbours aside**, right or down, with their cards. Until now only the user moved a box
  (v0.4, D10), and a grown box simply covered the next one. A locked box, or one holding a pinned card, is never pushed.
- **A box is named after what most of its notes say**, from their own words instead of their AI titles.
- **The older method stays as the fallback**, when the small model can't answer or the Inbox holds more than 4,000 notes.

## Consequences

- On the same six sets: 94% of the notes in a box, 0.37. On the three nobody tuned against, 0.38 against 0.15. **Still more
  than half of a note's box-mates don't belong with it**, so this is a better first guess, not a finished filing system.
- The second reading is stored (`sort_readings`, migration 0037), so a note is read once per change of its words. The first
  Sync after the update reads the whole Inbox.
- A box is one level: Sync never puts a box inside a box.
- The topic map is a fixed English list. Notes about something it doesn't hold rest on the other two clues.
