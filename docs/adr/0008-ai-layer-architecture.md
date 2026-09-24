# 0008 — Classical algorithms for retrieval/clustering/similarity; small local generative models only where generation is unavoidable; fully on-device

**Status:** accepted (2026-07-13). **Extended by [ADR-0025](0025-a-model-slot-owns-its-process-not-a-port.md)** (a model slot owns its process, not a port) **and [ADR-0044](0044-the-desktop-gets-an-audio-slot.md)** (the desktop's audio slot, v0.28). *(Pointer added 2026-09-24.)* Status line added 2026-09-15 by the plan/ADR audit; the date is this file's first commit. ADRs 0001–0017 predate the `Status` / `## Context` / `## Decision` / `## Consequences` shape the numbered ADRs from 0018 on all follow — their bodies are left as written.

Most of the "AI layer" — duplicate detection, existing-Collection assignment, new-cluster discovery, search ranking, relationship suggestion — runs on embeddings plus classical ML (cosine similarity, density-based clustering, hybrid BM25+vector search). No LLM is involved in any of that. Generative models are reserved only for tasks that are inherently generative: naming a newly-discovered cluster, AI titles/summaries, tag suggestion (grounded by retrieval over the existing tag vocabulary), voice-transcript-to-Object molding, and image captioning.

All inference — embeddings, generation, transcription, captioning — runs on-device by default, tiered by hardware (smaller model variants on mobile, larger on desktop). Best-in-class-per-task is the primary criterion (e.g. Google's EmbeddingGemma for text embeddings and SigLIP2 for image embeddings, even though generative text tasks run on Qwen3); model family consistency is only a tiebreaker when it measurably streamlines prompting or output consistency, not a hard requirement. Whisper (whisper.cpp, large-v3-turbo quantized) handles transcription only; Qwen3-1.7B (validated on-device) molds the resulting transcript into a structured Object.

Each model slot (embedding, generative text, captioning) is defined as a swappable interface with a named default and one or more documented fallback models kept plug-and-play-ready (e.g. Moondream2 or LFM2 as alternates to the default captioning/generative picks), so a stronger or faster option can be swapped in later without redesigning the pipeline around it.

Text extraction from images uses a two-tier strategy: native OS OCR (Vision / ML Kit) first, since it is fast, free, and accurate for printed text; the small VLM already loaded for captioning is used as a fallback specifically for handwriting or complex/diagram layouts where classical OCR degrades.

## Consequences

Keeps inference cheap, fast, and private, and avoids the common failure mode of routing a deterministic retrieval problem through a non-deterministic generative model. Exact model checkpoints are expected to shift as better on-device options appear; the architectural split (algorithmic vs. generative, on-device by default, best-model-per-task) is the durable part of this decision.
