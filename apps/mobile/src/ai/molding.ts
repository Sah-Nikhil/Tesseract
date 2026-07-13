import { initLlama, type LlamaContext } from 'llama.rn'
import { ensureModel, MODELS } from './modelManager'
import { parseMold, type MoldResult } from './moldParse'
import { MOLD_SYSTEM_PROMPT } from './prompts/moldPrompt'
import type { ModelDownloadProgress } from './types'

export type { MoldResult }

// ~3K tokens (D4) — plenty for a voice memo, keeps the KV cache small on-device.
const MAX_TRANSCRIPT_CHARS = 12_000

/**
 * v0.12 D3/D4 — mold a transcript into a draft title/summary/tags. Loads Qwen3-1.7B
 * fresh and releases it immediately after (transcription.ts's per-call discipline),
 * unlike extraction.ts's warm-session cache — D3 wants strict load-per-task/release
 * here (tighter phone RAM budget, one memo processed at a time).
 *
 * Prompt/parse shape mirrors extraction.ts exactly: llama.rn's `response_format`/
 * grammar constraint threw a native std::exception with this GGUF (see extraction.ts's
 * own note), so this uses the same proven manual ChatML prompt + defensive JSON
 * extraction (`moldParse.ts`) instead of a JSON-schema constraint (plan §7 risk item,
 * resolved this way).
 */
export async function moldTranscript(
  transcript: string,
  onModelProgress?: (p: ModelDownloadProgress) => void,
): Promise<MoldResult> {
  const modelPath = await ensureModel(MODELS.qwen3, onModelProgress)
  const ctx = await initLlama({ model: modelPath, n_ctx: 2048, n_gpu_layers: 0 })
  try {
    const clipped = transcript.slice(0, MAX_TRANSCRIPT_CHARS)
    const prompt =
      `<|im_start|>system\n${MOLD_SYSTEM_PROMPT}\n/no_think<|im_end|>\n` +
      `<|im_start|>user\n${clipped}<|im_end|>\n` +
      `<|im_start|>assistant\n`
    const out = await ctx.completion({
      prompt,
      n_predict: 256,
      temperature: 0.2,
      top_p: 0.9,
      stop: ['<|im_end|>', '<|endoftext|>'],
    } as Parameters<LlamaContext['completion']>[0])
    return parseMold(out.text ?? '')
  } finally {
    await ctx.release()
  }
}
