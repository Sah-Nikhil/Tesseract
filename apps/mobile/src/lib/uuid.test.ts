// `expo-crypto` is a native module (a genuine system boundary, mocking.md's
// "time/randomness" category) — mocked here so the test exercises our own
// byte-layout logic deterministically, not the native RNG.
jest.mock('expo-crypto', () => ({
  getRandomBytes: (n: number) => new Uint8Array(n).fill(0xff), // every bit set, so a missing mask shows
}));

import { uuidv7 } from './uuid';

describe('v0_11 uuidv7', () => {
  it('is 8-4-4-4-12 hex digits, version 7 and variant 10xx (RFC 9562 §4, §5.7)', () => {
    expect(uuidv7()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it('encodes the current unix-ms timestamp in the first 48 bits (first two groups)', () => {
    const fixedNow = new Date('2026-01-01T00:00:00.000Z').getTime();
    jest.useFakeTimers();
    jest.setSystemTime(fixedNow);

    const id = uuidv7();
    const timestampHex = id.split('-').slice(0, 2).join('');
    const decoded = parseInt(timestampHex, 16);
    expect(decoded).toBe(fixedNow);

    jest.useRealTimers();
  });

  it('two ids minted a millisecond apart sort lexicographically by time (the whole point of v7)', () => {
    jest.useFakeTimers();
    jest.setSystemTime(1_000_000);
    const earlier = uuidv7();
    jest.setSystemTime(1_000_001);
    const later = uuidv7();
    jest.useRealTimers();

    expect(earlier < later).toBe(true);
  });
});
