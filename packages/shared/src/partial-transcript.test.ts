import { describe, expect, test } from 'bun:test';

import {
  DEFAULT_PARTIAL_ACCEPT_AFTER,
  PARTIAL_ACCEPT_AFTER_OPTIONS,
  parsePartialAcceptAfter,
  partialAcceptAfterMs,
  partialAcceptHint,
} from './partial-transcript';

describe('v0_37 the incomplete-transcript threshold', () => {
  test('v0_37 five values, 24 hours by default, unknown values read as the default', () => {
    expect(PARTIAL_ACCEPT_AFTER_OPTIONS.map((o) => o.value)).toEqual(['1h', '6h', '24h', '3d', 'never']);
    expect(DEFAULT_PARTIAL_ACCEPT_AFTER).toBe('24h');
    expect(parsePartialAcceptAfter('3d')).toBe('3d');
    expect(parsePartialAcceptAfter('2h')).toBe('24h');
    expect(parsePartialAcceptAfter(undefined)).toBe('24h');
  });

  test('v0_37 the waits, and Never has none', () => {
    expect(partialAcceptAfterMs('1h')).toBe(3_600_000);
    expect(partialAcceptAfterMs('3d')).toBe(259_200_000);
    expect(partialAcceptAfterMs('never')).toBeNull();
    expect(partialAcceptHint('24h')).toBe('Kept as it is after 24 hours if you choose nothing.');
    expect(partialAcceptHint('never')).toBeNull();
  });
});
