# 0049 — The phone drafts a short memo's transcript; the desktop finalises it

**Status:** accepted (2026-09-30). **Amends [ADR-0043](0043-the-phone-transcribes-what-it-hears.md)**
("one owner per memo") for one case: a memo the phone transcribed with a shortened Whisper window.
Everything else in 0043 stands: the phone still transcribes every memo it records, at once and
offline ([ADR-0009](0009-laptop-only-backend-for-v1.md)); the desktop still takes what the phone
cannot do; there is still no automatic length threshold. Uses the audio slot of
[ADR-0044](0044-the-desktop-gets-an-audio-slot.md).

**Superseded 2026-12-11 by [ADR-0061](0061-phone-or-desktop-the-both-mode-is-retired.md)** for
memos captured from then on: the phone no longer drafts (Both mode is retired; everyone on it
moved to Phone). The desktop side below still runs for drafts already in flight and for phones
not yet updated.

**Amended 2026-12-05:** [ADR-0058](0058-the-phone-selects-its-transcription-model.md) allows the selected Android model to write both shortened-window drafts and full-window final transcripts after it passes the corresponding tests.

## Context

v0.31.2 made the phone transcribe memos of up to 14 s with a shortened Whisper window
(`audioCtx` 512 or 768 instead of 1500): ~15 s of phone compute for a 5 s memo instead of ~46 s.
whisper.cpp lists `audio_ctx` under "experimental" speed-ups, and the model was only trained on the
full window. On 2026-09-30 the test phone produced three bad short transcripts in one afternoon (a
sentence repeated at the end, an invented "Please.", and "I'm going to go." for "Queue growth test.
Water the fern."). A 70-clip sample on the PC with the same model and parameters found 7 of 57
short clips bad at the 10 s window and 0 of 57 at the full window; no decoder setting, silence
trim, timestamp check or window size fixed it without giving the speed back, and the best filter
still left an invented tail word (`docs/research/voice-transcription/WHISPER_WINDOW_RESEARCH.md`, 2026-09-30 section).

The user's requirement: **no lost or invented words in the transcript that stays**, while still
seeing a transcript on the phone within seconds.

## Decision

**A short-window transcript is a draft. The desktop re-transcribes that memo on the full window and
its transcript replaces the draft.** The same shape titles already have (v0.12's `mobile_draft`,
v0.30.6's "a desktop title ends the phone's drafting step").

- **Who drafts.** Only a transcript the phone made with a shortened window (`audioCtx` below the
  full 1500) is a draft; the phone marks it `transcript_by = 'mobile_draft'`. A memo the phone did
  on the full window (over 14 s) is final, as before: same model, same window, so the desktop
  would mostly repeat it at the cost of laptop minutes on the longest memos.
- **Who finalises.** The desktop transcribes a draft memo as soon as its audio has arrived, on the
  full window, with the same model, and writes `transcript_by = 'desktop'`, whether or not the text
  changed (so the phone can drop its "draft" label).
- **What wins.** The desktop's transcript, always, with no comparison deciding it: there is no
  ground truth on either device to compare against, and the full window is the one the model was
  trained for. A draft push never overwrites a desktop (or user) transcript on the desktop,
  whatever its `modified_at`, because the phone's title step can finish after the desktop wrote.
- **Order on the desktop.** Title, tags and embedding for a draft memo wait for the desktop's own
  transcript, so they are made from the final text. If the desktop cannot transcribe it (no audio
  slot installed, a failure), they run from the draft, as they do today.
- **What the user sees.** The phone shows the draft at once with a small "draft" label, which goes
  when the desktop's transcript arrives. The change is quiet; the phone's Diagnostics records how
  many words the desktop changed, so how often drafts were wrong stays measurable.
- **User edits win over both.** Transcripts are read-only today; `transcript_by = 'user'` is
  reserved for when either app lets the user edit one, and nothing automatic may overwrite it.
- **If the desktop never gets to it** (off for a week, no audio slot), the draft stays, labelled.
  Nothing is lost; it is corrected later or not at all.

## Consequences

- **Two devices transcribe the same audio, on purpose, for short memos only.** 0043's "one owner"
  rule was there to stop exactly that happening by accident, racing under last-write-wins. Here it
  is a stated rule with a stored owner (`transcript_by`) and a server-side guard, not a race. The
  cost is ~5–25 s of laptop compute per short memo.
- **The phone's fast path keeps its speed** (the 10 s and 15 s windows stay) and gains the
  any-earlier repeat filter, because the draft is what the user reads first.
- **A new column on both apps and a new field on the push** (`IMPLEMENTATION_PLAN.md`). A phone
  without it (an older build) sends none, and its memos are final, as before.
- **The desktop transcribes from the synced AAC copy, the phone from its raw WAV.** The PC sample
  was run on the AAC copies and was clean; the one bad phone case that didn't reproduce on the PC
  ("I'm going to go.") is replaced anyway.
- **The Stream's text can change under the user a minute after capture.** Accepted: the label says
  it may, and the change is towards what was said.
