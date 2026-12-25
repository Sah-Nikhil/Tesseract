# Models

Every AI model Tesseract uses or plans to use: what task it does, where it's defined in code, its status, and its fallback/alternative story. Companion to [`ADR-0008`](../adr/0008-ai-layer-architecture.md) (the architecture this all follows: classical ML/embeddings for anything retrieval-shaped, small generative models only where generation is unavoidable, everything on-device, swappable slots) and [`docs/records/KNOWN_ISSUES.md`](../records/KNOWN_ISSUES.md) (per-model verification status).

**Runtime split:** desktop models run via `llama-server` subprocess (GGUF, HTTP) except image embedding, which runs in-process via ONNX Runtime (`ort` crate). Mobile models (v0.12) run in-process via `llama.rn`/`whisper.rn` (React Native bindings), forked from the Diktafone project.

**The `llama-server` binary itself** can arrive two ways: bundled at build time via `scripts/fetch-llama-server.ps1` (into `resources/bin/`), or fetched at runtime by Settings → AI models → "Download recommended" (or the missing-engine banner's "Download engine"), which downloads the newest llama.cpp Windows build and extracts `llama-server.exe` + DLLs into **`{ai_root}/bin/llama/`** (command `download_llama_server` in `ai/download.rs`). It takes the **Vulkan x64** asset, falling back to CPU x64, and since v0.28.3 it walks the nightly `b#####` releases, because llama.cpp's semver releases carry no Windows build. `models_host::llama_server_path` prefers the runtime copy, then the bundle. This means a fresh install needs no PowerShell — the one button gets the runtimes + every default model.

**`whisper-server` (v0.28, the audio slot)** arrives the same way, into **`{ai_root}/bin/whisper/`**: the cuBLAS x64 build on an NVIDIA machine, the CPU build otherwise (`download_whisper_server`). **The two servers must never share a directory** (v0.28.1): both ship `ggml.dll` and friends built from different commits, and whichever downloaded last broke the other. The old flat `{ai_root}/bin/` is read only as a legacy fallback, and refused when it holds both executables.

**On a Mac (2026-12-25, Apple Silicon only):** the same models as Windows, from the same files. The text and image models
must stay identical, because they define the Vault's search space; a test compares the two catalogues. Only the engines
differ (`packages/shared/ai-setup/desktop-macos.json`):

| Engine | Where it comes from | Runs on |
|---|---|---|
| `llama-server` | llama.cpp's own macOS build of the same release, `b11247` (a `.tar.gz`, 12 MB, pinned and hashed), downloaded by one-tap setup into `{ai_root}/bin/llama/` | the GPU, through Metal |
| `whisper-server` | **Inside the app.** whisper.cpp publishes none for macOS, so `bun run whisper:macos` compiles it from the pinned `b5130` source (ADR-0019, amended) | the GPU, through Metal |
| ONNX Runtime (image embedding) | inside the app, as on Windows | the processor; DirectML is for Windows only, and Core ML is not used |
| `speech-server` (Hindi, SraVaani) | not built for macOS, so it isn't offered; Whisper writes Hindi memos | — |

Setup downloads 7.6 GB. The settings below were tuned for a separate 8 GB graphics card, while a Mac shares one memory
between everything, so expect the numbers to differ.
Measured on a MacBook Air (M5, 16 GB) on 2026-12-25:

| Slot | Memory | Speed |
|---|---|---|
| Text embedding | 185 MB | 46 ms a search, once loaded |
| Audio (Whisper) | 675 MB | clips of 7 and 12 s, both done within 24 s including loading |
| Image embedding | 433 MB for the whole app | 0.2 s a photo (development build) |
| Captioning (SmolVLM2) | 1.5 GB | about 3 s a picture |
| Generative (Qwen3-8B) | 1.5 GB of its own, and 6 GB counting the model file it keeps in memory | about 1 s a title and summary; Sync of 19 items in 19 s |

The two big models are never loaded together. With Qwen3 loaded, 20 to 25% of memory stayed free and swap didn't grow, so both of
its slots stay on. Swap grew by 1.3 GB once, while a Rust build and the full test suite ran at the same time.

**Registered vs. documented fallback:** ADR-0008 requires every slot to have "one or more documented fallback models kept plug-and-play-ready." In practice two things can be true of a fallback: it's **registered** (present in `ai/slots.rs`'s `ModelSpec` list, downloadable from Settings, zero code change to switch to) or it's only **documented** (named in an ADR/plan as the intended fallback, not yet added to the registry table). The table below marks each explicitly — don't assume "documented" means "one click away" yet.

---

## Quick reference (all models, one table)

| Slot | Task | Default model | Size | Status | Registered fallback(s) | Documented-only alternative(s) |
|---|---|---|---|---|---|---|
| Text embedding | Semantic similarity for Sync clustering, Insights duplicate/relationship detection, tag grounding | EmbeddingGemma-300m (Q8_0 GGUF) | ~330MB | ✅ Built, runs on the desktop | *(none yet)* | — |
| Image embedding | Visual similarity for Insights image↔image duplicate detection | SigLIP2 base/256, vision-only (fp16 ONNX) | ~186MB | ✅ Built (v0.7.5), runs on the desktop | *(none yet)* | — |
| Generative (text) | Cluster naming, AI titles/summaries, tag suggestion | Qwen3-8B (Q4_K_M GGUF) | ~5GB | ✅ Built, runs on the desktop | *(none yet)* | Qwen3-4B-Instruct-2507, LFM2 |
| Captioning (vision-language) | Image captioning/description, OCR-fallback text extraction | SmolVLM2-2.2B-Instruct (Q4_K_M GGUF + mmproj) | ~2.2GB | ✅ Built, runs on the desktop | Moondream2 (~3.7GB) | LFM2-VL |
| Audio (desktop transcription) | Transcribing a voice memo the phone cannot (ADR-0043) | Whisper large-v3-turbo (q5_0), **the same weights as the phone's**, served by `whisper-server` | ~574MB (+ the runtime: 674MB for the cuBLAS build) | ✅ Built (v0.28), **run end to end on real memos** (2026-09-21) | — | — |
| OCR (tier 1, desktop) | Fast printed-text extraction before the VLM fallback | `Windows.Media.Ocr` | *(OS-provided, no download)* | ⚪ Deferred, conditionally revisited in v1.0 | — | — |
| Mobile transcription | Voice memo → text | Whisper large-v3-turbo (q5_0) | ~574MB | ✅ Built (v0.12), **run on real hardware** | — | Whisper medium-class |
| Mobile molding | Transcript → structured Object (title/summary/tags), on-device draft | Qwen3-1.7B (**Q8_0**, not the plan's original Q4_K_M — see below) | ~1.83GB | ✅ Built (v0.12), **run on real hardware**; **v0.23 plans to replace it** | — | Qwen3-0.6B |
| Mobile molding (refinement) | Re-runs the desktop 8B model over mobile drafts on next Sync | Qwen3-8B (same as desktop Generative) | ~5GB *(shared, no extra download)* | ✅ Built (v0.12), **run on real hardware** | *(shares the Generative slot)* | — |
| Mobile OCR | Text extraction from photos captured on-device | ML Kit (on-device, OS-provided) | *(OS-provided, no download)* | 📋 Planned (v0.11+) | — | — |
| **Total (all defaults, both devices)** | — | — | **~10.7GB** *(desktop ~8.3GB + mobile ~2.4GB — refinement row shares the desktop Qwen3-8B, not double-counted; excludes the two server runtimes, OS-provided OCR and non-default fallbacks. Was ~10.1GB before v0.28's audio slot)* | — | — | — |

Status legend: ✅ built and running on real hardware · 📋 named in a plan, no code yet · ⚪ deferred, not scheduled. *Corrected 2026-09-24: ✅ used to mean "compiles clean, unverified on real hardware (no GPU in the build sandbox)". Every desktop slot now runs on the development machine (an NVIDIA GPU); v0.28's run used the cuBLAS whisper build, and the generative slot's `0xc0000005` crashes under VRAM pressure are themselves evidence of it running. What no row claims is a swap test against its fallback, which is v1.0's job.*

---

## Desktop slots

### Text embedding

- **Task:** turns a Note/Bookmark/PDF/image-caption's text into a 768-d vector. Everything downstream reads this space: Sync's centroid assignment + DBSCAN clustering (v0.4), Insights' duplicate detector (text space, D4) and relationship-suggestion detector (D5), tag-suggestion grounding (v0.5 D7).
- **Default:** **EmbeddingGemma-300m**, Q8_0 GGUF, served by a `llama-server --embedding` subprocess on a local port. ~330MB.
- **Why this model:** ADR-0008 names it explicitly as best-in-class-per-task for text embeddings, independent of which family the generative model uses.
- **Fallback:** none registered yet. `ai/slots.rs::TEXT_MODELS` has exactly one entry. v1.0's swap-test plan (`docs/plans/v1.0-polish.md`) expects a "registered fallback" to exist by then — not built.
- **Config knobs:** `sync/config.rs::DOC_PREFIX` (EmbeddingGemma's document-prefix convention — unverified against the model card, KNOWN_ISSUES v0.4), `EMBED_DIM=768`, `EMBED_BATCH=16`.
- **Code:** `models_host::TextEmbedder`, `jobs::drain_embeddings` (Phase 1).

### Image embedding

- **Task:** turns an image Object's raw pixels into a 768-d vector, in a *separate* space from text (never cross-compared, v0.4 D3). Currently the only consumer is Insights' image-space duplicate detector (v0.7 D4, cosine ≥0.96 — SigLIP2 self-similarity runs high).
- **Default:** **SigLIP2 base/256**, vision-tower-only (fp16 ONNX), run in-process via ONNX Runtime (`ort` crate) — no subprocess, no HTTP. ~186MB.
- **Why this model:** ADR-0008 names SigLIP2 explicitly for image embeddings. No llama.cpp path exists for a standalone vision-embedding model, hence the separate ONNX runtime (v0.4 D2) instead of reusing the `llama-server` pattern.
- **History:** deferred at v0.4 (D4 fallback — ship without it), deferred again at v0.5, built at **v0.7.5** (a named-but-unnumbered interstitial phase) specifically to unblock v0.7 Insights' image-space detector. See `docs/plans/v0.4-sync-core.md`'s "Revision (v0.7.5)" note.
- **Deviation from the original plan:** v0.4 D2's work-breakdown named a local one-time Python export script (`scripts/export_siglip2_onnx.py`, needing transformers+optimum) as the ONNX source. Built instead against `onnx-community/siglip2-base-patch16-256-ONNX`'s pre-exported file — same Settings-screen download-button UX as every other slot, no Python needed. User-confirmed deviation (see `docs/records/KNOWN_ISSUES.md` §v0.7.5).
- **Fallback:** none registered. `ai/slots.rs::IMAGE_MODELS` has exactly one entry (v1.0-polish's plan explicitly anticipates this: "if a fallback was registered; else record 'no fallback registered'").
- **Config knobs:** `models_host::SIGLIP2_IMAGE_SIZE/MEAN/STD` (preprocessing constants, verified against the model's `preprocessor_config.json`), `insights/config.rs::DUPLICATE_THRESHOLD_IMAGE=0.96`.
- **Genuinely unverified:** which of DirectML or CPU actually runs (nobody has checked, even now the slot runs on a machine with a GPU), and whether the ONNX export's pooled-output tensor is really named `pooler_output` (best-guess fallback logic in `ImageEmbedder::pooled_output_index`).
- **Code:** `models_host::ImageEmbedder`, `jobs::drain_embed_image`.

### Generative (text)

- **Task:** anything that requires actually generating language rather than retrieving/comparing: naming a newly-discovered Sync cluster ("Formula 1", not "Cluster 4"), writing an Object's `ai_title`/`ai_summary`, and suggesting tags (grounded by retrieval over the existing tag vocabulary so it prefers reusing `f1` over inventing `formula-one`).
- **Default:** **Qwen3-8B**, Q4_K_M GGUF, served by `llama-server` (JSON-schema-constrained output, `enable_thinking:false`/`/no_think`). ~5GB — sized to fit an RTX 4060's 8GB VRAM.
- **Why this model:** ADR-0008/ADR-0010 name Qwen3 for generation; the 8B tier was validated as the desktop-class size (mobile gets a smaller 1.7B tier, see below).
- **Fallback:** none registered in `ai/slots.rs::GENERATIVE_MODELS` yet (one entry only), though two are *documented* as intended swaps: **Qwen3-4B-Instruct-2507** (smaller/faster, named in `v1.0-polish.md`'s swap-test plan) and **LFM2** (named in ADR-0008 as an alternate family, never registered).
- **Config knobs:** `sync/config.rs::MAX_TAG_OBJECTS_PER_SYNC=40`, `TAG_TOP_K=15`, `NAME_SAMPLE_MEMBERS=8`.
- **Code:** `ai::chat::LlamaChat`, `sync::generative_tail`, `jobs::drain_title_summary`.

### Captioning (vision-language)

- **Task:** two jobs share this slot — (1) writing a description into an image Object's `content` so it joins the *text* embedding space too (v0.4 D4 — this is what lets images cluster with related notes before SigLIP2 existed, and still does), and (2) tier-2 OCR: extracting legible text from screenshots/documents via a caption-style prompt, since native OCR (below) isn't built yet.
- **Default:** **SmolVLM2-2.2B-Instruct**, Q4_K_M GGUF + a separate mmproj (multimodal projector) file, served by `llama-server --mmproj` over its OpenAI-compatible endpoint. ~2.2GB total.
- **Why this model:** ADR-0008 lists both SmolVLM2 and Moondream2; SmolVLM2 won as default for first-class llama.cpp support (keeps the subprocess pattern uniform — no second inference runtime, unlike image embedding).
- **Fallback:** **Moondream2** — ✅ registered (`ai/slots.rs::CAPTIONING_MODELS`, ~3.7GB), a Settings-screen download away, zero code change. Also documented-only: **LFM2-VL** (named in ADR-0008, never registered).
- **Code:** `ai::chat::LlamaChat`, `jobs::caption_one`, `jobs::drain_captions`.

### Audio (desktop transcription, v0.28)

- **Task:** transcribe a voice memo whose recording is in the Vault but which the phone can no longer transcribe, most often a memo restored by sync after a reinstall (ADR-0043: the desktop owns only what the phone provably cannot do). Queued as a `transcribe` job in `sync_jobs` (migration 0018). v0.28 decides eligibility with an age rule, `TRANSCRIBE_ABANDONED_AFTER_MS` = six hours, because the desktop cannot see the phone's queue; v0.29's explicit hand-off is unbuilt.
- **Default:** **Whisper large-v3-turbo, q5_0**, ~574MB — deliberately the phone's exact weights, pinned equal by `scripts/lib/whisper-model-parity.test.ts`, so a memo reads the same whichever machine reaches it. Served by `whisper-server` (ADR-0044), a fifth slot under the same supervisor, fed 16 kHz mono PCM by the `symphonia` decoder in `ai::audio`.
- **Flags:** `whisper_args` is pinned by a test, including **`-mc 0`**, which stops the default unlimited decoder context looping on a long memo (measured on a 28:30 memo). **The phone does not pass it**, so the two devices currently decode long audio differently, which the parity test cannot see because it pins weights, not decode parameters.
- **Verified:** end to end on 2026-09-21, on a dev build against a copy of the live Vault: four real memos, `done=4 failed=0` (`user_test.md` § v0.28). Not yet: the CPU build, and a non-AAC-LC recording.
- **Code:** `ai::transcribe::Transcriber`, `ai::audio`, `jobs` (the `transcribe` drain), `models_host::whisper_server_runtime_dir`.

### OCR (tier 1, desktop)

- **Task:** fast, free, accurate printed-text extraction, meant to run *before* the captioning VLM (which is slower/GPU-bound) and only fall through to it for handwriting or complex layouts.
- **Intended default:** `Windows.Media.Ocr` (native Windows API, via the `windows` crate) — not a downloadable model, ships with the OS.
- **Status:** ⚪ deferred, **conditionally revisited in v1.0-polish** (`docs/plans/v1.0-polish.md` §5.2/§5.4): the perf pass measures how the VLM-only path actually performs at real Vault scale (timing + GPU contention against concurrent jobs); native tier-1 only gets built if that data says it's needed. If the VLM path is fast and reliable enough, this closes as accepted-as-is with zero code written — genuinely possible, not a formality.

---

## Mobile slots (v0.12 — built, run on real hardware)

Mobile reuses the exact model choices already validated in the Diktafone project (ADR-0011: "reuse Diktafone's proven on-device model integration"), via `llama.rn`/`whisper.rn` React Native bindings forked into this repo's `apps/mobile`. The registry (`apps/mobile/src/ai/modelManager.ts::MODELS`) was built dormant during v0.11's scaffold and activated by v0.12's pipeline (`src/ai/transcription.ts`, `src/ai/molding.ts`).

**Corrected 2026-09-15: "no Android device has run any of it" is no longer true, and had not been for a year of releases.** Both mobile models have run on real hardware since release 0.7.0, and v0.21.2 exists *because* a 90-second memo took 5-10 minutes on a real phone — that number is a measurement, not an estimate. What stays unverified is everything the phone does with its screen off (v0.26, ADR-0041). *Updated 2026-09-24:* release 0.12.3, which carries it, is now installed on the phone, and a test build showed the queue's "Transcribing" notification for the first time; a memo transcribing with the screen locked has still not been watched. The per-model caveat in `docs/records/KNOWN_ISSUES.md` §v0.11/§v0.12 predates the hardware runs.

**Two planned changes touch this section and neither is built:**

- **v0.23 replaces the molding model outright** (`docs/plans/v0.23-mobile-draft-is-a-title.md`, ADR-0034 reserved). The phone stops producing summary and tags — the desktop overwrites the first two and deletes the third — and produces a **title only**, on a model small enough that loading it stops dominating the wall clock. The 1.83GB Q8_0 below is the specific cost that plan spends.
- **v0.21.5 makes the *desktop* generative slot concurrent** (`docs/plans/v0.21.5-generative-concurrency.md`). Today `llama-server` starts with no `-np`, so it has one slot, and all three callers hold a mutex across the request — two independent bottlenecks, each alone sufficient to force one-at-a-time.

### Transcription

- **Task:** voice memo audio → text transcript, on-device, offline (capture must never depend on connectivity, ADR-0009).
- **Default:** **Whisper large-v3-turbo**, quantized q5_0, via `whisper.rn`. ~574MB (matches the v0.12 plan's D1 estimate).
- **Fallback:** a smaller Whisper tier (documented as "`medium`-class" in the v0.12 plan's risk table, and as commented-out registry entries in `modelManager.ts`) if the phone struggles running it back-to-back with the molding model — not yet swapped to, just documented/commented.
- **Known failure mode to guard against:** Whisper hallucinates on silence/noise — the plan's mitigation is a cheap heuristic (skip molding when the transcript is near-empty or repetition-heavy), not a different model.

### Molding (on-device draft)

- **Task:** turns the raw transcript into a structured Voice Memo Object — draft title, summary, tags — immediately on-device, so the Capture Stream shows something useful before the phone ever syncs to desktop. Marked `ai_enriched_by='mobile_draft'`.
- **Default:** **Qwen3-1.7B**, **Q8_0**, via `llama.rn`. ~1.83GB.
- **Deviation from the v0.12 plan's D1** (Q4_K_M, ~1.1GB): built during v0.11's dormant scaffold against Qwen's official HF repo, which only ships Q8_0 — the highest-quality quant, at roughly double the plan's estimated size. A Q4_K_M build exists from third-party quantizers (`unsloth/Qwen3-1.7B-GGUF`) and is commented out in `modelManager.ts` as a documented, not-yet-registered swap if the larger download/RAM footprint turns out to matter on real hardware. Never previously written down as a deviation — caught during this doc's v0.12 audit.
- **Fallback:** **Qwen3-0.6B** (documented in the v0.12 plan's risk table, for memory-constrained devices) — same family as the default, smaller tier, not yet added to the registry.
- **Refinement:** the desktop's Generative slot (Qwen3-8B, above) re-runs enrichment over every `mobile_draft` object on its next Sync pass and wins, flipping `ai_enriched_by` to `'desktop'`. This isn't a separate model slot — it's the existing desktop Generative slot doing a second pass.

### Mobile OCR

- **Task:** text extraction from photos captured on-device (mirrors desktop's OCR need, mobile-shaped).
- **Intended default:** ML Kit (on-device, Android-provided) — matches ADR-0008's "native OS OCR first" two-tier strategy.
- **Status:** unchanged since v0.11's plan named it; no code yet.

---

## Lighter models (desktop) — real tradeoff, not a free lunch

Short answer: **two of these swaps are close to free** (same model, lower precision — negligible quality cost). **The other two genuinely trade quality for size** — smaller/different models, not just lower precision of the same one. None of this is registered/built; it's the "documented alternative" the table above already has a column for, made concrete with numbers. Sizes below are estimates from known quantization ratios, not individually re-verified against each file's actual HuggingFace listing — treat them as ballpark, not exact.

| Slot | Current default | Size | Lighter option | Est. size | Tradeoff |
|---|---|---|---|---|---|
| Text embedding | EmbeddingGemma-300m, Q8_0 | ~330MB | Same model, **Q4_0** quant | ~170MB | Close to free — embeddings are lower-precision-tolerant; a 768-d vector barely shifts. Same registry slot, just a different GGUF file. |
| Image embedding | SigLIP2 base/256, fp16 ONNX | ~186MB | Same model, **int8** quant | ~95MB | Close to free, same reasoning as above — this slot is already the smallest, so the absolute savings are small. |
| Generative (text) | Qwen3-8B, Q4_K_M | ~5GB | **Qwen3-4B-Instruct-2507**, Q4_K_M *(already the v1.0 swap-test's documented alternative)* | ~2.5GB | Real tradeoff, but a mild one for *this* workload specifically: titles/summaries/tag-picks are short, JSON-schema-constrained outputs, not open-ended reasoning — a 4B model handles that class of task reasonably. Expect occasional blander titles/summaries on ambiguous notes. |
| Generative (text), aggressive | Qwen3-8B, Q4_K_M | ~5GB | **Qwen3-1.7B**, Q8_0 *(the same model mobile's molding slot already uses)* | ~1.83GB | **Don't do this one without also revisiting D5.** The whole mobile-draft-then-desktop-refines design (v0.12) assumes desktop's model is meaningfully bigger than the phone's — "desktop pass wins on conflict, since it runs a larger model." Same-size models would make that refinement pass pointless. Only makes sense paired with a mobile model downgrade too, and even then it's a design change, not just a config swap. |
| Captioning | SmolVLM2-2.2B-Instruct, Q4_K_M | ~2.2GB | **SmolVLM2-500M-Instruct**, Q4_K_M | ~500MB | Real tradeoff — noticeably weaker on dense screenshots/complex-layout OCR-fallback (the exact case tier-1 OCR doesn't cover). Description-only captioning (photos, simple images) degrades less. |

**If you just want the disk savings with the least quality risk:** do the two embedding-slot quant swaps only (saves ~250MB — small in absolute terms, since those slots were never the big ones) plus the Qwen3-8B → Qwen3-4B swap (saves ~2.5GB, the actual size driver). That combination gets desktop from ~7.7GB down to roughly **~5.2GB** without touching the model-family or the v0.12 refinement design. Going further (1.7B generative, or the 500M captioner) trades real, noticeable quality for the remaining ~3GB — a call worth making deliberately, not defaulting into.

---

## Non-model infrastructure (named here so it's not confused for a model)

These aren't models but are the "classical ML" half of ADR-0008's split — worth listing so this doc is a complete picture of what makes Tesseract's AI layer work:

| Component | Task | Where |
|---|---|---|
| `sqlite-vec` | Vector storage (both embedding spaces), brute-force cosine similarity queries | ADR-0008/0012, `db/migrations/0001_init.sql` |
| Hand-rolled DBSCAN | Density-based cluster discovery over unassigned text/image vectors (Sync) | `sync/mod.rs::dbscan` — v0.4 D6 named the `hdbscan` crate; deviated to a hand-rolled ~80-line DBSCAN, documented fallback taken |
| Normalized Levenshtein (`strsim` crate) | Tag-duplicate name matching (`f1`/`formula-one`, `recipes`/`recipies`) alongside embedding cosine | `insights/scan.rs` — v0.7 D6 |
| FTS5 | Keyword search, merged with vector similarity and a tag-name list by RRF (no generative synthesis) | Built in v0.9 (`db/migrations/0002_search.sql`, `search::keyword_search`); the tag list joined the fuse in 2026-08 |

---

## Where fallback status actually lives

The registry itself — `apps/desktop/src-tauri/src/ai/slots.rs` (`TEXT_MODELS`, `IMAGE_MODELS`, `GENERATIVE_MODELS`, `CAPTIONING_MODELS`, `AUDIO_MODELS`) — is the source of truth for what's *actually* swappable today. This doc explains the *why* behind each choice and tracks what ADRs/plans have promised but the registry doesn't have yet; if the two ever disagree, trust the registry and flag this doc as stale.
