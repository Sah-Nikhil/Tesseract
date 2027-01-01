import { STRANDS, strandsPath, STRAY } from './level-strands';

const points = (d: string) => [...d.matchAll(/[ML](-?[\d.]+) (-?[\d.]+)/g)].slice(1).map((m) => [Number(m[1]), Number(m[2])] as [number, number]);
const spread = (at: number) => {
  const ys = points(strandsPath(STRANDS, 300, 42, 3, at - 1, at + 1)).map(([, y]) => y);
  return Math.max(...ys) - Math.min(...ys);
};

describe('v0_46 the strands behind the AI level', () => {
  it('v0_46 tangled at Fast, one line at Accurate', () => {
    expect(spread(60)).toBeGreaterThan(12);
    expect(spread(298)).toBeLessThan(1);
  });

  it('v0_46 the two halves meet at the bubble, so the colour changes without a gap', () => {
    const [strand] = STRANDS;
    const before = points(strandsPath([strand!], 300, 42, 7, 0, 150));
    const after = points(strandsPath([strand!], 300, 42, 7, 150, 300));
    expect(before[before.length - 1]).toEqual(after[0]);
  });

  it('v0_46 the far end is always a number, however the widths round', () => {
    // A step past the end by a rounding error made NaN, and an invalid path can take the page down.
    for (let width = 250; width < 460; width += 1) {
      for (let from = 27; from < width; from += 7.3) expect(strandsPath(STRANDS, width, 42, 1, from, width)).not.toContain('NaN');
    }
  });

  it('v0_46 it never leaves the slider, and an empty half is still a valid path', () => {
    for (const seconds of [0, 11, 400]) {
      for (const [x, y] of points(strandsPath(STRANDS, 300, 42, seconds, 0, 300))) {
        expect(x).toBeGreaterThanOrEqual(0);
        expect(x).toBeLessThanOrEqual(300);
        expect(Math.abs(y - 42)).toBeLessThanOrEqual(STRAY + 2);
      }
    }
    expect(strandsPath(STRANDS, 300, 42, 0, 300, 300)).toBe('M0 0');
    expect(strandsPath(STRANDS, 0, 42, 0, 0, 0)).toBe('M0 0');
  });
});
