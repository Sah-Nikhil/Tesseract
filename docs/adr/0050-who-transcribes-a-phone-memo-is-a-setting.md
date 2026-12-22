# 0050 — Who transcribes a phone memo is a setting with three values

**Status:** accepted (2026-09-30); **amended 2026-10-03** (see the end of this file: the
conflict rule was wrong). **The `both` value is superseded 2026-12-11 by
[ADR-0061](0061-phone-or-desktop-the-both-mode-is-retired.md):** two values remain, `phone` and
`desktop`; a stored or received `both` reads as `phone`. Everything else here stands. Builds on [ADR-0049](0049-the-phone-drafts-the-desktop-finalises.md)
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
  applies on the phone at once, and is sent at the next contact. With nothing pending, the phone
  adopts the desktop's value. **Which one wins a conflict is the 2026-10-03 amendment below** —
  as first written this said the phone's pending change wins because "it is the latest thing the
  user did", which is not true of a change made before a newer one on the desktop.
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

## Amended 2026-10-03 — the newer change wins, and it is tracked

**What was wrong.** The decision said a pending phone change wins at the next contact *because*
it is the latest thing the user did. Nothing recorded when either side was chosen, so that was an
assumption, not a fact — and it is false in the one case the rule exists for:

1. the laptop is off; on the phone the user picks `phone`, which is held as pending;
2. before the phone reconnects, the user picks `desktop` in the laptop's Settings;
3. the phone reconnects and its older `phone` overwrites the newer `desktop`, silently.

A review of the v0.31 branch found it (`docs/plans/v0.31.19-review-fixes.md`, finding 6). With
several phones on one Vault the same rule degraded further: last-delivered, not latest-chosen.

**What it is now.** `transcriptionMode` carries the time it was chosen, and the newer choice wins.

- `config.json` gains `transcriptionModeChangedAt` (epoch ms), stamped by whichever side changed
  the mode, and `/health` serves it beside the mode.
- `PUT /settings/transcription-mode` carries the phone's `changedAt` and **answers with the value
  that won** (200 with `{mode, changedAt}`, where it used to answer 204). A phone whose change
  lost adopts the answer instead of re-sending it on every probe for ever.
- A tie goes to the phone: two choices with the same stamp cannot be ordered, and calling it a
  loss would leave the change pending for good.
- A change to the value already stored is not a write at all, so it neither re-stamps the time nor
  rewrites ADR-0046's mirror.
- Compatibility: a phone older than this sends no `changedAt`, and the desktop stamps the moment
  the request arrives, which is that phone's old behaviour exactly. A desktop older than this
  sends no time, which the phone reads as 0, so any stamped change still wins.

**What this costs, knowingly.** Two independent clocks are compared, so a phone whose clock is
behind can lose a change it really did make later. A revision counter would order causally
without clocks, but it resolves every conflict in the desktop's favour, which is a different
decision from the one asked for ("newest wins"). Phone clocks are set by the network in practice,
and the setting costs one tap to re-pick, so the skew is accepted rather than engineered around.

**What did not change.** The memo still carries the decision, not the setting (the rule above, and
`v0.31.20-mode-at-capture.md`, which makes the code match it for `both` and `phone` as well as
`desktop`). The desktop is still the source of truth. Built as v0.31.22.

## Amendment (2026-12-21, v0.37.2): a memo the desktop gave up on says so on the phone

A Desktop-mode memo waits "for the desktop to transcribe" — until now for ever when the desktop's
`transcribe` job failed for good (device run 2026-12-21). For a `desktop_pending` memo with no
transcribe job pending, the desktop now keeps the reason of its most recently failed transcribe job
in `objects.desktop_transcribe_error` (migration 0035, `jobs::DESKTOP_TRANSCRIBE_ERROR_RULE`; any
re-queue or a success clears it, and the desktop re-sends it at each launch while it stands), serves it as `desktopTranscribeError`, and the phone shows it in place of the
waiting line, with where to retry on the desktop: "Transcribe it again on the desktop." for a
wrong-script failure (the Memo View's button), Insights → Background work → "Retry failed jobs"
for any other. The field is the desktop's: the phone stores it from the pull and the push answer
(mobile migration 24) and never pushes it. The phone gets no retry of its own: it has no way to ask the
desktop to run a memo again, and none was added. No protocol bump (purely additive). Plan:
`docs/plans/v0.37.2-phone-or-desktop.md` § Addition (2026-12-21).
