import { withDeadline } from './deadline';

describe('v0_31 withDeadline', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('returns the value when the work finishes in time', async () => {
    const p = withDeadline(Promise.resolve(7), 1000);
    await expect(p).resolves.toEqual({ done: true, value: 7 });
  });

  it('stops waiting at the deadline when the work hangs', async () => {
    // The phone's case: a sync still trying three routes to a desktop that is off.
    const hang = new Promise<number>(() => {});
    const p = withDeadline(hang, 8000);
    jest.advanceTimersByTime(8000);
    await expect(p).resolves.toEqual({ done: false });
  });

  it('does not stop before the deadline', async () => {
    let settled = false;
    const p = withDeadline(new Promise<number>(() => {}), 8000).then(() => {
      settled = true;
    });
    jest.advanceTimersByTime(7999);
    await Promise.resolve();
    expect(settled).toBe(false);
    jest.advanceTimersByTime(1);
    await p;
    expect(settled).toBe(true);
  });

  it('passes a failure through when it comes first', async () => {
    const p = withDeadline(Promise.reject(new Error('not paired')), 1000);
    await expect(p).rejects.toThrow('not paired');
  });
});
