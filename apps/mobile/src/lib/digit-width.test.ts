import { digitRunMinWidth } from './digit-width';

// The phone the clipping was measured on: 375 dpi, so 2.34375 px per dp.
const PX_PER_DP = 375 / 160;

describe('v0_30_3 digitRunMinWidth', () => {
  test('v0_30_3 "0:03" gets more than the 55.01 px it needs, not the 54 px it was given', () => {
    const px = digitRunMinWidth('0:03', 12) * PX_PER_DP;
    expect(px).toBeGreaterThanOrEqual(56);
  });

  test('v0_30_3 every m:ss duration at 12 px gets the same width, since the digits are equal', () => {
    expect(digitRunMinWidth('0:03', 12)).toBe(digitRunMinWidth('9:59', 12));
  });

  test('v0_30_3 longer durations and a larger system font get more room', () => {
    expect(digitRunMinWidth('1:02:03', 12)).toBeGreaterThan(digitRunMinWidth('12:03', 12));
    expect(digitRunMinWidth('12:03', 12)).toBeGreaterThan(digitRunMinWidth('2:03', 12));
    expect(digitRunMinWidth('0:03', 12, 1.3)).toBeGreaterThan(digitRunMinWidth('0:03', 12));
  });
});
