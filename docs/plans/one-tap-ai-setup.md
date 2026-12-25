# One-tap AI setup

**Goal.** Let a user pick how they want offline transcription to run and continue onboarding.
Tesseract checks the phone, picks a compatible model, and queues only the files the device needs.
Use the same setup action on Windows for the desktop model bundle.

**Status (2026-12-09).** Top priority, phase v0.37. Ship the Android slider and one-tap setup in
the same release as the Windows setup action. Test iPhone support after the Apple builds are
available. macOS needs a verified runtime installer before it can offer the desktop bundle; that is planned in
[macos-port.md](macos-port.md) step 3. Since 2026-12-09
the production transcribe.cpp build is measured on the lab phone (lab-10), so English + Hindi
setups pick Nemotron 3.5 there and, since SraVaani 1.0 was hosted and catalogued the same day,
Hindi-only setups pick SraVaani; nothing has been checked on a real setup flow yet. SraVaani's
repo (`V3SPER/sravaani-1.0-gguf`) is public since 2026-12-09 (the user's decision; the copyright
line stays "Copyright (c) 2026 ARTPARK-IISc" with an explanatory note), and the release preflight
checks every pinned download URL anonymously (`bun run downloads:check`).

- **Built, not yet checked on a phone:** the shared catalog and installer, the resolver and
  speech slots, the ranker, the language picker with per-memo languages sent to the desktop
  (ADR-0060), the whisper.rn UTF-8 repair, and learning speed from the phone's own memos
  ("Choose the model" step 6, passed four independent reviews). `docs/records/mobile_test.md` § v0.37 lists the
  phone checks.
- **Measured:** about 65 speech models on the Nothing Phone (3a) Pro under whisper.rn and
  transcribe.cpp, in English, Hindi, Hinglish and seven kinds of silence
  ([phone lab record](../research/voice-transcription/PHONE_LAB_2026_12.md)). No lower-memory
  phone yet.
- **Decided:** ship both runtimes and rank (runtime, model) pairs (ADR-0058, 2026-12-07); the user
  picks Devanagari or Latin for Hindi (ADR-0060, 2026-12-07); setup offers, never forces, a
  better model once the phone's memos show its real speed (ADR-0058, 2026-12-06); transcribe.cpp
  ships in v0.37 (2026-12-07); English Balanced stays Whisper small until Parakeet has per-line
  timings from pause-cut lines, which the lab tests first (2026-12-07); transcribe.cpp's language
  hint is a per-candidate setting (`languageHint`: the memo's language in the GGUF's own
  `general.languages` spelling, or none) that measurements count only for, and the phone A/B of
  2026-12-10 keeps Nemotron at none (same English and Hindi error, slightly worse Hinglish) and
  SraVaani at native (ADR-0058, 2026-12-10).
- **Next:** implementation order step 3 (load the measurements into the ranker, route inference by
  runtime), then step 4 (ship transcribe.cpp), step 5 (silence gate) and step 6 (Hindi script).

## Onboarding

- **Android.** After pairing, offer a three-stop slider with Fast, Balanced, and Accurate.
  Default to Balanced. Explain the trade-off in one line. Continue starts the device check
  off the UI thread and advances onboarding. Skip leaves setup available in Settings.
- **Download.** Show the chosen capabilities and remaining download size in setup status.
  Queue the selected files under the existing Wi-Fi preference. Install transcription first
  when the current mode calls for transcribing on the phone. Downloads follow the mode the
  phone has stored and never wait for the desktop to be reachable (decided 2026-12-05): a phone
  away from home still sets up on Wi-Fi. If the desktop later reports Desktop mode, the queue
  is rebuilt and the transfer stops, keeping its partial file for a switch back. Include titles and summaries
  when the device can run them. Capture remains usable while models are missing or downloading.
- **Windows.** Offer Set up AI after the Vault and AI folder are chosen. Use the same installer
  in first run and Settings. Start with the existing recommended slot defaults and required
  runtimes. Keep text and image embedding models pinned to the Vault's existing vector space.
  Text chunking is part of indexing and needs no separate download.

## Choose the model

1. Read the chip, total RAM, current memory pressure, and free space where models will be stored.
   Use total RAM and measured model memory to judge fit. Treat current pressure as a reason to
   defer work, since it can change during onboarding. Detect the speech runtime and rank for
   the languages the user chose in setup
   ([ADR-0060](../adr/0060-the-user-chooses-the-phones-speech-languages.md)).
   [Android chip API](https://developer.android.com/reference/android/os/Build#SOC_MODEL)
   · [Android memory API](https://developer.android.com/reference/android/app/ActivityManager.MemoryInfo)
2. Look up measured speed and peak memory for the device or a tested hardware class. Keep the
   catalog local so setup can make a recommendation offline. Filter by runtime compatibility,
   language coverage, memory headroom, and disk space including staging files. For an unknown
   device, offer only a conservative choice with enough evidence to establish fit. If no model
   qualifies, show why and keep capture available.
3. Apply the slider to the eligible speech models. **Fast** picks the lowest predicted latency
   among models that pass the accuracy floor. **Balanced** picks the most accurate model within
   the latency budget. **Accurate** picks the most accurate eligible model. Derive the floor and
   budget from device and memo tests. When no model meets the Balanced budget, show the fastest
   model that passes the quality floor and explain the expected wait. Reuse an already installed
   model as the tiebreaker.
   **As built (v0.37, 2026-12-07; `packages/shared/src/speech-setup.ts`).** Candidates are
   (runtime, model) pairs (`runtime`, `kind`); measurements count only on the exact runtime
   build. The shipping catalog adds Parakeet TDT 0.6B v3 Q8_0 on whisper.rn and Nemotron 3.5
   ASR 0.6B Q8_0 on transcribe.cpp; `SPEECH_MEASUREMENTS` holds the five December 2026 lab rows
   for the catalog (turbo, small, base, Parakeet, Nemotron) with their run files. The phone build
   declares whisper.rn only, so Nemotron is filtered with a reason and Hindi says it needs
   transcribe.cpp. On the measured phone, English gives Fast → Parakeet, Balanced and Accurate →
   Whisper small (Parakeet's missing per-line timings cost it 5 points); turbo is never picked
   (words on silence). SraVaani 1.0 is not in the catalog: its GGUF is a local conversion, not
   yet hosted (pending hosting). Report: `tmp/ranker-pairs/REPORT.md`.
   *Review fixes (2026-12-07).* Wait is ranked on the cohort self-tuning measures: speech clips
   of 15 s or more, per language where measured (mean over the chosen languages), so small is
   about 30 s per English minute; the English picks are unchanged. A row counts only on its exact
   runtime build (whisper.rn version + patch hash; transcribe.cpp commit + CPU flags), declared
   by the phone build. A memo is only transcribed by a model covering its capture languages;
   otherwise it waits (Phone mode, with the reason on the bubble) or is handed to the desktop
   (Both mode). A choice no model fits is stored with its reason and shown on Continue, in
   Settings and after a relaunch. The step deadline stops the native model job and blocks every
   later write. The lab inputs are checked in as
   `docs/research/voice-transcription/phone-lab-2026-12-rows.json`.
   **Ranking rules (decided 2026-12-05).** Follow T3 Code's three roles, with phone budgets.
   Error is the geometric mean of word error across the user's chosen languages
   ([ADR-0060](../adr/0060-the-user-chooses-the-phones-speech-languages.md)); a model above
   20% in any chosen language is not eligible. Wait is measured on the phone as seconds per
   minute of audio. Balanced (T3's "recommended") takes the lowest cost, error plus a wait
   penalty past a free allowance, among models within about 60 s per audio minute. Fast takes
   the most accurate model quicker than Balanced within about 20 s per minute. Accurate takes
   the most accurate model better than Balanced within about 3 minutes per minute. A model
   without per-line timings stays eligible but takes a cost penalty, and setup says
   tap-to-play won't work with it. Hard filters come first: memory headroom from the measured
   peak, no words invented on silence, and every chosen language supported. The exact
   allowance, penalty weights and budgets are tuned from the lab results.
4. Ask which languages the user speaks during setup (English preselected). When Hindi is chosen,
   also ask its script: Latin ("Hinglish", the default) or Devanagari (ADR-0060, 2026-12-07).
   Models keep writing Hindi in Devanagari and a romanizer converts the transcript for Latin, so
   the script never narrows the model choice (implementation order step 6).
5. Consider a CPU test for unfamiliar chips after the hardware lookup is working. Run a small
   fixed workload on one background thread. Start with a proposed 250 ms wall-clock cap and
   skip it during thermal throttling, memory pressure, or active capture. The check loads no
   model weights. Ship it only if it improves speed estimates on phones held out of calibration.
   Use it for a rough CPU speed estimate. Take accuracy and model memory requirements from the
   lab results. [Android thermal API](https://developer.android.com/reference/android/os/PowerManager#getCurrentThermalStatus())
6. **Learn the phone's real speed from its own memos (decided 2026-12-06).** Accuracy, memory
   and silence behaviour carry over between phones; speed does not, and the lab measures few
   phones. Setup's first choice uses the measured device or hardware class, else a conservative
   pick. The app already times every transcription; after a few ordinary memos it compares the
   measured seconds per audio minute with the estimate. When a different model then fits the
   user's slider position, setup **offers** the switch and the user taps to apply it (download,
   trial, promote as for any setup change). It never switches on its own and never runs a
   benchmark for this. Setup labels each expected wait by its source: measured on this phone
   model, estimated from similar phones, or measured from this phone's memos. Cross-chip
   estimates start from public CPU benchmark scores scaled from the measured phone
   (`tmp/research/chip-speed-map.md`), then a borrowed second phone checks them.
   **Rules as built (v0.37, 2026-12-07; `apps/mobile/src/ai/setup/speedTuning.ts`,
   `correctForObservedSpeed` in `packages/shared/src/speech-setup.ts`).** These are starting
   points, tuned like the ranking budgets once real phones report.
   - *Which memos count.* Transcriptions of the active model from the timing log (newest ten,
     one per memo) with the full 30 s window and at least 15 s of audio, because the lab's
     `computeRtfFull` is a full-window figure and a short window computes faster per second.
     Trial loads and the fallback run after a failed trial are marked in the log and skipped,
     as is any run that ended at moderate or worse thermal throttling. Lab benchmark runs never
     reach the log. Speeds are learned per language set: each timing records the memo's capture
     languages, and only memos decoded in exactly the chosen set count (one forced language and
     several detected are different work). A timing without the field reads as English, like a
     memo with NULL `speech_languages`.
   - *The measurement.* At least three such memos; the median load and the median compute per
     audio second, separately. Wait = load + compute × 60, as in the ranker.
   - *The correction.* One factor: measured wait ÷ estimated wait for the active model. The
     estimate is the lab run on this phone's class, else the run of that model on the class
     whose speed is closest to the memos ("estimated from similar phones"). Every candidate
     measured on that reference class has its load and compute multiplied by the factor; a
     model with its own memos (say, the one used before a switch) keeps its measured figure. Only
     waits change: whether a model qualifies (passes, peak memory, error, silence) stays what
     the lab recorded on this phone's own class when there is such a row. The ranker then runs
     unchanged with the user's slider and languages. Candidates not measured on the reference
     class are left out rather than guessed at.
   - *When it offers.* No download or trial of a speech model in flight; the corrected ranking
     names a different model that has not failed to load here; and, when the estimate was this
     phone class's own lab run, the measured wait is outside 0.75–1.25 times the estimate
     (±25%, endpoints inside; memo-to-memo noise), unless another model's own memos are in the
     re-run *and* that model passes the eligibility filters. An estimate from another class needs
     no margin: that first choice ignored the slider for want of a speed.
   - *Declining.* "Keep …" stores the declined model, factor and newest memo in the setup record.
     It is not offered again until setup is applied again, or three new memos have arrived
     *and* they name another model or move the factor outside 0.75–1.25 times the declined one.
   - *Applying.* "Switch to X" and "Keep …" act on the offer the tapped card was rendered
     from, never on the store's current one. Switch carries that offer's identity (X, the model
     in use, slider, languages, the selection it was worked out for) into setup's serialized
     apply. It writes nothing up front; at the commit, after every await and behind any Apply
     queued before it, it must still match the current state and a fresh evaluation must still
     name X — then exactly X is applied. Otherwise nothing changes, the card shows the new
     suggestion (or none) and a toast asks for a fresh tap. A Switch that fails (the device check
     throws) shows a toast and works the suggestion out again, so it can be retried. Taking a
     suggestion keeps every unrelated Cancel (titles), including one made after the tap; only an
     ordinary Apply resets cancels. "Keep" on a card that is no longer the current suggestion is
     ignored, so it cannot hide the newer one.
   - *Apply's order* (`applyPlan.runApply`). Every read that waits comes first: device check,
     timing log, stored mode, memo queue. Then one synchronous snapshot of the transcription mode
     decides both the mode recorded and what the phone needs, and settings, selection, queue and
     calibration land in one store update; the installer is kicked only when that queue has
     work. The mode follower uses the same order. Only a first setup (no selection yet) records
     its slider and languages before the device check, so a relaunch can finish it; replacing a
     selection writes the new settings in the final update only.
   - *Calibration.* The memo speeds a decision saw are stored in the setup record
     (`speedCalibration`), so a taken suggestion survives the 60-record timing log and a
     relaunch. Every Apply rewrites them in the same store update as the selection and queue,
     whether the pick was memo-tuned or from the lab: fresh memos of a model replace its stored
     figure, and the result is scoped to the new selection (`speechId`, `appliedAt`) and its
     languages; outside that scope it is ignored. A slider change keeps the speeds (they measure
     the phone); a language change retires them; deleting a model's file keeps its speed (it
     measures the phone, and dropping it would let the lab pick that model again). A later
     Apply uses the memo-corrected ranking whenever the same rules trust it.
   - *Timing history.* The log's read is shared and merged with records made while it loads;
     a Diagnostics clear during the read drops the stored history (`timingStore.ts`).
   - *Labels.* "measured on your phone model" (lab run on this class), "estimated from similar
     phones" (another class), "measured from your memos" (this phone, this model), "estimated
     from your memos" (a lab figure scaled by the factor).
   - With no recorded lab runs (today) nothing can be compared and nothing is offered.
7. **Change the model only while no memo is transcribing (decided 2026-12-10, ADR-0058
   amendment).** One speech model is in use at a time. The slider, the languages (both re-pick
   the model), Apply, and a suggestion's Switch change an existing setup only while the memo
   transcription queue is empty. **As built (v0.37, 2026-12-10;
   `apps/mobile/src/ai/setup/changeGate.ts`, pure and jest-tested).**
   - *The queue.* A memo counts while its step is `decode` or `transcribe`, bare or waiting to
     auto-retry (`transcribe:1`, `transcribe:2`, a future `pipeline_next_at`), and a model on the
     phone runs it now (`memoSpeechAction` is `run`). Not counted: `…:failed` (an Incomplete
     memo awaiting Transcribe again / Keep, retries exhausted, a terminal error, a missing WAV),
     `mold`, a memo the desktop already transcribed, and a memo no installed model covers (it
     waits for this very change, or goes to the desktop on the next pass). An Incomplete memo
     the user sent back with Transcribe again counts again: it is in the step.
   - *Bounded.* A counted memo is workable, so the drain reaches it; each attempt runs under
     `stepDeadlineMs` and ends in success (out of the count) or a failure that bumps the attempt
     count (a timeout too); the third writes `…:failed`. So each counted memo leaves within three
     deadlines plus 30 s + 2 min of running queue. A timeout ends the drain (the call may still hold
     a model), and the drain starts again on its own after the memo's retry wait, at least 30 s
     (`resumeAfterTimeoutMs`, review 2026-12-10 N1), so the queue keeps running. A queue the user
     stopped from the notification, or held by the lab benchmark, keeps its memos counted until
     the next drain (app open, capture).
   - *The gate.* `useSpeechChangeGate` reads the count every 2 s and whenever the queue starts or
     finishes a memo. While it is above zero the slider, the language pills, Apply and Switch are
     disabled and the screen says "N memos still transcribing — you can change this when they're
     done" ("1 memo … when it's done"). `runApply` refuses the same change before reading
     anything (`queue-busy`; a Switch then gets its card back and a toast). A first setup (no
     selection yet) is never held. An unreadable queue counts as empty: a swap is safe anyway.
   - *The swap.* Unchanged mechanics: the new model downloads. Memos recorded meanwhile carry the
     new languages and follow the coverage rule (unchanged), and the note says what happens to them
     (`modelChangeNote`, review 2026-12-10 S1): an installed model covers the chosen languages →
     "New model downloading — memos recorded now use the current one"; none does (a language was
     added that the model in use lacks) → "New model downloading — memos recorded now wait for it
     (the current model has no Hindi)". Once verified it is a trial, and the model is resolved inside `modelGate.run`, so it takes over
     after the memo in progress and nothing unloads mid-run. Re-runs of Incomplete or failed
     memos resolve the new model when it covers their languages.
   - *Desktop.* The desktop never sets the phone's slider or languages (`applySetup` has no
     synced caller; a mode change only rebuilds the queue for the stored selection), so there is
     nothing to defer on the phone.
   - *The old model's file (the user's decision of 2026-12-10).* Deleted once the new model has
     proven itself: after it passed its trial load and its first complete transcript was saved,
     the previous model's file, staged partial and hash record go. Deferred while a memo the
     queue would run needs a language the active model lacks and the previous one has. The intent
     (`speech.retiring`) must be acknowledged by storage before the delete, so a restart finishes
     or drops it; never the active, candidate, selected, queued or title file. Fix round of the
     2026-12-10 review: only the model's own written transcript proves it (not a user's or
     desktop's kept text); a failed or stalled intent write calls the deletion off; the queue is
     read again under a lock every retry takes, right before the unlink and after a restart, and a
     memo that would run needing a language only the old model covers puts it back as the
     fallback; the write happens outside the model gate; the intent stays until the file and its
     partial are both gone; choosing the old model again while its file is there reuses it; every
     drain decides again as it ends. Known gaps: a second switch before the first new model
     proved itself leaves the oldest model as an ordinary installed model (deletable in Settings);
     Incomplete or failed memos do not hold the deletion (a retry made before the unlink does); a
     process killed between the transcript's write and the proof's record keeps the old file until
     the active model saves its next memo (closing it needs a per-memo model column and a
     migration, out of proportion to a re-downloadable file kept a little longer).

## Implementation order

1. **Share the catalog and installer.** *Built (v0.37); phone checks pending.* Put stable model IDs, runtime requirements, file sizes,
   verified hashes, and benchmark metadata in a versioned catalog. Define which capabilities
   each device needs using its existing transcription mode. Reuse the mobile download manager
   and extract the desktop batch from Settings. Keep the install queue outside the onboarding
   screen so navigation leaves it running. Persist enough state to recover on relaunch.
   Deduplicate by artifact and verify staged files before use. Resume partial transfers where
   supported and retain the active model on cancel or failure. Start with today's model choices
   and reuse verified installs.
2. **Measure candidates.** *Done on the Nothing Phone (3a) Pro, 2026-12-04 → 07*
   ([phone lab record](../research/voice-transcription/PHONE_LAB_2026_12.md)). The set covered
   T3 Code's catalog (Handy's list, decided 2026-12-05), every model whisper.rn loads, and the
   Indian-language open models found on Hugging Face (SraVaani, Indic-Transcribe Flex and Core,
   IndicWhisper, Collabora, Zindagi, Oriserve, IIT Madras). Each model ran in its own app
   process over English, FLEURS Hindi, MUCS Hinglish and seven silence clips, starting on a cool
   phone; finalists' speed is the median of three runs. Findings that set the plan:
   - The two runtimes tie on the models both run, except that whisper.rn's Whisper builds stay
     silent on silence and transcribe.cpp's mostly don't; transcribe.cpp alone runs the models
     that pass for Hindi.
   - Best pair per language on this phone: English, Parakeet TDT 0.6B v3 on whisper.rn (11.4 %,
     about 15 s per audio minute); Hindi only, SraVaani on transcribe.cpp (7.8 %, about 11 s,
     not yet hosted); English and Hindi, Nemotron 3.5 on transcribe.cpp (19.2 % / 8.8 %, about
     18 s). Today's Whisper large-v3-turbo is about 11 % in English but needs about 165 s per
     audio minute and writes "Thank you." on silence.
   - Indic-Transcribe Flex and Core have the best Hindi (6.4–6.8 %) but invent words on silence
     (step 5 may rescue them).
   - A transcribe.cpp Whisper run never returned on one Hindi clip (40 min, app alive) while the
     same model and clip took 3 s on the PC; step 4's cancel hook is required for that reason.

   *Still to measure:* a lower-memory Android, and one weaker and one stronger phone to check the
   cross-chip estimate (public Geekbench 6 scores scaled from this phone, 0.65–1.6× of the real
   time, `tmp/research/chip-speed-map.md`); title models on title accuracy, latency and peak
   memory; ML Kit as a separate saved-audio candidate; screen-off behaviour and transcript
   timings before any model enters the installer.
   [Existing Whisper research](../research/voice-transcription/WHISPER_WINDOW_RESEARCH.md)
3. **Enable device-based selection.** Route model readiness checks and inference through the same
   selected model ID. After file verification, use the selected model at the next ordinary
   inference job. Keep the previous model until the replacement loads successfully. An upgrade
   keeps the existing selection until the user applies a new setup. In Both mode, Windows keeps
   the current weights to finalise shortened-window drafts. The selected Android model also
   writes final transcripts on longer memos once it passes the corresponding quality tests.
   [Model selection decision](../adr/0058-the-phone-selects-its-transcription-model.md)
   [Transcript ownership](../adr/0050-who-transcribes-a-phone-memo-is-a-setting.md)
   · [Short-window drafts](../adr/0049-the-phone-drafts-the-desktop-finalises.md)

4. **Ship transcribe.cpp beside whisper.rn, in this phase** (ADR-0058, 2026-12-07; in v0.37 by
   the user's decision of 2026-12-07, so Hindi gets Nemotron or SraVaani from the first release). Turn the lab's
   `TranscribeLab` module into a production module the resolver routes to. Before any of its
   models enters the installer:
   - the transcribe call is cancellable from the pipeline's step deadline through `poll_abort`;
   - the build is measured with the chip's integer dot-product and matrix instructions enabled
     (the lab build used neither, `tmp/research/chip-speed-map.md`), and the speed rows updated;
   - each model's per-line timings are checked (tap-to-play, ADR-0054);
   - the Whisper large-v3-turbo result on transcribe.cpp (32 % English against 10.8 % on
     whisper.rn) is explained or the model is left to whisper.rn;
   - SraVaani is hosted with its MIT notice and credit (`tmp/research/indic-model-licences.md`)
     before it can be a shipping candidate. Flex and Core need Bodhan's attribution, licence
     copy and "unofficial conversion" label in the picker and on the hosting page.
   *Decided 2026-12-07 (module built, `apps/mobile/modules/transcribe-cpp`):* keep the build-time hook in
   the fetched ggml that checks for abort after every CPU step (stops in 13–24 ms on the PC, where
   `poll_abort` alone took 1.7–2.5 s) and offer it upstream so the copy can go; models that return
   one segment per memo (Nemotron, SraVaani) get lines from word times: a new line after a 700 ms
   pause, after a sentence end once the line is 1.5 s long, or at 12 s.
   **As built (v0.37, 2026-12-08; wiring).** The transcribe step routes `transcribe.cpp/nemotron-asr`
   to `runTranscribeCpp` (`apps/mobile/src/ai/transcribeCppSpeech.ts`) on the production module:
   only a load failure or a missing runtime becomes `ModelLoadError` (trial fallback); BUSY and
   failed runs are retried by the queue; the step deadline aborts through `runEngineCall`. Lines
   come from the module's word grouping, so Nemotron's candidate now has `perLineTimings: true`;
   a decode that stopped early (`partial`) is stored as a draft in Both mode. The phone declares
   transcribe.cpp with the exact build of the CPU variant it loads
   (`transcribeCppProductionBuild`: pin + abort-hook revision + `-march`; `phoneSpeechRuntimes`,
   read from `info()` without loading anything). The lab rows name `TRANSCRIBE_CPP_LAB_BUILD`, so
   until a row for a production build exists Nemotron is not installable (`PHONE_SPEECH_CANDIDATES`)
   and the ranker says "Nemotron 3.5 ASR 0.6B has not been measured on this build of
   transcribe.cpp yet." with "Hindi needs transcribe.cpp, whose build in this app has not been
   measured yet." first. The lab's transcribe.cpp engine now runs `runTranscribeCpp` on the
   production module (TranscribeLab is no longer called), records each row's `runtimeBuild` and
   `libraryVariant`, and takes `variant=armv8|dotprod|i8mm` from the deep link
   (`run-lab.ps1 -Variant`). Fix round (2026-12-08, review `tmp/tcpp-wiring/REVIEW.md`): the build
   string also carries a hash of the module's own wrapper (`+wrapper.<12 hex>`); a Phone-mode
   partial transcript is saved with an "Incomplete" mark and its WAV kept for a re-run (the user's
   decision); a phone whose library failed to load declares no transcribe.cpp build. Still open:
   the dotprod/armv8/i8mm phone runs that produce those rows, whether `AUDIO`/`TOO_LONG`/`ARGS`
   fail on the first attempt (asked, undecided), SraVaani hosting. Fix round 2 (2026-12-08, review
   `tmp/tcpp-wiring/REVIEW-codex.md`): transcript writes are new versions (stale push acks can't
   clear newer words); the phone never replaces a desktop transcript; the Incomplete mark is
   `transcript_by = 'mobile_partial'`, independent of the latest error; `AUDIO`/`TOO_LONG` fail at
   once and `ARGS` falls back to another runtime (user decisions); override builds are labelled
   `+override` and the toolchain is checked; the extract is keyed by (candidate, build). Fix round
   3 (2026-12-08, the user's decisions, ADR-0058 amendment of that date): the Incomplete mark
   syncs to the desktop, which shows it and makes no title from flagged text; Transcribe again on
   both apps (the desktop's on the uploaded recording) and Keep this text on the phone; auto-accept
   after the Vault-level `partialAcceptAfter` (1 h / 6 h / 24 h / 3 d / Never, both Settings, the
   desktop runs the clock); phone transcript fields ordered by the phone's version on the desktop
   (migration 0027), so a desktop hand edit is never undone; a recording cut off by an app kill is
   rescued at launch, and transcribe.cpp reads a WAV with data size 0 to the end of the file. The
   module change gives a new wrapper hash (`0d8fbe94c46c`), so rows measured on lab-8/lab-9 must be
   re-measured on lab-10.
   **Measured on lab-10 (2026-12-09).** Three rounds of dotprod → armv8 → i8mm, Nemotron and
   SraVaani, all 34 clips each, no error or partial decode, every row on the exact production
   build. `SPEECH_MEASUREMENTS` gains one Nemotron row per CPU variant (the lab row stays as
   provenance), so Nemotron is now installable, and on this phone's declared build (dotprod)
   Hindi and English + Hindi pick Nemotron in every slot (Balanced on merit, Fast and Accurate
   share it); English is unchanged (Parakeet Fast, Whisper small Balanced and Accurate). SraVaani's
   rows are in the extract only (`uncataloguedRows`), pending hosting. *Later the same day:* SraVaani
   1.0 Q8_0 hosted (`V3SPER/sravaani-1.0-gguf` at `28989d6c`; private at first, public since 2026-12-09) and catalogued as
   `tc-sravaani-1.0-q8_0` (kind `parakeet-tdt` on transcribe.cpp, word-grouped lines); its three
   rows moved into `SPEECH_MEASUREMENTS`, so Hindi alone picks it in every slot (dotprod 7.5 s/min,
   7.8 % against Nemotron's 15.5 s and 8.8 %), while English (29.7 %, over the cap) keeps it out of
   English and English + Hindi. Its MIT text, credit and citation are in the phone's Settings →
   About → Model notices. Report: `tmp/ranker-pairs/REPORT-sravaani.md`. Record:
   [PHONE_LAB_2026_12.md § Production build (lab-10)](../research/voice-transcription/PHONE_LAB_2026_12.md#production-build-lab-10-2026-12-09).
   **i8mm removed (2026-12-10, the user's decision, ADR-0058).** An alternating-order A/B on the
   same phone (i8mm, dotprod, dotprod, i8mm, i8mm, dotprod; clips of 15 s or more; median compute
   seconds per audio second) removed the run-order confound: Nemotron 3.5 dotprod 0.224 (n = 9,
   including the hint A/B runs) against i8mm 0.251 (n = 3), about 12 % slower; SraVaani dotprod
   0.126 (n = 2) against i8mm 0.153 (n = 3), about 21 % slower. Word error was the same
   (Nemotron English 19.2 / Hindi 8.8 / Hinglish 33.6 on both; SraVaani 29.4 against 29.7 in
   English, one word, and 7.8 / 35.4 on both). Auto already picked dotprod, so i8mm loaded only on
   a lab request; the APK drops `libtranscribecpp_v82_dotprod_i8mm.so` (about 3.3 MB) and its two
   rows leave `SPEECH_MEASUREMENTS` (they stay in the extract as history). The wrapper source
   changed (CMake list, Kotlin map) but the armv8 and dotprod libraries rebuilt byte-identical, so
   their rows keep counting (`TRANSCRIBE_CPP_WRAPPER_CARRY_OVER`). Record:
   [PHONE_LAB_2026_12.md § i8mm A/B](../research/voice-transcription/PHONE_LAB_2026_12.md#i8mm-ab-lab-11-2026-12-10).
   Still open: the phone checks of a real Nemotron setup.
5. **Silence gate (to decide).** Several otherwise strong models write words on silence (Flex
   "REDACTED", Core "Right now", turbo "Thank you."). Running the voice-activity detector
   whisper.rn already ships (the lab's pause-cutting mode uses Silero v6.2) before
   transcription, and skipping audio with no speech, may let those models pass the silence
   rule. Measure it in the lab on the seven silence clips and on speech, then decide whether the
   rule judges models with or without the gate.
6. **Hindi script setting** (ADR-0060, 2026-12-07). Add the Latin / Devanagari choice to setup and
   a romanizer for Latin. Hindi drops many short vowels in speech, so letter-by-letter
   transliteration reads wrongly; pick a romanizer by its error against Latin references (the
   MUCS clips' mixed references are a start; Latin Hinglish references still have to be
   written), keep it on the phone, and apply the same rule on the desktop so a finalised memo
   doesn't change script.

### Code entry points

- Android onboarding and Settings share setup state with
  [pairing](../../apps/mobile/src/app/pairing.tsx) and
  [useModels](../../apps/mobile/src/hooks/useModels.ts). Reuse
  [modelManager](../../apps/mobile/src/ai/modelManager.ts) for downloads. Wire active selection
  through the [pipeline](../../apps/mobile/src/ai/pipeline.ts),
  [transcription](../../apps/mobile/src/ai/transcription.ts), and
  [molding](../../apps/mobile/src/ai/molding.ts) paths.
- Windows [FirstRun](../../apps/desktop/src/screens/FirstRun.tsx) and
  [Settings](../../apps/desktop/src/screens/Settings.tsx) share the bundle installer.
  Use the [Rust slot registry](../../apps/desktop/src-tauri/src/ai/slots.rs) and
  [downloader](../../apps/desktop/src-tauri/src/ai/download.rs).
  Resolve audio by explicit model ID before offering several choices in the same slot.

## Exit criteria

- On a fresh Android install, Continue advances onboarding while the check runs. Each slider
  position selects the expected eligible model from the same catalog. Only the selected files
  download. The app can still capture a memo offline while setup is pending.
- Check an unknown chip, low memory, low storage, unsupported language, and cellular-only
  connection. The app shows what is waiting or unavailable and offers retry from Settings.
- Interrupt setup by cancelling, losing the connection, and closing the app. A retry reuses
  verified work. An incomplete or failed replacement leaves the previous model usable.
- On a paired test phone and Windows test desktop, exercise Phone, Both, and Desktop modes.
  Verify queued memos resume when their model is ready and final transcripts keep their
  existing ownership. On Windows, confirm onboarding and Settings install the same bundle
  and the displayed size includes missing runtimes.
- For English, Hindi, and English and Hindi together, each slider position installs the
  expected (runtime, model) pair on the measured phone, and a Hindi memo reads in the script the
  user chose on both phone and desktop.
- After a few real memos on a phone whose speed differs from its estimate, setup offers a
  better-fitting model and applies exactly the one shown.
- Cover the ranking and installer state transitions with automated tests. Run the app checks
  and record the real-device results in the existing mobile and desktop test records.
