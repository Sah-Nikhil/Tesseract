import { initLlama, type LlamaContext } from 'llama.rn'
import { ensureModel, MODELS } from './modelManager'
import { parseMold, type MoldResult } from './moldParse'
import { MOLD_SYSTEM_PROMPT } from './prompts/moldPrompt'
import { recordTiming } from './timingLog'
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
 *
 * `n_gpu_layers: 0` is not a choice — llama.rn documents that parameter as iOS-only,
 * so Android decodes on the CPU whatever it is set to.
 *
 * The `/no_think` in the prompt below is Qwen3's soft switch, and it is *soft*: this
 * call passes a raw ChatML `prompt`, not `messages`, so llama.rn's `enable_thinking`
 * never applies and nothing enforces it. `sawThinkBlock` in the recorded timing is
 * how we find out when it doesn't hold — a leaked reasoning block spends the whole
 * `n_predict` budget, and parseMold strips it, so it is otherwise invisible.
 */
export async function moldTranscript(
  transcript: string,
  opts?: { memoId?: string; onModelProgress?: (p: ModelDownloadProgress) => void },
): Promise<MoldResult> {
  const modelPath = await ensureModel(MODELS.qwen3, opts?.onModelProgress)

  // Timed from after ensureModel — see transcription.ts for why the download is out.
  const loadStart = Date.now()
  const ctx = await initLlama({ model: modelPath, n_ctx: 2048, n_gpu_layers: 0 })
  const loadMs = Date.now() - loadStart
  try {
    const clipped = transcript.slice(0, MAX_TRANSCRIPT_CHARS)
    const prompt =
      `<|im_start|>system\n${MOLD_SYSTEM_PROMPT}\n/no_think<|im_end|>\n` +
      `<|im_start|>user\n${clipped}<|im_end|>\n` +
      `<|im_start|>assistant\n`
    const computeStart = Date.now()
    const out = await ctx.completion({
      prompt,
      n_predict: 256,
      temperature: 0.2,
      top_p: 0.9,
      stop: ['<|im_end|>', '<|endoftext|>'],
    } as Parameters<LlamaContext['completion']>[0])
    const computeMs = Date.now() - computeStart

    const raw = out.text ?? ''
    if (opts?.memoId) {
      const t = out.timings
      recordTiming({
        memoId: opts.memoId,
        step: 'mold',
        finishedAt: Date.now(),
        loadMs,
        computeMs,
        detail: {
          promptTokens: t?.prompt_n ?? 0,
          predictedTokens: t?.predicted_n ?? out.tokens_predicted ?? 0,
          tokensPerSecond: t?.predicted_per_second ?? 0,
          hitPredictLimit: Boolean(out.stopped_limit),
          sawThinkBlock: /<think[\s>]/i.test(raw) || (out.reasoning_content ?? '').length > 0,
          outputChars: raw.length,
        },
      })
    }
    return parseMold(raw)
  } finally {
    await ctx.release()
  }
}
