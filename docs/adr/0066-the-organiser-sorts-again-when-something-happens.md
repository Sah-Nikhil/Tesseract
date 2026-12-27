# 0066 — The organiser sorts again when something happens, and finds the boxes inside a box by itself

**Status:** accepted (2026-12-27, the user's decision), except that it is **off until switched on** in Settings. Amends
[ADR-0003](0003-sync-vs-insights-boundary.md): Sync's button is no longer the only thing that may start a sort. Builds on
[ADR-0065](0065-sync-checks-a-group-before-it-makes-a-box.md) and replaces its fixed list of nine parts and its six groupings.
Built as v0.47.

## Context

The user asked for four things. Nothing about the boxes may be fixed in advance: "Reels" inside "Marketing" has to come from the
notes. A new group should set off a search of every other note for what belongs in it. A note that moves should leave a line to
the group it came from, and a note that stays but has to do with another should get one too. And the whole should run on events.

## Decision

- **An event starts a sort; the sort is always the whole one.** A note is ready, or was filed, pinned, tagged or deleted by the
  user, or a box formed, went or was renamed. Triggers in the database write these down, so nothing can forget to. A minute after
  the last one the organiser does what the Sync button does, without the Tags. A box that forms is an event too, so its keywords
  are tried on every other note in the next sort. A sort that changes nothing makes no event, so this ends.
- **Only the user can make it run by itself** (Settings → General → Organising, off by default). What the user filed or pinned
  never moves, as before.
- **The generative model reads, it doesn't decide.** It is shown a note and stopped just before it would name a folder; its state
  there is one more clue. No text is written. Notes are read in the background, once per version.
- **Groups are voted on**: 18 groupings by two different methods, and notes together in most of them form a temporary group. The
  checks and the auditor of ADR-0065 follow, now with each group's own keywords as a clue.
- **The boxes inside a box are found the way boxes are.** The model reads each note again knowing its box, and the notes are
  grouped with the box's own subject taken out. Then the model names all the parts in one answer. A bank of 424 heading words, and
  the names and tags the user wrote, are shown to it only as examples of how exact a name should be.
- **Lines are suggestions.** They wait for a yes or no in the Inbox and in Insights like any found tie.

## What was tried

Share of the boxed notes in the wrong box, and of all notes boxed.

| | wrong | boxed |
|---|---|---|
| v0.46, three hidden sets | 0.31 | about 0.6 |
| **this, three hidden sets** (looked at once) | **0.27–0.29** | **0.61–0.64** |
| this, the three sets it was tuned on | 0.21 | 0.60–0.62 |

- **Looking only at the notes an event names** (the new group's sweep on its own): 0.25 against 0.22 for the whole sort on the
  same notes, and more moves. The whole sort takes under a second, so the event is only the trigger.
- **How others do it**, rebuilt small on the same notes: communities named by a model 0.64, folder suggestions from nearest notes
  0.53, topic clusters 0.47, plain Louvain 0.46. They box nearly every note.
- **A small judge trained on invented notes**, and **the generative model choosing a note's companions**: no better than the
  arithmetic, within chance.
- **Easier bars for a small Vault**: more notes boxed, and a workout note went into the job search.
- **The generative model listing the parts and sorting the notes into them, twice**: 0.20 wrong even where both agreed, against
  0.17 for this and 0.44 for the fixed list (ten boxes, tuned on).

## Consequences

- Still more than one boxed note in four is in the wrong box on notes nobody tuned for. On the user's own 16 notes, sorted from
  nothing, 14 were boxed, all of them right, and 2 stayed loose.
- About four notes in ten stay loose. That is the trade the user asked for.
- A line is fair about three times in four.
- A box goes one level deep: a part is not divided again.
- Without the generative model the other clues still sort, and no box is divided.
- The bank does not learn by itself yet beyond being shown the user's own names and tags.
