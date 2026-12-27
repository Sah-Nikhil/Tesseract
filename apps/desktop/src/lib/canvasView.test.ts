import { describe, expect, test } from "bun:test";
import {
  clientToWorld,
  contentBounds,
  DEFAULT_ZOOM_RANGE,
  BOX_CLAIM_FRACTION,
  fitView,
  FIT_PADDING,
  TOOLBAR_INSET,
  hitTestBox,
  hitTestBoxByOverlap,
  worldToClient,
  zoomAtCursor,
  contentInView,
  zoomTo,
  boxNesting,
  sameView,
  zoomDetail,
  viewBetween,
  wheelView,
  type WheelInput,
  type Rect,
  type View,
} from "./canvasView";

// v0.17 Commit B. Until this file existed, none of this arithmetic was reachable
// from `bun test` — it lived in closures inside Board.tsx over `viewRef`.

const views: View[] = [
  { x: 0, y: 0, zoom: 1 },
  { x: 120, y: -80, zoom: 1 },
  { x: -340.5, y: 210.25, zoom: 0.2 },
  { x: 17, y: 3, zoom: 3 },
  { x: -1000, y: -1000, zoom: 0.75 },
];

describe("v0_17 canvasView", () => {
  test("v0_17 clientToWorld inverts worldToClient at every zoom", () => {
    for (const v of views) {
      for (const [wx, wy] of [
        [0, 0],
        [100, 100],
        [-250.5, 940.25],
        [3000, 4000], // the far-out child position §7.2's box-inflation leak is about
      ]) {
        const c = worldToClient(v, wx, wy);
        const back = clientToWorld(v, c.x, c.y);
        expect(back.x).toBeCloseTo(wx, 9);
        expect(back.y).toBeCloseTo(wy, 9);
      }
    }
  });

  test("v0_17 zoomAtCursor keeps the cursor world-point fixed", () => {
    for (const v of views) {
      for (const [cx, cy] of [
        [0, 0],
        [400, 300],
        [1279, 719],
      ]) {
        const before = clientToWorld(v, cx, cy);
        for (const direction of [-1, 1]) {
          const next = zoomAtCursor(v, cx, cy, direction);
          const after = clientToWorld(next, cx, cy);
          // The whole point of zoom-to-cursor: whatever was under the pointer
          // is still under the pointer afterwards.
          expect(after.x).toBeCloseTo(before.x, 9);
          expect(after.y).toBeCloseTo(before.y, 9);
        }
      }
    }
  });

  test("v0_17 zoomAtCursor clamps to 0.2..3", () => {
    const [min, max] = DEFAULT_ZOOM_RANGE;

    // Zooming out repeatedly bottoms out at min and never undershoots.
    let v: View = { x: 0, y: 0, zoom: 1 };
    for (let i = 0; i < 200; i++) v = zoomAtCursor(v, 500, 400, 1);
    expect(v.zoom).toBe(min);

    // ...and zooming in tops out at max.
    v = { x: 0, y: 0, zoom: 1 };
    for (let i = 0; i < 200; i++) v = zoomAtCursor(v, 500, 400, -1);
    expect(v.zoom).toBe(max);

    // Already clamped: another notch in the same direction is a fixed point,
    // and the cursor pin still holds (a clamped zoom must not drift the view).
    const pinned = clientToWorld(v, 500, 400);
    const again = zoomAtCursor(v, 500, 400, -1);
    expect(again.zoom).toBe(max);
    expect(clientToWorld(again, 500, 400).x).toBeCloseTo(pinned.x, 9);
    expect(clientToWorld(again, 500, 400).y).toBeCloseTo(pinned.y, 9);
  });

  test("v0_17 zoomAtCursor honours a custom range", () => {
    let v: View = { x: 0, y: 0, zoom: 1 };
    for (let i = 0; i < 50; i++) v = zoomAtCursor(v, 0, 0, -1, [0.5, 1.5]);
    expect(v.zoom).toBe(1.5);
  });

  test("v0_17 hitTestBox is inclusive on edges", () => {
    const boxes: (Rect & { id: string })[] = [{ id: "b1", x: 100, y: 200, w: 480, h: 360 }];

    // All four edges and all four corners are INSIDE — a card dropped exactly on
    // the boundary files into the box rather than falling through a 1px dead band.
    expect(hitTestBox(boxes, 100, 200)).toBe("b1"); // top-left corner
    expect(hitTestBox(boxes, 580, 200)).toBe("b1"); // top-right (x + w)
    expect(hitTestBox(boxes, 100, 560)).toBe("b1"); // bottom-left (y + h)
    expect(hitTestBox(boxes, 580, 560)).toBe("b1"); // bottom-right
    expect(hitTestBox(boxes, 340, 200)).toBe("b1"); // top edge
    expect(hitTestBox(boxes, 340, 380)).toBe("b1"); // centre

    // One unit outside on any side misses.
    expect(hitTestBox(boxes, 99, 380)).toBeNull();
    expect(hitTestBox(boxes, 581, 380)).toBeNull();
    expect(hitTestBox(boxes, 340, 199)).toBeNull();
    expect(hitTestBox(boxes, 340, 561)).toBeNull();
  });

  test("v0_17 hitTestBox returns null with no boxes", () => {
    expect(hitTestBox([], 0, 0)).toBeNull();
  });

  test("v0_17 hitTestBox returns the first match, not the smallest", () => {
    // Documents the deliberate rule (boxes don't overlap in practice; a
    // silent smallest-wins tie-break would be a decision made in the wrong place).
    const boxes = [
      { id: "outer", x: 0, y: 0, w: 500, h: 500 },
      { id: "inner", x: 100, y: 100, w: 50, h: 50 },
    ];
    expect(hitTestBox(boxes, 120, 120)).toBe("outer");
  });
});

// v0.19: the card-drop rule. A box claims a card once an eighth of the card overlaps
// it, replacing the centre-point test — a card three-quarters inside a box that
// refused to file read as the box being broken.
describe("v0_19 hitTestBoxByOverlap", () => {
  const boxes: (Rect & { id: string })[] = [{ id: "b1", x: 0, y: 0, w: 480, h: 360 }];
  const CARD = { w: 240, h: 160 };

  test("v0_19 claims a card fully inside", () => {
    expect(hitTestBoxByOverlap(boxes, { x: 100, y: 100, ...CARD })).toBe("b1");
  });

  test("v0_46 a card on a box inside a box goes in the inner one, whichever is listed first", () => {
    const inner = { id: "part", x: 200, y: 100, w: 260, h: 240 };
    for (const both of [[...boxes, inner], [inner, ...boxes]]) {
      expect(hitTestBoxByOverlap(both, { x: 210, y: 110, ...CARD })).toBe("part");
      expect(hitTestBoxByOverlap(both, { x: 0, y: 0, w: 150, h: 90 })).toBe("b1");
    }
  });

  test("v0_19 ignores a card that only touches", () => {
    // Sharing an edge is zero overlap area, not an eighth.
    expect(hitTestBoxByOverlap(boxes, { x: 480, y: 100, ...CARD })).toBeNull();
    expect(hitTestBoxByOverlap(boxes, { x: -240, y: 100, ...CARD })).toBeNull();
    expect(hitTestBoxByOverlap(boxes, { x: 1000, y: 1000, ...CARD })).toBeNull();
  });

  test("v0_19 the threshold is an eighth of the CARD, either axis", () => {
    // Horizontal: overlap is `1/8 * 240 = 30`px of width by full height.
    expect(hitTestBoxByOverlap(boxes, { x: 480 - 30, y: 100, ...CARD })).toBe("b1");
    expect(hitTestBoxByOverlap(boxes, { x: 480 - 29, y: 100, ...CARD })).toBeNull();
    // Vertical: `1/8 * 160 = 20`px of height by full width.
    expect(hitTestBoxByOverlap(boxes, { x: 100, y: 360 - 20, ...CARD })).toBe("b1");
    expect(hitTestBoxByOverlap(boxes, { x: 100, y: 360 - 19, ...CARD })).toBeNull();
  });

  test("v0_19 a corner overlap needs area, not just contact", () => {
    // 30px x 20px = 600px^2 in the corner is 1/64 of the card — well under an eighth,
    // even though both axes individually would pass.
    expect(hitTestBoxByOverlap(boxes, { x: 480 - 30, y: 360 - 20, ...CARD })).toBeNull();
    // Enough corner to clear the bar: 120 x 40 = 4800 = 1/8 of 38400.
    expect(hitTestBoxByOverlap(boxes, { x: 480 - 120, y: 360 - 40, ...CARD })).toBe("b1");
  });

  test("v0_19 is more forgiving than the centre-point test it replaced", () => {
    // 100 of 240px inside (42%), but the card's centre sits past the box's right
    // edge — the old rule refused a card that is visibly, substantially in the box.
    const card = { x: 480 - 100, y: 100, ...CARD };
    expect(hitTestBox(boxes, card.x + card.w / 2, card.y + card.h / 2)).toBeNull();
    expect(hitTestBoxByOverlap(boxes, card)).toBe("b1");
  });

  test("v0_19 rejects a zero-area card rather than dividing by nothing", () => {
    expect(hitTestBoxByOverlap(boxes, { x: 100, y: 100, w: 0, h: 0 })).toBeNull();
    expect(BOX_CLAIM_FRACTION).toBe(1 / 8);
  });
});

// v0.19.8: arriving at a Canvas frames its content instead of the world origin.
describe("v0_19_8 fitView", () => {
  const VIEWPORT = { w: 1200, h: 800 };
  /** Every corner of every rect, in client px, under a given view. */
  const corners = (rects: readonly Rect[], v: View) =>
    rects.flatMap((r) => [
      worldToClient(v, r.x, r.y),
      worldToClient(v, r.x + r.w, r.y + r.h),
    ]);

  test("v0_19_8 contentBounds spans every rect", () => {
    expect(contentBounds([])).toBeNull();
    expect(contentBounds([{ x: 10, y: 20, w: 240, h: 160 }])).toEqual({
      x: 10,
      y: 20,
      w: 240,
      h: 160,
    });
    // Negative coordinates are ordinary here — cards get dragged left of origin.
    expect(
      contentBounds([
        { x: 0, y: 0, w: 100, h: 100 },
        { x: -500, y: 40, w: 240, h: 160 },
        { x: 900, y: -300, w: 480, h: 360 },
      ]),
    ).toEqual({ x: -500, y: -300, w: 1880, h: 500 });
  });

  test("v0_19_8 puts every card on screen, whatever the spread", () => {
    const spreads: Rect[][] = [
      // The case that started this: cards scattered far from the origin, which is
      // all the old fixed {0,0,zoom:1} view ever showed.
      [
        { x: 4000, y: 3000, w: 240, h: 160 },
        { x: 5200, y: 3400, w: 240, h: 220 },
        { x: 4600, y: 2400, w: 480, h: 360 },
      ],
      // Wider than tall, taller than wide, and straddling the origin. Both stay
      // inside what 0.2 (the zoom floor) can actually show — content too big for
      // the floor is the clamp test below, not this one.
      [
        { x: -2000, y: 0, w: 240, h: 160 },
        { x: 2000, y: 80, w: 240, h: 160 },
      ],
      [
        { x: 0, y: -1500, w: 240, h: 160 },
        { x: 60, y: 1500, w: 240, h: 160 },
      ],
    ];
    for (const rects of spreads) {
      const v = fitView(rects, VIEWPORT)!;
      expect(v).not.toBeNull();
      for (const c of corners(rects, v)) {
        expect(c.x).toBeGreaterThanOrEqual(0);
        expect(c.y).toBeGreaterThanOrEqual(0);
        expect(c.x).toBeLessThanOrEqual(VIEWPORT.w);
        expect(c.y).toBeLessThanOrEqual(VIEWPORT.h);
      }
    }
  });

  test("v0_19_8 centres the content", () => {
    const rects = [
      { x: 1000, y: 1000, w: 240, h: 160 },
      { x: 2000, y: 1600, w: 240, h: 160 },
    ];
    const v = fitView(rects, VIEWPORT)!;
    const b = contentBounds(rects)!;
    const mid = worldToClient(v, b.x + b.w / 2, b.y + b.h / 2);
    expect(mid.x).toBeCloseTo(VIEWPORT.w / 2, 9);
    expect(mid.y).toBeCloseTo(VIEWPORT.h / 2, 9);
  });

  test("v0_19_8 leaves FIT_PADDING on the tight axis", () => {
    // Wider than tall: width is what binds, so the left/right gap is the padding
    // exactly and the vertical gap is larger.
    const rects = [
      { x: 0, y: 0, w: 4000, h: 200 },
    ];
    const v = fitView(rects, VIEWPORT)!;
    const tl = worldToClient(v, 0, 0);
    expect(tl.x).toBeCloseTo(FIT_PADDING, 6);
    expect(tl.y).toBeGreaterThan(FIT_PADDING);
  });

  test("v0_19_8 never zooms IN past 1:1", () => {
    // One small card in an empty Inbox must not be blown up to fill the window —
    // fitting out to show everything is the point; fitting in is not.
    const v = fitView([{ x: 0, y: 0, w: 240, h: 160 }], VIEWPORT)!;
    expect(v.zoom).toBe(1);
    // ...and a degenerate rect (nothing measurable) still centres at 1:1.
    const z = fitView([{ x: 500, y: 500, w: 0, h: 0 }], VIEWPORT)!;
    expect(z.zoom).toBe(1);
    expect(worldToClient(z, 500, 500).x).toBeCloseTo(VIEWPORT.w / 2, 9);
  });

  test("v0_19_8 clamps to the zoom range rather than escaping it", () => {
    const [min] = DEFAULT_ZOOM_RANGE;
    // Content far too big to fit even at min zoom: honour the clamp, still centre.
    const rects = [{ x: 0, y: 0, w: 100_000, h: 80_000 }];
    const v = fitView(rects, VIEWPORT)!;
    expect(v.zoom).toBe(min);
    const mid = worldToClient(v, 50_000, 40_000);
    expect(mid.x).toBeCloseTo(VIEWPORT.w / 2, 6);
    expect(mid.y).toBeCloseTo(VIEWPORT.h / 2, 6);

    // A custom range's ceiling wins over the default 1:1 cap only when asked for.
    const zoomed = fitView([{ x: 0, y: 0, w: 240, h: 160 }], VIEWPORT, {
      range: [0.5, 2],
      maxZoom: 2,
    })!;
    expect(zoomed.zoom).toBeGreaterThan(1);
  });

  test("v0_19_8 returns null for an empty canvas", () => {
    // Nothing to frame — the caller keeps whatever view it has instead of
    // jumping to an arbitrary one.
    expect(fitView([], VIEWPORT)).toBeNull();
  });

  test("v0_19_8 survives a viewport smaller than its own padding", () => {
    // A pane dragged down to nothing must not produce a negative zoom.
    const v = fitView([{ x: 0, y: 0, w: 240, h: 160 }], { w: 40, h: 30 })!;
    expect(v.zoom).toBe(DEFAULT_ZOOM_RANGE[0]);
    expect(Number.isFinite(v.x)).toBe(true);
    expect(Number.isFinite(v.y)).toBe(true);
  });
});

// v0.30.7: the canvas opens readable. `fitView` still fits when it can, but a
// `minZoom` stops it zooming out past a level the user picked; the content stays
// centred either way. From the report: the Inbox fitted a wide spread into a ~1500px
// window at roughly half size, and 13px card titles came out near 6px.
/** Is the whole rect inside the viewport under view `v`? */
function rectOnScreen(
  v: { x: number; y: number; zoom: number },
  r: { x: number; y: number; w: number; h: number },
  viewport: { w: number; h: number },
): boolean {
  const a = worldToClient(v, r.x, r.y);
  const z = worldToClient(v, r.x + r.w, r.y + r.h);
  return a.x >= 0 && a.y >= 0 && z.x <= viewport.w && z.y <= viewport.h;
}

describe("v0_30_7 readable fit", () => {
  // Two boxes 4000 world px apart, like a Vault that has spread out.
  const wide = [
    { x: 0, y: 0, w: 480, h: 360 },
    { x: 3520, y: 800, w: 480, h: 360 },
  ];
  const viewport = { w: 1500, h: 900 };

  test("v0_30_7 below the floor, the fit stops at the floor", () => {
    const plain = fitView(wide, viewport)!;
    expect(plain.zoom).toBeLessThan(0.75);
    const readable = fitView(wide, viewport, { minZoom: 0.75 })!;
    expect(readable.zoom).toBe(0.75);
  });

  // v0.31.1: this used to centre on the bounding box's middle, which here is the
  // empty 3000px between the two boxes.
  test("v0_31_1 at the floor, the view shows content, not the gap between it", () => {
    const v = fitView(wide, viewport, { minZoom: 0.75 })!;
    const shown = wide.filter((r) => rectOnScreen(v, r, viewport));
    expect(shown.length).toBeGreaterThan(0);
  });

  test("v0_31_1 the Inbox shape: boxes on top, a column of captures far below", () => {
    const boxes = [
      { x: 0, y: 0, w: 480, h: 360 },
      { x: 560, y: 0, w: 480, h: 360 },
      { x: 1120, y: 0, w: 480, h: 360 },
    ];
    const column = Array.from({ length: 12 }, (_, i) => ({ x: 700, y: 4000 + i * 192, w: 240, h: 160 }));
    const rects = [...boxes, ...column];
    const v = fitView(rects, viewport, { minZoom: 0.75 })!;
    expect(v.zoom).toBe(0.75);
    const b = contentBounds(rects)!;
    const middle = worldToClient(v, b.x + b.w / 2, b.y + b.h / 2);
    // Not the old answer (the empty middle)...
    expect(Math.abs(middle.y - viewport.h / 2)).toBeGreaterThan(100);
    // ...but a window full of cards.
    expect(rects.filter((r) => rectOnScreen(v, r, viewport)).length).toBeGreaterThanOrEqual(3);
  });

  test("v0_31_1 evenly spread content still opens on its middle", () => {
    const grid = [];
    for (let i = 0; i < 12; i++) for (let j = 0; j < 8; j++) grid.push({ x: i * 260, y: j * 180, w: 240, h: 160 });
    const v = fitView(grid, viewport, { minZoom: 0.75 })!;
    const b = contentBounds(grid)!;
    const centre = worldToClient(v, b.x + b.w / 2, b.y + b.h / 2);
    expect(Math.abs(centre.x - viewport.w / 2)).toBeLessThan(260 * 0.75);
    expect(Math.abs(centre.y - viewport.h / 2)).toBeLessThan(180 * 0.75);
  });

  test("v0_30_7 when everything fits above the floor, the floor changes nothing", () => {
    const small = [{ x: 0, y: 0, w: 600, h: 400 }];
    expect(fitView(small, viewport, { minZoom: 0.75 })).toEqual(fitView(small, viewport));
  });

  test("v0_30_7 a floor above 1:1 still never zooms in past 1:1", () => {
    expect(fitView(wide, viewport, { minZoom: 1.5 })!.zoom).toBe(1);
  });

  test("v0_30_7 contentInView is true only when every edge is on screen", () => {
    const b = contentBounds(wide)!;
    expect(contentInView(b, fitView(wide, viewport)!, viewport)).toBe(true);
    expect(contentInView(b, fitView(wide, viewport, { minZoom: 0.75 })!, viewport)).toBe(false);
    expect(contentInView(null, { x: 0, y: 0, zoom: 1 }, viewport)).toBe(true);
  });

  test("v0_30_7 zoomTo keeps the world point under the anchor", () => {
    const v = { x: 120, y: -40, zoom: 0.5 };
    const anchor = { x: 750, y: 450 };
    const before = clientToWorld(v, anchor.x, anchor.y);
    const next = zoomTo(v, anchor.x, anchor.y, 1);
    expect(next.zoom).toBe(1);
    const after = clientToWorld(next, anchor.x, anchor.y);
    expect(after.x).toBeCloseTo(before.x);
    expect(after.y).toBeCloseTo(before.y);
  });
});

describe("v0_34 fitView topInset", () => {
  const VIEWPORT = { w: 1000, h: 700 };

  test("v0_34 a fitted view opens below the floating toolbar", () => {
    const rects = [{ x: 0, y: 0, w: 400, h: 200 }];
    const plain = fitView(rects, VIEWPORT, { maxZoom: 1 })!;
    const inset = fitView(rects, VIEWPORT, { maxZoom: 1, topInset: TOOLBAR_INSET })!;
    // Same zoom when the content fits either way, moved down by half the inset so it
    // stays centred in the space the toolbar leaves.
    expect(inset.zoom).toBe(plain.zoom);
    expect(inset.y - plain.y).toBe(TOOLBAR_INSET / 2);
  });

  test("v0_34 content too tall to fit starts below the inset, not behind the toolbar", () => {
    // Taller than the window at the floor, so `busiestWindowCentre` picks the window:
    // the three cards at the top, not the one far below.
    const rects = [
      { x: 0, y: 0, w: 400, h: 100 },
      { x: 0, y: 120, w: 400, h: 100 },
      { x: 0, y: 240, w: 400, h: 100 },
      { x: 0, y: 3000, w: 400, h: 100 },
    ];
    const v = fitView(rects, VIEWPORT, { minZoom: 1, topInset: TOOLBAR_INSET })!;
    expect(v.zoom).toBe(1);
    expect(v.y).toBe(FIT_PADDING + TOOLBAR_INSET);
  });
});

describe("macOS port: wheelView", () => {
  const RANGE: [number, number] = [0.2, 3];
  const view: View = { x: 100, y: 50, zoom: 1 };
  const wheel = (over: Partial<WheelInput>): WheelInput => ({
    deltaX: 0,
    deltaY: 0,
    deltaMode: 0,
    ctrlKey: false,
    metaKey: false,
    ...over,
  });

  test("macOS port two fingers move the canvas on a Mac and never zoom it", () => {
    expect(wheelView(view, wheel({ deltaX: 12, deltaY: 30 }), 400, 300, RANGE, true)).toEqual({ x: 88, y: 20, zoom: 1 });
  });

  test("macOS port a pinch or ⌘ + scroll zooms about the cursor on a Mac", () => {
    for (const held of [{ ctrlKey: true }, { metaKey: true }]) {
      const v = wheelView(view, wheel({ deltaY: -20, ...held }), 400, 300, RANGE, true);
      expect(v.zoom).toBeGreaterThan(1);
      const before = clientToWorld(view, 400, 300);
      const after = clientToWorld(v, 400, 300);
      expect(after.x).toBeCloseTo(before.x, 6);
      expect(after.y).toBeCloseTo(before.y, 6);
    }
    expect(wheelView({ ...view, zoom: 3 }, wheel({ deltaY: -50, ctrlKey: true }), 0, 0, RANGE, true).zoom).toBe(3);
  });

  test("macOS port the wheel still zooms on Windows exactly as before", () => {
    for (const deltaY of [-100, 100]) {
      expect(wheelView(view, wheel({ deltaX: 9, deltaY }), 400, 300, RANGE, false)).toEqual(
        zoomAtCursor(view, 400, 300, deltaY, RANGE),
      );
    }
  });
});

describe("macOS port: viewBetween", () => {
  const from: View = { x: 100, y: 50, zoom: 0.5 };
  const to: View = { x: -700, y: -350, zoom: 1.5 };

  test("macOS port a glide starts and ends exactly where it should", () => {
    expect(sameView(viewBetween(from, to, 0), from)).toBe(true);
    expect(sameView(viewBetween(from, to, 1), to)).toBe(true);
    expect(sameView(from, to)).toBe(false);
  });

  test("macOS port every point of the canvas travels in a straight line", () => {
    const at = (t: number) => worldToClient(viewBetween(from, to, t), 300, 200);
    const [a, m, b] = [at(0), at(0.4), at(1)];
    expect((m.x - a.x) * (b.y - a.y)).toBeCloseTo((m.y - a.y) * (b.x - a.x), 4);
  });

  test("macOS port with no zoom change it is a plain move", () => {
    expect(viewBetween({ x: 0, y: 0, zoom: 1 }, { x: 100, y: 40, zoom: 1 }, 0.5)).toEqual({ x: 50, y: 20, zoom: 1 });
  });
});

describe("macOS port: zoom levels", () => {
  test("macOS port more is drawn the closer the view is", () => {
    expect([0.05, 0.37, 0.38, 0.52, 0.53, 0.71, 0.72, 0.75, 3].map(zoomDetail)).toEqual([
      "boxes",
      "boxes",
      "inner",
      "inner",
      "titles",
      "titles",
      "full",
      "full",
      "full",
    ]);
  });

  test("macOS port a box is inside another only when all of it is", () => {
    const m = boxNesting([
      { id: "big", x: 0, y: 0, w: 1000, h: 600 },
      { id: "in", x: 20, y: 60, w: 400, h: 300 },
      { id: "deep", x: 40, y: 100, w: 200, h: 100 },
      { id: "half", x: 900, y: 60, w: 400, h: 300 },
      { id: "twin", x: 900, y: 60, w: 400, h: 300 },
    ]);
    expect(m.get("big")).toEqual({ inside: false, holds: true });
    expect(m.get("in")).toEqual({ inside: true, holds: true });
    expect(m.get("deep")).toEqual({ inside: true, holds: false });
    expect(m.get("half")).toEqual({ inside: false, holds: false });
    expect(m.get("twin")).toEqual({ inside: false, holds: false });
  });
});
