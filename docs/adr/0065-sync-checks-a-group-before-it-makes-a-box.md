# 0065 — Sync checks a group before it makes a box, and a project's box holds its parts

**Status:** accepted (2026-12-27, the user's decision). Builds on [ADR-0064](0064-sync-groups-notes-by-several-clues.md): its
clues stay, its way of joining and its "a box is one level" are replaced.
[ADR-0002](0002-primary-collection-and-pinning.md) and [ADR-0024](0024-filing-is-not-pinning.md) stand. Built as v0.46.

## Context

A note about onboarding two people for Tesseract's marketing went into "Client Projects". Three things were wrong. Sync looked
at the boxes that were there before it looked for new groups, so an old box took notes that belonged together. It always put a
note in the nearest box rather than leave it out. And it could not see that six notes were one project with two sides.

The user's rule: **a note in the wrong box is much worse than a loose note.**

## Decision

- **A group is temporary until it has been checked.** Boxed and loose notes are grouped together, on paper; each note must
  then lean clearly to its group over the next one; then an auditor goes over the groups that are left and adds loose notes
  that plainly belong. This repeats until nothing moves, and only then does the Canvas change. In doubt a note stays loose.
- **Different notes take different routes.** The user's own filing and pins, then a tag that names a box, then a project the
  note names, then the groups above. The first that applies decides.
- **A project is a name.** When a capitalised name keeps coming up (three notes or more), the generative model is asked once
  whether it is something the user is building or running. A note that names a project goes to its box.
- **A project's box with six notes or more is split into parts**, a box each inside it, when at least two parts have two notes.
  The parts come from a fixed list of nine (Development, Marketing, Clients, …). A part is a Collection of its own, called
  "Tesseract · Marketing"; its box says "Marketing". One level only.
- **The generative model never says which box a note belongs in.** It was tried as the checker and made things worse (below).
  It answers the two small questions above, each once per name or per version of a note, and words a box's name as before.
- **On a Mac the generative model rests** twice as long as each call took before the next one of a batch, and takes one call
  at a time. A MacBook Air has no fan. Windows is unchanged.
- **A box the user deletes stays deleted**: its project is not made again.

## What was tried

Share of the boxed notes that are in the wrong box, on six sets of 112–161 invented notes with known answers. Nothing was
tuned on the last three.

| | three tuned on | three hidden |
|---|---|---|
| v0.45 | 0.43 | 0.41 |
| temporary groups only | 0.30 | – |
| **temporary groups, checks, auditor (this)** | **0.24** | **0.31** |

- The generative model asked, note by note, "this folder, that one or none?" took one set from 0.35 to 0.37–0.52.
- The generative model reading all notes and planning the folders itself: 0.61 on that set, though good on 16 real notes.

## Consequences

- **Fewer notes are boxed**: about 6 in 10 instead of 9 in 10. That is the trade the user asked for.
- Still about 3 in 10 boxed notes are in the wrong box on notes nobody tuned for. It is a better first guess, not a finished
  filing system.
- The part chosen was right for 80 of 86 answers, on notes and answers written by the same person, so expect less.
- A name that means something else in a note (Tesseract the OCR program) still sends it to the project.
- The phone shows a project and its parts as separate Collections, by their full names.
