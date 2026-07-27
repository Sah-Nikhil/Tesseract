import { describe, expect, test } from "bun:test";
import {
  clientToWorld,
  DEFAULT_ZOOM_RANGE,
  hitTestBox,
  worldToClient,
  zoomAtCursor,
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
