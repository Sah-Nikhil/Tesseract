# Phone speech lab, December 2026: research record

Written 2026-12-07. The record of the one-tap AI setup phone lab (2026-12-04 → 2026-12-07; the
scored result files are dated 2026-12-05 to 2026-12-07): about 65 (runtime, model) pairs run
on one Android phone in English, Hindi, Hinglish and seven kinds of non-speech. The plan it
served is [`docs/plans/one-tap-ai-setup.md`](../../plans/one-tap-ai-setup.md).

Like the other notes in this folder, this is a dated snapshot and decides nothing. The decisions
taken from it are [ADR-0058](../../adr/0058-the-phone-selects-its-transcription-model.md)
(2026-12-07 amendment: ship both runtimes and rank (runtime, model) pairs) and
[ADR-0060](../../adr/0060-the-user-chooses-the-phones-speech-languages.md) (2026-12-07
amendment: the user chooses Hindi's script). Where this file and an ADR disagree, the ADR wins.

The lab's working files were under `tmp/`, which is gitignored, so this file carries the
results on its own. § 9 lists where those files were.

**Observation** means a figure read from the lab's own output. **Inference** means a conclusion
drawn from it. Every number below comes from the scoreboard, the speed script or a lab report;
where a figure is ambiguous, the text says so.

## 1. Method

### Device

| | |
|---|---|
| Phone | Nothing Phone (3a) Pro (`Nothing A059P`), Snapdragon 7s Gen 3 (`SM7635`) |
| Memory | 8 GB (7,789,641,728 bytes reported) |
| Android | SDK 37, 8 CPU cores |
| App | "Tesseract Test" (`com.v3sper.tesseract.test`), never the real app |
| Backend | CPU only, arm64 |

### Runtimes

| Runtime | Version | Notes |
|---|---|---|
| whisper.rn | 0.7.4 with the repo's `patches/whisper.rn@0.7.4.patch`; bundles whisper.cpp `96ec4d9` | Runs Whisper (`whisper.rn/whisper`), Whisper on VAD pieces (`whisper.rn/whisper-vadchunk`) and Parakeet TDT 0.6B v3 (`whisper.rn/parakeet`). Library `rnwhisper_v8fp16_va_2`, `-march=armv8.2-a+fp16`. |
| transcribe.cpp | tag v0.5.2, commit `af4ea6d44ebf23ab6b70b6d698b8bb50d2ec3982`; vendored ggml `ggml-org/ggml@2ca32666e16586ff4e8008b8c92f2e534b8e4f51` plus 6 transcribe.cpp patches | Built as a lab-only Expo module (`TranscribeLab`), not part of the shipping app. `-march=armv8.2-a+fp16`, tinyBLAS on (the pin forces it), no dotprod, i8mm or SVE. The `.so` adds 3,342,192 B to the APK. |

Neither build enables the chip's integer dot-product or matrix instructions, although SM7635 has
both. ADR-0058 requires measuring that build before transcribe.cpp ships.

### Decoder settings

| Engine | Settings (from the run metadata) |
|---|---|
| `whisper.rn/whisper` | `runWhisper`: language = the clip's language, `translate=false`, `temperature=0`, greedy, `audioCtx` from the clip length, repeated segments dropped, threads = whisper.rn's default. `-nt` rows turn timestamps off. |
| `whisper.rn/whisper-vadchunk` | Silero VAD (min silence 300 ms) → pieces merged under 0.8 s gaps, at most 18 s each → each piece decoded with the clip's language, `translate=false`, `temperature=0`, `maxContext=0`, `audioCtx=0`; no repeat filter. |
| `whisper.rn/parakeet` | `initParakeet useGpu=false`, `audioCtx=0`, `maxThreads` = threads; no language option. |
| `transcribe.cpp` | `TranscribeLab.transcribe` with the clip's language and threads; segment timestamps at most. A model that rejects the language hint is re-run once without it. |

Threads: 4 (`cores == 4 ? 2 : min(4, cores)`), passed to Parakeet and transcribe.cpp; Whisper got
whisper.rn's own default. A model whose first clip took more than 8 × the audio length skipped
its remaining clips (`too-slow`); a clip in a language the model's catalog entry lacks was
skipped as "not supported", not as a failure.

### Clips

34 clips, 16 kHz mono.

| Set | Clips | Source | Licence |
|---|---|---|---|
| English | 10 speech: 4 short (5.8–11.5 s), 4 long (17.5–23.8 s), 1 multi-window (37.6 s, rows 48 + 68 joined), 1 noisy copy of row 0 | FLEURS English test split via `Trelis/fleurs-en-test` @ `4a70ba53…` | FLEURS is CC BY 4.0 (not recorded in `fixtures.json`) |
| Hindi (`hi`) | 9 speech: 5 short (3.8–10.6 s), 3 long (18.6–24.5 s), 1 multi-window (41.1 s, rows 4 + 90 with a 1 s gap) | `google/fleurs` `hi_in` test @ `70bb2e84…`; references are FLEURS's own `transcription` column | as above |
| Hinglish (`hi-mixed`) | 8 speech: 3 short (6–8 s), 3 long (12–12.4 s), 2 multi-window (50.6 s and 56 s) | MUCS 2021 sub-task 2, Hindi-English test (OpenSLR 104); Devanagari Hindi with English words in Latin | CC BY-SA 4.0 |
| Non-speech | 7: digital silence (6 s and 30 s), room tone (pink noise), fan (brown noise), mains hum (50 Hz plus harmonics), street traffic, kitchen | synthetic clips are seeded and reproducible (`make_silence_clips.py`); street and kitchen are 10 s of channel 1 from DEMAND (Zenodo 1227121) | DEMAND: CC BY 4.0 |

Withdrawn non-speech clips: **bus** (DEMAND was recorded in France; Parakeet v3, Parakeet Ultra
and Canary 1B v2 all wrote "Et la fermeture..." from it, so it holds speech) and **café**
(people talk in the background, and writing that down is not inventing words). Some earlier
rows still carry a bus transcript; it is not scored.

MUCS segment times are whole seconds and drift by up to about 2.5 s. The set was cut with a
decode check and a silence check, and three cut points were moved by hand. Its references are
good, not perfect.

### Scoring (`score.py`)

- The phone never grades itself; the PC scores the pulled `results-*.json`. A model measured in
  several runs is scored from the newest run that has it.
- Normalisation, both sides: NFKC, casefold, curly apostrophe → straight; Devanagari nukta
  dropped and chandrabindu → anusvara (spelling variants, not recognition errors); format
  characters removed; words are runs of letters, combining marks and digits, so danda and all
  punctuation separate words.
- WER and CER per (runtime, model, language, clip kind). English "speech" includes its noise
  clip.
- **Hinglish is scored apart** (`hi-mixed`), so it never changes the Hindi figures or
  eligibility. Because a model that writes Roman Hindi gets ~100 % literal WER against
  Devanagari references, every speech clip also gets a **cross-script WER (xWER)** on word
  skeletons (Devanagari romanised letter by letter, both sides folded to consonant skeletons).
  xWER is lenient and approximate; it compares models across scripts on the same clips and is
  not a published WER.
- **Silence words**: words a model invents across the non-speech clips; **silence hits**: how
  many of those clips got any words.
- **Eligibility** (the ranker's rule, ADR-0058): error = geometric mean of the per-language
  speech WER (each floored at 1 %). A model over 20 % in any chosen language, lacking one, or
  inventing any word on silence is not eligible.
- RTF = compute seconds per audio second over the clips that ran. Peak = VmHWM in MiB.

### Run procedure (`run-lab.ps1`)

One model per app run: push the model, start the run by deep link, wait for the done line in
logcat, pull the results, delete the model. Before each deep link the script checked that the
phone was awake, unlocked and showing the test app, and stopped otherwise. **Heat guard:**
before each model it waited (up to 30 min) until Android's thermal status was at most 1, and it
logged the status at the start and end of each model.

### Known caveats

- **One phone.** Accuracy and silence behaviour should carry over to other phones; speed does
  not (inference). No lower-memory phone was measured.
- **Speed noise.** One run's RTF moved about 20 % between days (heat, background work after an
  install). The speed table in § 6 is the median of three runs for that reason.
- **Thermal throttling.** Many long runs ended at status 3, and some at 4 (Whisper large-v3,
  large-v2, Oriserve Apex, Collabora medium, turbo Q5_0, IndicWhisper medium). The first three
  runs on 2026-12-05 logged no thermal status, and the eleven after them (13:06–13:18) started
  and ended at status 3. Speed figures from hot runs are slower than the phone's cool speed;
  the scoreboard keeps each model's newest run, and most were re-run later.
- **The English noise clip inflates English WER.** Most models score 84–100 % on it, and
  transcribe.cpp's turbo Q8_0 scores 468 % (it loops). Short and long English clips are mostly
  3–9 %; the per-kind figures are in the scoreboard.
- **"missing 8 clips"** in the scoreboard means the model ran before the 8 Hinglish clips were
  added, not that it failed. Those models have no Hinglish figure.
- **PC-only numbers** (the indic-model sanity runs, Collabora/Zindagi PC results, the UTF-8
  diagnosis) are marked "PC" wherever they appear. They are not phone results.
- Small sets: 10 English and 9 Hindi speech clips give rough WERs, not precise rankings.

## 2. Results: the candidates that matter

Observation. Phone figures from the full scoreboard; WER %, lower is better. "–" = not run (the
model ran before the Hinglish clips existed). Eligible = the ranker's rule for that language.

| Runtime | Model | MiB | en WER | hi WER | hi-mixed WER / xWER | Silence words (hits/7) | RTF | Load ms | Peak MiB | Eligible |
|---|---|---|---|---|---|---|---|---|---|---|
| whisper.rn | **Whisper large-v3-turbo Q5_0 (today's model)** | 547 | 11.1 | 35.5 | 43.0 / 29.8 | 4 (2) | 2.50 | 515 | 1,458 | none (silence; hi > 20 %) |
| transcribe.cpp | Parakeet Ultra Q8_0 | 706 | **10.5** | n/a | – | 0 | 0.25 | 300 | 1,631 | en |
| transcribe.cpp | Parakeet TDT 0.6B v3 Q8_0 | 705 | 10.8 | n/a | – | 0 | 0.24 | 309 | 1,774 | en |
| whisper.rn | Parakeet TDT 0.6B v3 Q8_0 | 638 | 11.4 | n/a | – | 0 | 0.24 | 508 | 1,283 | en |
| transcribe.cpp | Parakeet TDT 0.6B v2 Q8_0 | 696 | 10.8 | n/a | – | 0 | 0.25 | 276 | 1,724 | en |
| transcribe.cpp | Parakeet unified en 0.6B Q8_0 | 697 | 10.8 | n/a | – | 0 | 0.25 | 267 | 1,583 | en |
| whisper.rn | Whisper small.en Q8_0 | 252 | 13.1 | n/a | – | 0 | 0.31 | 276 | 962 | en |
| transcribe.cpp | Moonshine base Q8_0 | 74 | 16.6 | n/a | – | 0 | 0.08 | 44 | 580 | en |
| transcribe.cpp | Qwen3-ASR 0.6B Q8_0 | 811 | 11.7 | 15.2 | – | 7 (7) | 0.68 | 254 | 1,759 | none (silence) |
| transcribe.cpp | **Nemotron 3.5 ASR streaming 0.6B Q8_0** | 716 | 19.2 | 8.8 | 33.6 / 15.8 | 0 | 0.30 | 323 | 1,768 | en, hi, en+hi |
| transcribe.cpp | Indic-Transcribe Core Q5_K_M | 973 | 20.7 | **6.4** | 33.0 / 17.0 | 44 (7) | 0.62 | 343 | 2,632 | none (silence; en > 20 %) |
| transcribe.cpp | Indic-Transcribe Flex Q5_K_M | 973 | 19.2 | 6.8 | **32.7** / 17.0 | 15 (7) | 0.57 | 334 | 2,575 | none (silence) |
| transcribe.cpp | **SraVaani 1.0 Q5_K_M** | 371 | 30.9 | 7.8 | 35.1 / 18.1 | 0 | 0.24 | 208 | 1,492 | hi |
| transcribe.cpp | SraVaani 1.0 Q8_0 | 500 | 29.4 | 7.8 | 35.4 / 18.4 | 0 | 0.19 | 211 | 1,618 | hi |
| whisper.rn (VAD) | IndicWhisper Hindi medium Q8_0 | 785 | 101.7 | 7.4 | 43.0 / 29.8 | 0 | 2.59 | 746 | 1,927 | hi |
| whisper.rn (VAD) | Zindagi Hindi small Q8_0 | 252 | 15.5 | 15.9 | 38.9 / 24.0 | 0 | 0.68 | 282 | 1,039 | en, hi, en+hi |
| whisper.rn | Oriserve Apex Q5_0 `-nt` | 547 | 18.1 | 105.1 (xWER 16.9) | 81.9 / **10.8** | 7 (7) | 2.06 | 494 | 1,380 | none (silence; hi literal) |

Combined English + Hindi error (geometric mean) for the two pairs eligible in both: Nemotron
3.5 13.0, Zindagi small with VAD 15.7. Flex (11.4) and Core (11.5) score lower but are not
eligible because they invent words on silence.

## 3. The same model on two runtimes

Observation. whisper.rn / transcribe.cpp, same file family and quant.

| Model | Quant | en WER | hi WER | RTF | Load ms | Peak MiB | Silence words |
|---|---|---|---|---|---|---|---|
| Parakeet TDT 0.6B v3 | Q8_0 | 11.4 / 10.8 | n/a | 0.24 / 0.24 | 508 / 309 | 1,283 / 1,774 | 0 / 0 |
| Whisper tiny | Q8_0 | 26.8 / 25.7 | 103.0 / 109.8 | 0.09 / 0.12 | 89 / 51 | 650 / 482 | 0 / 2 |
| Whisper base | Q8_0 | 17.5 / 16.9 | 105.4 / 105.7 | 0.10 / 0.16 | 123 / 52 | 702 / 527 | 0 / 5 |
| Whisper small | Q8_0 | 13.4 / 13.1 | 60.5 / 67.3 | 0.67 / 0.71 | 282 / 53 | 1,126 / 766 | 0 / 1 |
| Whisper medium | Q8_0 | 11.7 / 13.1 | 50.3 / 55.1 | 1.91 / 1.72 | 742 / 57 | 2,017 / 1,438 | 0 / 5 |
| Whisper large-v3-turbo | Q8_0 | 10.8 / 32.1 | 43.9 / 43.9 | 2.00 / 2.63 | 754 / 54 | 1,647 / 1,333 | 4 / 4 |
| Whisper tiny.en | Q8_0 | 16.3 / 16.6 | n/a | 0.05 / 0.06 | 86 / 49 | 588 / 477 | 1 / 2 |
| Whisper base.en | Q8_0 | 17.8 / 16.9 | n/a | 0.10 / 0.13 | 122 / 50 | 669 / 524 | 1 / 2 |
| Whisper small.en | Q8_0 | 13.1 / 14.0 | n/a | 0.31 / 0.45 | 276 / 51 | 962 / 765 | 0 / 7 |
| Whisper medium.en | Q8_0 | 11.1 / 11.1 | n/a | 0.99 / 1.42 | 754 / 56 | 1,746 / 1,408 | 0 / 5 |

- Accuracy is about the same on both runtimes, except transcribe.cpp's turbo Q8_0 in English
  (32.1 %), which is its noise clip (468 % WER, a loop); its short, long and multi-window
  English clips are 8.0, 6.4 and 4.7 % (observation).
- whisper.rn writes no or fewer words on silence for Whisper. The repo's whisper.rn path drops
  repeated segments and uses its own settings; transcribe.cpp's Whisper does neither
  (inference about the cause; not isolated).
- transcribe.cpp loads Whisper in about 50 ms against 90–750 ms for whisper.rn and peaks lower
  for Whisper, but peaks higher for Parakeet (1,774 vs 1,283 MiB). Whisper RTF is mostly a
  little better on whisper.rn, except medium.
- Whisper small Q8_0 on transcribe.cpp has only 15 of 34 clips scored: the hang in § 7.

## 4. Hindi and Hinglish

### Hindi (FLEURS, Devanagari)

Observation, phone. WER / CER %.

| Model (runtime) | hi WER | hi CER | Notes |
|---|---|---|---|
| Indic-Transcribe Core Q5_K_M (tc) | 6.4 | 2.0 | Bodhan AI / AI4Bharat, Canary 1B v2 fine-tune; invents words on silence |
| Indic-Transcribe Flex Q5_K_M (tc) | 6.8 | 2.2 | same family; native-script mode only (§ 4.3) |
| IndicWhisper Hindi medium Q8_0 + VAD (wrn) | 7.4 | 2.6 | AI4Bharat Vistaar; Q5_0 + VAD gives 13.2 / 6.3 |
| SraVaani 1.0 Q5_K_M and Q8_0 (tc) | 7.8 | 2.5 | ARTPARK-IISc; both quants give the same WER |
| Nemotron 3.5 ASR streaming 0.6B Q8_0 (tc) | 8.8 | 2.9 | NVIDIA; the only one also under 20 % in English with clean silence |
| Qwen3-ASR 0.6B Q8_0 (tc) | 15.2 | 6.2 | writes "The." on every non-speech clip |
| Zindagi Hindi small Q8_0 + VAD (wrn) | 15.9 | 5.8 | without VAD: 26.4 / 17.3 |
| Collabora Hindi base / small / medium (wrn) | 23.0 / 26.4 / 32.8 | 18.4 / 21.4 / 26.7 | lost English (93.6–102 % WER) and invent long Hindi text on silence |
| IIT Madras Whisper small Hindi Q5_1 (wrn) | 53.7 (timestamps) / 25.7 (`-nt`) | 44.5 / 19.5 | patched build; see the UTF-8 note below |
| Whisper large-v3-turbo Q5_0, today's model (wrn) | 35.5 | 16.3 | |
| Fun-ASR MLT Nano Q8_0 (tc) | 28.4 | 13.4 | 20 of 34 clips scored |
| Oriserve Swift / Apex (wrn) | 102–105 literal; 16.6–30.7 xWER | | write Hindi in Roman script, so only xWER means anything |

PC sanity runs before the phone (8 FLEURS Hindi clips, x86 host, not phone figures): SraVaani
7.6 %, Flex 7.1 %, Core 7.1 %; the phone results agree within about a point.

**IIT Madras and the UTF-8 bug.** The IIT Madras file makes a lone UTF-8 continuation byte its
first text token when it decodes with timestamps. whisper.rn passes the raw bytes to
`jsi::String::createFromUtf8`, and Hermes stops converting at the first ill-formed byte, so
every short Hindi clip came back as `""` (PC diagnosis with whisper.rn's own whisper.cpp and
params, 2026-12-05). The repair is the UTF-8 fix in the repo's whisper.rn patch. The scored IIT
Madras runs (`results-1796474045963.json`, timestamps on; the `-nt` variant after it) came from
the patched test build: all 8 short Hindi clips have text, where the unpatched run returned `""`
for every one. So 53.7 % is the model with timestamps on (it garbles the first word of each
window), not the bug; with timestamps off it scores 25.7 %, 9.3 % on short clips. None of the
Collabora, Zindagi or Oriserve files produced the stray byte (PC).

### Hinglish (MUCS, mixed script)

Observation, phone. Literal WER against mixed-script references, then xWER.

| Model (runtime) | WER | xWER |
|---|---|---|
| Oriserve Apex Q5_0 `-nt` (wrn) | 81.9 | **10.8** |
| Oriserve Apex Q5_0 (wrn) | 82.5 | 13.2 |
| Oriserve Swift Q8_0 `-nt` (wrn) | 84.2 | 14.9 |
| Nemotron 3.5 (tc) | 33.6 | 15.8 |
| Indic-Transcribe Flex / Core (tc) | 32.7 / 33.0 | 17.0 / 17.0 |
| SraVaani Q5_K_M (tc) | 35.1 | 18.1 |
| Zindagi small + VAD (wrn) | 38.9 | 24.0 |
| Whisper large-v3-turbo Q5_0, today's model (wrn) | 43.0 | 29.8 |
| IndicWhisper medium Q8_0 + VAD (wrn) | 43.0 | 29.8 |
| Collabora small / medium / base (wrn) | 43.3 / 53.8 / 62.6 | 31.3 / 38.9 / 50.9 |

- No model gets under about 33 % literal WER on Hinglish. Much of that gap is the MUCS
  convention of writing many English words in Devanagari (inference, from the xWER gap).
- Oriserve's models lead on xWER because they write everything in Roman script. Apex helped
  pick the Hinglish clips during PC work, so its figure may flatter it. Both Oriserve models
  invent words on silence (7–10 words, 7 of 7 clips) and are not eligible.
- Turning timestamps off (`-nt`) helped the Oriserve models on the phone, as on the PC.

### Indic models the lab could not run

Observation, from the conversion reports.

- **adalat-ai koyal-hi-120m 1.0**: blocked. Its pre-encoder is plain `striding` ×4, and the
  pinned transcribe.cpp implements only FastConformer `dw_striding` ×8. Needs a runtime change.
- **AI4Bharat IndicConformer** (Hindi and 600M multilingual): blocked, same runtime gap plus
  language masks; the multilingual model is ONNX-only.
- **Indic-Transcribe Flex mixed and Roman modes**: the pinned runtime's canary2 prompt has no
  romanized slot. Re-pointing slot ids in GGUF metadata gave mixed-script and Roman output on
  the PC (not published, not run on the phone); a proper fix is a transcribe.cpp patch. Each
  extra mode as its own GGUF would cost about 1 GB on the phone.
- Flex and Core Q8_0 (1,410 MB) were over the size budget; only Q5_K_M ran.

## 5. Silence

Observation, phone. What each model wrote on the seven non-speech clips.

| Model (runtime) | Words (hits) | What it wrote |
|---|---|---|
| Parakeet family, Nemotron 3.5, SraVaani, Moonshine base/streaming, Canary 180M, all whisper.rn Whisper multilingual tiny–medium, IndicWhisper + VAD, Zindagi | 0 | nothing |
| Whisper large-v3-turbo Q5_0, today's model (wrn) | 4 (2) | "Thank you." on both digital silences; "." elsewhere |
| Whisper large-v3-turbo Q8_0 (tc) and large-v3 Q5_0 (wrn) | 4 (2) | "Thank you." on both digital silences; large-v3 also "♪♪" on street |
| Indic-Transcribe Flex (tc) | 15 (7) | "REDACTED" on five clips; "Now I m going to do the screen" on 6 s silence; "Okay Ma'am" on hum |
| Indic-Transcribe Core (tc) | 44 (7) | "Right now" (three clips), "No, no", "Let me tell you what I mean", and longer invented English sentences |
| Qwen3-ASR 0.6B (tc) | 7 (7) | "The." on every clip |
| SenseVoice small (tc) | 7 (7) | "The." (one "I.") |
| Granite Speech 470M (tc) | 10 (6) | "thank you" / "thank" / "the" |
| Moonshine tiny (tc) | 6 (6) | "You" (and "♪" on hum) |
| transcribe.cpp Whisper medium | 5 (3) | "you" on both digital silences, "Thanks for watching!" on street |
| Canary 1B flash (tc) | 84 (2) | invented English sentences on both digital silences |
| Oriserve Swift `-nt` (wrn) | 7 (7) | "you", "Hello.", "uhh" |
| Oriserve Apex (wrn) | 10 (7) | ".KKa. R R.a." on 6 s silence and "nan" on the rest |
| Collabora Hindi base / small / medium (wrn) | 40 / 143 / 147 | long invented Hindi text, and `<Noise/>` / `<babble/>` tags |

Turbo's "Thank you." is the known Whisper habit on silence; Core's invented phrases differ from
clip to clip, and Flex's "REDACTED" looks like a placeholder from its training data (inference).

## 6. Speed

Observation. `speed_median.py`: three repeated runs per finalist in the speed session, RTF over
the speech clips only (silence decodes differently), median cold load. "s per audio min" is 60 ×
median RTF and excludes load. These RTFs differ from the scoreboard's, which count every clip
that ran.

| Model (runtime) | Runs | Median RTF (min–max) | s per audio min | Load ms | Thermal statuses seen |
|---|---|---|---|---|---|
| Moonshine base Q8_0 (tc) | 3 | 0.122 (0.099–0.123) | 7.3 | 46 | 1 |
| Parakeet TDT 0.6B v2 Q8_0 (tc) | 3 | 0.247 (0.245–0.259) | 14.8 | 271 | 0, 1, 2 |
| Parakeet TDT 0.6B v3 Q8_0 (wrn) | 3 | 0.248 (0.247–0.253) | 14.9 | 525 | 0, 1 |
| Parakeet Ultra Q8_0 (tc) | 3 | 0.253 (0.249–0.305) | 15.2 | 301 | 1, 2, 3 |
| Parakeet TDT 0.6B v3 Q8_0 (tc) | 3 | 0.260 (0.245–0.272) | 15.6 | 309 | 1, 2, 3 |
| Parakeet unified en 0.6B Q8_0 (tc) | 3 | 0.270 (0.251–0.287) | 16.2 | 270 | 0, 1, 2, 3 |
| Nemotron 3.5 ASR streaming 0.6B Q8_0 (tc) | 3 | 0.304 (0.301–0.307) | 18.2 | 321 | 1, 2, 3 |
| Parakeet TDT 0.6B v3 Q4_0 (wrn) | 3 | 0.328 (0.313–0.819) | 19.7 | 282 | 0, 1 |
| Whisper small.en Q8_0 (wrn) | 3 | 0.343 (0.339–1.093) | 20.6 | 276 | 1, 2 |
| Whisper large-v3-turbo Q5_0, today's model (wrn) | 3 | 2.750 (2.436–2.954) | 165.0 | 543 | 1, 2, 3, 4 |

- The runs started cool, but several reached status 3, and turbo reached 4. Two finalists show
  one run far slower than the other two (Parakeet v3 Q4_0 0.819, Whisper small.en 1.093). The
  median hides those; a single run would not have.
- The Indic models were not in the speed session. Their scoreboard RTFs (one run each, all
  clips) are SraVaani Q5_K_M 0.24, Q8_0 0.19, Flex 0.57, Core 0.62, IndicWhisper medium Q8_0 +
  VAD 2.59.

**Other phones (inference).** A cross-chip estimate scales the anchor RTF by the ratio of
Geekbench 6 multi-core scores (anchor: 3,244 for this phone) and uses wide planning ranges
(0.65–1.60 × for the Q8 models, 0.60–2.00 × for turbo Q5) because it rests on one calibration
phone. It is an estimate for the setup ranker, not a measurement; the ranker then corrects it
from each phone's own memos (ADR-0058, 2026-12-06 amendment).

## 7. Crashes and hangs

Observation.

- **transcribe.cpp Whisper small Q8_0 hung on `fleurs-hi-27`** in the 2026-12-06 run: the call
  never returned for about 40 minutes while the app stayed alive, and the run ended as
  `timeout`. The same model and clip finished in 3 s on the PC. This is why ADR-0058 requires
  transcribe.cpp's call to be cancellable through its `poll_abort` hook before it ships.
- No other model run ended other than `done` in `outcomes.csv` (one entry, "No lab model files
  to run", was a missing push, re-run 31 minutes later).
- No run ended in an out-of-memory kill: no outcome says so, and the saved logcat captures
  contain no low-memory-killer lines. The highest peaks were Whisper large-v2 Q8_0 (2,999 MiB),
  Indic-Transcribe Core (2,632) and Flex (2,575), all on an 8 GB phone. A lower-memory phone may
  behave differently (inference; not measured).

## 8. What the lab points to

Observation of what fits the ranker's rule on this phone, not a decision. The decisions are
ADR-0058 and ADR-0060.

| Language choice | Best fit on this phone | Why |
|---|---|---|
| English | Parakeet TDT 0.6B v3 Q8_0, either runtime (Parakeet Ultra on transcribe.cpp is 0.3 points better) | 10.5–11.4 % WER, no words on silence, about 15 s of compute per audio minute |
| English, small and fast | Moonshine base Q8_0 (tc) | 16.6 %, 74 MiB file, 7.3 s per audio minute |
| Hindi only | SraVaani 1.0 Q5_K_M (tc) | 7.8 %, clean silence, RTF 0.24, 371 MiB. Core and Flex score 6.4–6.8 % but invent words on silence; IndicWhisper medium is as accurate (7.4 %) but about 10 × slower |
| English and Hindi | Nemotron 3.5 ASR streaming 0.6B Q8_0 (tc) | the only pair under 20 % in both with clean silence besides Zindagi + VAD; combined error 13.0 against 15.7 |
| Hinglish | no model passes; Nemotron 3.5 is the best eligible (33.6 % WER, 15.8 % xWER) | the Roman-script Oriserve models lead on xWER but invent words on silence |
| Today's model | Whisper large-v3-turbo Q5_0 is eligible for nothing | "Thank you." on silence, 35.5 % in Hindi, about 165 s per audio minute |

Inferences:

- Every pair that passes for Hindi runs only on transcribe.cpp, and English is about equally
  good on either runtime. ADR-0058's 2026-12-07 amendment rests on this.
- Script and model are separable: the best Hindi models write Devanagari, so a Latin
  ("Hinglish") preference is served by romanising their output rather than by choosing a
  Roman-script model. ADR-0060's 2026-12-07 amendment takes that route and asks for the
  romanizer to be measured first.
- A silence gate in front of the model would make Flex and Core eligible on accuracy alone;
  that is plan step 5, not a lab result.

## 9. Lab artefacts

All under `tmp/` (gitignored) unless named otherwise. Not kept in git.

| What | Where |
|---|---|
| Harness (phone side) | `apps/mobile/src/ai/setup/labBenchmark.ts`, `labEngines.ts`, `labCatalog.ts`, `vadChunkPlan.ts` (in the repo, lab builds only) |
| Clips and fixtures | `tmp/ai-setup-benchmark/` (`*.wav`, `fixtures.json` with sources, revisions and SHA-256 per clip, `make_silence_clips.py`) |
| Runner | `tmp/ai-setup-benchmark/run-lab.ps1` (heat guard, one model per run), `run-speed.ps1`, `run-session*.ps1` |
| Scoring | `tmp/ai-setup-benchmark/score.py` and `test_score.py`; `speed_median.py` |
| Results | `tmp/ai-setup-benchmark/runs/` (`results-*.json`, `meta-*.json`, `logcat-*.txt`, `outcomes.csv`, `scoreboard.md`, `scoreboard.csv`); speed session in `runs-speed/` |
| Inputs behind the shipped rows (checked in) | [`phone-lab-2026-12-rows.json`](phone-lab-2026-12-rows.json): for every `SPEECH_MEASUREMENTS` row (the five lab rows and, since 2026-12-09, one Nemotron row per production CPU variant), plus SraVaani's lab-10 rows (under `uncataloguedRows` until it was catalogued later on 2026-12-09): each raw run's SHA-256, per-clip compute / audio / load / peak, word edits and silence words, the scorer's and fixtures' SHA-256, the runtime builds, and the derivation rules. Since 2026-12-24 also SraVaani 1.5's and Nemotron's new dotprod rows with their larger clip set, and Hindi word edits in Latin letters for every row; Nemotron's older dotprod row moved to `supersededRows`. `scripts/lib/speech-measurements-extract.test.ts` recomputes the rows from it. Generators (not committed): `tmp/ranker-pairs/make_extract.py`, `tmp/speech-rows-2026-12-23/add_rows.py`. |
| transcribe.cpp lab module | `tmp/transcribe-lab/` (`PIN.txt`, `REPORT.md`, `module/`, `overlay.sh`) |
| UTF-8 diagnosis | `tmp/whisperrn-utf8/REPORT.md`, harness and patch candidates |
| Indic conversions | `tmp/indic-models/tc/REPORT.md` (SraVaani, Indic-Transcribe), `tmp/indic-models/wrn/REPORT.md` (Collabora, Zindagi, Oriserve, Hinglish set) |
| Research notes | `tmp/research/chip-speed-map.md` (+ `.csv`), `indic-asr-models.md`, `indic-model-licences.md` |

Hosted conversions:

| Repository | Visibility | Revision | Holds |
|---|---|---|---|
| `V3SPER/hindi-whisper-ggml` | private | `eaf6bd7` | Hindi Whisper GGML conversions; the licence review names the Zindagi small file here |
| `V3SPER/indicwhisper-hindi-medium-ggml` | public | `e722974` | IndicWhisper Hindi medium GGML |

SraVaani, Indic-Transcribe Flex and Core GGUFs exist only on the lab PC
(`tmp/ai-setup-benchmark/models/transcribecpp/`). Their licences allow hosting with conditions:
MIT for SraVaani; the Indic Open Model License v1.0 for Flex and Core, which needs the notice
"Built with Indic-Transcribe Flex/Core from Bodhan AI / AI4Bharat", the unaltered licence with
each file, and credit to NVIDIA Canary 1B v2 (CC BY 4.0). Details:
`tmp/research/indic-model-licences.md` (not legal advice).

## Production build (lab-10), 2026-12-09

Written 2026-12-09. The production transcribe.cpp module (`apps/mobile/modules/transcribe-cpp`,
plan step 4) measured on the same Nothing Phone (3a) Pro, so the ranker can count rows on the
build the phone actually loads. The § 2 Nemotron row was the lab-only module's
(`TRANSCRIBE_CPP_LAB_BUILD`: dot product and matrix instructions off); it stays as provenance.

**Build.** lab-10 test APK: pin `transcribe.cpp@0.5.2+af4ea6d+ggml.2ca32666`, ggml abort hook
revision 1, wrapper hash `0d8fbe94c46c`, baseline toolchain (NDK 27.1.12297006). One library per
CPU variant; each row names its exact build (`transcribeCppProductionBuild(variant)`):

- armv8: `…+aborthook.1+wrapper.0d8fbe94c46c+armv8-a`
- dotprod: `…+wrapper.0d8fbe94c46c+armv8.2-a.fp16.dotprod` (the auto variant on this chip, so the
  build the phone declares)
- i8mm: `…+wrapper.0d8fbe94c46c+armv8.2-a.fp16.dotprod.i8mm`

**Runs.** Observation. Three rounds, each dotprod → armv8 → i8mm, each variant running Nemotron
3.5 ASR streaming 0.6B Q8_0 then SraVaani 1.0 Q8_0 in a fresh process (18 runs,
`tmp/ai-setup-benchmark/runs-speed-tcpp10/<variant>-<round>/`, started after the session's
`speed-tcpp10.t0`). Every run finished all 34 clips with no error, no skip and no partial decode,
and every row's `libraryVariant` and `runtimeBuild` match the variant asked for. Round 1 is each
variant's scored run; all three rounds are its speed runs. Figures follow the extract's rules
(§ 9): WER per language group from the scored run, speed as compute ÷ audio over speech clips of
15 s or more (median of three runs), load as the median of per-run medians, peak as the scored
run's highest VmHWM (the highest over all three runs in brackets).

| Model | Variant | en WER | hi WER | hi-mixed WER | Silence words | RTF ≥ 15 s (en / hi) | Speech-clip RTF | Load ms | Peak MiB |
|---|---|---|---|---|---|---|---|---|---|
| Nemotron 3.5 Q8_0 | dotprod | 19.2 | 8.8 | 33.6 | 0 / 7 clips | **0.237** (0.228 / 0.252) | 0.235 | 334 | 1,680 (1,758) |
| Nemotron 3.5 Q8_0 | i8mm | 19.2 | 8.8 | 33.6 | 0 | 0.243 (0.240 / 0.247) | 0.253 | 329 | 1,745 (1,767) |
| Nemotron 3.5 Q8_0 | armv8 | 19.2 | 8.8 | 33.6 | 0 | 0.295 (0.292 / 0.297) | 0.301 | 328 | 1,762 (1,779) |
| SraVaani 1.0 Q8_0 | dotprod | 29.7 | 7.8 | 35.4 | 0 | **0.133** (0.137 / 0.122) | 0.135 | 213 | 1,617 (1,617) |
| SraVaani 1.0 Q8_0 | i8mm | 29.4 | 7.8 | 35.4 | 0 | 0.152 (0.155 / 0.145) | 0.163 | 215 | 1,616 (1,617) |
| SraVaani 1.0 Q8_0 | armv8 | 29.4 | 7.8 | 35.4 | 0 | 0.184 (0.189 / 0.185) | 0.188 | 217 | 1,617 (1,617) |

- Accuracy does not depend on the variant: the transcripts give the same WER in all three rounds
  of each variant (SraVaani's English differs by one edit between dotprod and the others).
  Nemotron's figures equal the lab module's (§ 2).
- Nemotron rejected the language hint on every clip (`languageIgnored`), so it decoded with its
  own language detection; the production step does the same with a memo's language.
- Speed: dotprod is about 20 % faster than armv8 for Nemotron and about 28 % for SraVaani. The
  lab module (armv8.2-a+fp16 without dot product) measured Nemotron at 0.298, close to armv8 here.
- "Speech-clip RTF" is compute ÷ audio over every speech clip, the § 6 definition; the ranker uses
  the ≥ 15 s figure.
- Thermal status ranged from 0 to 3; SraVaani on dotprod and armv8 stayed at 2 or below.

**Caveats.** Observation, then inference.

- **i8mm is slower than dotprod on this chip, with a confound.** i8mm always ran last in each
  round, after five model runs, so it ran on a warmer phone. The difference (Nemotron 0.243
  against 0.237, SraVaani 0.152 against 0.133) may be partly heat rather than the instructions;
  a run with the order rotated would settle it. i8mm also compiles tinyBLAS out, which dotprod
  uses for Q8_0 (inference: a plausible cause of its own). *Settled 2026-12-10:* an
  alternating-order run found i8mm slower still, and the build was removed (§ "i8mm A/B").
- **The lab-9 SraVaani hang did not recur.** On lab-9, SraVaani on armv8 hit the lab's 388 s clip
  limit on `fleurs-hi-multi-window`. In the three lab-10 armv8 runs that clip took 7.5, 8.4 and
  8.2 s (41 s of audio), and nothing else came near the limit. Three runs do not prove the hang is
  gone.

*Update, later on 2026-12-09:* SraVaani was hosted (`V3SPER/sravaani-1.0-gguf`, private for now) and catalogued as `tc-sravaani-1.0-q8_0`; its three rows moved into `SPEECH_MEASUREMENTS`, so Hindi alone now picks SraVaani in every slot (dotprod 7.5 s/min, armv8 11.3, i8mm 8.9; 7.8 %), and English and English + Hindi are unchanged (its 29.7 % English is over the cap). The paragraph and table below are as written before that.

**What the ranker does with it.** `SPEECH_MEASUREMENTS` gains one Nemotron row per variant
(`packages/shared/src/speech-setup.ts`); SraVaani has no catalog candidate (its GGUF is a local
conversion, not hosted), so its rows are recorded in the extract only (`uncataloguedRows`) and
nothing ranks them. Picks on this phone's declared build (dotprod), asserted in
`speech-setup.test.ts` ("lab-10 rows"); budgets 20 / 60 / 180 s per audio minute including load,
20 % cap per language, geometric mean, silence filter:

| Languages | Fast | Balanced | Accurate |
|---|---|---|---|
| English | Parakeet TDT 0.6B v3 (whisper.rn), 15.6 s/min, 11.4 % | Whisper small, 30.0 s/min, 13.1 % | Whisper small (shares Balanced's) |
| Hindi | Nemotron 3.5 (shares Balanced's) | Nemotron 3.5, 15.5 s/min, 8.8 % | Nemotron 3.5 (shares Balanced's) |
| English + Hindi | Nemotron 3.5 (shares Balanced's) | Nemotron 3.5, 14.7 s/min, 13.0 % (√(19.2 × 8.8)) | Nemotron 3.5 (shares Balanced's) |

English is unchanged: Nemotron is eligible (19.2 % is under the cap) but costs more than Whisper
small for Balanced, and for Fast (the most accurate model quicker than Balanced) Parakeet's 11.4 %
beats its 19.2 %, although Nemotron is the quicker of the two. armv8 and i8mm phones get the same models with
their own waits (Hindi 18.1 and 15.1 s/min). Hindi has no model quicker or more accurate than
Nemotron within budget, so Fast and Accurate share it and say so. Nothing here ran through a real
setup flow on the phone.

## Language-hint A/B (lab-11), 2026-12-10

Written 2026-12-10. Does sending transcribe.cpp the memo's language, in the spelling the GGUF
lists in `general.languages` (`native`), change Nemotron's accuracy compared with sending nothing
(`none`)? Observation, from the lab-11 test APK on the same Nothing Phone (3a) Pro, Nemotron 3.5
ASR streaming 0.6B Q8_0 on the dotprod variant, `run-lab.ps1 -Hint native` against `-Hint none`.
The figures are as reported by the run's operator; the run files are under
`tmp/ai-setup-benchmark/` (gitignored).

| Hint mode | en WER | hi WER | hi-mixed WER |
|---|---|---|---|
| `native` (`en-US` / `hi-IN` sent) | 19.2 | 8.8 | 34.5 |
| `none` (no language sent) | 19.2 | 8.8 | 33.6 |

- English and Hindi are identical; Hinglish is 0.9 points worse with the hint.
- **Decision:** Nemotron keeps `languageHint: { default: 'none' }`; SraVaani keeps `'native'`
  (its lab-10 rows were measured with the language accepted, and no difference was found to act
  on). Recorded in ADR-0058 (amendment of 2026-12-10).
- The § "Production build (lab-10)" note that "the production step does the same with a memo's
  language" is superseded: since the hint setting, production sends Nemotron no language at all.
- A row counts only for the hint mode it was measured with; the extract test checks each
  production row's label against what its clips ran with (`hintSent` / `languageIgnored`).

## i8mm A/B (lab-11), 2026-12-10

Written 2026-12-10. Is the i8mm variant really slower than dotprod, or did it only look slower
because it always ran last (§ "Production build (lab-10)", caveats)? Observation, from the lab-11
test APK on the same Nothing Phone (3a) Pro (SM7635), Nemotron 3.5 ASR streaming 0.6B Q8_0 and
SraVaani 1.0 Q8_0, `run-lab.ps1 -Variant`, each model in a fresh process.

**Method.** Six steps in alternating order, so neither variant always runs on the warmer phone:
i8mm, dotprod, dotprod, i8mm, i8mm, dotprod (`tmp/ai-setup-benchmark/runs-i8mm-ab/1-i8mm` …
`6-dotprod`, gitignored). Step 6's SraVaani never ran (adb dropped). Speed is the extract's rule
(§ 9): compute ÷ audio over speech clips of 15 s or more, median over runs. Nemotron's dotprod
figure pools the three dotprod steps with the hint A/B runs (§ "Language-hint A/B"), all on
dotprod. Word error is from scored copies (`tmp/ai-setup-benchmark/i8mm-scored/{i8mm,dotprod}.md`).

| Model | Variant | Runs | RTF ≥ 15 s | en WER | hi WER | hi-mixed WER |
|---|---|---|---|---|---|---|
| Nemotron 3.5 Q8_0 | dotprod | 9 | **0.224** | 19.2 | 8.8 | 33.6 |
| Nemotron 3.5 Q8_0 | i8mm | 3 | 0.251 (about 12 % slower) | 19.2 | 8.8 | 33.6 |
| SraVaani 1.0 Q8_0 | dotprod | 2 | **0.126** | 29.7 | 7.8 | 35.4 |
| SraVaani 1.0 Q8_0 | i8mm | 3 | 0.153 (about 21 % slower) | 29.4 | 7.8 | 35.4 |

- With the order alternated, i8mm is still slower for both models, by more than in lab-10's fixed
  order. Heat was not the cause. Inference: i8mm builds compile tinyBLAS out (ggml-cpu.c drops
  `GGML_USE_LLAMAFILE` under `__ARM_FEATURE_MATMUL_INT8`), and dotprod uses tinyBLAS for Q8_0.
- Accuracy is the same. SraVaani's English differs by one word (29.4 against 29.7), as in lab-10.
- **Decision (the user, 2026-12-10):** the i8mm build is removed from the app. Auto already
  picked dotprod, so i8mm loaded only on a lab request; dropping
  `libtranscribecpp_v82_dotprod_i8mm.so` saves about 3.3 MB of APK. Its lab-10 rows leave
  `SPEECH_MEASUREMENTS` and stay in the extract as history. The armv8 and dotprod libraries of
  the rebuilt APK are byte-identical to lab-10's, so their rows keep counting. Recorded in
  ADR-0058 (amendment of 2026-12-10).

## SraVaani 1.5 against Nemotron, 2026-12-24

Written 2026-12-24. Which model should write Hindi, and English beside it, on the phone? Observation,
from a lab APK of the app's own v0.40 sources on the same Nothing Phone (3a) Pro, on 2026-12-23 and 24.

**Method.** SraVaani 1.5 Q8_0 (our conversion, `V3SPER/sravaani-1.5-gguf`) and Nemotron 3.5 ASR
streaming 0.6B Q8_0 on the production transcribe.cpp module, dotprod build, no language hint, each run in
a fresh process.

- **Short set** (the lab's 34 clips): three rounds for SraVaani, one for Nemotron. American English, speech on
  silence, load, speed and memory come from it.
- **Larger set**, for word error only: 105 FLEURS Hindi clips and 100 CMU ARCTIC clips by four Indian speakers
  of English. Every 4th clip of each set, a rule fixed before any run.
- A clip over 30 s was cut into pieces of at most 20 s, as the app cuts a memo. SraVaani's first two rounds were
  made while the limit was still 20 s; their clips over 20 s were run again under the final rule.
- Hindi is counted in Latin letters, after the app's own converter (`shownText`) on both the reference and the
  transcript. The Devanagari count is given beside it. Both models were scored in one pass by the same code.
- The engine libraries have the same instructions as lab-10's. They are not byte-identical, because the
  build folder's name is compiled in as text.

| | SraVaani 1.5 | Nemotron 3.5 |
|---|---|---|
| Hindi, 105 clips, Latin letters | **8.2 %** | 10.8 % |
| The same clips, Devanagari | 13.6 % | **11.0 %** |
| Indian-accented English, 100 clips | **6.2 %** | 11.1 % |
| American English, 10 clips | 30.0 % | **19.5 %** |
| Words written on 7 clips without speech | 0 | 0 |
| Seconds per minute of Hindi, load included | **9.0** | 15.0 |
| Peak memory | **1.5 GB** | 1.7 GB |

**The same clips compared** (SraVaani minus Nemotron, 5,000 resamples of the clips; a minus means SraVaani is better):

| | Difference in points | 95 % interval | Clips better / worse / equal |
|---|---|---|---|
| Hindi, Latin letters | -2.6 | -4.2 to -1.0 | 47 / 25 / 33 |
| Hindi, Devanagari | +2.6 | +0.5 to +4.6 | 23 / 48 / 34 |
| Indian-accented English | -4.9 | -9.9 to -0.6 | 23 / 22 / 55 |

- **Hindi: better as the app shows it by default.** In Devanagari the order turns round, because SraVaani writes
  English words in Latin letters where the FLEURS references spell them in Devanagari.
- **Indian-accented English: better, but mostly because of one speaker.** Words wrong per speaker, SraVaani / Nemotron:
  aup 10.0 / 5.5, axb 7.2 / 7.2, gka 5.7 / 9.2, slp 1.9 / 23.1. About as many clips got worse as better.
  Without speaker slp the two are level (7.6 % and 7.3 %), and English and Hindi together still favours SraVaani
  (7.9 % against 8.9 %). The interval above treats clips as independent, although they come from four people.
- **English and Hindi together** (geometric mean, as setup ranks): 7.1 % against 10.9 %.
- **American English:** SraVaani 1.5 is over setup's 20 % limit, so it is never picked for English alone.
- **Where they tie:** on five Hindi tutorials by single speakers (MUCS, 30 minutes, on the PC, Latin letters)
  SraVaani 1.5 had 18.0 % of words wrong and Nemotron 17.2 %.
- **On the PC** SraVaani also leads on Hindi with noise (`docs/plans/v0.40-hindi-model-on-the-desktop.md`).
- **Against SraVaani 1.0** there is no lead: on the nine short-set Hindi clips on this phone 1.0 had 7.4 % wrong and 1.5
  8.8 % (1.0's clips over 30 s ran whole), and on 80 clean Hindi clips on the PC 8.6 % and 9.6 %. Both differences
  could be chance. The app therefore calls 1.5 newer than 1.0, not better.

**Heat.** Highest Android thermal status seen in each run (0 none, 3 severe), polled every few seconds:

| Run | Highest status |
|---|---|
| SraVaani, short set, round 1 | 1 |
| SraVaani, short set, round 2 | 2 |
| SraVaani, short set, round 3 | 3 |
| SraVaani, larger set | 2 |
| Nemotron, short set | 2 |
| Nemotron, larger set | 3 |

Speed is computed as for every row: compute ÷ audio over the speech clips of 15 s or more, then the median over rounds. No
clip was left out for heat. The clips it reads ended at status 0 to 2 (SraVaani) and 1 (Nemotron); status 3 in
round 3 came on other clips. Nemotron's speed rests on one round of
four Hindi clips and is probably a little slow: the 20 long clips of its larger set, a hotter run, give about 12.7 s per minute
of Hindi instead of 15.0. SraVaani gives about 9 s on both.

**Not measured yet: the armv8 build.** SraVaani 1.5 has its three short rounds there (30 % wrong in American English, no words on
silence, about 12 s per minute of Hindi) but not the larger set, and Nemotron has nothing new. So SraVaani 1.5 has no armv8 row,
and phones that load that build are offered what they were before.

**Decision (the user, 2026-12-23):** SraVaani 1.5 whenever Hindi is chosen (ADR-0058, amendment of 2026-12-24).

| Languages chosen, dotprod build | Before (Fast / Balanced / Accurate) | Now |
|---|---|---|
| Hindi | SraVaani 1.0 / the same / the same | SraVaani 1.5 / the same / the same |
| English and Hindi | Nemotron 3.5 / the same / the same | SraVaani 1.5 / the same / the same |
| English | Parakeet v3 / Whisper small / Whisper small | Parakeet TDT 0.6B v3 / Whisper small / Whisper small |

A phone model nobody measured gets the same change for Hindi and for English and Hindi, when it loads the dotprod build.

**Left for a later version (the user, 2026-12-24): Spanish, French, German, Portuguese and Italian.** Setup has no model
for them on the phone, because none was measured. One run was made before that decision: Parakeet TDT 0.6B v3, 40
FLEURS test clips per language, 2026-12-23, highest thermal status 3. It is not in the row file and ranks nothing.

| | es | fr | de | pt | it |
|---|---|---|---|---|---|
| Words wrong | 4.4 % | 3.6 % | 4.6 % | 5.1 % | 3.9 % |
| Seconds of compute per minute of audio | 14.8 | 15.5 | 14.8 | 14.5 | 14.7 |

Peak memory was 1.2 GB. The raw run and the clip list are in the lab's scratch folder
(`tmp/device-run-9/runs/parakeet-languages`, gitignored).

**Not checked:** other phones, a memo recorded with the microphone, and how Parakeet's memory grows on a long memo
(whisper.rn decodes it in one pass).
