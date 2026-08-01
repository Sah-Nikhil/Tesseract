import { describe, expect, it } from "bun:test";

import { MENU_MARGIN, fitMenu } from "./menuPosition";

/** A window big enough that nothing has to flip, and a typical card menu. */
const VIEW = { w: 1280, h: 800 };
const MENU = { w: 200, h: 190 };

describe("v0_20_1 fitMenu", () => {
  it("opens down-and-right from the click when there is room", () => {
    const f = fitMenu({ x: 400, y: 300 }, MENU, VIEW);
    expect(f.left).toBe(400);
    expect(f.top).toBe(300);
    // No clamp applied: the menu may be its own natural height.
    expect(f.maxHeight).toBe(MENU.h);
  });

  it("flips up when the click is near the bottom edge — the reported bug", () => {
    // 700 + 190 = 890, past an 800px window: the old code drew it off-screen.
    const f = fitMenu({ x: 400, y: 700 }, MENU, VIEW);
    expect(f.top).toBe(700 - MENU.h);
    expect(f.top + MENU.h).toBeLessThanOrEqual(VIEW.h - MENU_MARGIN);
    // Horizontally there was room, so that axis is untouched.
    expect(f.left).toBe(400);
  });

  it("flips left when the click is near the right edge", () => {
    const f = fitMenu({ x: 1200, y: 300 }, MENU, VIEW);
    expect(f.left).toBe(1200 - MENU.w);
    expect(f.top).toBe(300);
  });

  it("flips both axes in the bottom-right corner", () => {
    const f = fitMenu({ x: 1240, y: 780 }, MENU, VIEW);
    expect(f.left).toBe(1240 - MENU.w);
    expect(f.top).toBe(780 - MENU.h);
  });

  it("respects the margin at the exact boundary", () => {
    // Fits with the margin to spare -> no flip.
    const fits = fitMenu({ x: 400, y: VIEW.h - MENU_MARGIN - MENU.h }, MENU, VIEW);
    expect(fits.top).toBe(VIEW.h - MENU_MARGIN - MENU.h);
    // One pixel lower -> flip.
    const clickY = VIEW.h - MENU_MARGIN - MENU.h + 1;
    const flips = fitMenu({ x: 400, y: clickY }, MENU, VIEW);
    expect(flips.top).toBe(clickY - MENU.h);
  });

  it("caps the height when the window is shorter than the menu", () => {
    const short = { w: 1280, h: 150 };
    // Clicked low: more room above than below, so it pins to the top margin.
    const up = fitMenu({ x: 400, y: 120 }, MENU, short);
    expect(up.top).toBe(MENU_MARGIN);
    expect(up.maxHeight).toBe(120 - MENU_MARGIN);
    // Clicked high: more room below, so it opens down and caps there.
    const down = fitMenu({ x: 400, y: 20 }, MENU, short);
    expect(down.top).toBe(20);
    expect(down.maxHeight).toBe(short.h - MENU_MARGIN - 20);
  });

  it("never places the menu above or left of the margin", () => {
    // A click in the corner of a window too small for the menu either way.
    const f = fitMenu({ x: 2, y: 2 }, MENU, { w: 100, h: 100 });
    expect(f.left).toBeGreaterThanOrEqual(MENU_MARGIN);
    expect(f.top).toBeGreaterThanOrEqual(MENU_MARGIN);
    expect(f.maxHeight).toBeGreaterThanOrEqual(0);
  });

  it("is stable: re-fitting a fitted menu returns the same placement", () => {
    // The measure/apply loop in `useMenuFit` re-measures after each commit, so a
    // fit that moved on its own second pass would oscillate forever.
    const point = { x: 400, y: 700 };
    const first = fitMenu(point, MENU, VIEW);
    const again = fitMenu(point, { w: MENU.w, h: Math.min(MENU.h, first.maxHeight) }, VIEW);
    expect(again).toEqual(first);

    const short = { w: 1280, h: 150 };
    const clamped = fitMenu({ x: 400, y: 120 }, MENU, short);
    const reclamped = fitMenu({ x: 400, y: 120 }, { w: MENU.w, h: clamped.maxHeight }, short);
    expect(reclamped).toEqual(clamped);
  });
});
