import { createModelGate, createStepAbort, runEngineCall, StepAbortedError, type EngineCall } from './stepAbort';

/** A promise and its settle functions. */
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const flush = () => new Promise<void>((r) => setTimeout(r, 0));

/** A fake engine whose load and job are controlled by the test. */
function fakeEngine() {
  const load = deferred<string>();
  const job = deferred<string>();
  const log: string[] = [];
  const call: EngineCall<string, string> = {
    load: () => {
      log.push('load');
      return load.promise;
    },
    start: (ctx) => {
      log.push(`start ${ctx}`);
      return {
        stop: () => {
          log.push('stop');
        },
        promise: job.promise,
      };
    },
    release: (ctx) => {
      log.push(`release ${ctx}`);
    },
  };
  return { call, load, job, log };
}

describe('v0_37 a model call stops when its step runs out of time', () => {
  it('runs and releases normally', async () => {
    const e = fakeEngine();
    const abort = createStepAbort();
    const run = runEngineCall(e.call, abort);
    e.load.resolve('ctx');
    await flush();
    e.job.resolve('text');
    await expect(run).resolves.toBe('text');
    expect(e.log).toEqual(['load', 'start ctx', 'release ctx']);
  });

  it('timeout during compute: native stop at once; the context is released when the job settles', async () => {
    const e = fakeEngine();
    const abort = createStepAbort();
    const run = runEngineCall(e.call, abort);
    e.load.resolve('ctx');
    await flush();
    abort.abort();
    await flush();
    expect(e.log).toContain('stop');
    expect(e.log).not.toContain('release ctx');
    // The stopped native job settles (whisper.rn resolves an aborted job).
    e.job.resolve('partial');
    await expect(run).rejects.toBeInstanceOf(StepAbortedError);
    expect(e.log[e.log.length - 1]).toBe('release ctx');
  });

  it('a never-settling job keeps its context (and the gate) but is stopped', async () => {
    const e = fakeEngine();
    const abort = createStepAbort();
    let settled = false;
    void runEngineCall(e.call, abort).then(
      () => (settled = true),
      () => (settled = true),
    );
    e.load.resolve('ctx');
    await flush();
    abort.abort();
    await flush();
    expect(e.log).toEqual(['load', 'start ctx', 'stop']);
    expect(settled).toBe(false);
  });

  it('late success after the deadline is discarded, never returned', async () => {
    const e = fakeEngine();
    const abort = createStepAbort();
    const run = runEngineCall(e.call, abort);
    e.load.resolve('ctx');
    await flush();
    abort.abort();
    e.job.resolve('a full transcript');
    await expect(run).rejects.toBeInstanceOf(StepAbortedError);
    expect(e.log).toContain('release ctx');
  });

  it('timeout during load: the job never starts, and the context is released when the load lands', async () => {
    const e = fakeEngine();
    const abort = createStepAbort();
    const run = runEngineCall(e.call, abort);
    abort.abort();
    e.load.resolve('ctx');
    await expect(run).rejects.toBeInstanceOf(StepAbortedError);
    expect(e.log).toEqual(['load', 'release ctx']);
  });

  it('a load failure keeps its own (mapped) error; aborted first, it is an abort', async () => {
    const e = fakeEngine();
    const run = runEngineCall(e.call, createStepAbort(), (err) => new TypeError(String(err)));
    e.load.reject('bad file');
    await expect(run).rejects.toBeInstanceOf(TypeError);
    const e2 = fakeEngine();
    const abort = createStepAbort();
    const run2 = runEngineCall(e2.call, abort);
    abort.abort();
    e2.load.reject('bad file');
    await expect(run2).rejects.toBeInstanceOf(StepAbortedError);
  });

  it('an abort before the call starts loads nothing', async () => {
    const e = fakeEngine();
    const abort = createStepAbort();
    abort.abort();
    await expect(runEngineCall(e.call, abort)).rejects.toBeInstanceOf(StepAbortedError);
    expect(e.log).toEqual([]);
  });
});

describe('v0_37 the next model waits for the previous context to be released', () => {
  it('the gate starts the second call only after the first settles, release included', async () => {
    const gate = createModelGate();
    const first = fakeEngine();
    const second = fakeEngine();
    const abort = createStepAbort();
    const a = gate.run(() => runEngineCall(first.call, abort));
    const b = gate.run(() => runEngineCall(second.call, createStepAbort()));
    first.load.resolve('one');
    await flush();
    abort.abort(); // the first step timed out
    await flush();
    expect(second.log).toEqual([]); // not loaded beside the first
    expect(gate.busy).toBe(true);
    first.job.resolve('late');
    await expect(a).rejects.toBeInstanceOf(StepAbortedError);
    await flush();
    expect(second.log).toEqual(['load']);
    second.load.resolve('two');
    await flush();
    second.job.resolve('ok');
    await expect(b).resolves.toBe('ok');
    expect(gate.busy).toBe(false);
  });
});
