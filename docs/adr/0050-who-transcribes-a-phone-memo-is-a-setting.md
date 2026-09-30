# 0050 — Who transcribes a phone memo is a setting with three values

**Status:** accepted (2026-09-30). Builds on [ADR-0049](0049-the-phone-drafts-the-desktop-finalises.md)
(which becomes the default value) and **amends [ADR-0043](0043-the-phone-transcribes-what-it-hears.md)**
again: the user may choose that the phone transcribes nothing. Does not change
[ADR-0009](0009-laptop-only-backend-for-v1.md)'s guarantee that a capture is never lost.

## Context

ADR-0049 made a short memo's phone transcript a draft that the desktop replaces. The user then
asked to choose: some days the laptop should do all of it (no phone battery, the best transcript),
some days none of it (the phone alone, as quick as it gets), and the draft-then-final middle
otherwise. They also want the choice on the desktop, "the central hub", and the same switch on the
phone, each following the other.

ADR-0043 rejected sending memos to the desktop *automatically* (by length), because a laptop that
is off turns "slow" into "never" with no error. It kept an explicit hand-over by the user as
always allowed. A setting the user turns on themselves is that hand-over made standing.

## Decision

**`transcriptionMode`, one of three values, stored in the desktop's `config.json` and mirrored on
the phone.**

| Value | The phone | The desktop | For |
|---|---|---|---|
| `both` (default) | transcribes at once; a short-window transcript is a draft (ADR-0049) | re-transcribes drafts on the full window | a transcript in seconds that ends up right |
| `phone` | transcribes at once; its transcript is final, short window included | transcribes nothing the phone did | speed, and no laptop involved; about 1 short memo in 57 keeps a wrong or extra word (2026-09-30 sample) |
| `desktop` | records, uploads, transcribes nothing; the memo reads "Waiting for the desktop" | transcribes every such memo once its audio arrives | accuracy and no phone battery; nothing to read until the desktop has been reached |

- **The memo carries the decision, not the setting.** The phone applies the mode it knows when the
  memo is captured and marks the memo (`transcript_by`: `mobile_draft`, NULL, or the new
  `desktop_pending`); the desktop acts on the mark. A mode change never rewrites memos already
  captured, and a phone that hasn't heard of a change yet still produces something the desktop
  handles correctly.
- **The desktop is the source of truth; either side can change it.** The desktop serves the value
  on `/health`, which the phone already reads on every connection. A change made on the phone is
  sent to the desktop (`PUT /settings/transcription-mode`); made offline, it is kept as pending,
  applies on the phone at once, and is sent at the next contact, where it wins (it is the latest
  thing the user did). With nothing pending, the phone adopts the desktop's value.
- **`desktop` mode never loses a memo.** The recording and its upload are unchanged; only the
  transcript waits. The bubble says what it is waiting for instead of showing nothing, which is
  ADR-0043's rule about labels that promise work nobody is doing.
- **ADR-0043's other triggers are untouched**: the desktop still transcribes a memo the phone
  provably cannot (no WAV, no transcript), in every mode.

## Consequences

- **In `desktop` mode a laptop that is off for a week means a week without transcripts**, by the
  user's own choice and visibly. There is no automatic fallback to the phone: a fallback after N
  hours would bring back the double work the mode exists to avoid, and the phone can be switched
  to another mode at any time (for memos captured from then on). Taking a waiting memo back to
  the phone is v0.29's hand-off screen, still unbuilt.
- **A new `transcript_by` value** (`desktop_pending`), a new `config.json` field, a new field on
  `/health` and one new authenticated route (`IMPLEMENTATION_PLAN.md`).
- **In `desktop` mode the phone needs no Whisper model** and drafts no title (there is no
  transcript to title from); the desktop titles after it transcribes.
- **`phone` mode makes ADR-0049's guarantee opt-out**, knowingly: the short window's errors stay.
