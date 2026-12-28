import { leakedThinking } from '../moldParse';
import { withDeadline } from '../pipelineStage';
import { runEngineCall, type StepAbort } from '../stepAbort';
import type { LabChatItem, LabChatMessage } from './labChatPrompt';

// Lab only: one model's run in the chat-model benchmark, over an interface that llama.rn's
// `LlamaContext` satisfies, so jest can test the timing, the limits and the release with a fake.
// `labChatBenchmark.ts` supplies the real context, the memory probe and the results file.

/** The parts of llama.rn 0.12.5's `LlamaContext` the run uses. */
export interface LabChatContext {
  completion(
    params: LabCompletionParams,
    onToken: (data: { token: string }) => void,
  ): Promise<LabCompletionResult>;
  stopCompletion(): Promise<void> | void;
  clearCache(clearData?: boolean): Promise<void>;
  release(): Promise<void>;
}

export interface LabCompletionParams {
  messages: LabChatMessage[];
  jinja: true;
  enable_thinking: false;
  /** Leaves any thinking in the text, where it counts as leaked. */
  reasoning_format: 'none';
  n_predict: number;
  temperature: number;
  seed: number;
}

export interface LabCompletionResult {
  text: string;
  reasoning_content?: string;
  tokens_predicted: number;
  /** The whole prompt's tokens, whether or not they were evaluated this time. */
  tokens_evaluated: number;
  stopped_eos: boolean;
  stopped_limit: number | boolean;
  truncated: boolean;
  context_full: boolean;
  interrupted: boolean;
  timings: {
    prompt_n: number;
    prompt_ms: number;
    prompt_per_second: number;
    predicted_n: number;
    predicted_ms: number;
    predicted_per_second: number;
  };
}

/** Temperature 0 is greedy in llama.cpp; the seed is fixed all the same. */
export const LAB_CHAT_SAMPLING = { temperature: 0, seed: 42 } as const;

export interface LabChatLimits {
  /** A reply slower than this is stopped and recorded with what it had written. */
  itemMs: number;
  /** After the stop, how long the native call may take to return. Prefill stops only between
   *  batches. Past it the model's run ends. */
  graceMs: number;
}

export const LAB_CHAT_LIMITS: LabChatLimits = { itemMs: 180_000, graceMs: 60_000 };
/** Failed or stopped replies in a row that end a model's run. */
export const LAB_CHAT_MAX_FAILURES = 2;

export interface LabChatMeasurement {
  task: LabChatItem['task'];
  id: string;
  phase: LabChatItem['phase'];
  pass: number;
  sources: Record<string, string>;
  /** Tokens in the prompt, template included. */
  promptTokens: number | null;
  /** Of those, how many were evaluated for this reply (all of them: the cache is cleared). */
  promptTokensEvaluated: number | null;
  promptMs: number | null;
  promptTokensPerSecond: number | null;
  /** From submitting the question to the first readable text, template rendering included. */
  firstVisibleMs: number | null;
  tokensOut: number | null;
  tokensPerSecond: number | null;
  totalMs: number;
  raw: string;
  thinkingLeaked: boolean;
  /** The reply was cut off by its token cap. */
  hitLimit: boolean;
  error?: string;
}

// What `labChatBenchmark.ts` writes to `chat-results-<startedAt>.json` and `labChatScore.ts` reads.

export interface LabChatRow extends LabChatMeasurement {
  modelId: string;
  rssBytes: number | null;
  /** VmHWM: the highest resident memory since just before the model's load. */
  peakRssBytes: number | null;
  availMemBytes: number | null;
  /** `PowerManager.THERMAL_STATUS_*`, -1 when unknown. */
  thermalStatus: number;
  finishedAt: number;
}

export interface LabChatModelRecord {
  id: string;
  filename: string;
  bytes: number;
  path: string;
  baseline: boolean;
  startedAt: number;
  loadMs: number | null;
  rssBeforeLoadBytes: number | null;
  availMemBeforeLoadBytes: number | null;
  /** Whether VmHWM was reset before the load. False: the peak includes earlier work. */
  peakReset: boolean;
  description: string | null;
  hybrid: boolean | null;
  /** The CPU build llama.rn picked, and what it says about the processor. */
  androidLib: string | null;
  systemInfo: string | null;
  /** The end of the rendered prompt, and whether it closes an empty thinking block. */
  promptTail: string | null;
  thinkingOffInPrompt: boolean | null;
  outcome: 'running' | 'finished' | 'stopped' | 'failed';
  error?: string;
}

/** The part of a reply a reader would see: no thinking block, finished or still open, and no
 *  tag that has only half arrived. */
export function visibleText(text: string): string {
  return text
    .replace(/<think>[\s\S]*?(<\/think>|$)/gi, '')
    .replace(/<[/a-z]*$/i, '')
    .trim();
}

/** One reply on a loaded model, from an empty cache. Rejects only when the native call does not
 *  return after its stop; every other failure is in `error`. */
export async function measureItem(
  ctx: LabChatContext,
  item: LabChatItem,
  abort: StepAbort,
  limits: LabChatLimits,
  now: () => number,
): Promise<LabChatMeasurement> {
  const base = { task: item.task, id: item.id, phase: item.phase, pass: item.pass, sources: item.sources };
  let streamed = '';
  let firstVisibleMs: number | null = null;
  let timedOut = false;
  const stop = () => {
    void Promise.resolve()
      .then(() => ctx.stopCompletion())
      .catch(() => undefined);
  };
  await ctx.clearCache(false);
  const start = now();
  const timer = setTimeout(() => {
    timedOut = true;
    stop();
  }, limits.itemMs);
  try {
    const out = await withDeadline(
      ctx.completion(
        {
          messages: item.messages,
          jinja: true,
          enable_thinking: false,
          reasoning_format: 'none',
          n_predict: item.maxTokens,
          ...LAB_CHAT_SAMPLING,
        },
        (data) => {
          // A stop sent while the template was still rendering is lost when the native call
          // resets its flag, so it is sent again with the first token.
          if (abort.aborted || timedOut) stop();
          streamed += data.token;
          if (firstVisibleMs === null && visibleText(streamed)) firstVisibleMs = now() - start;
        },
      ),
      limits.itemMs + limits.graceMs,
      'the model did not stop when its time ran out',
    );
    const raw = out.text;
    return {
      ...base,
      promptTokens: out.tokens_evaluated,
      promptTokensEvaluated: out.timings.prompt_n,
      promptMs: out.timings.prompt_ms,
      promptTokensPerSecond: out.timings.prompt_per_second,
      firstVisibleMs,
      tokensOut: out.tokens_predicted,
      tokensPerSecond: out.timings.predicted_n > 0 ? out.timings.predicted_per_second : null,
      totalMs: now() - start,
      raw,
      thinkingLeaked: leakedThinking(raw, out.reasoning_content),
      hitLimit: Boolean(out.stopped_limit),
      ...(timedOut
        ? { error: `stopped after ${limits.itemMs / 1000} s` }
        : out.context_full || out.truncated
          ? { error: 'the prompt and reply did not fit the context window' }
          : {}),
    };
  } catch (e) {
    if (e instanceof Error && e.message === 'the model did not stop when its time ran out') throw e;
    return {
      ...base,
      promptTokens: null,
      promptTokensEvaluated: null,
      promptMs: null,
      promptTokensPerSecond: null,
      firstVisibleMs,
      tokensOut: null,
      tokensPerSecond: null,
      totalMs: now() - start,
      raw: streamed,
      thinkingLeaked: leakedThinking(streamed),
      hitLimit: false,
      error: e instanceof Error ? e.message : String(e),
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Loads one model once, runs `items` on it in order and releases it, whatever happens: the
 * promise settles only after the release, so the next model never loads beside this one. An
 * abort stops the reply being written and rejects with `StepAbortedError`.
 */
export async function runChatModel<Ctx extends LabChatContext>(o: {
  load: () => Promise<Ctx>;
  items: readonly LabChatItem[];
  abort: StepAbort;
  limits?: LabChatLimits;
  now?: () => number;
  /** After the load, before the first question. A rejection ends the run. */
  onLoaded?: (ctx: Ctx, loadMs: number) => Promise<void>;
  /** Before each question: the low-memory and heat checks. A rejection ends the run. */
  beforeItem?: () => Promise<void>;
  onRow: (row: LabChatMeasurement) => void;
}): Promise<void> {
  const now = o.now ?? Date.now;
  const loadStart = now();
  let loadMs = 0;
  await runEngineCall<Ctx, void>(
    {
      load: async () => {
        const ctx = await o.load();
        loadMs = now() - loadStart;
        return ctx;
      },
      start: (ctx) => ({
        stop: () => ctx.stopCompletion(),
        promise: (async () => {
          await o.onLoaded?.(ctx, loadMs);
          let failures = 0;
          for (const item of o.items) {
            await o.beforeItem?.();
            o.abort.throwIfAborted();
            const row = await measureItem(ctx, item, o.abort, o.limits ?? LAB_CHAT_LIMITS, now);
            // A reply cut short by the Stop button measures nothing.
            o.abort.throwIfAborted();
            o.onRow(row);
            failures = row.error ? failures + 1 : 0;
            if (failures >= LAB_CHAT_MAX_FAILURES) {
              throw new Error(`${failures} replies in a row failed: ${row.error}`);
            }
          }
        })(),
      }),
      release: (ctx) => ctx.release(),
    },
    o.abort,
  );
}
