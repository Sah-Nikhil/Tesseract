# Model research: text embedding, image embedding, speech-to-text

> Web research of 2026-12-22 by a Claude Sonnet 5.6 delegate; the main sizes, dates and licences were re-checked
> against their sources the same day. The MTEB averages are the delegate's own and were not recalculated.
> A dated snapshot that decides nothing. The speech section predates the desktop speech comparison of
> 2026-12-22, which measured seven models on the desktop.

Date: 2026-12-22. Target: Windows, RTX 4060 Laptop 8 GB, 16 GB RAM, Ryzen 7 7745HX. Content: English, Hindi, Hinglish.
Sizes are exact bytes from the Hugging Face tree API (`https://huggingface.co/api/models/<repo>/tree/main?recursive=true`), read 2026-12-22.
"HF created" means the repository creation date from the HF API, which can precede the public announcement.
Status: all three jobs done.

## Job 1: text embedding

### Current model

| Item | Value | Source |
|---|---|---|
| Model | EmbeddingGemma-300m, 302.9M params, 768-d (MRL 512/256/128) | https://huggingface.co/google/embeddinggemma-300m |
| Announced | 2025-09-04 (HF created 2025-07-17) | https://developers.googleblog.com/en/introducing-embeddinggemma/ |
| Licence | Gemma Terms of Use. **Not OSI-approved** | https://ai.google.dev/gemma/terms |
| File | `embeddinggemma-300M-Q8_0.gguf`, 328,577,056 | https://huggingface.co/unsloth/embeddinggemma-300m-GGUF |

### Benchmarks on one harness

The overall and Hindi columns are **computed by me** from the raw per-task JSON files in the public MTEB results repo (https://github.com/embeddings-benchmark/results), using the MTEB(Multilingual, v2) task list (https://github.com/embeddings-benchmark/mteb/blob/main/mteb/benchmarks/benchmarks/benchmarks.py).
Overall = simple mean over the 129 tasks each model shares with EmbeddingGemma-300m. Hindi = mean of the `hin` subsets over 19 tasks common to all listed models. This is not the leaderboard's exact weighting. Submissions to that repo may come from vendors. Full-precision checkpoints, not GGUF quants. No Hinglish benchmark was found for any model.

| Model | Overall | Hindi (19 tasks) | MIRACL hi | MLQA hi | Wikipedia retr. hi |
|---|---|---|---|---|---|
| **EmbeddingGemma-300m (current)** | 61.39 | 76.07 | 59.7 | 73.1 | 89.3 |
| EmbeddingGemma 2 | 60.62 | 77.38 | 60.6 | 71.8 | 87.7 |
| harrier-oss-v1-270m | 66.65 | 78.15 | 56.5 | 58.7 | 82.8 |
| jina-embeddings-v5-omni-nano (v5, **not** v5.1) | 65.54 | 78.76 | 59.3 | 72.7 | 87.4 |
| jina-embeddings-v5-omni-small (v5, **not** v5.1) | 67.05 | 78.25 | 59.3 | 73.2 | 87.7 |
| Qwen3-Embedding-0.6B | 64.44 | 76.12 | 53.2 | 62.5 | 83.5 |
| granite-embedding-311m-multilingual-r2 | 55.87 | 67.50 | 51.8 | 58.2 | 82.9 |
| granite-embedding-97m-multilingual-r2 | 51.87 | 58.32 | 47.1 | 44.8 | 79.7 |
| blink-multilingual-64M | 51.36 | 60.38 | 30.1 | 39.0 | 72.1 |

Vendor-reported MTEB(Multilingual, v2) on Google's own harness: EmbeddingGemma 2 61.36, EmbeddingGemma 1 61.15 (https://huggingface.co/google/embeddinggemma-2). The two sources disagree on the sign of a sub-1-point gap, so treat the two Gemmas as equal overall.

### Candidates

| Model / params | Released | Licence | File repo, quant, bytes | Dims | Windows runtime | Hindi evidence | Benchmark vs current | Main weakness |
|---|---|---|---|---|---|---|---|---|
| EmbeddingGemma-300m **QAT Q4_0** / 303M | QAT checkpoints in the v1 card | Gemma terms (not OSI) | `ggml-org/embeddinggemma-300M-qat-q4_0-GGUF`, Q4_0, **277,852,192** (-15%) | 768 | llama.cpp, same arch as today | Not measured per language for the quant | Vendor MTEB ML v2: Q4_0 60.62, Q8_0 60.93, mixed precision 60.69 (https://ai.google.dev/gemma/docs/embeddinggemma/model_card) | Small saving (51 MB); thresholds still need a check |
| **EmbeddingGemma 2** (text tower) / 270M | 2026-10-06 (https://blog.google/innovation-and-ai/technology/developers-tools/embeddinggemma-2) | **Apache 2.0** (https://huggingface.co/google/embeddinggemma-2) | `ggml-org/embeddinggemma-2-GGUF`, Q8_0, **309,855,456** (-6%). `unsloth/embeddinggemma-2-GGUF`: UD-Q6_K_XL 248,812,032; UD-Q4_K_XL 175,673,856 (quant quality not verified) | 768, MRL | llama.cpp support merged 2026-10-06 (https://github.com/ggml-org/llama.cpp/pull/30054), **after b11247** (2026-09-29, https://github.com/ggml-org/llama.cpp/releases/tag/b11247), so `llama-server` must be bumped | MTEB Hindi above | 60.62 vs 61.39 overall; 77.38 vs 76.07 Hindi; retrieval mixed | No real text gain. Card says never run it in `float16` (NaN or silent degradation) |
| harrier-oss-v1-270m / 268M | 2026-03-30 (HF created) | MIT (https://huggingface.co/microsoft/harrier-oss-v1-270m) | `mykor/harrier-oss-v1-270m-GGUF` (community), Q8_0, 291,544,768 | **640, needs a schema change** | llama.cpp via community GGUF; pooling parity not verified | MTEB Hindi above | Vendor card 66.5; my figure 66.65 vs 61.39 | Much worse on Hindi retrieval (MLQA 58.7 vs 73.1). 640-d |
| jina-embeddings-v5.1-omni-nano / ~0.95B total with one adapter, all modalities | HF created 2026-11-10 | **CC BY-NC 4.0, non-commercial, not OSI** (https://huggingface.co/jinaai/jina-embeddings-v5.1-omni-nano) | `jinaai/jina-embeddings-v5.1-omni-nano-retrieval-GGUF`, Q8_0, **232,894,272** (-29%); Q4_K_M 156,976,736 | 768, MRL | **Needs Jina's llama.cpp fork** (https://huggingface.co/jinaai/jina-embeddings-v5.1-omni-nano-retrieval-GGUF) | Only v5 (not v5.1) measured per language | Vendor MTEB ML v2 65.5 (v5 and v5.1 the same) | Licence and forked runtime |
| Qwen3-Embedding-0.6B / 596M | 2025-06-03 | Apache 2.0 (https://huggingface.co/Qwen/Qwen3-Embedding-0.6B) | `Qwen/Qwen3-Embedding-0.6B-GGUF`, Q8_0, 639,150,592 | 1024, MRL | llama.cpp | Above | 64.44 vs 61.39; Hindi equal | About 2x the size, no Hindi gain |
| granite-embedding-311m-multilingual-r2 / 312M | 2026-04-29 | Apache 2.0 (https://huggingface.co/ibm-granite/granite-embedding-311m-multilingual-r2) | `mykor/granite-embedding-311m-multilingual-r2-GGUF`, Q8_0 347,018,080; Q6_K 276,259,232 | 768, MRL | llama.cpp (https://github.com/ggml-org/llama.cpp/pull/22716); a ModernBERT GELU fix landed after b11247 (https://github.com/ggml-org/llama.cpp/pull/30108) | Hindi listed as an enhanced language | 55.87 vs 61.39; Hindi 67.50 vs 76.07 | Clearly worse |

Also ruled out: `granite-embedding-97m-multilingual-r2` (115,061,088 Q8_0, but 384-d and far worse in Hindi); `blink-multilingual-64M` (MIT, 64 MB int8, static model, 256-d, weak Hindi retrieval, https://huggingface.co/minishlab/blink-multilingual-64M); `Mistral-Multimodal-Embed-1B` (Q8_0 1,321,493,024, too big); `WeMM-Embedding-Omni-0.9B` (Q8_0 language file 1,268,517,216, too big).

### Pick for job 1

- **Best smaller swap:** EmbeddingGemma-300m QAT Q4_0 (277,852,192). Vendor loss 0.31 MTEB points against QAT Q8_0. Confidence medium.
- **Best same-size upgrade:** none that is clearly better with a stock runtime and 768-d. EmbeddingGemma 2 Q8_0 is a sideways move whose real gain is the Apache 2.0 licence (and an image path, see job 2).
- **Verdict: keep current.** Confidence high.
- **Local test must check:** recall@k on real English, Hindi and Hinglish (both scripts) notes; duplicate and tag thresholds re-tuned on the new vectors; for EG2, no NaN on CUDA at Q8_0 and parity with the reference implementation.

## Job 2: image embedding (near-duplicate detection)

### Current model

| Item | Value | Source |
|---|---|---|
| Model | SigLIP2 base patch16-256, vision tower only, fp16 ONNX, 768-d | https://huggingface.co/google/siglip2-base-patch16-256 |
| Released | February 2025 (paper 2502.14786; HF created 2025-02-17) | https://arxiv.org/abs/2502.14786 |
| Licence | Apache 2.0 | https://huggingface.co/google/siglip2-base-patch16-256 |
| File | `onnx/vision_model_fp16.onnx`, 186,131,676 | https://huggingface.co/onnx-community/siglip2-base-patch16-256-ONNX |

**No copy-detection benchmark for SigLIP2 base was found.** So nothing below is a direct head-to-head against the current model.

### Copy-detection numbers that do exist (one paper, one table each)

From the SSCD paper (authors are Meta, who built SSCD), https://arxiv.org/abs/2202.10261:

| System | Copydays+10k, mAP strong | Copydays+10k, uAP | DISC2021 uAP / uAP with score norm |
|---|---|---|---|
| SSCD ResNet50, 512-d | 86.6 | 98.1 | 61.5 / 72.5 (`disc_mixup`) |
| SSCD large (ResNeXt101), 1024-d | 93.6 | 97.1 | 63.7 / 75.3 |
| DINO ViT-B/16, 1536-d | 82.8 | 92.3 | 32.2 / 53.8 (ImageNet-trained baseline) |

DINOv3 (https://arxiv.org/abs/2508.10104) reports +10.8 points (Met) and +7.6 (AmsterTime) over DINOv2 on instance retrieval, at its large sizes. No small-model copy-detection figure was found.

### Candidates

| Model / params | Released | Licence | File repo, quant, bytes | Dims | Windows runtime | Benchmark vs current | Main weakness |
|---|---|---|---|---|---|---|---|
| **SSCD `disc_mixup`** (ResNet50) / 24.6M | paper 2022-02; repo 2022-03 (archived) | MIT (https://huggingface.co/chadloder/sscd-onnx; upstream https://github.com/facebookresearch/sscd-copy-detection) | `chadloder/sscd-onnx` `sscd_disc_mixup_fp32.onnx`, **98,152,742** (-47%). `nutszebra/sscd_onnx` fp32 98,156,202 | 512 | ONNX Runtime; the packager reports CPU and CUDA within 4e-5 of Meta's model (third party, not Meta) | Table above; none vs SigLIP2 | **Use FP32:** fp16 drops to cosine 0.965-0.976 on blank or solid images. Not for text-heavy images. 320x320 preprocessing must match exactly |
| SSCD `disc_large` / 44.2M | same | MIT | `nutszebra/sscd_onnx` `sscd_disc_large.onnx`, 176,697,992 (-5%); fp16 88,403,764 (unverified) | **1024** | ONNX Runtime | Best copy-detection row above | 1024-d breaks the 768-d table without PCA |
| SigLIP2 base-256, **int8** (same model) | as current | Apache 2.0 | `onnx/vision_model_int8.onnx`, 94,737,653 (-49%); `q4f16` 54,723,009 | 768 | ONNX Runtime; int8 is mainly a CPU path | No fidelity figure found for int8 or q4 | Unknown drift near the 0.96 threshold |
| DINOv3 ViT-S/16 / ~21.6M | 2025-08 | **DINOv3 License, not OSI** (https://github.com/facebookresearch/dinov3/blob/main/LICENSE.md) | `onnx-community/dinov3-vits16-pretrain-lvd1689m-ONNX`, fp32 data 86,347,776; q4 data 14,684,160 | 384 | ONNX Runtime | No small-size copy figure found | Licence, gated original weights |
| DINOv3 ViT-B/16 / 85.7M | 2025-08 | DINOv3 License, not OSI | `...dinov3-vitb16...-ONNX`, int8-style "quantized" data 85,991,424 (-54%); q4 data 55,910,400; fp32 342,564,864 | 768 | ONNX Runtime | No small-size copy figure found | Licence; quantised fidelity unknown |
| DINOv2-small / 22.1M | 2023 | Apache 2.0 (https://huggingface.co/facebook/dinov2-small) | `Xenova/dinov2-small` `onnx/model_fp16.onnx`, 44,427,534 | 384 | ONNX Runtime | No same-table figure for small | Older, weaker than DINOv3 on retrieval |
| TinyCLIP ViT-8M/16 / 23.4M (both towers) | 2023-12 (HF created) | MIT | `onnx-community/TinyCLIP-ViT-8M-16-Text-3M-YFCC15M-ONNX`, full model fp16 47,180,275 | not checked | ONNX Runtime | No copy figure found | Zero-shot model, not built for copies |
| MobileCLIP / MobileCLIP2 | 2024 / 2025-08 | **Apple research-only** (https://github.com/apple/ml-mobileclip/blob/main/LICENSE_MODELS) | `Xenova/mobileclip_s2` `vision_model_fp16.onnx`, 71,710,175 (v1) | 512 | ONNX Runtime | No copy figure found | Licence rules it out for a shipped app |
| Perceptual hash (PDQ, pHash), non-AI | n/a | PDQ is part of https://github.com/facebook/ThreatExchange | no model file; 0 bytes of weights | 256-bit for PDQ | plain code | No independent head-to-head found. The MONET paper reports pHash missing crops and overlays that SSCD catches, qualitatively (https://arxiv.org/abs/2605.21272) | Misses crops, overlays and re-framing |

Notes:
- The image table is `FLOAT[768]` (`apps/desktop/src-tauri/src/db/migrations/0001_init.sql:139-141`). A 512-d vector can be zero-padded to 768: dot products and norms are unchanged, so cosine is identical and no schema change is needed. Every image still needs re-embedding and the threshold must change.
- SSCD thresholds differ completely from 0.96. Meta quotes 0.75 for 90% precision on DISC (https://github.com/facebookresearch/sscd-copy-detection); the packager found about 0.37 gave 99% precision on CD10K strong copies, fitted in-sample.
- EmbeddingGemma 2 also has a vision tower (`vision_encoder_quantized` ONNX data 195,228,672) in the same 768-d space as its text model (https://huggingface.co/google/embeddinggemma-2). That would be the route to text-to-image search, but its copy-detection quality is unmeasured.

### Pick for job 2

- **Best smaller swap:** SSCD `disc_mixup` FP32 (98,152,742; MIT; built for copy detection). Confidence medium, because there is no head-to-head against SigLIP2. It gives up the option of adding the SigLIP2 text tower for text-to-image search later.
- **Best same-size upgrade:** none that fits cleanly. SSCD large scores higher but is 1024-d.
- **Keep current** if text-to-image search is planned on SigLIP2.
- **Local test must check:** labelled pairs from real images (re-encode, resize, crop, screenshot, overlay, and hard negatives such as two screenshots of the same app); recall at a fixed false-positive rate for SigLIP2 fp16 at 0.96, SigLIP2 int8, SSCD, and PDQ; blank and solid images filtered first.

## Job 3: speech-to-text

### Current model

| Item | Value | Source |
|---|---|---|
| Model | Whisper large-v3-turbo, ~809M params | https://huggingface.co/openai/whisper-large-v3-turbo |
| Released | 2024-09-30 | https://github.com/openai/whisper (commit "large-v3-turbo model (#2361)") |
| Licence | MIT | https://huggingface.co/openai/whisper-large-v3-turbo |
| File | `ggml-large-v3-turbo-q5_0.bin`, 574,041,195 | https://huggingface.co/ggerganov/whisper.cpp |

### Project's own phone lab (phone-measured, small sample)

Source: `docs/research/voice-transcription/PHONE_LAB_2026_12.md` §§ 2, 4, 5. Nothing Phone (3a) Pro, CPU only; 10 English (incl. 1 noisy), 9 Hindi (FLEURS), 8 Hinglish (MUCS) speech clips, 7 non-speech clips. WER %. "xWER" is the lab's lenient cross-script measure, not a published metric. Desktop runtime and decoder settings differ, so these are not desktop figures.

| Model (runtime, quant) | en | hi | hi-mixed WER / xWER | Silence words (hits/7) |
|---|---|---|---|---|
| **Whisper turbo Q5_0 (current, whisper.rn)** | 11.1 | 35.5 | 43.0 / 29.8 | 4 (2), "Thank you." |
| Nemotron 3.5 ASR 0.6B Q8_0 (transcribe.cpp) | 19.2 | 8.8 | 33.6 / 15.8 | 0 |
| SraVaani **1.0** Q8_0 (transcribe.cpp) | 29.4-29.7 | 7.8 | 35.4 / 18.4 | 0 |
| Oriserve Apex Q5_0 `-nt` (turbo fine-tune, whisper.rn) | 18.1 | 105.1 / 16.9 (writes Roman) | 81.9 / **10.8** | 7 (7) |
| Parakeet TDT 0.6B v3 Q8_0 | 10.8-11.4 | no Hindi | not run | 0 |
| Qwen3-ASR 0.6B Q8_0 | 11.7 | 15.2 | not run | 7 (7), "The." |
| Indic-Transcribe Flex Q5_K_M (973 MiB) | 19.2 | 6.8 | 32.7 / 17.0 | 15 (7) |

SraVaani 1.5 is **not** in the lab.

### Outside numbers (separate tables; do not mix)

| Source | Measured by | Figures |
|---|---|---|
| https://sthanika.ai/research/what-it-actually-said (2026-09-24), IndicVoices Hindi | independent | IndicConformer 14.40, SraVaani 1.0 14.50, Qwen3-ASR-1.7B 22.50, Nemotron 3.5 24.16. Whisper turbo: no Hindi-only figure in the text read; it was ruled out for script drift on the pooled 14-language run (138%) |
| https://vaani.iisc.ac.in/models/sravaani-1.5 (December 2026), 18 languages, 9 test sets | vendor (ARTPARK-IISc) | SraVaani 1.5 20.1 average, SraVaani 1.0 22.3; Hindi 1.7 points better than 1.0; Whisper not compared |
| https://huggingface.co/nvidia/nemotron-3.5-asr-streaming-0.6b, FLEURS | vendor | Hindi 6.81 (language given, 1.12 s) to 8.13 (80 ms); auto-detect 11.47 at 80 ms; English 7.91 at 1.12 s |
| https://huggingface.co/zencastr/nemotron-3.5-asr-streaming-0.6b-hindi | fine-tuner | Voice Arena Hindi OI-WER: base Nemotron 12.44, fine-tune 7.42 |

No same-table figure for Whisper large-v3-turbo against these on Hindi was obtained. The Hindi results of the Hugging Face Open ASR Leaderboard sit in a dataset that refused anonymous download (https://huggingface.co/datasets/hf-audio/multilingual_evals).

### Candidates

| Model / params | Released | Licence | File repo, quant, bytes | Windows runtime | Hindi / Hinglish | Main weakness |
|---|---|---|---|---|---|---|
| **Nemotron 3.5 ASR streaming 0.6B** / 638M | 2026-06-04 (card) | OpenMDW-1.1, permissive; OSI status not checked | `handy-computer/nemotron-3.5-asr-streaming-0.6b-gguf`: Q4_K_M 495,831,520 (-14%); **Q5_K_M 559,647,200 (-3%)**; Q8_0 751,094,240 (+31%) | transcribe.cpp; token timestamps; no length limit (https://github.com/handy-computer/transcribe.cpp/blob/main/docs/models/nemotron-3.5-asr-streaming-0.6b.md) | Lab above; only Q8_0 measured | English worse than turbo in the lab (19.2 vs 11.1) |
| **SraVaani 1.5** / ~458M | December 2026 (HF created 2026-12-09) | MIT (https://huggingface.co/ARTPARK-IISc/SraVaani-1.5, gated) | `RamanaS25/sravaani-1.5-gguf` (**community**, created 2026-12-20): **Q4_K_M 359,503,904 (-37%)**; Q8_0 540,186,656 (-6%) | transcribe.cpp 0.4.2+, `parakeet` arch; word timestamps | Writes English words in Latin script inside Hindi: the Hinglish case. Not lab-measured | No punctuation or capitals; English 14.7% on the original card; transcribe.cpp uses ~20 s local attention on long files; silence behaviour unknown (https://huggingface.co/RamanaS25/sravaani-1.5-gguf) |
| SraVaani 1.0 / 430M | HF created 2026-02-02 | MIT | Project's hosted `sravaani-1.0-Q8_0.gguf`, 524,326,080 (`packages/shared/src/speech-setup.ts`) | transcribe.cpp | Lab: hi 7.8 | English 29.4-29.7: unfit as the only desktop model |
| Oriserve Whisper-Hindi2Hinglish-Apex (turbo fine-tune) / 809M | HF created 2025-10-29 | Apache 2.0 (https://huggingface.co/Oriserve/Whisper-Hindi2Hinglish-Apex) | `Oriserve/...-Apex` safetensors only (1,617,825,448); Q5_0 must be converted (~547 MiB as measured in the lab) | **whisper.cpp, drop-in** | Lab xWER 10.8 on Hinglish; Roman output only | Invents words on silence; needs VAD gating; literal Hindi output is Roman |
| zencastr Hindi Nemotron fine-tune / 638M | 2026-12-16 | **Indic Open Model License v1.0, not OSI** | `zencastr/nemotron-3.5-asr-streaming-0.6b-hindi` `q8_0.gguf`, 812,867,552 (+42%) | transcribe.cpp | 12.44 to 7.42 on Voice Arena | Transcribes Hindi only, so it cannot be the single model |
| Qwen3-ASR 0.6B / 938M | 2026-01 (HF created 2026-01-28) | Apache 2.0 | `handy-computer/Qwen3-ASR-0.6B-gguf` Q4_K_M 589,560,480 | transcribe.cpp; **no timestamps** (https://github.com/handy-computer/transcribe.cpp/blob/main/docs/models/qwen3-asr.md) | Lab hi 15.2 | No line timestamps; writes on silence. Ruled out |

Ruled out: `cohere-transcribe-2.0-nano` (2026-12-04, Apache 2.0, Q8_0 527,797,280, strong on English, but **no Hindi** among its 14 languages, https://huggingface.co/CohereLabs/cohere-transcribe-2.0-nano); Parakeet TDT v3 / Ultra (no Hindi); Indic-Transcribe Flex/Core (Q8_0 ~1.41 GB, invents words on silence); IndicConformer (no ggml/GGUF path found); Voxtral Realtime 4B (too large); Trelis `whisper-hinglish-preview` (large-v3 based, bigger than turbo; vendor table https://huggingface.co/Trelis/whisper-hinglish-preview).

### Runtime cost of leaving Whisper

- transcribe.cpp v0.6.0 (2026-12-07) ships `windows-x86_64-cuda` (260,549,781 bytes) and `cpu-vulkan` (18,044,508) archives, against the current 674,539,285-byte CUDA download (https://github.com/handy-computer/transcribe.cpp/releases/tag/v0.6.0). Whether the CUDA archive needs extra NVIDIA DLLs was **not verified**.
- No bundled HTTP server was found. The desktop would link the library (Rust binding `bindings/rust/transcribe-cpp`) or write its own small server, and port the word-to-line grouping the phone module does (`tcpp_lines.h`). It could still run Whisper turbo through the same library.

### Pick for job 3

- **Best smaller swap:** SraVaani 1.5 Q8_0 (540 MB) or Q4_K_M (360 MB). Confidence **low**: community conversion two days old, no local measurement, no punctuation, weaker English.
- **Best same-size upgrade:** Nemotron 3.5 ASR 0.6B (Q5_K_M same size, unmeasured; Q8_0 lab-measured, +31%). Confidence medium for Hindi and silence, **low for English**, where the lab has turbo ahead.
- **Verdict:** **keep current until a desktop test**, but do not treat that as "it is good enough": on the phone lab it was far behind on Hindi (35.5 vs 8.8) and wrote "Thank you." on silence.
- **Local test must check:** real memos in English, Hindi and Hinglish from 5 s to 30 min, on the RTX 4060: turbo (current `whisper-server` settings, with and without VAD) vs Nemotron Q8_0 and Q5_K_M vs SraVaani 1.5 Q8_0 and Q4_K_M vs Apex Q5_0 with VAD; WER by language, English-word script in Hinglish, words written on silence, line-timestamp accuracy, punctuation, long-file behaviour and hangs (the lab saw one SraVaani 1.0 hang on a 41 s clip on an older build), and GPU memory alongside the other models.
