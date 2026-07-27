/**
 * v0.17 Commit B: the Canvas viewport's pure math, lifted out of the component
 * closure it was trapped in.
 *
 * Before this, `clientToWorld` / the zoom-to-cursor arithmetic / the box
 * hit-test all lived as inline closures inside `Board.tsx` reading `viewRef`
 * and `containerRef` — correct, but unreachable from `bun test`, so the one
 * part of the canvas that is genuinely just arithmetic had no coverage. These
 * take their inputs explicitly and touch no DOM, so they do.
 *
 * Coordinate systems:
 *   - *client*  — CSS px relative to the surface element's top-left corner
 *                 (i.e. already offset by its bounding rect).
 *   - *world*   — the canvas's own coordinate space, what `objects.canvas_x/y`
 *                 and `collections.canvas_box_*` are stored in.
 * The view is the transform between them: `world * zoom + offset = client`.
 */

export type View = { x: number; y: number; zoom: number };
export type Point = { x: number; y: number };
export type Rect = { x: number; y: number; w: number; h: number };

/** The clamp the Inbox has always used. */
export const DEFAULT_ZOOM_RANGE: [number, number] = [0.2, 3];
/** One wheel notch. Matches the board's long-standing feel — don't retune casually. */
export const ZOOM_STEP = 1.1;

/** Client (surface-relative CSS px) -> world. */
export function clientToWorld(view: View, cx: number, cy: number): Point {
  return { x: (cx - view.x) / view.zoom, y: (cy - view.y) / view.zoom };
}

/** World -> client (surface-relative CSS px). The exact inverse of clientToWorld. */
export function worldToClient(view: View, wx: number, wy: number): Point {
  return { x: wx * view.zoom + view.x, y: wy * view.zoom + view.y };
}

/**
 * Zoom about a fixed cursor point: the world point currently under the cursor
 * must stay under the cursor afterwards. `direction` is the wheel's sign —
 * negative deltaY (scroll up) zooms in, matching every other canvas app.
 */
export function zoomAtCursor(
  view: View,
  cx: number,
  cy: number,
  direction: number,
  range: [number, number] = DEFAULT_ZOOM_RANGE,
): View {
  const [min, max] = range;
  const factor = direction < 0 ? ZOOM_STEP : 1 / ZOOM_STEP;
  const zoom = Math.min(max, Math.max(min, view.zoom * factor));
  // The world point under the cursor, computed at the OLD zoom...
  const w = clientToWorld(view, cx, cy);
  // ...pinned back under the cursor at the NEW one.
  return { x: cx - w.x * zoom, y: cy - w.y * zoom, zoom };
}

/**
 * The first rect containing the world point, or null.
 *
 * Inclusive on all four edges — a card dropped exactly on a box's boundary
 * files into it rather than falling through. Deliberate: the alternative is a
 * 1px dead band the user can't see and can't aim around.
 *
 * First match wins (not smallest / topmost). Boxes don't overlap in practice —
 * Sync lays them out disjoint and the user drags them — so ordering is not a
 * decision this function should be making silently. If overlapping boxes ever
 * become a real shape, that needs its own decision, not a tie-break here.
 */
export function hitTestBox<T extends Rect & { id: string }>(
  boxes: readonly T[],
  x: number,
  y: number,
): string | null {
  const found = boxes.find((b) => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h);
  return found ? found.id : null;
}
