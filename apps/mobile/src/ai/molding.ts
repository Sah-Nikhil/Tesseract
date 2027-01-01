import { initLlama, type LlamaContext } from 'llama.rn'
import { fitMoldPrompt, MOLD_CONTEXT_TOKENS, MOLD_REPLY_TOKENS } from './moldFit'
import { leakedThinking, parseMold, type MoldResult } from './moldParse'
import { recordTiming } from './timingLog'
import { resolveTitleModelPath } from './setup/resolver'

export type { MoldResult }

/**
 * v0.12 D3/D4 — mold a transcript into a draft title/summary/tags. Loads Qwen3-1.7B
 * fresh and releases it immediately after (transcription.ts's per-call discipline),
 * unlike the old extraction.ts's warm-session cache (removed 2026-10-09, unused) — D3
 * wants strict load-per-task/release here (tighter phone RAM budget, one memo at a time).
 *
 * Prompt/parse shape mirrors that old extraction.ts: llama.rn's `response_format`/
 * grammar constraint threw a native std::exception with this GGUF, so this uses the
 * same proven manual ChatML prompt + defensive JSON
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
 *
 * v0.45.1: a long memo is shortened to what the context really holds (`moldFit.ts`). Until then
 * it was cut at 12,000 characters, which can be far more than the context, and then its draft
 * failed on every try.
 */
export async function moldTranscript(
  transcript: string,
  opts?: { memoId?: string },
): Promise<MoldResult> {
  // One-tap AI setup: the same resolver the pipeline's readiness check used.
  const modelPath = resolveTitleModelPath()
  if (!modelPath) throw new Error('the title model is not installed')

  const loadStart = Date.now()
  const ctx = await initLlama({ model: modelPath, n_ctx: MOLD_CONTEXT_TOKENS, n_gpu_layers: 0 })
  const loadMs = Date.now() - loadStart
  try {
    const computeStart = Date.now()
    const prompt = await fitMoldPrompt(transcript, async (text) => (await ctx.tokenize(text)).tokens.length)
    const out = await ctx.completion({
      prompt,
      n_predict: MOLD_REPLY_TOKENS,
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
          sawThinkBlock: leakedThinking(raw, out.reasoning_content),
          outputChars: raw.length,
        },
      })
    }
    return parseMold(raw)
  } finally {
    await ctx.release()
  }
}
