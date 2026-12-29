import { ARC_CHOICES, ARC_RADIUS, arcPoint } from './capture-arc';

const end = (i: number) => arcPoint(ARC_CHOICES[i].angle, 1, 1);

describe('v0.45.1 the + button\'s arc', () => {
  it('v0.45.1 every choice starts under the button', () => {
    for (const c of ARC_CHOICES) {
      const p = arcPoint(c.angle, 0, 0);
      expect(Math.hypot(p.x, p.y)).toBeCloseTo(0);
    }
  });

  it('v0.45.1 the first to leave ends at the top, the last level with the button', () => {
    expect(end(0).x).toBeCloseTo(0);
    expect(end(0).y).toBeCloseTo(-ARC_RADIUS);
    expect(end(3).x).toBeCloseTo(-ARC_RADIUS);
    expect(end(3).y).toBeCloseTo(0);
  });

  it('v0.45.1 they come out at the bottom and rise all the way', () => {
    for (const c of ARC_CHOICES) {
      const heights = [0, 0.25, 0.5, 0.75, 1].map((s) => -arcPoint(c.angle, 1, s).y);
      expect(heights[0]).toBeLessThan(0);
      for (let i = 1; i < heights.length; i += 1) expect(heights[i]).toBeGreaterThan(heights[i - 1]);
    }
  });

  it('v0.45.1 two 50dp buttons next to each other never touch', () => {
    for (let i = 1; i < ARC_CHOICES.length; i += 1) {
      const [a, b] = [end(i - 1), end(i)];
      expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(54);
    }
  });

  it('v0.45.1 none of them leaves a phone 360dp wide', () => {
    // The button's centre is 45dp from the right edge.
    for (let i = 0; i < ARC_CHOICES.length; i += 1) {
      expect(360 - 45 + end(i).x - 25).toBeGreaterThan(0);
      expect(end(i).x).toBeLessThanOrEqual(0.001);
    }
  });
});
