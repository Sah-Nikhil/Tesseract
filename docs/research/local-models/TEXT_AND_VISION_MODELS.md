# Local model research: text generation and captioning (checked 2026-12-22)

> Web research of 2026-12-22 by a Claude Sonnet 5.6 delegate; the main sizes, licences and the benchmark rows behind
> the picks were re-checked against their sources the same day. A dated snapshot that decides nothing.
>
> **Superseded in part.** The text pick (Qwen3.5-4B) did not hold up on real notes: see
> [LOCAL_TEXT_MODEL_TEST.md](LOCAL_TEXT_MODEL_TEST.md). The vision section missed Qwen3.5-2B
> (`unsloth/Qwen3.5-2B-GGUF`, Q4_K_M 1,280,835,840 + F16 projector 668,227,264 bytes, Apache-2.0).

Target: llama.cpp `llama-server` **b11247** (Vulkan x64), published 2026-09-29 ([release](https://github.com/ggml-org/llama.cpp/releases/tag/b11247)). RTX 4060 Laptop 8 GB, 16 GB RAM. Nothing was run or benchmarked locally; no weights were downloaded (only HF file listings, model cards, and the metadata header of some mmproj files).

Byte counts come from the HF tree API of the repo linked (`https://huggingface.co/api/models/<repo>/tree/main`). Parameter counts are HF `safetensors` totals (they include vision/audio towers where present).

## Read this first

- **b11247 supports** the architectures `qwen35`, `gemma4`, `lfm2`, `mistral3`, `granite`, `glm4`, `paddleocr` ([llama-arch.cpp @ b11247](https://github.com/ggml-org/llama.cpp/blob/b11247/src/llama-arch.cpp)). It has **no `lfm3`**.
- **Newer families that need a llama.cpp bump:** LFM3 (b11960+), MiniCPM-V 4.7, MiniCPM-OCR 1.0.
- **No small Qwen4, Qwen3.8 or Qwen3.6 exists** in the [Qwen HF listing](https://huggingface.co/Qwen): the newest small Qwen is Qwen3.5 (0.8B to 9B). Qwen4 is 35B-A3B only (created 2026-12-03).
- **No Hinglish benchmark was found for any candidate.** Hinglish quality can only be settled by a local test.
- **Gemma 4 E2B/E4B has an open llama.cpp bug** that matches this app's setup (JSON schema with thinking off can emit a thought channel and run to `max_tokens`): [issue #30256](https://github.com/ggml-org/llama.cpp/issues/30256) (closed as stale, not fixed), fix [PR #30722](https://github.com/ggml-org/llama.cpp/pull/30722) still open.

---

# Job 1: generative text (titles, summaries, tags, cluster names)

## Current model

| Model | Params | Released | Licence | GGUF / bytes |
|---|---|---|---|---|
| Qwen3-8B Q4_K_M | 8.19B | 2025-04-29 ([Qwen blog](https://qwenlm.github.io/blog/qwen3/)) | Apache-2.0 ([card](https://huggingface.co/Qwen/Qwen3-8B)) | [Qwen/Qwen3-8B-GGUF](https://huggingface.co/Qwen/Qwen3-8B-GGUF) 5,027,783,488 |

Baseline, non-thinking mode, vendor measured ([Qwen3 technical report](https://arxiv.org/html/2505.09388v1), Table 18): IFEval strict **83.0**, Multi-IF **69.2**, MMMLU (14 languages) **66.9**.

## Candidates

| Model (params) | Released / licence | GGUF repo, quant, bytes | llama.cpp | Hindi / multilingual | Main weakness |
|---|---|---|---|---|---|
| **Qwen3.5-4B** (4.66B) | 2026-03-02 ([AA](https://artificialanalysis.ai/models/qwen3-5-9b) dates the series; HF repo created 2026-02-27). Apache-2.0 ([card](https://huggingface.co/Qwen/Qwen3.5-4B)) | [unsloth](https://huggingface.co/unsloth/Qwen3.5-4B-GGUF) Q4_K_M 2,740,937,888; [ggml-org](https://huggingface.co/ggml-org/Qwen3.5-4B-GGUF) Q4_K_M 3,032,091,584 | `qwen35`, in b11247 | 201 languages claimed ([card](https://huggingface.co/Qwen/Qwen3.5-4B)); no Hindi-only figure found | Thinks by default, so thinking must be turned off; vendor scores may be with thinking on |
| **Qwen3.5-9B** (9.65B) | 2026-03-02 (same source). Apache-2.0 ([card](https://huggingface.co/Qwen/Qwen3.5-9B)) | [unsloth](https://huggingface.co/unsloth/Qwen3.5-9B-GGUF) Q4_K_M 5,680,522,464 (+0.65 GB, +13%) | `qwen35`, in b11247 | 201 languages; Hindi Global-MMLU 0.64 vs 0.50 for Qwen3-8B (see below) | Slightly bigger; 8 GB fit with 2+ slots not measured |
| **LFM3-1.7B** (1.73B) | HF 2026-10-23. **LFM Open License 1.0, not OSI-approved**; commercial use limited at US$10M revenue ([LICENSE](https://huggingface.co/LiquidAI/LFM3-1.7B/blob/main/LICENSE)) | [LiquidAI](https://huggingface.co/LiquidAI/LFM3-1.7B-GGUF) Q4_K_M 1,099,627,808 | **Needs b11960+** ([GGUF card](https://huggingface.co/LiquidAI/LFM3-1.7B-GGUF)) | Hindi listed among 16 languages ([card](https://huggingface.co/LiquidAI/LFM3-1.7B)) | Reasoning on by default; card says `enable_thinking=False` "can be inconsistent" |
| **Gemma 4 E4B** (8.0B incl. towers) | 2026-03-31 ([release log](https://gemma.ai/models/releases/)). Apache-2.0 ([card](https://huggingface.co/google/gemma-4-E4B-it)) | [ggml-org](https://huggingface.co/ggml-org/gemma-4-E4B-it-GGUF) Q4_0 4,590,807,392; [unsloth](https://huggingface.co/unsloth/gemma-4-E4B-it-GGUF) Q4_K_M 4,977,171,584; [Google QAT](https://huggingface.co/google/gemma-4-E4B-it-qat-q4_0-gguf) q4_0 5,154,941,280 | `gemma4`, in b11247, **but see bug above** | Pre-trained on 140+ languages; MMMLU 76.6 ([card](https://huggingface.co/google/gemma-4-E4B-it)) | JSON schema + thinking-off bug |
| **Ministral 3 8B** (8.92B) | 2025-12-02 ([Mistral](https://mistral.ai/news/mistral-3)). Apache-2.0 | [mistralai](https://huggingface.co/mistralai/Ministral-3-8B-Instruct-2512-GGUF) Q4_K_M 5,198,911,904 | `mistral3`, in b11247 | Hindi **not** named in the [card](https://huggingface.co/mistralai/Ministral-3-8B-Instruct-2512) language list | Older; no Hindi evidence |
| **Granite 4.2 8B** (8.79B) | HF 2026-08-07. Apache-2.0 | [ibm-granite](https://huggingface.co/ibm-granite/granite-4.2-8b-GGUF) Q4_K_M 5,347,917,952 (3B: [2,244,011,552](https://huggingface.co/ibm-granite/granite-4.2-3b-GGUF)) | `granite`, in b11247 | Hindi **not** in tested languages ([card](https://huggingface.co/ibm-granite/granite-4.2-8b)) | Built for agents/code; no Hindi |

## Benchmarks (compare only inside one table)

**Table A: Liquid's LFM3-1.7B card** ([source](https://huggingface.co/LiquidAI/LFM3-1.7B)), vendor = Liquid. Qwen3-8B absent.

| | LFM3-1.7B | Qwen3.5-4B | Qwen3.5-9B | Gemma 4 E4B | MiniCPM5-2B |
|---|---|---|---|---|---|
| IFEval | 96.66 | 92.52 | 92.08 | 90.02 | 87.83 |
| Multi-IF | 89.10 | 80.32 | 84.44 | 81.03 | 73.19 |

**Table B: Qwen3.5 card** ([source](https://huggingface.co/Qwen/Qwen3.5-9B)), vendor = Qwen.

| | Qwen3.5-4B | Qwen3.5-9B |
|---|---|---|
| IFEval | 89.8 | 91.5 |
| IFBench | 59.2 | 64.5 |
| MMMLU | 76.1 | 81.2 |

Table B is not the same harness as the Qwen3-8B baseline (83.0 / 66.9 above). Same vendor, but the MMMLU set and thinking mode may differ. The gap is suggestive, not measured.

**Table C: MiniCPM5-2B card** ([source](https://huggingface.co/openbmb/MiniCPM5-2B)), IFEval: MiniCPM5-2B 86.7, Qwen3.5-4B 90.2, Qwen3.5-2B 77.5, Granite 4.2 3B 93.7, **Gemma 4 E4B 44.4, E2B 31.4**. This contradicts Table A's 90.02 for E4B. Vendor tables for small models are very harness-sensitive (possibly the thought-channel behaviour; not confirmed).

**Independent**
- Artificial Analysis Intelligence Index, reasoning mode, March 2026 index: Qwen3.5-9B 32, Qwen3.5-4B 27 ([article](https://artificialanalysis.ai/articles/qwen3-5-small-models)). Qwen3-8B not listed there; newer index versions show no value for these models.
- Hindi, direct against the current model: Global-MMLU Hindi, **Qwen3-8B 0.50 vs Qwen3.5-9B 0.64** ([arXiv 2612.14333](https://arxiv.org/html/2612.14333), Table 8). Unreviewed preprint, only 50 questions, knowledge questions rather than summarising.

## Pick (text)

- **Best smaller swap: Qwen3.5-4B Q4_K_M** (2.74 to 3.03 GB, 40 to 45% smaller). Runs on b11247, Apache-2.0. Confidence **medium**: vendor tables put it above Qwen3-8B's published numbers, but not in the same harness.
- **Best same-size upgrade: Qwen3.5-9B Q4_K_M** (5.68 GB). Confidence **medium-high**: the only candidate with a direct Hindi comparison against Qwen3-8B.
- **Watch: LFM3-1.7B** (1.1 GB) after a llama.cpp bump, if the licence is acceptable. Confidence low until tested.

**A local test must check** (same prompts, Qwen3-8B vs 4B vs 9B):
1. JSON-schema output is valid and `reasoning_content` is empty with `enable_thinking: false`, including tag `enum` arrays (a Qwen3.5 enum bug, [#20178](https://github.com/ggml-org/llama.cpp/issues/20178), was closed 2026-04-10; verify).
2. Hindi (Devanagari) and Hinglish notes: title language/script matches the note, no unwanted translation, summary invents nothing.
3. Tag picking precision, and cluster names on real clusters.
4. Peak VRAM and latency with 2+ slots at 4096 ctx per slot on Vulkan.

---

# Job 2: captioning VLM (photo captions, reading screenshots/documents, diagram words)

## Current models

| Model | Params | Released | Licence | Files / bytes |
|---|---|---|---|---|
| SmolVLM2-2.2B-Instruct | 2.25B | 2025-02-20 ([HF blog](https://huggingface.co/blog/smolvlm2)) | Apache-2.0 ([card](https://huggingface.co/HuggingFaceTB/SmolVLM2-2.2B-Instruct)) | [ggml-org](https://huggingface.co/ggml-org/SmolVLM2-2.2B-Instruct-GGUF) Q4_K_M 1,112,602,656 + mmproj Q8_0 592,523,200 = 1,705,125,856 |
| Moondream2 2025-04-14 (fallback) | 1.93B | 2025-04-14 ([release note](https://moondream.ai/blog/moondream-2025-04-14-release)) | Apache-2.0 ([card](https://huggingface.co/moondream/moondream-2b-2025-04-14)) | [moondream2-gguf](https://huggingface.co/moondream/moondream2-gguf) f16 2,839,534,976 + mmproj 909,777,984 = 3,749,312,960 |

Note: the desktop registry (`ai/slots.rs`) uses the `ggml-org/moondream2-20250414-GGUF` files, which sum to 3,749,313,056 bytes, 96 bytes more than the files listed here.

Vendor baselines: SmolVLM2 OCRBench 72.9, DocVQA 79.98, TextVQA 73.21, MMMU 42 ([card](https://huggingface.co/HuggingFaceTB/SmolVLM2-2.2B-Instruct)). Moondream2 DocVQA 79.3, TextVQA 76.3 (2025-04-14) and OCRBench 61.2 (2025-03-27) ([changelog](https://huggingface.co/vikhyatk/moondream2)).

## Candidates

| Model (params) | Released / licence | GGUF repo, quant, bytes (model + mmproj = total) | llama.cpp | Hindi / multilingual | Main weakness |
|---|---|---|---|---|---|
| **LFM3-VL-2B** (1.92B) | HF 2026-10-19. LFM 1.0, **not OSI-approved** | [LiquidAI](https://huggingface.co/LiquidAI/LFM3-VL-2B-GGUF) Q4_K_M 1,099,627,808 + Q8_0 203,031,872 = **1,302,659,680** | **Needs b11960+** ([card](https://huggingface.co/LiquidAI/LFM3-VL-2B)); projector `lfm3vl` not in b11247 | Hindi among 16 languages ([card](https://huggingface.co/LiquidAI/LFM3-VL-2B)) | Best scores are in thinking mode; no-think is much weaker (OCRBench v2 48.1 vs 63.5) |
| **LFM2.5-VL-3B** (3.12B) | 2026-08-12 ([Liquid](https://www.liquid.ai/blog/lfm2-5-vl-3b)). LFM 1.0, **not OSI-approved** | [LiquidAI](https://huggingface.co/LiquidAI/LFM2.5-VL-3B-GGUF) Q4_K_M 1,674,455,072 + Q8_0 583,109,984 = **2,257,565,056** | `lfm2`, in b11247. LFM2 tiling/resize fixes merged later ([#30261](https://github.com/ggml-org/llama.cpp/pull/30261), [#30943](https://github.com/ggml-org/llama.cpp/pull/30943)), so b11247 may read images less well | Hindi among 16 languages ([card](https://huggingface.co/LiquidAI/LFM2.5-VL-3B)) | Weak reasoning (MMMU 47.2 in Table D) |
| **Qwen3.5-4B** (4.66B) | 2026-03-02. Apache-2.0 | [ggml-org](https://huggingface.co/ggml-org/Qwen3.5-4B-GGUF) Q4_K_M 3,032,091,584 + Q8_0 366,894,560 = **3,398,986,144**; or [unsloth](https://huggingface.co/unsloth/Qwen3.5-4B-GGUF) Q4_K_M 2,740,937,888 + F16 672,423,616 = 3,413,361,504 | `qwen35` + `qwen3vl_merger`, in b11247 | 201 languages claimed | Twice SmolVLM2's size; thinking on by default |
| **GLM-OCR** (1.33B), OCR only | HF 2026-01-30. MIT | [ggml-org](https://huggingface.co/ggml-org/GLM-OCR-GGUF) Q8_0 950,433,408 + Q8_0 484,403,648 = **1,434,837,056** | `glm4`, in b11247 | Hindi: not found | Cannot replace a captioner |
| **PaddleOCR-VL-1.8** (0.96B), OCR only | 2026-12-03 ([card](https://huggingface.co/PaddlePaddle/PaddleOCR-VL-1.8)). Apache-2.0 | [PaddlePaddle](https://huggingface.co/PaddlePaddle/PaddleOCR-VL-1.8-GGUF) 935,768,736 + 881,770,560 = **1,817,539,296** | `paddleocr`, in b11247 (arch and projector present; this version untested) | Vendor reports Hindi 70.82 (v1.6) to 94.32 (v1.8) ([card](https://huggingface.co/PaddlePaddle/PaddleOCR-VL-1.8)) | Transcribes, does not caption or describe |
| **MiniCPM-V-4.7-1B** (1.55B) | 2026-10-12 ([repo](https://github.com/OpenBMB/MiniCPM-V)). Apache-2.0 | [openbmb](https://huggingface.co/openbmb/MiniCPM-V-4.7-1B-gguf) Q4_K_M 672,003,680 + F16 1,110,117,984 = **1,782,121,664** | Needs newer: [PR #29416](https://github.com/ggml-org/llama.cpp/pull/29416) merged 2026-10-10, fix [#32995](https://github.com/ggml-org/llama.cpp/pull/32995) 2026-12-10 | Multilingual 77.4 (Table D) | Below LFM3-VL-2B on nearly all Table D rows |

Also seen, not shortlisted:
- [LightOnOCR-3-1B](https://huggingface.co/lightonai/LightOnOCR-3-1B) (Apache-2.0, OCR only, only [community GGUF](https://huggingface.co/prithivMLmods/LightOnOCR-3-1B-GGUF): Q4_K_M 396,701,312 + Q8_0 449,452,288).
- [MiniCPM-OCR 1.0](https://huggingface.co/openbmb/MiniCPM-OCR-1.0): Chinese/English only, needs a newer llama.cpp ([PR #30979](https://github.com/ggml-org/llama.cpp/pull/30979), 2026-10-22).
- [Granite Vision 5.0 4B](https://huggingface.co/ibm-granite/granite-vision-5.0-4b): chart/table extraction, English instructions only.
- [Moondream 3.1](https://huggingface.co/moondream/moondream3.1-9B-A2B): custom Moondream licence, large.
- Gemma 4 E4B: with mmproj about 5.15 GB ([files](https://huggingface.co/ggml-org/gemma-4-E4B-it-GGUF): 4,590,807,392 + 559,874,848), plus the JSON bug above.

## Benchmarks (compare only inside one table)

**Table D: Liquid's LFM3-VL-2B card** ([source](https://huggingface.co/LiquidAI/LFM3-VL-2B)), vendor = Liquid. SmolVLM2 absent.

| | LFM3-VL-2B (think) | LFM3-VL-2B (no think) | LFM2.5-VL-3B | MiniCPM-V 4.7 1B | Qwen3.5-4B |
|---|---|---|---|---|---|
| DocVQA | 96.7 | 94.9 | 91.8 | 91.8 | 97.1 |
| TextVQA | 87.9 | 85.8 | 90.4 | 87.4 | 88.0 |
| OCRBench v1 | 86.3 | 82.2 | 84.7 | 82.1 | 86.0 |
| OCRBench v2 (En) | 63.5 | 48.1 | 48.3 | 44.1 | 65.7 |
| MMMU | 55.7 | 48.6 | 47.2 | 51.0 | 74.6 |
| Multilingual MMBench | 83.6 | 72.0 | 79.5 | 75.3 | 82.8 |

**Table E: Liquid's LFM2-VL-3B card** ([source](https://huggingface.co/LiquidAI/LFM2-VL-3B)), the only same-harness link to SmolVLM2 found (Liquid ran VLMEvalKit). LFM2-VL-3B is the predecessor of LFM2.5-VL-3B.

| | SmolVLM2-2.2B | LFM2-VL-3B |
|---|---|---|
| OCRBench (of 1000) | 725 | 822 |
| MM-IFEval | 19.42 | 51.83 |
| RealWorldQA | 57.50 | 71.37 |
| MMStar | 46.00 | 57.73 |

Liquid's [LFM2.5-VL-3B card](https://huggingface.co/LiquidAI/LFM2.5-VL-3B) then shows LFM2.5-VL-3B at or above LFM2-VL-3B on most rows (MMStar 63.3 vs 57.7, OCRBench v2 En 47.5 vs 43.9; CountBenchQA is lower, 87.3 vs 92.2).

**Table F: Qwen3.5 card** ([source](https://huggingface.co/Qwen/Qwen3.5-4B)), vendor = Qwen: Qwen3.5-4B OCRBench 85.0, MMMU 77.6, OmniDocBench1.5 86.2, CC-OCR 76.7. 9B: 89.2, 78.4, 87.7, 79.3. These differ from Table D's figures for the same model, which is why tables must not be mixed. Comparing them with SmolVLM2's 72.9 OCRBench is indicative only.

**Independent:** [Artificial Analysis](https://artificialanalysis.ai/articles/qwen3-5-small-models) MMMU-Pro Qwen3.5-4B 65.4%, 9B 69.2% (reasoning mode); SmolVLM2 not listed. The OpenCompass leaderboard download failed, so no independent same-harness figure against SmolVLM2 was obtained. **Hand-drawn diagrams and handwriting: no usable comparative figure found for any of these.**

## Pick (vision)

- **Best smaller swap: LFM3-VL-2B** (1.30 GB, 24% smaller than SmolVLM2). **Requires llama.cpp b11960+** and accepting the non-OSI LFM licence. Confidence **medium-low**: strong vendor numbers, no same-harness SmolVLM2 comparison, and quality drops with thinking off.
  - On b11247 there is **no smaller general-purpose captioner** among these. GLM-OCR (1.43 GB) is smaller but only does OCR.
- **Best upgrade: Qwen3.5-4B** (about 3.4 GB). Not the same size as SmolVLM2 (2x), but smaller than the Moondream fallback, runs on b11247, Apache-2.0, and leads Table D's document and reasoning rows. It could replace both fallback and captioner, and also serve as the text model, so one download covers both jobs. Confidence **medium-high**.
  - If the size must stay near 1.7 GB on b11247: **LFM2.5-VL-3B** (2.26 GB). Confidence **medium**.

**A local test must check** (SmolVLM2 vs Qwen3.5-4B vs LFM2.5-VL-3B, plus LFM3-VL-2B if llama.cpp is bumped):
1. Screenshots: exact transcription of small UI text, and long documents without summarising or looping.
2. Devanagari and Hinglish text in images; printed and handwritten.
3. Hand-drawn diagrams: reads the labels, then describes connections without inventing nodes.
4. Photo captions: short, no hallucinated objects.
5. Thinking off actually honoured, output quality with it off, and behaviour on large images (`--image-max-tokens`) on Vulkan.

## One-line decision

If only one change is made and llama.cpp stays at b11247: try **Qwen3.5-4B for both jobs** first (about 3.4 GB instead of 5.0 + 1.7 GB of downloads), and step up to Qwen3.5-9B for text only if Hindi/Hinglish titles and summaries fall short.
