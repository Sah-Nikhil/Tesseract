# One-tap AI setup

**Goal.** Let a user pick how they want offline transcription to run and continue onboarding.
Tesseract checks the phone, picks a compatible model, and queues only the files the device needs.
Use the same setup action on Windows for the desktop model bundle.

**Status.** Proposed and unscheduled. Start with Android and Windows. iOS remains in its
[parked release plan](ios-eas-lane.md). macOS needs a verified runtime installer before it can
offer the desktop bundle.

## Onboarding

- **Android.** After pairing, offer a three-stop slider with Fast, Balanced, and Accurate.
  Default to Balanced. Explain the trade-off in one line. Continue starts the device check
  off the UI thread and advances onboarding. Skip leaves setup available in Settings.
- **Download.** Show the chosen capabilities and remaining download size in setup status.
  Queue the selected files under the existing Wi-Fi preference. Install transcription first
  when the current mode calls for transcribing on the phone. Include titles and summaries
  when the device can run them. Capture remains usable while models are missing or downloading.
- **Windows.** Offer Set up AI after the Vault and AI folder are chosen. Use the same installer
  in first run and Settings. Start with the existing recommended slot defaults and required
  runtimes. Keep text and image embedding models pinned to the Vault's existing vector space.
  Text chunking is part of indexing and needs no separate download.

## Choose the model

1. Read the chip, total RAM, current memory pressure, and free space where models will be stored.
   Use total RAM and measured model memory to judge fit. Treat current pressure as a reason to
   defer work, since it can change during onboarding. Detect the speech runtime and use the
   configured speech language. Keep the current English behavior until other locales pass
   the transcription tests. [Android chip API](https://developer.android.com/reference/android/os/Build#SOC_MODEL)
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
4. Consider a CPU test for unfamiliar chips after the hardware lookup is working. Run a small
   fixed workload on one background thread. Start with a proposed 250 ms wall-clock cap and
   skip it during thermal throttling, memory pressure, or active capture. The check loads no
   model weights. Ship it only if it improves speed estimates on phones held out of calibration.
   Use it for a rough CPU speed estimate. Take accuracy and model memory requirements from the
   lab results. [Android thermal API](https://developer.android.com/reference/android/os/PowerManager#getCurrentThermalStatus())

## Implementation order

1. **Share the catalog and installer.** Put stable model IDs, runtime requirements, file sizes,
   verified hashes, and benchmark metadata in a versioned catalog. Define which capabilities
   each device needs using its existing transcription mode. Reuse the mobile download manager
   and extract the desktop batch from Settings. Keep the install queue outside the onboarding
   screen so navigation leaves it running. Persist enough state to recover on relaunch.
   Deduplicate by artifact and verify staged files before use. Resume partial transfers where
   supported and retain the active model on cancel or failure. Start with today's model choices
   and reuse verified installs.
2. **Measure candidates.** Start with the Nothing Phone (3a) Pro, a lower-memory Android, and a
   flagship. Compare the current Whisper large-v3-turbo Q5_0 with smaller quantized Whisper
   models. Evaluate ML Kit as a separate saved-audio candidate. Verify offline and screen-off
   behavior and transcript timing support before allowing it into the installer. Measure cold
   load, end-to-end latency, peak memory, and word errors. Include silence, noise, accents,
   Hindi-English speech, and long recordings. Compare title models on title accuracy, latency,
   and peak memory. Record the exact model, runtime, decoder settings, and device for each run.
   [Existing Whisper research](../research/voice-transcription/WHISPER_WINDOW_RESEARCH.md)
3. **Enable device-based selection.** Route model readiness checks and inference through the same
   selected model ID. After file verification, use the selected model at the next ordinary
   inference job. Keep the previous model until the replacement loads successfully. An upgrade
   keeps the existing selection until the user applies a new setup. Preserve Phone, Both, and Desktop
   transcript ownership rules. A different phone draft with a different desktop final model
   requires an explicit change to those rules.
   [Transcript ownership](../adr/0050-who-transcribes-a-phone-memo-is-a-setting.md)
   · [Short-window drafts](../adr/0049-the-phone-drafts-the-desktop-finalises.md)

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
- Cover the ranking and installer state transitions with automated tests. Run the app checks
  and record the real-device results in the existing mobile and desktop test records.
