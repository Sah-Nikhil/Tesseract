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
// `async` with nothing to await is deliberate: this is an unimplemented stub, and
// the signature is the contract M5 will fill in. Dropping `async` to satisfy the
// rule would mean changing it back later, and a caller that already `await`s it is
// correct today.
// eslint-disable-next-line @typescript-eslint/require-await
export async function embedText(
  _text: string,
  _onModelProgress?: (p: ModelDownloadProgress) => void,
): Promise<Float32Array> {
  throw new Error('embedText: implemented in M5 (embeddings are deferred to draft approval).')
}
