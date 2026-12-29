# Chat-model lab: which on-device model could answer questions

A benchmark in the "Tesseract Test" app that asks small text models invented questions over
invented notes, and has them draft memo titles. It measures quality, speed and memory on the real
phone. It decides nothing by itself, and nothing in the app uses these models.

- Phone side: `apps/mobile/src/ai/setup/labChat*.ts`, shown in Diagnostics.
- Scoring: `scripts/chat-model-lab.ts`, on the PC. The phone never grades itself.
- It exists only in a bundle built with `EXPO_PUBLIC_TESSERACT_LAB=1` **and** installed under an
  app id that ends in `.test`. A release build has neither.

**Read the phone safety rules in [`paired-test-runs.md`](paired-test-runs.md) first.** The phone is
in daily use: check that nobody is using it, and stop if it locks or another app comes to the
front. The commands below send no taps.

## Models

All are public on Hugging Face. Download on the PC, and only what the run needs.

| `only=` id | File | Bytes | sha256 |
|---|---|---|---|
| `qwen3.5-2b-q4_k_m` | [`Qwen3.5-2B-Q4_K_M.gguf`](https://huggingface.co/unsloth/Qwen3.5-2B-GGUF/resolve/f6d5376be1edb4d416d56da11e5397a961aca8ae/Qwen3.5-2B-Q4_K_M.gguf) | 1,280,835,840 | `aaf42c8b7c3cab2bf3d69c355048d4a0ee9973d48f16c731c0520ee914699223` |
| `qwen3.5-2b-q4_0` | [`Qwen3.5-2B-Q4_0.gguf`](https://huggingface.co/unsloth/Qwen3.5-2B-GGUF/resolve/f6d5376be1edb4d416d56da11e5397a961aca8ae/Qwen3.5-2B-Q4_0.gguf) | 1,214,873,856 | `cd70221bebaee0503e0f6717e174250cd7825aa88438b3aabec9ad55731d9bb1` |
| `qwen3.5-0.8b-q4_k_m` | [`Qwen3.5-0.8B-Q4_K_M.gguf`](https://huggingface.co/unsloth/Qwen3.5-0.8B-GGUF/resolve/6ab461498e2023f6e3c1baea90a8f0fe38ab64d0/Qwen3.5-0.8B-Q4_K_M.gguf) | 532,517,120 | `bd258782e35f7f458f8aced1adc053e6e92e89bc735ba3be89d38a06121dc517` |
| `qwen3-1.7b-q8_0` (today's title model) | [`Qwen3-1.7B-Q8_0.gguf`](https://huggingface.co/Qwen/Qwen3-1.7B-GGUF/resolve/90862c4b9d2787eaed51d12237eafdfe7c5f6077/Qwen3-1.7B-Q8_0.gguf) | 1,834,426,016 | `061b54daade076b5d3362dac252678d17da8c68f07560be70818cace6590cb1a` |

If the test app already installed the title model itself, that copy is used and there is nothing to
push.

**Order:** the 2B Q4_K_M first, then the 2B Q4_0, then the title model for comparison. Run the 0.8B
only if the 2B is too slow or too big.

## What it needs

- **Storage on the phone:** the size of each pushed file. One at a time needs at most 1.9 GB free;
  all four need 4.9 GB.
- **Memory:** about 1.4–1.9 GB for the 2B, 0.65–1.0 GB for the 0.8B (estimates). Close other apps.
  The run waits when Android reports low memory, and ends after two minutes of it.
- **Battery and screen:** over 50 %, not hot, not on a charger if heat matters, screen on. The app
  must stay in front; Android can freeze it in the background.
- **Time, estimated, not measured:** `repeat=2` with the full prompt is 40 replies, about
  20–30 minutes for the 2B; the short prompt about 5–10 minutes. The first run tells the truth.

## Build

The lab flag must be set when the bundle is built. Follow the phone recipe in
[`paired-test-runs.md`](paired-test-runs.md) (WSL, test identity), with
`export EXPO_PUBLIC_TESSERACT_LAB=1` in the shell that runs gradle. Settings → About → Diagnostics
then shows "Lab chat models". If it does not, the flag or the app id is missing.

## Run

Git Bash. `MSYS_NO_PATHCONV=1` stops it rewriting the phone's paths.

```bash
export MSYS_NO_PATHCONV=1
PKG=com.v3sper.tesseract.test
LAB=/sdcard/Android/data/$PKG/files/lab
MODEL=Qwen3.5-2B-Q4_K_M.gguf

# 1. The test app is installed, and there is room.
adb devices
adb shell pm path $PKG
adb shell df -h /sdcard

# 2. Push one model, then compare the hash with the table. Open Diagnostics in the test app once
#    before this, so the app creates the folder itself.
adb shell ls $LAB
adb push "$MODEL" $LAB/
adb shell sha256sum $LAB/$MODEL

# 3. Start in a fresh process. -n names the test app, so the link cannot open the real one.
adb shell am force-stop $PKG
adb shell "am start -W -n $PKG/com.v3sper.tesseract.MainActivity -a android.intent.action.VIEW -d 'tesseract://diagnostics?run=chat&only=qwen3.5-2b-q4_k_m&prompt=full&repeat=2'"

# 4. Watch. The run ends with "chat-bench: done:" or "chat-bench: stopped:".
adb logcat -s TesseractShare | grep chat-bench

# 5. Fetch the results. Each run writes its own file and never replaces an earlier one.
adb shell ls -l $LAB
adb pull $LAB/chat-results-<number>.json tmp/
```

Check three lines early in the log before leaving it to run:

- `loaded in … ms; thinking off in the prompt: yes`. If it says `NO`, stop: the answers would hold
  thinking.
- the first reply's token count is near 1,200 (full) or 300 (short);
- the first reply has no `FAILED`.

Link parameters:

| Parameter | Values | Without it |
|---|---|---|
| `only` | an id from the table | every model whose file is in the folder, one after another |
| `prompt` | `full` (about 1,200 tokens), `short` (about 300) | `full` |
| `repeat` | 1–10 passes over the 15 questions | 1 |

An unknown value is shown on screen and starts nothing. The app must be force-stopped before each
new link. `repeat=2` is the least that can pass: the bars ask for two passes with the notes in
another order, and 30 warm replies for the p95. Titles run once per model, with the full prompt
only.

A second useful run is `prompt=short&repeat=2`: the same questions over short excerpts of the
notes, which shows how close a small prompt gets to the 3-second target.

"Cold" in the results means the first reply after the load, in a fresh process. The file itself may
still be in Android's cache from the push or the hash check, so the first load after a reboot can be
slower than recorded.

## Stop

- **Stop** on the Diagnostics screen ends the reply being written, frees the model and keeps the
  finished replies in the results file. While a prompt is being read, it can take several seconds.
- `adb shell am force-stop com.v3sper.tesseract.test` ends it at once. The finished replies are kept.

The transcription queue of the test app waits while the benchmark runs and resumes after it.

## Score

```bash
bun scripts/chat-model-lab.ts tmp/chat-results-<number>.json
bun scripts/chat-model-lab.ts tmp/chat-results-<number>.json --answers   # every reply
```

It prints the right answers per language, the exact "not found" replies, the timings, and one line
per bar: PASS, FAIL, or `-` when the run cannot show it (too few passes, or titles in a short run).

**A pass still needs a person.** The rules check values, units, script, cited notes, visible
thinking and numbers no note gave. They cannot see a wrong claim made in words, or a title that
names the subject and gets the point wrong. Read the replies with `--answers` before calling a model
good, and compare the titles with the title model's own.

Not covered by the run: memory as PSS (it records resident memory, which counts more), low-memory
kills (after an unexplained end run
`adb shell dumpsys activity exit-info com.v3sper.tesseract.test`), a warm model after speech,
background and foreground, and real search. Record what was run in
`docs/records/mobile_test.md`.

## Clean up

The models and results stay on the phone until the user says they can go. Only then, one file at a
time:

```bash
adb shell rm /sdcard/Android/data/com.v3sper.tesseract.test/files/lab/<file>
```

Uninstalling the test app deletes the whole folder, results included, so pull them first.
