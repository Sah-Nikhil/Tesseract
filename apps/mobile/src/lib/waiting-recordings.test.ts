import { FINISH_WAIT_MS, finishWaitingRecordings, onFinishWaiting } from './waiting-recordings';

describe('v0_45_1 recordings before another Vault', () => {
  test('v0_45_1 only a clear yes lets the pairing go on', async () => {
    expect(await finishWaitingRecordings()).toBe(false);
    const stop = onFinishWaiting(() => Promise.resolve(true));
    expect(await finishWaitingRecordings()).toBe(true);
    const stopNew = onFinishWaiting(() => Promise.reject(new Error('disk full')));
    stop(); // an old host leaving doesn't take the new one's place
    expect(await finishWaitingRecordings()).toBe(false);
    stopNew();
  });

  test('v0_45_1 a save that never answers is a no, not a screen that hangs', async () => {
    jest.useFakeTimers();
    const stop = onFinishWaiting(() => new Promise(() => undefined));
    const answer = finishWaitingRecordings();
    jest.advanceTimersByTime(FINISH_WAIT_MS);
    expect(await answer).toBe(false);
    stop();
    jest.useRealTimers();
  });
});
