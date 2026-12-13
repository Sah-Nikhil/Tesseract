# Whisper's 30-second window on the phone: research notes

Written 2026-09-29. Why a 3-second voice memo costs the phone about as much as a 30-second
one, what whisper.cpp offers to fix it, what whisper.rn (the library the phone uses) does and
doesn't pass through, and what was measured before building the fix. What was built is in
`ROADMAP.md` § v0.31.2; the code is `apps/mobile/src/ai/whisperWindow.ts`,
`apps/mobile/src/ai/transcription.ts` and `patches/whisper.rn@0.7.4.patch`.

Like the other notes in this folder, this is a dated snapshot. The measurements were made on
one PC and a handful of clips; re-measure before changing the numbers.

## The problem

On the test phone (Nothing Phone (3a) Pro, Android 16), every transcription cost at least
~55 s of compute: a 3-second clip took 55–57 s, a 179-second memo 8 m 55 s
(`KNOWN_ISSUES.md`, "every transcription costs at least ~55 s"). Settings → Pipeline timings
showed a 3 s memo at "0.04× realtime".

## Why: Whisper always listens to 30 seconds

Whisper transcribes in two steps:

1. **The encoder** turns the audio into a log-mel spectrogram (a picture of frequencies over
   time) and runs a large transformer over it. The spectrogram is always exactly 30 seconds:
   shorter audio is padded with silence. whisper.cpp represents those 30 s as **1500
   positions, 50 per second of audio** (`audio_ctx`). For large-v3-turbo the encoder is the
   heavy half, and its cost depends on the positions, not on how much of them is speech.
2. **The decoder** writes the words, one token at a time. For short memos it is cheap.

On Android both run on the CPU only (whisper.rn's `useGpu` is iOS-only). One 30 s window
costs the phone ~50 s. So a 3 s memo pays for 30 s of audio, and a 34 s memo pays for two
full windows (60 s) where the second holds 4 s of speech.

## What whisper.cpp offers, and what whisper.rn passes

whisper.cpp's `whisper_full_params.audio_ctx` makes the encoder use only the first N
positions (0 = the model default, 1500). N = 512 covers 10.24 s of audio, 768 covers 15.36 s.

whisper.rn does not pass it for Whisper in any release (checked 2026-09-29 in the published
packages):

| whisper.rn | `audioCtx` for Whisper | Notes |
|---|---|---|
| 0.6.0 (what the phone had) | no | `createTranscribeConfig` never sets `audio_ctx` |
| 0.7.4 (latest stable, 2026-08-27) | no | `audioCtx` exists only for **Parakeet**, a second speech model added in 0.7.0 (`RNWhisperJSI.cpp:957`); Whisper's config (lines 868–925) still ignores it |
| 0.8.0-rc.1 (2026-09-17) | no | same; also drops the `wsp_` prefix on its ggml symbols, which matters because llama.rn ships its own ggml in the same app |

The fix is a three-line patch to `createTranscribeConfig` plus the option's type, applied by
bun from the root `package.json`'s `patchedDependencies`. whisper.rn 0.7.4 compiles its Android
library from source (`jniLibs.srcDirs = []`), so the patched C++ is what ships, and its JS passes
every option through to native code (`...rest`).

### A second reason to upgrade: `language: 'en'` was read from freed memory

whisper.rn 0.6.0 set `params.language = config.language.c_str()` inside
`createTranscribeConfig`, then copied `config` into the async task that runs the
transcription (`[holder, config, …]`). The pointer still pointed into the original, which no
longer existed by then. Upstream issue [whisper.rn#333] reports the symptom: `prompt` and
`language` silently ignored (identical output with and without a prompt). Our transcripts came
back in English, so it read "en" by luck or auto-detected English; either way it was undefined
behaviour. 0.7.3 re-binds the pointers inside the task (`bindStringParams`). 0.7.4 keeps the
same API the app uses (`initWhisper`, `transcribe`, `release`) and the same Android build
file.

## Measurements

On this PC (Ryzen 7 7745HX), `whisper-server` from the desktop's AI folder, **CPU only, 4
threads** (whisper.rn's default on an 8-core phone), no flash attention, greedy decoding,
language `en`, with **the phone's model file** (`ggml-large-v3-turbo-q5_0.bin`, 574,041,195
bytes, the same as `MODELS.whisperTurbo`). `audio_ctx` set per request. Clips: Windows TTS voices
with known scripts, 16 kHz mono, 0.5 s silence before and 0.8 s after; one with pink noise at
~7 dB SNR; one trimmed tight (2.3 s, as if Stop was tapped mid-breath). Word error rate against
the script, ignoring case and punctuation. The default (full window) was word-perfect on every
clip.

Time (median), speed-up against the full window, and what went wrong:

| clip | full (1500) | length×50 +0 | +64 | +128 | +256 | fixed 512 | fixed 768 |
|---|---|---|---|---|---|---|---|
| 4.5 s | 24.7 s | 2.5 s, 9.9× | 3.2 s | 3.9 s | 5.6 s | **5.9 s, 4.2×** | 10.1 s, 2.5× |
| 4.4 s | 25.2 s | repeated the sentence | repeated | 4.7 s | 7.0 s | **7.0 s, 3.6×** | 11.3 s |
| 4.5 s, noisy | 25.6 s | 2.4 s | 3.1 s | 3.9 s | 5.6 s | **5.8 s, 4.4×** | 9.7 s |
| 2.3 s, tight | 23.9 s | garbage | repeated | 2.6 s | repeated | **5.7 s, 4.2×** | 9.4 s |
| 10.0 s | 28.1 s | 6.2 s | 7.0 s | 8.0 s | 10.8 s | 6.1 s, 4.6× | **9.7 s, 2.9×** |
| 15.6 s | 25.1 s | 10.8 s | 11.3 s | repeated the last sentence | 14.5 s | cut off (29% WER) | **9.7 s, 2.6×** |
| 25.6 s | 24.5 s | 38.0 s, extra "Thank you." | 20.6 s | 21.9 s | = full | cut off (57%) | cut off (41%) |

What that says:

- **Fitting the window to the length is unsafe.** Every padding failed on some clip (a repeated
  sentence, garbage, an invented "Thank you."), and more padding wasn't reliably safer. One
  failure was even slower than the full window (a temperature fallback re-ran the decode).
- **Fixed sizes were clean inside their window**: 512 word-perfect on every clip up to 10 s,
  768 on every clip up to 15.6 s.
- **Audio past the window's end is silently cut** (512 on the 15.6 s and 25.6 s clips), so the
  length must be known exactly and each size needs a margin.
- Every repeat had the same shape: a segment identical to the one before it.

Rule built from this: **up to 9 s → 512, up to 14 s → 768, longer → full**; the length comes
from the WAV header (the `data` chunk over the `fmt ` byte rate, never an assumed 16 kHz mono;
an unreadable header means the full window). And **drop a segment identical to the one before
it**. Expected on the phone, if the ratio carries over: a 3 s memo from ~55 s to ~13 s.

Caveats: x86 is a proxy for the phone's ARM CPU (ratios should carry better than absolute
times); clean TTS voices, not real speech with echo, accents or Hindi; most settings ran once;
another process competed for the CPU during part of the run.

## Who it helps: the user's real memos are mostly long

Durations of the memos on a copy of the real Vault (2026-09-28): 11, 16, 18, 24, 26, 34, 43,
78, 81, 90, 97, 148 and 1710 s (two more have none recorded). Only **1 of 13** is 14 s or
shorter; 8 are over 30 s. The short-window rule barely touches this user's own recordings; it
helps quick captures, test memos and shared short voice notes.

A first guess was that for a long memo only the **last** window is partly empty, so the waste
is at most one window per memo. The real memos showed otherwise; see below.

## Real memos (2026-09-29, second run)

Same server and flags, on the user's 15 real memos (two had no recorded duration: 85.4 s and
36.2 s by ffprobe) and ~12 memos recorded on the test phone's mic, with the full-window
transcript as the reference (no script). One run per case. A trap for anyone repeating this:
`whisper-server`'s `verbose_json` runs an extra language-detection encode per request and
doubles the time; `srt` or `json` don't (the desktop uses `json`).

**Short memos, the rule as built:** 2.5–4.2× faster on every memo it applies to (a full window
costs ~22 s on this PC whatever the length), no truncation. Differences against the full window
were mostly formatting ("one" / "1", "q alpha" / "qalpha"), one garbled word at 768 and one
dropped "a". One repeat: a 7.7 s memo came back with **its whole transcript again as an extra
segment**, stamped past the end of the audio. "Same as the previous segment" missed it, so the
guard now also drops a segment equal to everything before it (timestamps can't be used: a valid
tail came back stamped 0–24.6 s). But the rule applies to **1 of the user's 15 real memos**.

**The last window on its own (the "tail split"): measured, not built.** Transcribing up to the
last multiple of 30 s at the full window and the remainder with a small window saved 1.5% net
over the 5 memos it applied to, and made 2 of them slower: a 30 s head cut mid-speech needed
two windows, the cut garbled words ("by" → "buy", a dropped word), and a 0.3 s tail invented
"thank you".

**What actually costs time on long memos: Whisper moves only 15–24 s per window.** After each
30 s encode, whisper.cpp starts the next window where its last complete segment ended, so on
real speech a window advances 22–24 s (short memos) or 15–16 s (90–97 s memos). A 34 s memo
takes 2 windows, a 90 s memo 6. Cutting a memo at real pauses into pieces of at most 29.5 s and
transcribing each piece once:

| memo | full | pause-aligned pieces | speed-up | difference |
|---|---|---|---|---|
| 34.5 s | 45.2 s (2 windows) | 32.8 s | 1.38× | 0% |
| 36.2 s | 44.2 s | 30.2 s | 1.47× | 0% |
| 42.6 s | 45.2 s | 57.5 s | 0.79× | 0% (a weak pause, 9 dB down, still needed 2 windows) |
| 90.3 s | 142.4 s (6 windows) | 92.5 s | 1.54× | 6.1%, mostly "data sets" / "datasets" |
| 97.0 s | 136.4 s (6 windows) | 89.8 s | 1.52× | 2.7% (a 3-word garble at one cut) |

Accepting a cut only at a real dip (≥ 15 dB below the memo's median loudness) and otherwise
running the memo whole would have avoided the one slow case. Passing the previous piece's text
as the prompt (it works since whisper.rn 0.7.3) should keep word forms consistent across cuts;
not measured. If ~1.5× holds for the 80–148 s memos too, it saves about a third of this user's
total transcription time; the 1710 s memo alone is two thirds of that total. Not built: a
proposal, see `ROADMAP.md` § v0.31.2.

## The short window fails on some clips (2026-09-30, after the phone run)

The phone run on 2026-09-30 (`mobile_test.md` § v0.31.2) produced three bad short transcripts:
the first sentence said again at the end of a 6.5 s shared clip ("Short chair test. Pick up the
dry cleaning on Friday. Short chair test."), a trailing "Please." on a 7 s memo, and "I'm going to
go." for a 6 s memo that said "Queue growth test. Water the fern." A research pass measured it on
the PC (whisper-server 1.9.4, the same `ggml-large-v3-turbo-q5_0` file, CPU, 4 threads, greedy,
the whisper.rn 0.7.4 defaults; raw results and scripts were in that session's scratch folder, not
kept).

**Sample.** 70 clips: 62 Windows TTS (8 voices, rates -3 to +3, 0.3–1.2 s lead and 0.3–2.1 s trail
silence, a fifth with pink noise) and the 6 real clips of the day; 57 of 3–9 s, 13 of 9–15 s.
Scored by word alignment against the script: a loop or repeated segment, an extra tail word, or a
truncation counts as bad.

| `audio_ctx` | Bad, 3–9 s | Bad, 9–12.4 s | Bad, 12.4–15 s | PC time, one short clip |
|---|---|---|---|---|
| 512 | 7 / 57 | — | — | 5.1 s |
| 640 | 3 / 57 | 1 / 9 | — | 6.6 s |
| 768 | 3 / 57 | 3 / 9 | 2 / 4 | 8.4 s |
| full (1500) | 0 / 57 | 0 / 9 | 0 / 4 | 21.3 s |

- **It is per clip and close to chaotic, not tied to a size or to where speech ends.** The
  "Short share test" clip, nudged by tiny changes (gain, 10–80 ms shifts, dither), looped in 6 of
  11 variants at 512 and 0 of 11 at 768; a clip with 7 s of window to spare still looped at 640
  and 768. whisper.cpp lists `audio_ctx` under "experimental" speed-ups, and its author advises
  against values below 768 (discussion #297).
- **The trailing "Please."** stayed at every size up to 1024, trimmed or not; only 1280 and the
  full window removed it.
- **"I'm going to go." did not reproduce** from the synced AAC copy at any size (384–1024) or in
  11 perturbations; the phone transcribed its own raw WAV, with the phone's build of whisper.cpp.
- **Fixes measured at 512** (bad of 57): today's `dropRepeatedSegments` 7 → 4; also dropping any
  earlier segment of 2+ words 7 → 1 (the "Please" tail left; 3+ words leaves 2, missing two-word
  titles); `logprob_thold` -0.5 made it worse (8, and 5 vs 3 at 640/768); beam 5 left 2 after the
  filter with the tail junk; trimming silence gained nothing; timestamps are wrong even on
  correct short-window output, so they can't route a retry; retrying at full on a repeat fired
  on 11% of clips and added nothing once the filter was in.

**What was decided:** no phone-only setting keeps the speed and loses no words, so the short
window's transcript became a *draft* that the desktop re-transcribes on the full window
([ADR-0049](../../adr/0049-the-phone-drafts-the-desktop-finalises.md), v0.31.10), and the phone got
the any-earlier filter so the draft reads better meanwhile.

## Not tried

- **A smaller or different speech model** (e.g. Parakeet, which 0.7 added and which is not
  window-padded): would break the rule that both apps use the same Whisper model
  (`scripts/lib/whisper-model-parity.test.ts`), and Parakeet has no Hindi.
- **FUTO's fine-tuned Whisper models** made for shortened windows.
- **More threads**: needs measuring on the phone.
- **Handing memos to the desktop** (a v0.29 request): the desktop transcribes far faster.

## Sources

- whisper.rn releases: https://github.com/mybigday/whisper.rn/releases
- [whisper.rn#333]: https://github.com/mybigday/whisper.rn/issues/333
- The published packages themselves (`whisper.rn-0.7.4.tgz`, `whisper.rn-0.8.0-rc.1.tgz` from
  the npm registry), read for `audioCtx`, `createTranscribeConfig` and the Android build.
- whisper.cpp's `whisper_full_params.audio_ctx`.

[whisper.rn#333]: https://github.com/mybigday/whisper.rn/issues/333
