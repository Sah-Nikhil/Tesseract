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

/**
 * v0.19: the fraction of a card that has to be inside a box for the box to claim it.
 * An eighth — the user's number, and a forgiving one: you can drop a card mostly
 * outside a box and it still files.
 */
export const BOX_CLAIM_FRACTION = 1 / 8;

/**
 * The first box that overlaps `card` by at least `BOX_CLAIM_FRACTION` of the card's
 * own area, or null.
 *
 * Replaces the centre-point test for card drops (v0.19). A centre test means a card
 * three-quarters inside a box does not file, which reads as the box refusing a card
 * that is visibly in it — the drop target is the card's *overlap*, not one invisible
 * pixel at its middle. `hitTestBox` above stays for genuine point queries.
 *
 * Same first-match-wins rule as `hitTestBox`, for the same reason: boxes don't
 * overlap in practice, and picking a winner among overlapping boxes is a decision
 * that deserves to be made explicitly rather than by argument order.
 */
export function hitTestBoxByOverlap<T extends Rect & { id: string }>(
  boxes: readonly T[],
  card: Rect,
): string | null {
  const area = card.w * card.h;
  if (area <= 0) return null;
  const needed = area * BOX_CLAIM_FRACTION;
  const found = boxes.find((b) => {
    const ox = Math.min(card.x + card.w, b.x + b.w) - Math.max(card.x, b.x);
    const oy = Math.min(card.y + card.h, b.y + b.h) - Math.max(card.y, b.y);
    if (ox <= 0 || oy <= 0) return false;
    return ox * oy >= needed;
  });
  return found ? found.id : null;
}
