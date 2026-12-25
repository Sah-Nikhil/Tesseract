import { describe, expect, test } from "bun:test";
import { BOUNCE_PX, BOUNCE_SHARE, glideCurve } from "./glide";

const STEP = 1 / 240;
const samples = (distance: number, past: number) => {
  const { left, seconds } = glideCurve(distance, past);
  return Array.from({ length: Math.floor(seconds / STEP) + 1 }, (_, i) => left(i * STEP));
};

describe("v0_40 a jump on the Timeline", () => {
  for (const distance of [20, 60, 300, 700, 1400, 5000, 30000]) {
    const past = Math.min(BOUNCE_PX, distance * BOUNCE_SHARE);

    test(`v0_40_4 over ${distance}px goes a little past, once, and settles`, () => {
      const path = samples(distance, past);
      const far = path.indexOf(Math.min(...path));
      expect(path[0]).toBeCloseTo(distance, 5);
      expect(path[far]).toBeCloseTo(-past, 1);
      expect(path.slice(1, far + 1).every((y, i) => y <= path[i])).toBe(true);
      // Back without a second swing anyone could see.
      expect(Math.max(...path.slice(far))).toBeLessThan(0.5);
      expect(Math.abs(path.at(-1)!)).toBeLessThan(0.5);
    });

    test(`v0_40_4 over ${distance}px is one movement: no halt, no sudden change of speed`, () => {
      const path = samples(distance, past);
      const speed = path.slice(1).map((y, i) => (path[i] - y) / STEP);
      const change = speed.slice(1).map((v, i) => Math.abs(v - speed[i]));
      expect(Math.max(...change)).toBeLessThan(Math.max(...speed) * 0.05);
      // Near its furthest point for less than the tenth of a second that reads as a stop.
      const halted = path.filter((y, i) => i > path.length / 2 && Math.abs(y + past) < past * 0.03).length;
      expect(halted * STEP).toBeLessThan(0.1);
    });
  }

  test("v0_40_4 with nothing past the end, it slows down to a stop there", () => {
    const path = samples(5000, 0);
    expect(Math.min(...path)).toBeGreaterThanOrEqual(0);
    expect(path.at(-1)!).toBeLessThan(0.5);
  });
});
