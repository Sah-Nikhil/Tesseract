# Image-reading model for the desktop (checked 2026-12-24)

> Web research of 2026-12-24 by a Claude Sonnet 5.6 delegate. The resize bug, its fix in b11747, the unresized
> image in `caption_target` and the file hashes were re-checked the same day. Nothing was run. Decides nothing.

Nothing was run locally and no weights were downloaded (file listings, model cards, source files, issue threads, and the first 60 KB of two mmproj headers only). "Not found" means searched and not found.

## Decision

| | |
|---|---|
| **Pick** | **Qwen3.5-4B Q4_K_M (unsloth) + mmproj-F16**, 3,413,361,504 bytes, Apache-2.0 |
| **Runner-up** | **Qwen3.5-2B Q4_K_M (unsloth) + mmproj-F16**, 1,949,063,104 bytes, Apache-2.0 |
| **Confidence** | **Medium.** Vendor and third-party tables put 4B clearly ahead of 2B on text reading, but no table has SmolVLM2 and Qwen3.5 together, none covers your sketches or Hinglish, and 4B's vendor figures are not labelled non-thinking. |
| **Two changes needed with either** | (1) llama.cpp **b11747 or newer**, or resize images in the app to multiples of 32 px; (2) add **`--image-max-tokens`** (start at 2048) to the captioning server's flags. |

### What would change the pick

- Switch to **2B** if, in the local test, 2B passes the text-reading and sketch rules and 4B beats it by fewer than 2 images, or if 4B does not fit in 8 GB with everything else, or if the 3.4 GB download is not acceptable.
- Switch to **LFM2.5-VL-3B or LFM3-VL-2B** only if both Qwen models invent text or loop, and you accept the LFM licence (LFM3 also needs b11960+).
- Re-open the question if Hindi/Devanagari matters more than "some": no candidate has Devanagari image-reading evidence.

## Two things that must change regardless of the model

### 1. b11100 and b11247 resize Qwen images wrongly

- llama.cpp padded Qwen-VL images with black bars and rounded sizes differently from the reference implementation. With Qwen3.5-2B, a 640x240 image containing "4729" was read as "fs"; the fixed build read "4729". Per-token similarity to the reference for that image was 0.04 before and 0.998 after ([PR #30736](https://github.com/ggml-org/llama.cpp/pull/30736)).
- Merged 2026-10-19 (commit `f711c8f`), first release tag containing it: **b11747** ([commit page](https://github.com/ggml-org/llama.cpp/commit/f711c8f3038020d71f69b8ced09162b014fd7335), [release b11747](https://github.com/ggml-org/llama.cpp/releases/tag/b11747)). b11100 is 2026-09-22 and b11247 is 2026-09-29, so **both lack it**. The `PAD_CEIL` code and missing `image_round_half_even` are visible in [clip.cpp @ b11247](https://github.com/ggml-org/llama.cpp/blob/b11247/tools/mtmd/clip.cpp).
- The newest release on 2026-12-24 is b13683 ([releases](https://github.com/ggml-org/llama.cpp/releases)).
- Workaround without a bump (my inference from the PR's description, not tested): resize each image in the app so both sides are exact multiples of 32 and inside the token limits. Then there is nothing to pad or round.

### 2. The default image limit can overflow a 4096 context

- For Qwen3-VL-type projectors llama.cpp defaults to **8 to 4096 image tokens** (`set_limit_image_tokens(8, 4096)`, [clip.cpp @ b11247](https://github.com/ggml-org/llama.cpp/blob/b11247/tools/mtmd/clip.cpp)). The Qwen3.5 mmproj files carry no pixel limits of their own (header keys of [2B](https://huggingface.co/unsloth/Qwen3.5-2B-GGUF/blob/main/mmproj-F16.gguf) and [4B](https://huggingface.co/unsloth/Qwen3.5-4B-GGUF/blob/main/mmproj-F16.gguf)).
- One token covers 32x32 px (patch 16, merge 2; [preprocessor_config](https://huggingface.co/Qwen/Qwen3.5-2B/blob/main/preprocessor_config.json)). So an image of about 4 megapixels or more becomes about 4,000 tokens. With the prompt plus 256 output tokens that exceeds 4096.
- The app sends the attachment bytes unresized (`jobs/mod.rs` `caption_target`, `ai/chat.rs` `caption`) and starts the server with `-c 4096` and no image flag (`ai/chat.rs` `chat_args`). So phone photos would hit this. SmolVLM2 uses fixed tiles, which is why it has not shown up (inference).
- Fix: `--image-max-tokens 2048` ([flag definition](https://github.com/ggml-org/llama.cpp/blob/b11247/common/arg.cpp)), about 2 megapixels. `--image-min-tokens` raises the floor: llama.cpp itself warns that Qwen-VL needs at least 1024 tokens for grounding tasks ([clip.cpp](https://github.com/ggml-org/llama.cpp/blob/b11247/tools/mtmd/clip.cpp)), and one user got much better OCR on a small scan by raising it, with a 27B model ([blog](https://www.someoddcodeguy.dev/a-few-tips-for-ocr-with-qwen3-5-through-llama-cpp/)). Test `--image-min-tokens 1024` on small images; do not set it blind.

## 1. Scores with thinking off

### Table A: Qwen3.5-2B card, vendor = Qwen ([card](https://huggingface.co/Qwen/Qwen3.5-2B)). Pairs are "Thinking / Non-thinking".

| Benchmark | Qwen3.5-2B (think / **no think**) | Qwen3-VL-2B |
|---|---|---|
| OCRBench | 84.5 / **85.4** | 79.2 |
| CC-OCR | 72.9 / **75.8** | 68.3 |
| OmniDocBench1.5 | 79.8 / **80.9** | 65.9 |
| AI2D (diagrams) | 83.3 / **81.5** | 80.4 |
| HallusionBench | 58.0 / **51.3** | 54.9 |
| MMStar | 71.7 / **68.0** | 68.1 |
| MMMU | 64.2 / **64.2** | 61.4 |

Thinking off helps text reading and hurts HallusionBench (more prone to being talked into seeing things) by about 7 points.

The same card gives **no non-thinking figures for 4B**. [Qwen3.5-4B card](https://huggingface.co/Qwen/Qwen3.5-4B) (vendor; mode not stated per row, the model thinks by default): OCRBench 85.0, CC-OCR 76.7, OmniDocBench1.5 86.2, AI2D 89.6, HallusionBench 65.0, MMStar 78.3.

### Table B: LFM3-VL-2B card, vendor = Liquid, a competitor of Qwen ([card](https://huggingface.co/LiquidAI/LFM3-VL-2B))

Liquid states it used **reasoning mode for every model** except LFM2.5-VL-3B and its own no-think column (InternVL3.5: the better of both). So the Qwen columns here are **thinking-on** and do not describe this app.

| Benchmark | LFM3-VL-2B no think | LFM2.5-VL-3B (no think) | MiniCPM-V 4.7 1B (think) | Qwen3.5-2B (think) | Qwen3.5-4B (think) | InternVL3.5-4B (best) |
|---|---|---|---|---|---|---|
| DocVQA | 94.9 | 91.8 | 91.8 | 95.6 | 97.1 | 90.9 |
| OCRBench v1 | 82.2 | 84.7 | 82.1 | 83.6 | 86.0 | 83.5 |
| OCRBench v2 (En) | 48.1 | 48.3 | 44.1 | 55.4 | 65.7 | 50.3 |
| HallusionBench | 52.5 | 46.6 | 53.6 | 61.1 | 66.2 | 58.0 |
| ScreenSpot-v2 Desktop | 95.5 | 78.4 | 51.5 | 75.7 | 91.6 | 81.7 |

### Table C: third-party, Nanonets IDP Leaderboard (Nanonets sells OCR, so not fully neutral; thinking mode not stated)

| | [Qwen3.5-2B](https://benchmarking.nanonets.com/models/qwen3-5-2b) | [Qwen3.5-4B](https://benchmarking.nanonets.com/models/qwen3-5-4b) |
|---|---|---|
| Overall (rank of 29) | 62.6 (#20) | 72.5 (#14) |
| Text extraction | **37.9** | **70.8** |
| olmOCR Bench overall | 71.9 | 75.4 |
| OmniDocBench 1.5 overall | 48.7 | 67.6 |
| IDP Core: OCR / VQA | 56.2 / 59.8 | 64.7 / 72.4 |

This is the largest 2B-vs-4B gap found, and it is on exactly this app's job (b) and on reading-text generally. Note it conflicts with Qwen's own OmniDocBench 80.9 for 2B; do not mix the tables. SmolVLM2, LFM and MiniCPM-V are not listed.

### SmolVLM2 (current model)

Vendor only: OCRBench 72.9, DocVQA 79.98, TextVQA 73.21 ([card](https://huggingface.co/HuggingFaceTB/SmolVLM2-2.2B-Instruct)). No non-thinking caveat (it has no thinking mode). No independent same-table figure against Qwen3.5: **not found**. InternVL3.5 1B/2B non-thinking OCR scores: not found in a text table.

## 2. Handwriting, sketches, screenshots, invented text, loops

- **Handwriting, independent** ([Escriba-OCR paper](https://arxiv.org/html/2611.29874), Portuguese essays, vLLM, greedy, upscaled, repetition penalty 1.05): **Qwen3.5-2B CER 17.0%, 8 looping pages of 199**; Qwen3-VL-2B 38.6%, 55 loops; Gemma 3 12B 61.4%, 43 loops. Without upscaling and the penalty, **Qwen3.5-2B looped on 106 of 199 pages**. 4B not tested. Also: every VLM tested replaced many misspelled or unusual words with dictionary words.
- **Looping settings:** Qwen recommends `temperature=0.7, top_p=0.8, top_k=20, presence_penalty=1.5` for non-thinking vision ([card](https://huggingface.co/Qwen/Qwen3.5-2B)). The app sends only temperature 0.4. A presence or repetition penalty may be needed; test it, because a penalty can also hurt verbatim copying of text that really repeats.
- **SmolVLM2 loops:** a user report of photo captions repeating one phrase until the token limit, with greedy decoding on MLX ([issue](https://github.com/logicalpath/photomanage/issues/46)).
- **Screenshots:** ScreenSpot-v2 rows in Table B measure locating UI elements, not reading text. A llama.cpp user reports Qwen3.6-35B (same `qwen35` family) read 100% of words on drawn phone screens and article pages but failed on a single large isolated line on plain white; the reference implementation failed the same way ([#29970](https://github.com/ggml-org/llama.cpp/issues/29970)).
- **Hand-drawn sketches/diagrams:** no comparative benchmark found. AI2D (printed science diagrams) is the nearest: Qwen3.5-2B 81.5 non-thinking, 4B 89.6.
- **Qwen3.5-2B handwriting/loop reports on llama.cpp:** not found.

## 3. llama.cpp on b11100 and b11247

| Topic | Finding |
|---|---|
| Support | `qwen35` vision loads on both (inference from [PR #19468](https://github.com/ggml-org/llama.cpp/pull/19468) merged 2026-02-10, long before both builds, and `PROJECTOR_TYPE_QWEN3VL` in [b11100](https://github.com/ggml-org/llama.cpp/blob/b11100/tools/mtmd/clip.cpp)). |
| Image resize bug | **Open on both; fixed b11747** (above). |
| Thinking off with images | The app already sends `chat_template_kwargs.enable_thinking=false` (`ai/chat.rs`). The unsloth 2B/4B template is **off unless `enable_thinking` is true** ([HF template](https://huggingface.co/unsloth/Qwen3.5-2B-GGUF)); the ggml-org 4B template is **on unless false** ([HF](https://huggingface.co/ggml-org/Qwen3.5-4B-GGUF)). Prefer unsloth. No open bug about images turning thinking back on was found. |
| Vulkan: reasoning off crash | 35B-A3B only, on Intel Mesa; closed stale ([#21608](https://github.com/ggml-org/llama.cpp/issues/21608)). |
| Vulkan: OCR image core dump | 35B/27B, Linux AMD; closed stale, not fixed ([#21446](https://github.com/ggml-org/llama.cpp/issues/21446)). |
| Vulkan: garbage at batch 512 | 27B on AMD; did not reproduce on NVIDIA; closed stale ([#27237](https://github.com/ggml-org/llama.cpp/issues/27237)). |
| Vulkan: large-image crash/timeout | Windows AMD, >4B models, big images; `--image-max-tokens 2048` worked for one user; closed ([#21750](https://github.com/ggml-org/llama.cpp/issues/21750)). Another reason to cap tokens. |
| Vulkan: poor mmproj output | AMD iGPU specific; closed ([#20081](https://github.com/ggml-org/llama.cpp/issues/20081)). |
| Newer-build risk when bumping | Open report of 5-10x slower Vulkan decode on Windows NVIDIA Turing between b10000 and b13171, with the reporter's own AMD numbers withdrawn as unreliable ([#34640](https://github.com/ggml-org/llama.cpp/issues/34640)). **Time the text, caption and embedding slots after any bump.** RTX 4060 (Ada): no report found. |
| CUDA-only | Flash-attention embedding errors ([#29629](https://github.com/ggml-org/llama.cpp/issues/29629)); does not apply to Vulkan as far as reported. |
| F16 vs Q8_0 mmproj | No measured comparison found for Qwen3.5. Two users report precision matters for OCR (bf16 vs fp32, 27B: [blog](https://www.someoddcodeguy.dev/a-few-tips-for-ocr-with-qwen3-5-through-llama-cpp/)). F16 costs about 300 MB more than Q8_0; take F16. |
| Server slots | With no `-np`, b11247 uses 4 slots with a unified KV cache ([server.cpp](https://github.com/ggml-org/llama.cpp/blob/b11247/tools/server/server.cpp)), so one request can still use the whole 4096. |

## 4. Hindi / Devanagari in images

| Candidate | Evidence |
|---|---|
| Qwen3.5-2B / 4B | 201 languages claimed; text MMMLU 56.9 (2B, no think) and 76.1 (4B) ([2B](https://huggingface.co/Qwen/Qwen3.5-2B), [4B](https://huggingface.co/Qwen/Qwen3.5-4B)). **No Devanagari image-reading figure found.** |
| LFM3-VL-2B, LFM2.5-VL-3B | Hindi named among 16 languages ([LFM3](https://huggingface.co/LiquidAI/LFM3-VL-2B), [LFM2.5](https://huggingface.co/LiquidAI/LFM2.5-VL-3B)). No Devanagari OCR figure found. |
| SmolVLM2, InternVL3.5, MiniCPM-V 4.7 1B | Not found. |
| General | A Devanagari stress test found clean printed text is easy and degraded text separates systems; it did not include these models ([arXiv 2606.29213](https://arxiv.org/pdf/2606.29213)). |

Hindi and Hinglish can only be settled by the local test. Romanised Hinglish is Latin script and should behave like English text (inference).

## 5. Memory and speed on 8 GB

- No measurement found for Qwen3.5-2B/4B vision on an RTX 4060 with Vulkan.
- Sizes only: 4B files are 3.41 GB, 2B 1.95 GB. With a 4096 context both should fit fully in 8 GB (estimate from file sizes; not measured). The app loads one large model at a time.
- Liquid says LFM3-VL-2B has the lowest memory use and highest prefill speed of the compared models on its three test devices ([card](https://huggingface.co/LiquidAI/LFM3-VL-2B)); vendor claim, different hardware.

## 6. Files to pin

### Winner: [unsloth/Qwen3.5-4B-GGUF](https://huggingface.co/unsloth/Qwen3.5-4B-GGUF), revision `e87f176479d0855a907a41277aca2f8ee7a09523`, Apache-2.0 ([API](https://huggingface.co/api/models/unsloth/Qwen3.5-4B-GGUF/tree/main))

| File | Bytes | sha256 |
|---|---|---|
| `Qwen3.5-4B-Q4_K_M.gguf` | 2,740,937,888 | `00fe7986ff5f6b463e62455821146049db6f9313603938a70800d1fb69ef11a4` |
| `mmproj-F16.gguf` | 672,423,616 | `cd88edcf8d031894960bb0c9c5b9b7e1fea6ebee02b9f7ce925a00d12891f864` |

### Runner-up: [unsloth/Qwen3.5-2B-GGUF](https://huggingface.co/unsloth/Qwen3.5-2B-GGUF), revision `f6d5376be1edb4d416d56da11e5397a961aca8ae`, Apache-2.0 ([API](https://huggingface.co/api/models/unsloth/Qwen3.5-2B-GGUF/tree/main))

| File | Bytes | sha256 |
|---|---|---|
| `Qwen3.5-2B-Q4_K_M.gguf` | 1,280,835,840 | `aaf42c8b7c3cab2bf3d69c355048d4a0ee9973d48f16c731c0520ee914699223` |
| `mmproj-F16.gguf` | 668,227,264 | `7035e9cb8d7c6a9681d07eef9a364783e86ea4cd73faab2eabb4f43a101830c7` |

Both repos name the projector `mmproj-F16.gguf`; save it under a model-specific local name.

Current pair for comparison: SmolVLM2 1,705,125,856 bytes. The runner-up is 244 MB larger; the winner is about twice the size but smaller than the 3.75 GB Moondream2 fallback being dropped.

## Other candidates

- **LFM3-VL-2B** (1.30 GB): needs b11960+, LFM licence (not OSI), and its no-think scores drop a lot (OCRBench v2 63.5 to 48.1) ([card](https://huggingface.co/LiquidAI/LFM3-VL-2B)).
- **LFM2.5-VL-3B** (2.26 GB): runs on b11247, no thinking mode, weak on OCRBench v2 and HallusionBench (Table B); LFM licence.
- **MiniCPM-V 4.7 1B**: below the Qwen models on the document rows of Table B; needs a newer llama.cpp.
- **InternVL3.5 1B/2B**: Apache-2.0, older (2025); on Liquid's [LFM2.5-VL-3B card](https://huggingface.co/LiquidAI/LFM2.5-VL-3B) InternVL3.5-2B has OCRBench v2 45.5 vs Qwen3.5-2B 48.0 and MMStar 57.5 vs 67.9.
- **VisionPsy2 850M/490M** (2026-12-03): newer and smaller, seen only in [secondary coverage](https://fosswire.org/news/tether-ai-research-releases-visionpsy2-850m-and-490m-on-devi); not evaluated.
- No newer small Qwen than 3.5 exists ([Qwen on HF](https://huggingface.co/Qwen), newest is Qwen4-35B-A3B).

## 20-image local test

Run SmolVLM2 (baseline), Qwen3.5-4B and Qwen3.5-2B with the app's real prompt, temperature 0.4, 256 max tokens, thinking off, on the build that will ship (b11747+). Use invented or non-private images. Write the expected words for each image before running. Smoke-test one image per model first. 20 images x 3 models = 60 short calls; loading dominates.

| # | Image | Kind |
|---|---|---|
| 1-4 | Photos: a room, a meal, a street with a shop sign, a 12 MP phone photo of a whiteboard | (a) |
| 5-6 | Photo with no text at all | (a), invention check |
| 7-10 | Screenshots: chat app, settings screen, code/terminal, a small crop under 640x240 | (b) |
| 11-12 | Documents: a printed receipt, a dense A4 page | (b) |
| 13-16 | Hand-drawn: flowchart, labelled sketch, mind map, messy note with arrows | (c) |
| 17 | Printed Hindi (Devanagari) | Hindi |
| 18 | Handwritten Hindi | Hindi |
| 19 | Hinglish screenshot (Latin script) | Hinglish |
| 20 | Drawing with no words | invention check |

**Per-image pass/fail**

- Text images (1-4, 7-12, 19): pass if at least 90% of the expected words appear correctly (first 256 tokens' worth for the dense page), and no name or number is changed.
- Sketches (13-16): pass if at least 80% of written words are listed and the 1-2 sentences name no object or link that is not drawn.
- No-text images (5, 6, 20): pass only if it lists no text and names no absent object.
- Hindi (17, 18): record words correct; a translation or transliteration instead of the Devanagari text is a fail.
- Any image: fail on a repeated phrase or line 3 or more times, a `<think>` tag, a context-size error, or a crash.

**Model pass:** at least 16 of the 18 non-Hindi images, **zero** invented-text failures on 5, 6, 20, and zero loops or crashes. Among passing models pick the smallest, unless a larger one passes at least 2 more images. Report Hindi separately; it decides only between otherwise equal models. Also record seconds per image and peak VRAM; fail a model that needs more than 30 s for a typical screenshot or spills out of 8 GB.
