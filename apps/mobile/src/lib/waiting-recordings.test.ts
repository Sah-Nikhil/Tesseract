import { finishWaitingRecordings, onFinishWaiting } from './waiting-recordings';

test('v0_45_1 pairing goes on whatever happens to the waiting recordings', async () => {
  expect(await finishWaitingRecordings()).toBe(0);
  const stop = onFinishWaiting(() => Promise.resolve(2));
  expect(await finishWaitingRecordings()).toBe(2);
  onFinishWaiting(() => Promise.reject(new Error('disk full')));
  stop(); // an old host leaving doesn't take the new one's place
  expect(await finishWaitingRecordings()).toBe(0);
});
