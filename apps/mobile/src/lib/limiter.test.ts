import { createLimiter } from './limiter';

function deferred() {
  let resolve: () => void = () => {};
  let reject: (e: Error) => void = () => {};
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

describe('v0_31_15 downloads take turns', () => {
  it('v0_31_15 never more than the limit at once, in the order asked', async () => {
    // After a fresh pull the Stream asked for every file at once and none finished.
    const limit = createLimiter(2);
    const started: number[] = [];
    const gates = [deferred(), deferred(), deferred(), deferred()];
    const runs = gates.map((g, i) =>
      limit(async () => {
        started.push(i);
        await g.promise;
        return i;
      }),
    );
    await tick();
    expect(started).toEqual([0, 1]);
    gates[1]!.resolve();
    await tick();
    expect(started).toEqual([0, 1, 2]);
    gates[0]!.resolve();
    gates[2]!.resolve();
    gates[3]!.resolve();
    await expect(Promise.all(runs)).resolves.toEqual([0, 1, 2, 3]);
  });

  it('v0_31_15 a failed task frees its turn', async () => {
    const limit = createLimiter(1);
    const first = limit(() => Promise.reject(new Error('stalled')));
    const second = limit(() => Promise.resolve('next'));
    await expect(first).rejects.toThrow('stalled');
    await expect(second).resolves.toBe('next');
  });
});
