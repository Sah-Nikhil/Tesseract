# 0044 — The desktop gets an audio slot

**Status:** accepted (2026-09-17). Extends [ADR-0008](0008-ai-layer-architecture.md)'s swappable-slot design to a fifth slot; it is an extension, not a reversal, because 0008 already names whisper.cpp as the transcription engine and already says inference is *"tiered by hardware (smaller model variants on mobile, larger on desktop)"*. Supplies the mechanism [ADR-0043](0043-the-phone-transcribes-what-it-hears.md) depends on. Sits under [ADR-0025](0025-a-model-slot-owns-its-process-not-a-port.md), whose subprocess rule it follows rather than restates.

**Amended 2026-12-05:** [ADR-0058](0058-the-phone-selects-its-transcription-model.md) allows a tested Android model to use different weights. Windows retains its large-v3-turbo Q5_0 default.

## Context

ADR-0043 gives the desktop a job it currently has no way to do. `ai/slots.rs` registers exactly four slots — Text, Generative, Captioning, Image — and Settings renders that list, so "no audio slot" is visible to the user as well as true in code. There is no whisper binary on the desktop at all.

What is already there is most of the machinery, which is why this is a slot rather than a subsystem:

- **Binary acquisition.** `download_llama_server` (`ai/download.rs:170`) fetches the latest `llama.cpp` release from the GitHub API, picks the `bin-win-vulkan-x64` asset, extracts the executable plus its DLLs into a runtime bin dir, reports progress through the same events as a model download, and is abortable. `whisper.cpp` publishes Windows binaries from the same organisation — **but not in the same shape, and the difference is load-bearing (verified 2026-09-17, see § The asset layout is not llama.cpp's).**
- **Process supervision.** `LlamaServer` (`ai/chat.rs`) owns spawn, port selection, readiness polling, idle timeout and shutdown — ADR-0025's rule that a slot owns a process rather than a port, already implemented.
- **Model acquisition.** The slot registry's `ModelSpec`/`FileSpec` pair carries filename, URL, size and an optional sha256, and Settings already renders a download button per slot.
- **Job scheduling.** `sync_jobs` is string-kinded (`job_type`) with `status`, `attempts`, `last_error`, `MAX_ATTEMPTS`, a `claim` helper, a rail badge and a Retry-failed button. `last_error` is cleared by success only — ADR-0030's rule, already enforced here.

And the model itself needs no research: the phone already downloads `ggml-large-v3-turbo-q5_0.bin` from `huggingface.co/ggerganov/whisper.cpp` (`modelManager.ts:17`). The desktop wants the same file.

One thing is genuinely absent. **The Vault stores compressed audio and whisper eats PCM.** Attachments land as `attachments/{uuid}.m4a` (AAC in an MP4 container, 64 kbps, written by the phone's recorder); `whisper.cpp` wants 16 kHz mono float samples. Nothing in the desktop decodes audio.

## Decision

**A fifth slot, `Slot::Audio`, running `whisper-server` as a supervised subprocess, fed by a Rust-side AAC decoder.**

### The slot is a registry entry, not a special case

`Slot::Audio` gains an arm in the enum, `dir_name`/`from_str`, and an `AUDIO_MODELS` const holding large-v3-turbo Q5_0 at the URL the phone already uses. It appears in Settings beside the other four with the same download button, the same progress events and the same abort. A user who never records a memo never downloads it.

This is the point of ADR-0008's slot design and the reason this ADR is short: a new inference capability should cost an enum arm and a const, and if it costs more than that the registry has failed.

### `whisper-server`, not a linked library and not a one-shot CLI

`whisper-server` is an HTTP server with the same lifecycle as `llama-server`, so it reuses `LlamaServer` wholesale: spawn on first job, readiness poll, idle shutdown, kill on exit. Three alternatives were considered and rejected:

- **Linking `whisper-rs` into the Tauri binary** would put a multi-hundred-megabyte GGML build inside the installer for a feature most sessions never touch, and would bind the whisper build to the app's release cadence rather than to a downloaded runtime. The whole reason `llama-server` is fetched at runtime is that the opposite choice was already rejected once.
- **Invoking the `whisper-cli` one-shot per memo** re-loads 574 MB of weights on every job. For a backlog — which is the first thing this feature does — that is the dominant cost, paid once per memo instead of once.
- **A second slot for a smaller model** to make backlogs cheaper is deferred. It is a `models_for` entry when wanted, which is exactly the flexibility the registry exists to give; adding it now would mean choosing a default before any real run has been measured.

`make_room_for` governs it like any other slot: the audio slot is heavy, and ADR-0009 D5's one-heavy-model-at-a-time rule is not weakened. Transcription and generation do not run concurrently.

### The asset layout is not llama.cpp's, and copying the downloader verbatim would fetch nothing

Checked against the GitHub API on 2026-09-17, because the first draft of this ADR assumed the two repositories were symmetrical and they are not. Two differences, both of which break a straight copy of `download_llama_server`:

**`/releases/latest` has no assets.** The newest semver tag (`v1.9.4`) carries **zero** binaries, and so does `v1.9.3`. The Windows builds live on the **nightly `b####` tags** — `b5130`, `b5127` — which carry sixteen assets each. `llama.cpp`'s latest release *does* carry binaries, which is why `download_llama_server` can ask for `latest` and why the same call here would download nothing and fail with something unhelpful. The audio downloader must therefore select **the newest release that actually carries the asset it wants**, not the newest release.

**There is no Vulkan build.** The Windows assets are `whisper-bin-x64.zip` (CPU), `whisper-blas-bin-x64.zip`, `whisper-cublas-11.8.0-bin-x64.zip` and `whisper-cublas-12.4.0-bin-x64.zip`, plus Win32 and arm64 variants. `llama.cpp` ships `bin-win-vulkan-x64`; `whisper.cpp` does not ship its equivalent. **Acceleration on Windows means CUDA or nothing**, so the two slots do not necessarily use the same backend on the same machine — which is fine, they are separate processes, but it must not be assumed away.

Selection is therefore: **cuBLAS when an NVIDIA GPU is present, CPU otherwise**, with the chosen variant named in Settings so a user can see which they got. A CPU build on a laptop is still far faster than the phone, so the CPU path is a real fallback and not a degraded mode to hide.

Pinning a known-good `b####` tag rather than resolving the newest is the safer first implementation: nightly tags are not a stability contract, and a transcription slot that breaks because an upstream nightly moved is worse than one that updates by hand.

### `symphonia` decodes the m4a, in-process

Decoding happens in Rust before the audio reaches whisper: demux the MP4, decode the AAC track, downmix to mono, resample to 16 kHz, hand over the samples. `symphonia` is pure Rust, maintained, and adds a crate rather than a binary.

Checked on 2026-09-17: ISO/MP4 (`isomp4`) and AAC-LC (`aac`) are both rated **Great** — "most streams play with potential minor issues" — and **both are opt-in feature flags, not defaults**, so `Cargo.toml` must name them explicitly or the decoder silently supports neither. The licence is **MPL-2.0**, not MIT as an earlier draft of this ADR said: file-level copyleft, which is fine for linking into this app but is a fact worth having recorded correctly.

AAC-LC is what Android's encoder produces, so it covers what the phone writes. **Anything that is not AAC-LC — HE-AAC, ALAC, an imported recording — fails with a reason naming the codec** rather than producing silence; "Great, with minor issues" is not a guarantee, and the failure has to be legible when it happens.

Bundling `ffmpeg` was rejected: a second large runtime binary to fetch, platform-specific, with a licensing surface, to do one narrow conversion a crate already does. Shelling out to a system `ffmpeg` was rejected because it cannot be assumed present on a Windows machine, and a feature that silently does nothing when a PATH entry is missing is worse than one that is absent.

The decoder is a **pure function over bytes**, deliberately: audio in, `Vec<f32>` at 16 kHz mono out, no filesystem and no network. That is what makes it testable in `cargo test --lib` against a committed fixture, which matters because this is the one genuinely new piece of logic in the phase and the one most likely to be silently wrong — a decoder that returns the right *number* of samples at the wrong rate produces a transcript that is confidently garbage rather than an error.

### Transcription is a job, with the failure semantics already in use

A `transcribe` `job_type` in `sync_jobs`: `claim`, `MAX_ATTEMPTS`, `attempts`, `last_error` cleared by success only, the existing rail badge and Retry-failed button. It runs *before* `title_summary` for the same object, and on success writes `content` and enqueues enrichment — which is what makes `enqueue_enrichment`'s `has_content` gate start passing for these rows without that gate being loosened. ADR-0041 was explicit that loosening it would invent titles from nothing; giving it a transcript is the legitimate way to satisfy it.

## Consequences

- **The backlog becomes reachable.** Every voice memo in the Vault with an audio attachment and no content can be enqueued, including ones no phone can still transcribe. That is ADR-0043's trigger 1, and it is the reason this phase exists.
- **A CUDA GPU does the long memos, where there is one.** `whisper.cpp` ships no Vulkan build for Windows, so acceleration is cuBLAS on NVIDIA and CPU everywhere else. The development machine is an RTX 4060 Laptop, so the accelerated path is the one that will actually be exercised first — and the CPU path is therefore the one at risk of shipping untested.
- **Disk cost is real and opt-in.** 574 MB for the model plus the whisper runtime binaries, downloaded only when the slot is first used, listed in Settings like every other slot, and deletable there.
- **The phone's copy is not redundant and is not removed.** ADR-0043 turns on the offline pillar; this slot is a fallback and an accelerator, never a replacement.
- **A fifth slot is a fifth thing that can be half-installed.** The binary and the model download separately, and a job must fail with a reason that says which is missing rather than a generic spawn error — ADR-0030 applied to a new failure surface.
- **Audio attachments that are not m4a will appear eventually** (an imported recording, a different phone). The decoder is written against the container rather than the extension, and an unsupported codec fails with a reason naming it, rather than producing silence.
