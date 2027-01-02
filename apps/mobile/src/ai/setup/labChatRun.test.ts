import { createStepAbort, StepAbortedError } from '../stepAbort';
import { labChatPlan, type LabChatItem } from './labChatPrompt';
import {
  measureItem,
  runChatModel,
  visibleText,
  type LabChatContext,
  type LabChatMeasurement,
  type LabCompletionParams,
  type LabCompletionResult,
} from './labChatRun';

const ITEM: LabChatItem = labChatPlan('short', 1)[0]!;

function result(text: string, extra: Partial<LabCompletionResult> = {}): LabCompletionResult {
  return {
    text,
    tokens_predicted: 7,
    tokens_evaluated: 300,
    stopped_eos: true,
    stopped_limit: 0,
    truncated: false,
    context_full: false,
    interrupted: false,
    timings: { prompt_n: 300, prompt_ms: 5000, prompt_per_second: 60, predicted_n: 7, predicted_ms: 1000, predicted_per_second: 7 },
    ...extra,
  };
}

/** A context whose replies are scripted; records what was called. */
function fake(reply: (p: LabCompletionParams, onToken: (d: { token: string }) => void, n: number) => Promise<LabCompletionResult>) {
  const calls: string[] = [];
  let n = 0;
  const ctx: LabChatContext = {
    completion: (p, onToken) => {
      calls.push('completion');
      return reply(p, onToken, n++);
    },
    stopCompletion: () => {
      calls.push('stop');
    },
    clearCache: async () => {
      calls.push('clear');
      await Promise.resolve();
    },
    release: async () => {
      calls.push('release');
      await Promise.resolve();
    },
  };
  return { ctx, calls };
}

const ok = () => Promise.resolve(result('07:45 [S1]'));

describe('v0.45.2 chat lab run', () => {
  it('v0.45.2 the first readable text is timed, not a thinking block or whitespace', async () => {
    let clock = 0;
    const { ctx } = fake(async (_, onToken) => {
      for (const [at, token] of [[100, '\n'], [200, '<thi'], [300, 'nk>'], [400, 'hmm'], [500, '</think>'], [900, 'It'], [950, ' is']] as const) {
        clock = at;
        onToken({ token });
      }
      clock = 1200;
      return Promise.resolve(result('<think>hmm</think>It is'));
    });
    const row = await measureItem(ctx, ITEM, createStepAbort(), { itemMs: 1000, graceMs: 1000 }, () => clock);
    expect(row.firstVisibleMs).toBe(900);
    expect(row.totalMs).toBe(1200);
    expect(row.thinkingLeaked).toBe(true);
    expect(row).toMatchObject({ promptTokens: 300, promptMs: 5000, tokensOut: 7, tokensPerSecond: 7, raw: '<think>hmm</think>It is' });
  });

  it('v0.45.2 visible text drops open, closed and half-arrived thinking tags', () => {
    expect(visibleText('<think>a</think> b')).toBe('b');
    expect(visibleText('<think>still going')).toBe('');
    expect(visibleText('<thin')).toBe('');
    expect(visibleText('5 < 6')).toBe('5 < 6');
  });

  it('v0.45.2 every reply starts from an empty cache, greedy, thinking off through Jinja', async () => {
    const seen: LabCompletionParams[] = [];
    const { ctx, calls } = fake((p) => {
      seen.push(p);
      return ok();
    });
    await measureItem(ctx, ITEM, createStepAbort(), { itemMs: 1000, graceMs: 1000 }, Date.now);
    expect(calls).toEqual(['clear', 'completion']);
    expect(seen[0]).toEqual({
      messages: ITEM.messages,
      jinja: true,
      enable_thinking: false,
      reasoning_format: 'none',
      n_predict: 150,
      temperature: 0,
      seed: 42,
    });
  });

  it('v0.45.2 a reply past its limit is stopped and kept with an error', async () => {
    let finish: (r: LabCompletionResult) => void = () => undefined;
    const { ctx, calls } = fake(() => new Promise((resolve) => (finish = resolve)));
    ctx.stopCompletion = () => {
      calls.push('stop');
      finish(result('half an ans', { interrupted: true }));
    };
    const row = await measureItem(ctx, ITEM, createStepAbort(), { itemMs: 20, graceMs: 1000 }, Date.now);
    expect(calls).toContain('stop');
    expect(row.raw).toBe('half an ans');
    expect(row.error).toBe('stopped after 0.02 s');
  });

  it('v0.45.2 a native call that ignores its stop ends the model, and the context is still released', async () => {
    const { ctx, calls } = fake(() => new Promise(() => undefined));
    const rows: LabChatMeasurement[] = [];
    await expect(
      runChatModel({ load: () => Promise.resolve(ctx), items: [ITEM, ITEM], abort: createStepAbort(), limits: { itemMs: 10, graceMs: 10 }, onRow: (r) => rows.push(r) }),
    ).rejects.toThrow('did not stop');
    expect(rows).toHaveLength(0);
    expect(calls.filter((c) => c === 'release')).toHaveLength(1);
  });

  it('v0.45.2 one load, every item in order, one release at the end', async () => {
    const { ctx, calls } = fake(ok);
    let loads = 0;
    const rows: LabChatMeasurement[] = [];
    let loadMs = -1;
    const items = labChatPlan('short', 1);
    await runChatModel({
      load: () => {
        loads += 1;
        return Promise.resolve(ctx);
      },
      items,
      abort: createStepAbort(),
      onLoaded: async (_, ms) => {
        loadMs = ms;
        await Promise.resolve();
      },
      onRow: (r) => rows.push(r),
    });
    expect(loads).toBe(1);
    expect(loadMs).toBeGreaterThanOrEqual(0);
    expect(rows.map((r) => `${r.id} ${r.phase}`)).toEqual(items.map((i) => `${i.id} ${i.phase}`));
    expect(calls.filter((c) => c === 'release')).toHaveLength(1);
    expect(calls.at(-1)).toBe('release');
  });

  it('v0.45.2 a stop by hand ends the reply, records nothing for it and releases', async () => {
    const abort = createStepAbort();
    let stopped = Promise.withResolvers<void>();
    const { ctx, calls } = fake(async (_, onToken, n) => {
      if (n === 1) {
        abort.abort();
        // The stop sent now is lost if the native call has not begun; the token sends it again.
        await stopped.promise;
        stopped = Promise.withResolvers<void>();
        calls.length = 0;
        onToken({ token: 'x' });
        await stopped.promise;
      }
      return result('x');
    });
    ctx.stopCompletion = () => {
      calls.push('stop');
      stopped.resolve();
    };
    const rows: LabChatMeasurement[] = [];
    await expect(
      runChatModel({ load: () => Promise.resolve(ctx), items: [ITEM, ITEM, ITEM], abort, onRow: (r) => rows.push(r) }),
    ).rejects.toBeInstanceOf(StepAbortedError);
    expect(rows).toHaveLength(1);
    expect(calls).toEqual(['stop', 'release']);
  });

  it('v0.45.2 two failures in a row end the model; one does not', async () => {
    const rows: LabChatMeasurement[] = [];
    const once = fake((_, __, n) => (n === 0 ? Promise.reject(new Error('Context is full')) : ok()));
    await runChatModel({ load: () => Promise.resolve(once.ctx), items: [ITEM, ITEM, ITEM], abort: createStepAbort(), onRow: (r) => rows.push(r) });
    expect(rows.map((r) => r.error)).toEqual(['Context is full', undefined, undefined]);

    rows.length = 0;
    const always = fake(() => Promise.reject(new Error('Context is full')));
    await expect(
      runChatModel({ load: () => Promise.resolve(always.ctx), items: [ITEM, ITEM, ITEM], abort: createStepAbort(), onRow: (r) => rows.push(r) }),
    ).rejects.toThrow('2 replies in a row failed: Context is full');
    expect(rows).toHaveLength(2);
    expect(always.calls.at(-1)).toBe('release');
  });
});
