import { describe, expect, it } from 'bun:test';

import { formatDuration } from './duration';

describe('v0_16_1 formatDuration', () => {
  it('formats sub-minute lengths with a padded seconds field', () => {
    expect(formatDuration(0)).toBe('0:00');
    expect(formatDuration(7_000)).toBe('0:07');
    expect(formatDuration(59_000)).toBe('0:59');
  });

  it('rounds to the nearest second rather than truncating', () => {
    // 6.7s truncated reads "0:06", which looks like a dropped second.
    expect(formatDuration(6_700)).toBe('0:07');
    expect(formatDuration(6_200)).toBe('0:06');
    expect(formatDuration(59_600)).toBe('1:00');
  });

  it('formats minutes without padding the leading field', () => {
    expect(formatDuration(60_000)).toBe('1:00');
    expect(formatDuration(102_000)).toBe('1:42');
    expect(formatDuration(59 * 60_000 + 59_000)).toBe('59:59');
  });

  it('adds an hours field only past an hour, padding minutes once it does', () => {
    expect(formatDuration(3_600_000)).toBe('1:00:00');
    expect(formatDuration(3_930_000)).toBe('1:05:30');
    expect(formatDuration(2 * 3_600_000 + 15 * 60_000 + 4_000)).toBe('2:15:04');
  });

  it('returns null for anything unrenderable, so callers show nothing', () => {
    expect(formatDuration(null)).toBeNull();
    expect(formatDuration(undefined)).toBeNull();
    expect(formatDuration(-1)).toBeNull();
    expect(formatDuration(Number.NaN)).toBeNull();
    expect(formatDuration(Number.POSITIVE_INFINITY)).toBeNull();
  });
});
