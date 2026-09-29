import { UNREACHABLE_HOLD_MS, pairingKey, stillUnreachable } from './reachability';

const pairing = { tsAddr: '100.102.140.112', lanAddr: null, port: 7415, vaultId: 'v1' };
const key = pairingKey(pairing);

describe('v0_31_1 an offline sync fails once, not once per item', () => {
  it('v0_31_1 a failed walk is believed for the rest of the run', () => {
    // The 2026-09-29 phone: nine requests in one offline run, each walking all three
    // transports again, ~90 s of "Syncing…" per attempt.
    const mark = { key, at: 1_000 };
    expect(stillUnreachable(mark, key, 1_000 + 1)).toBe(true);
    expect(stillUnreachable(mark, key, 1_000 + UNREACHABLE_HOLD_MS - 1)).toBe(true);
  });

  it('v0_31_1 the verdict expires, and never carries over to a new pairing', () => {
    const mark = { key, at: 1_000 };
    expect(stillUnreachable(mark, key, 1_000 + UNREACHABLE_HOLD_MS)).toBe(false);
    expect(stillUnreachable(mark, pairingKey({ ...pairing, vaultId: 'v2' }), 1_001)).toBe(false);
    expect(stillUnreachable(null, key, 1_001)).toBe(false);
    // Short enough that the next 60 s sync, and the command channel's 15 s retry, walk.
    expect(UNREACHABLE_HOLD_MS).toBeLessThan(15_000);
  });
});
