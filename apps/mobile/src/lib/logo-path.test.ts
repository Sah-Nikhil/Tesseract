import { grown, LOGO_LINES } from '@tesseract/shared';

import { LOGO_LAYERS, logoPath } from './logo-path';

const ends = (d: string) => [...d.matchAll(/M(-?[\d.]+) (-?[\d.]+)L(-?[\d.]+) (-?[\d.]+)/g)].map((m) => m.slice(1).map(Number));

describe('v0_46 the logo as paths', () => {
  it('v0_46 every line of the logo is in exactly one layer', () => {
    const all = Object.values(LOGO_LAYERS).flat();
    expect(all).toHaveLength(LOGO_LINES.length);
    expect(new Set(all).size).toBe(LOGO_LINES.length);
    expect([LOGO_LAYERS.rim.length, LOGO_LAYERS.spokes.length]).toEqual([6, 3]);
  });

  it('v0_46 a line is as long as the shared table says, at any moment', () => {
    for (const p of [0, 0.1, 0.33, 0.5, 0.71, 0.9, 1]) {
      for (const l of LOGO_LINES) {
        const t = grown(l, p);
        const drawn = ends(logoPath([l], p));
        if (t <= 0.002) {
          expect(drawn).toEqual([]);
          continue;
        }
        const [x1, y1, x2, y2] = drawn[0] as [number, number, number, number];
        expect(x1).toBeCloseTo(l.x1, 1);
        expect(y1).toBeCloseTo(l.y1, 1);
        expect(x2).toBeCloseTo(l.x1 + (l.x2 - l.x1) * t, 1);
        expect(y2).toBeCloseTo(l.y1 + (l.y2 - l.y1) * t, 1);
      }
    }
  });

  it('v0_46 it starts as the small cube alone, and is never an empty path', () => {
    expect(ends(logoPath(LOGO_LAYERS.rim, 0))).toHaveLength(6);
    for (const layer of ['web', 'outer', 'middle'] as const) expect(logoPath(LOGO_LAYERS[layer], 0)).toBe('M0 0');
  });

  it('v0_46 scaled and moved, for the flight', () => {
    const line = LOGO_LAYERS.spokes[2]!;
    const [x1, y1, x2, y2] = ends(logoPath([line], 1, 2, 100, 50))[0] as [number, number, number, number];
    expect([x1, y1]).toEqual([100, 50]);
    expect(x2).toBeCloseTo(100 + line.x2 * 2, 1);
    expect(y2).toBeCloseTo(50 + line.y2 * 2, 1);
  });
});
