import { accessFromRequestResult, needsRuntimeRequest } from './notifications';

describe('v0_30_3 notification permission', () => {
  test('v0_30_3 only Android 13 and up needs the runtime request', () => {
    expect(needsRuntimeRequest('android', 32)).toBe(false);
    expect(needsRuntimeRequest('android', 33)).toBe(true);
    expect(needsRuntimeRequest('android', 36)).toBe(true);
    expect(needsRuntimeRequest('ios', 18)).toBe(false);
  });

  test('v0_30_3 a refusal Android will not ask about again is blocked, not ask', () => {
    // `blocked` is what sends the Settings button to the system page instead of
    // re-requesting a popup Android will no longer show.
    expect(accessFromRequestResult('never_ask_again')).toBe('blocked');
  });

  test('v0_30_3 a plain refusal can still be asked again', () => {
    expect(accessFromRequestResult('denied')).toBe('ask');
    expect(accessFromRequestResult('granted')).toBe('granted');
  });
});
