import { describe, expect, it } from "bun:test";

import { CARD_H, CARD_W, freeBoxSpot, freeSpot } from "./spawn";

const overlaps = (a: { x: number; y: number }, b: { x: number; y: number }) =>
  Math.abs(a.x - b.x) < CARD_W && Math.abs(a.y - b.y) < CARD_H;

describe("v0_18_3 freeSpot", () => {
  it("returns the desired point when nothing is there", () => {
    expect(freeSpot({ x: 400, y: 300 }, [])).toEqual({ x: 400, y: 300 });
    // Far-away cards don't count as in the way.
    expect(freeSpot({ x: 400, y: 300 }, [{ x: 4000, y: 3000 }])).toEqual({ x: 400, y: 300 });
  });

  it("steps sideways off an exact collision", () => {
    const p = freeSpot({ x: 400, y: 300 }, [{ x: 400, y: 300 }]);
    expect(overlaps(p, { x: 400, y: 300 })).toBe(false);
    // First ring, on an axis rather than a diagonal.
    expect(p.y).toBe(300);
    expect(Math.abs(p.x - 400)).toBe(CARD_W + 16);
  });

  it("counts a partial overlap as occupied", () => {
    // 30px off is still a card covering a card, which is the reported bug.
    const p = freeSpot({ x: 400, y: 300 }, [{ x: 430, y: 320 }]);
    expect(overlaps(p, { x: 430, y: 320 })).toBe(false);
  });

  it("keeps spiralling out through a dense cluster", () => {
    const occupied: { x: number; y: number }[] = [];
    for (let i = -1; i <= 1; i++)
      for (let j = -1; j <= 1; j++)
        occupied.push({ x: 400 + i * (CARD_W + 16), y: 300 + j * (CARD_H + 16) });

    const p = freeSpot({ x: 400, y: 300 }, occupied);
    for (const o of occupied) expect(overlaps(p, o)).toBe(false);
  });

  it("never stacks over a run of successive spawns", () => {
    const placed: { x: number; y: number }[] = [];
    for (let i = 0; i < 12; i++) placed.push(freeSpot({ x: 0, y: 0 }, placed));

    for (let i = 0; i < placed.length; i++)
      for (let j = i + 1; j < placed.length; j++)
        expect(overlaps(placed[i], placed[j])).toBe(false);
  });

  it("gives up on the desired point rather than hanging when the area is full", () => {
    // Every grid slot in range taken, plus enough slack that nothing fits.
    const occupied: { x: number; y: number }[] = [];
    for (let i = -14; i <= 14; i++)
      for (let j = -14; j <= 14; j++)
        occupied.push({ x: i * (CARD_W + 16), y: j * (CARD_H + 16) });

    expect(freeSpot({ x: 0, y: 0 }, occupied)).toEqual({ x: 0, y: 0 });
  });
});

describe("v0_31_1 freeBoxSpot", () => {
  const overlaps = (a: { x: number; y: number }, w: number, h: number, r: { x: number; y: number; w: number; h: number }) =>
    a.x < r.x + r.w && a.x + w > r.x && a.y < r.y + r.h && a.y + h > r.y;

  it("keeps the spot when nothing is in the way", () => {
    expect(freeBoxSpot({ x: 0, y: 0 }, 480, 360, [])).toEqual({ x: 0, y: 0 });
  });

  it("never lands inside or on top of another box", () => {
    // The 2026-09-29 case: the view centre sat inside App Ideas' 1068×886 frame.
    const appIdeas = { x: 1155, y: 994, w: 1068, h: 886 };
    const spot = freeBoxSpot({ x: 1705 - 240, y: 1103 - 180 }, 480, 360, [appIdeas]);
    expect(overlaps(spot, 480, 360, appIdeas)).toBe(false);
  });

  it("stays clear of loose cards too, and near the desired point", () => {
    const card = { x: 0, y: 0, w: CARD_W, h: CARD_H };
    const spot = freeBoxSpot({ x: -100, y: -100 }, 480, 360, [card]);
    expect(overlaps(spot, 480, 360, card)).toBe(false);
    expect(Math.hypot(spot.x + 100, spot.y + 100)).toBeLessThan(700);
  });
});
