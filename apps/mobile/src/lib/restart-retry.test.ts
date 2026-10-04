import { retryAfterRestart } from './restart-retry';

describe('retryAfterRestart', () => {
  it('v0_31_24 sends a request refused by a restart once more', () => {
    expect(retryAfterRestart(503, '1', 0)).toBe(true);
  });

  it('v0_31_24 never retries twice, or a 503 that is not a restart', () => {
    expect(retryAfterRestart(503, '1', 1)).toBe(false);
    expect(retryAfterRestart(503, null, 0)).toBe(false);
    expect(retryAfterRestart(500, '1', 0)).toBe(false);
  });
});
