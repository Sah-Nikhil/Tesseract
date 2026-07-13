// `expo-crypto` is a native module (a genuine system boundary, mocking.md's
// "time/randomness" category) — mocked here so the test exercises our own
// byte-layout logic deterministically, not the native RNG.
jest.mock('expo-crypto', () => ({
  getRandomBytes: (n: number) => new Uint8Array(n).fill(0xab),
}));

import { uuidv7 } from './uuid';

describe('v0_11 uuidv7', () => {
  it('produces the standard 8-4-4-4-12 hyphenated format', () => {
    const id = uuidv7();
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  });

  it('sets the version nibble to 7 (RFC 9562 §5.2)', () => {
    const id = uuidv7();
    // The version nibble is the first hex digit of the third group.
    expect(id.split('-')[2][0]).toBe('7');
  });

  it('sets the variant bits to 10xx (RFC 9562 §4) — first hex digit of the fourth group is 8-b', () => {
    const id = uuidv7();
    const variantNibble = parseInt(id.split('-')[3][0], 16);
    expect(variantNibble & 0b1100).toBe(0b1000);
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
