# 0062 — The languages you speak choose the desktop's speech models; Hindi gets its own

**Status:** accepted (2026-12-23, the user's decisions). **Amends**
[ADR-0044](0044-the-desktop-gets-an-audio-slot.md) (one model in the audio slot) and extends
[ADR-0060](0060-the-user-chooses-the-phones-speech-languages.md) to the desktop. Built as v0.40
(`docs/plans/v0.40-hindi-model-on-the-desktop.md`, which holds the measurements).

## Context

Whisper large-v3-turbo got 27.5 % of words wrong on clean Hindi and 36.9 % with noise, against 5.4 %
on English. SraVaani 1.5 (ARTPARK-IISc, MIT) got 9.5 % and 12.3 % on the same Hindi clips and 24.1 %
on English. Neither is good at both.

## Decision

- **The user says which languages they speak; Tesseract picks the models.** First run asks for the
  languages and for the level of AI (Fast, Balanced, Accurate), as the phone's setup does. No screen
  asks about Hindi in particular or offers a model by name. An install that never answered counts as
  English plus the languages of its memos.
- **Hindi memos are written by SraVaani 1.5, every other memo by Whisper.** Whisper stays required: it
  hears which language a memo is in, and it writes Hindi when the Hindi engine is missing or fails.
- **The engine ships in the installer, the model is a download.** `speech-server` is the phone's
  transcribe.cpp built for Windows, once for processors with AVX2 and once for older ones. The 540 MB
  model is our own conversion of the official weights, on our Hugging Face page, pinned by size and hash.
- **What was heard is always kept.** Clean-up (`memoCleanup`) writes a second version beside it: rules at
  Balanced, the local AI model as well at Accurate. The AI may only add punctuation and capitals and drop
  a repeated word; anything else it changes is put back. When it fails, the Balanced text is used and
  only the log says so.
- **Memos over 30 seconds are decoded in pieces of at most 20,** on both apps, because memory grows with
  length and SraVaani skips words in a long stretch when the voice changes.

## Amendment, 2026-12-24: a pause alone never ends a sentence, and the phone cleans up too

The user's decision: a full stop where someone only paused to think breaks the app, so a missing one is far
better than a wrong one. A full stop is written at a pause only when the grammar on both sides supports it; in
doubt there is none. The desktop's first rule put one at 58 of 100 pauses after a word that could end a Hindi
sentence; the new one at 3.5, and most real ends stay unmarked. The phone runs the same rules (one word
list, `cleanup-parity.json` keeps the two copies equal) on what a model that writes no punctuation heard, Hindi or
English. The words as heard are kept for English memos too, in the same column. Figures: the plan, § Full stops at
thinking pauses.

## Amendment, 2026-12-24: one AI level for both apps

- **Fast, Balanced and Accurate mean the same on the phone and the desktop:** which speech model writes the memo, and
  how much it is tidied. Fast keeps every word as heard. Balanced adds the safe marks. Accurate also leaves out
  "umm", repeats and corrected words and takes marks and capitals from the desktop's AI model.
- **A memo follows the level of the device that transcribed it.** The phone does the rules' part itself and marks the
  memo for the AI model; the desktop finishes it after a sync, whatever its own level, and sends it back. So
  neither device's setting changes the other's memos.
- **Accurate covers every engine in Hindi and English**, Whisper included. What an engine punctuated itself keeps its
  marks and capitals.
- **The AI model's full stops count only at a real pause.** Between pauses a quarter of them were wrong. It is not told
  where the pauses are, because then it ends sentences at them.

The desktop does not pick its speech models by level yet. Rejected: refining phone memos by the desktop's level, which
made a phone memo depend on a setting on another device.

## Considered

- **One model for everything.** Qwen3-ASR 1.7B was close on both languages, but it invented a sentence on a
  memo with no speech, gives no line times and wants a GPU.
- **Letting the user swap the Hindi model.** Dropped the same day: one is clearly better.
- **The official weights as published.** They need Python and PyTorch, and a signed-in account to
  download.
- **Asking "Do you record memos in Hindi?"** Dropped: the languages already say it.

## Consequences

- A new user who picks Hindi downloads 540 MB more. The installer grows by the two engine builds, about
  8 MB before compression.
- On a PC without AVX2 the engine takes about 2.5 times as long or more.
- macOS has no Hindi engine: it has no Whisper installer either.
- Another language with a better model is one more row (`ai::speech_models`); v0.40.2 plans the other
  Indian languages.
- Quitting during a long memo can leave the engine running until the next launch, which stops it.
  whisper-server has the same gap and no such sweep. Not fixed here.
