# 0068 — Whole groups of notes are shown on a card, and one click answers for all of them

**Status:** accepted (2026-12-28, the user's decision). Builds on
[ADR-0067](0067-the-organiser-files-only-what-it-is-sure-of.md). Built as v0.49. **Every number under "What was measured" is from
notes an AI invented.** § "On text people wrote" has the first results on real text; they may still change the first sort.

## Context

Since ADR-0067 a sort leaves two notes in three loose in a new Vault, and asking about them one at a time costs a click for each.
A second way of finding groups finds far more of them, but is wrong too often to be let near the boxes by itself. A person sees at a
glance whether seven notes are one thing.

## Decision

- **A second group finder proposes, and never files.** It joins the most alike groups for as long as they are alike enough on
  average. A name two notes share counts for more only when the notes that hold it are alike already.
- **It needs the generative model's clue. Without it the engine's own votes propose** (ADR-0065's temporary groups, before any
  check). `Reading::proposals` is the one place that chooses, so another finder can take over by changing one line.
- **The first sort starts from the proposals**, and the usual checks and the bar of ADR-0067 decide which notes stay. It is the
  first sort while no box holds a note and the user has made none. Every later sort is that of v0.48.
- **A box a sort makes is unchecked** until the user answers its card, files a note in it or pins one there. Boxes from before
  v0.49 are never asked about.
- **A card is an unchecked box** with the loose notes that go with it, **or a group of at least three loose notes** that is at least
  half loose. If such a group plainly suits a box there is, the card says so. Cards are worked out when asked for and never stored.
- **The note that fits its group least is shown first.** Somebody who says yes without reading makes things worse than no cards
  would, so the likeliest mistake must be what they see.
- **Yes** files the ticked notes, and they are the user's from then on. An unticked note stays out of that box until its words change
  or the user files it there.
- **No** takes an unchecked box apart. No card and no sort makes a box again in which half or more of the notes are from one
  refused group.
- **Every answer can be undone completely**, except where the user has changed something since: that stays as it is.
- A note on a card is not asked about by itself as well.

A note that is filed or pinned by the user, left loose, or placed by a tag or a project is on no card.

## What was measured

Everything at once, in percent of the notes. "Practice" is three Vaults the rules were tuned on (422 notes), "new" three nobody tuned
for (425). The person in this test is always right.

| | boxed: practice | new | wrong, of those boxed: practice | new | clicks per 100 notes: practice | new |
|---|---|---|---|---|---|---|
| a first sort in v0.48 | 35 | 32 | 12 | 24 | 0 | 0 |
| a first sort now | 52 | 49 | 18 | 27 | 0 | 0 |
| only the cards answered | 61 | 57 | 6 | 8 | 34 | 37 |
| the cards, then every question of ADR-0067 | 95 | 95 | 4 | 3 | 74 | 82 |

So a first sort files half as many notes again, and more than one in four of those it files in a new Vault is in the wrong box. That
is accepted because each of those boxes is asked about.

**People are not always right.** A second test has a person who answers three cards or questions a visit, gets one box in twenty
wrong and overlooks some of the wrong notes. Its score is the notes in the right box less three times those in a wrong one, per 100
notes; leaving everything loose scores 0. Cards alone, no sort filing anything, six Vaults, with the range that holds 95 of 100 draws:

| groups found by | a person with slips | one who says yes to every card |
|---|---|---|
| **the second finder with the generative model's clue** | 59 (51 to 66) | -35 (-51 to -20) |
| the engine's votes, with that clue | 61 (53 to 67) | -9 (-24 to 5) |
| the second finder, no note read by that model | 50 (41 to 58) | -57 (-85 to -30) |
| **the engine's votes, no note read by that model** | 56 (45 to 64) | -27 (-45 to -6) |

- **Why the votes without the clue:** they are better for the person who says yes to everything (by 27, between 6 and 51). For the one
  with slips the gap of 6 is within chance.
- **With the clue the two are level only for a person who looks.** For one who says yes to everything the votes are better by 26
  (between 9 and 40). The second finder was kept for now; showing the doubtful notes first is meant to help here and has not been
  measured.
- **While only some notes have been read** the second finder is already in use, and is no better than without the clue up to about
  half of them.

## On text people wrote

Twelve people, six with notes and six with mail, up to 140 texts each, against folders they made themselves. No text was read by the
generative model, so this tests the engine's votes, not the second finder. Per 100 notes, with a person who makes slips:

| | right | wrong | right less three times wrong |
|---|---|---|---|
| the organiser before v0.45, nobody answering | 35 | 16 | -14 |
| the engine of v0.48, nobody answering | 34 | 17 | -18 |
| the organiser before v0.45, the person correcting it | 57 | 16 | 10 |
| the engine of v0.48, the person answering | 52 | 16 | 4 |
| **cards, and nothing filed without asking** | 73 | 4 | 62 |

- **Filing without asking is no better than what the app had before v0.45.** The cards are what makes the difference.
- They do so only where nothing is filed silently. As built, a first sort still files. Whether it should is the user's to decide.
- It costs about 70 clicks per 100 notes. For somebody who says yes to every card, cards are worse than none.

## Consequences

- A yes without a look is the main danger. The app never presses for an answer, and Undo takes all of it back.
- Comparing all notes takes seconds in a Vault near the limit of 4,000 (`IMPLEMENTATION_PLAN.md` § v0.49). It is done once after a
  note changes, without holding the database, and shared with the choices.
- Nothing new is sent to the phone.
