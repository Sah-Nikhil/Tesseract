import type { ModelDownloadProgress } from './types'

/**
 * Stage 3 — embeddings. DEFERRED TO M5.
 *
 * Embeddings are computed only when a draft is APPROVED (canonical data is the
 * only thing that becomes searchable), using EmbeddingGemma in llama.rn's
 * embedding mode. EmbeddingGemma is a gated HF model, so its download will go
 * through a Convex action proxy that holds the HF token server-side.
 *
 * The returned vector's dimension is measured at runtime and stored alongside
 * the vector — never hardcoded (it varies by model).
 */
export async function embedText(
  _text: string,
  _onModelProgress?: (p: ModelDownloadProgress) => void,
): Promise<Float32Array> {
  throw new Error('embedText: implemented in M5 (embeddings are deferred to draft approval).')
}
