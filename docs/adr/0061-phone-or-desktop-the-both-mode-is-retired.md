# 0061 — Phone or Desktop: the "Both" transcription mode is retired

**Status:** accepted (2026-12-11, the user's decision). **Supersedes, for memos captured from
now on:** [ADR-0049](0049-the-phone-drafts-the-desktop-finalises.md) ("the phone drafts a short
memo's transcript; the desktop finalises it") and its 2026-12-05 amendment, and the `both`
value of [ADR-0050](0050-who-transcribes-a-phone-memo-is-a-setting.md) (which made 0049 the
default). ADR-0050's other rules stand: the setting lives in the desktop's `config.json`, either
device may change it, the newer change wins (its 2026-10-03 amendment), and the memo carries the
decision. [ADR-0058](0058-the-phone-selects-its-transcription-model.md)'s wording about "drafts
and finals" and "Windows finalises shortened-window drafts" now applies only to drafts still in
flight. Built as v0.37.2 (`docs/plans/v0.37.2-phone-or-desktop.md`).

## Context

ADR-0049 (2026-09-30) made a short memo's phone transcript a draft because the only phone model
then, Whisper on a shortened window, repeated or invented words on short clips (7 of 57 at the
10 s window). ADR-0050 made that the default of a three-value setting: `both`, `phone`, `desktop`.

Since v0.37 the phone picks its own model per device (ADR-0058: Parakeet TDT, Nemotron and
SraVaani on transcribe.cpp, or Whisper), and those models are close to the desktop's. Meanwhile
two devices writing one memo's transcript — ordered by marks (`transcript_by`), versions
(`phone_transcript_at`, `transcript_edited_at`) and guards (`KEEP_TRANSCRIPT`,
`TRANSCRIPT_KEPT`) — caused most of the recent sync bugs, and it stands in the way of the coming
memo clean-up design.

## Decision

**Two modes: Phone (the phone transcribes, and its transcript is final) and Desktop (the phone
records and uploads, the desktop transcribes). Both is dropped.**

- **Everyone on Both moves to Phone**, by a one-time, idempotent migration on each side: the
  phone's stored setting and the desktop's `config.json` are rewritten from `both` to `phone`
  the first time the new build reads them, **keeping the time the mode was chosen**
  (`changedAt` / `transcriptionModeChangedAt`). A re-stamped migration would beat a newer real
  choice made on the other device while they were apart; both sides read Both as Phone, so equal
  stamps never disagree. A new install, a missing value or an unknown one is Phone.
- **A memo captured in Both mode and still waiting in the phone's queue becomes a Phone-mode
  memo** (phone migration 23). This is the one place ADR-0050's "a mode change never rewrites
  memos already captured" is set aside, on purpose: keeping the draft path for a few queued
  memos would keep every phone-side draft branch.
- **A memo already transcribed as a draft stays a draft.** It is pushed as before, the desktop
  re-transcribes and replaces it (0049's server side, unchanged), and the phone shows "Draft"
  until then.
- **Back-compat, both directions.** A new desktop keeps accepting drafts from older phones still
  in Both mode: the draft handling (`jobs::queue_desktop_transcript`, the held enrichment,
  `KEEP_TRANSCRIPT`) stays. It never serves `both` on `/health`, so an older phone adopts Phone
  at its next probe; an older phone's `PUT {mode: "both"}` is stored and answered as `phone`
  under the usual newest-wins rule (never a 400, which would leave the change pending for ever).
  **"Older" means a build on the same sync protocol (ADR-0059: v0.37.1 or later, protocol 1).** A
  phone from before the protocol gate can still read `/health` and may mirror Phone locally, but its
  settings writes and memo pushes get 426 and nothing syncs until it is updated; a v0.37.2 phone
  paired with a desktop from before the gate pauses sync and leaves its own mode alone (merge with
  v0.37.1, 2026-12-20).
  A new phone reads an older desktop's `both` as `phone` and sends nothing unless the user
  changes the mode; every mark it pushes is one an older desktop understands.
- **A memo no installed model covers waits on the phone**, with its reason. v0.37 handed such a
  Both-mode memo to the desktop; no mode produces that now. **A waiting memo has no other way
  out than a covering model on the phone**: the phone's retry resets only failed steps, the
  desktop's "Transcribe again" needs an Incomplete transcript, and the desktop picks up
  untranscribed memos only on its first launch. So the bubble says why ("No model for Hindi on
  this phone.") and offers one tap, "Add Hindi in AI setup", which opens AI setup with that
  language picked; once a covering model is installed the memo transcribes as usual (fix round
  of 2026-12-11, review S2). Choosing Desktop helps only memos recorded afterwards. Whether a
  hand-off should come back is still open for the user (plan D3); the decision is isolated in
  `memoSpeechAction`.

## Consequences

- **No new memo is ever transcribed by both devices.** The phone's draft machinery is retired:
  `transcriptByAfterPhone`, `isDraftWindow` and the v0.37 hand-off (`HAND_TO_DESKTOP_SQL`) are
  removed, and the transcribe step writes `transcript_by` NULL. What stays on the phone, for
  in-flight drafts and drafts other phones pushed: the "Draft" label (`isDraftTranscript`),
  `pushedTranscriptBy` sending `mobile_draft`, the Diagnostics "words the desktop changed"
  record, and the rules that yield to a desktop transcript (still needed for Desktop mode, the
  Incomplete mark and "Transcribe again").
- **Short Whisper memos keep the shortened window, and nothing corrects them.** Phone mode
  always worked so; now everyone in Phone mode does. Only Whisper uses the window (the
  transcribe.cpp and Parakeet engines run the full one). Whether short Whisper memos should use
  the full window now is left open for the user.
- **Every incomplete phone transcript takes the Incomplete mark** (ADR-0058, 2026-12-08); none
  becomes a draft.
- `TranscriptBy` keeps `'mobile_draft'` on both apps and the wire. It could only be dropped once
  no phone older than v0.37.2 syncs and no draft is left in any Vault.
