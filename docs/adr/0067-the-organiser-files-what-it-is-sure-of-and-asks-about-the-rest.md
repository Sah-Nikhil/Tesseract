# 0067 — The organiser files only what it is sure of, and offers boxes for the rest

**Status:** accepted (2026-12-27, the user's decision). Builds on
[ADR-0066](0066-the-organiser-sorts-again-when-something-happens.md) and narrows what a sort may file by itself. Built as v0.48.

## Context

About one boxed note in five was in the wrong box, and a day of other methods did not change that. The user holds that a wrong box
is much worse than a loose note. IBM's SwiftFile (Segal and Kephart, 2000) met the same limit with mail: filing by itself was wrong
too often to be liked, while three buttons had the right folder on one of them for 80 to 98 in 100 messages. It learnt from every
message filed, at once; learning in batches was 7 points worse.

## Decision

- **A sort files a note somewhere new only when it plainly belongs there:** it must suit that box by 0.30 more than any other
  (0.10 to 0.15 before). A note in a box already stays by the easier bar of ADR-0065.
- **Any other loose note is offered boxes, and the user files it with one click.** Only the likely ones are shown, one to five. A
  box inside one of them is one click too. "Another box", "New box" and "Leave loose" are there as well.
- **Nothing is asked below four boxes.** The user sees them all at a glance, and most loose notes want a new box then.
- **The choices learn by not being stored.** They are worked out from what the boxes hold now, so each answer counts for the very
  next note.
- **"Leave loose" is remembered** until the note's words change or the user files it: not asked again, and not filed by a sort.
- **An answer is Filing** (`CONTEXT.md`): the note is the user's from then on, with Undo.

## What was measured

Invented notes, which arrive eight at a time. The user in the test answers every
question and is always right, also while there are fewer than four boxes.

| three Vaults, 422 notes | boxed | in the wrong box |
|---|---|---|
| v0.47 | 0.63 | 0.22 |
| this, nobody answers | 0.44 | 0.14 |
| **this, every question answered** | **0.95** | **0.01** |

The price is a click for about 8 notes in 10.

Those three Vaults are the ones the rules were tuned on. Measured the same way later on three nobody tuned for (425 notes):

| three other Vaults | boxed | in the wrong box |
|---|---|---|
| v0.47 | 0.64 | 0.28 |
| this, nobody answers | 0.44 | 0.25 |
| **this, every question answered** | **0.95** | **0.01** |

So a sort on its own still puts one filed note in four in the wrong box. The right box was offered 0.92 of the time on both.

| the right box is offered, of notes that have one | always three | the likely ones | offered |
|---|---|---|---|
| about 12 boxes (six Vaults) | 0.89 | **0.92** | 3.2 |
| 73 boxes (the six in one) | 0.77 | **0.82** | 3.6 |
| 25 boxes holding 100, notes of about 8 words | 0.62 | **0.70** | 3.7 |

- **Learning:** offered 0.86 after 10 to 20 answers and 0.96 after 100; the first button alone 0.45 and 0.74. With the boxes frozen
  after 20 answers: 0.70 and 0.42.
- **A box inside a box as a choice of its own:** the right one of 100 was among three 0.46 of the time. Inside its box's row it is
  seen whenever the box is.
- **No better, or worse:** a bar for being sure that moves with the answers, weights learnt from them, SwiftFile's word counts, the
  18 votes as a clue, the size of a box.
- **The generative model choosing among the boxes by name:** 0.62 against the arithmetic's 0.67 on 60 notes, 0.70 for the two
  together. That is within chance, and it costs most of a second a note.

## Consequences

- With nobody answering, fewer notes are boxed than in v0.47. That is meant.
- Notes that belong nowhere are asked about too: their scores overlap with those of good choices. The clearest come first.
- All of this is on invented notes. How often a real user finds the right box offered is not known yet.
