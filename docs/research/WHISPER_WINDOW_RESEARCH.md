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

For a long memo only the **last** window is partly empty, so the waste is at most one window
(~50 s on the phone) per memo.

## Long memos: the last window on its own

Idea: transcribe everything up to the last multiple of 30 s with the full window, then the
remainder with the smallest fixed window that fits it, cutting at a quiet moment near the
boundary. Being measured on the user's real memos (2026-09-29); results and the decision go
here.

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
