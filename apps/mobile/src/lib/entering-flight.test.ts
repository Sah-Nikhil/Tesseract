import { FADE, FLIGHT_MS, flightAt } from './entering-flight';

const FROM = { x: 180, y: 300, height: 116 };
const at = (ms: number) => flightAt(ms, FROM, 360, 800);

describe('v0_46 the flight into the app', () => {
  it('v0_46 it starts exactly where the page drew the logo, and stays there while the page fades', () => {
    for (const ms of [0, FADE]) {
      const f = at(ms);
      expect([f.x, f.y, f.grown, f.fly]).toEqual([180, 300, 1, 0]);
      expect(f.scale * 355).toBeCloseTo(116);
    }
  });

  it('v0_46 the small cube alone rests in the middle before it flies', () => {
    const before = at(FLIGHT_MS - 1750);
    expect([before.x, before.y, before.grown, before.fly]).toEqual([180, 400, 0, 0]);
  });

  it('v0_46 it only comes closer, and ends with every edge outside the screen', () => {
    let last = 0;
    for (let ms = FLIGHT_MS - 1700; ms <= FLIGHT_MS; ms += 50) {
      const { scale } = at(ms);
      expect(scale).toBeGreaterThanOrEqual(last);
      last = scale;
    }
    // The nearest point of the cube's rim, against the corner of the screen.
    const nearest = 46.3 * last * Math.cos(Math.PI / 6);
    expect(nearest).toBeGreaterThan(Math.hypot(360, 800) / 2);
    expect(at(FLIGHT_MS).fly).toBe(1);
  });
});
