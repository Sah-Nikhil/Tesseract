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
/** The Inbox goes further out than a Custom Canvas: its boxes keep readable names at any distance
 *  (`zoomDetail`), so a big one can still be seen whole. */
export const INBOX_ZOOM_RANGE: [number, number] = [0.05, 3];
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
 * v0.30.7: the `fitView` floor a canvas opens with, from Settings → General. `"all"`
 * (or no setting yet) is v0.19.8's plain fit; `"readable"` is the chosen zoom.
 */
export function canvasFitFloor(
  mode: "readable" | "all" | undefined,
  readableZoom: number | undefined,
): number | undefined {
  return mode === "readable" ? (readableZoom ?? 0.75) : undefined;
}

/**
 * v0.30.7: set an exact zoom, keeping the world point under `(cx, cy)` where it is.
 * The zoom pill's "100%" anchors it at the viewport's centre.
 */
export function zoomTo(view: View, cx: number, cy: number, zoom: number): View {
  const w = clientToWorld(view, cx, cy);
  return { x: cx - w.x * zoom, y: cy - w.y * zoom, zoom };
}

/** The parts of a `WheelEvent` that decide what a scroll does. */
export type WheelInput = Pick<WheelEvent, "deltaX" | "deltaY" | "deltaMode" | "ctrlKey" | "metaKey">;

/**
 * What a wheel event does to the view. On Windows every notch zooms, as it always has. On a Mac
 * two fingers move the canvas in any direction, as they do in every Mac app, and a pinch (which
 * the webview may report as a wheel with Ctrl held) or ⌘ + scroll zooms about the cursor.
 */
export function wheelView(
  view: View,
  e: WheelInput,
  cx: number,
  cy: number,
  range: [number, number],
  mac: boolean,
): View {
  if (!mac) return zoomAtCursor(view, cx, cy, e.deltaY, range);
  // A plain mouse can report lines (1) or pages (2) instead of pixels.
  const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
  if (e.ctrlKey || e.metaKey) {
    const step = Math.max(-50, Math.min(50, e.deltaY * unit));
    return zoomBy(view, cx, cy, Math.exp(-step * (e.ctrlKey ? 0.01 : 0.004)), range);
  }
  return { ...view, x: view.x - e.deltaX * unit, y: view.y - e.deltaY * unit };
}

/**
 * How much of the Inbox is drawn, by zoom, like a map: far out only the outer boxes' names, then the
 * names of the boxes inside them, then card titles, then everything. The styles are in `board.css`.
 */
export type ZoomDetail = "boxes" | "inner" | "titles" | "full";
export function zoomDetail(zoom: number): ZoomDetail {
  return zoom < 0.38 ? "boxes" : zoom < 0.53 ? "inner" : zoom < 0.72 ? "titles" : "full";
}

/** The zoom the styles follow: 6% steps, so a pinch doesn't restyle every card on every frame. */
export const steppedZoom = (zoom: number): number => 1.06 ** Math.round(Math.log(zoom) / Math.log(1.06));

/** For each box, whether it lies inside another one, and whether others lie inside it. */
export function boxNesting(boxes: readonly (Rect & { id: string })[]): Map<string, { inside: boolean; holds: boolean }> {
  const m = new Map(boxes.map((b) => [b.id, { inside: false, holds: false }]));
  for (const a of boxes)
    for (const b of boxes)
      if (a.w * a.h < b.w * b.h && a.x >= b.x && a.y >= b.y && a.x + a.w <= b.x + b.w && a.y + a.h <= b.y + b.h) {
        m.get(a.id)!.inside = true;
        m.get(b.id)!.holds = true;
      }
  return m;
}

/** The closest a double-click on a box brings it: past 1:1, a small box still can't fill the window
 *  with a few giant cards. */
export const BOX_FOCUS_MAX_ZOOM = 1.5;

/** Two views no one could tell apart. */
export function sameView(a: View, b: View): boolean {
  return Math.abs(a.x - b.x) < 1 && Math.abs(a.y - b.y) < 1 && Math.abs(a.zoom / b.zoom - 1) < 0.002;
}

/**
 * The view `t` (0 to 1) of the way from one to another. The zoom changes by the same factor every
 * step, and the offset follows the zoom, so every card travels in a straight line.
 */
export function viewBetween(from: View, to: View, t: number): View {
  const zoom = from.zoom * (to.zoom / from.zoom) ** t;
  const k = Math.abs(to.zoom - from.zoom) < 1e-6 ? t : (zoom - from.zoom) / (to.zoom - from.zoom);
  return { x: from.x + (to.x - from.x) * k, y: from.y + (to.y - from.y) * k, zoom };
}

/** Multiply the zoom, within `range`, keeping the world point under `(cx, cy)` where it is. */
export function zoomBy(view: View, cx: number, cy: number, factor: number, range: [number, number]): View {
  return zoomTo(view, cx, cy, Math.min(range[1], Math.max(range[0], view.zoom * factor)));
}

/**
 * v0.30.7: is the whole of `bounds` on screen at this view? Half a pixel of slack,
 * because a fitted view sits its content exactly `FIT_PADDING` from the edges and
 * floating-point arithmetic must not turn that into "one edge is off screen". No
 * content counts as in view — there is nothing to find.
 */
export function contentInView(
  bounds: Rect | null,
  view: View,
  viewport: { w: number; h: number },
): boolean {
  if (!bounds) return true;
  const tl = worldToClient(view, bounds.x, bounds.y);
  const br = worldToClient(view, bounds.x + bounds.w, bounds.y + bounds.h);
  const slack = 0.5;
  return tl.x >= -slack && tl.y >= -slack && br.x <= viewport.w + slack && br.y <= viewport.h + slack;
}

/**
 * v0.19.8: the breathing room left around the content when fitting, in *client*
 * px (so it doesn't shrink as you zoom out). Enough that a card's shadow and the
 * toolbar don't sit flush against the edge.
 */
export const FIT_PADDING = 56;

/** v0.34: added to the top of a fitted view, so the first row of cards opens below the
 *  floating toolbar instead of touching it. */
export const TOOLBAR_INSET = 16;

/**
 * v0.19.8: the tightest bounding rect around everything on the canvas, or null
 * when there is nothing to bound.
 */
export function contentBounds(rects: readonly Rect[]): Rect | null {
  if (rects.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const r of rects) {
    if (r.x < minX) minX = r.x;
    if (r.y < minY) minY = r.y;
    if (r.x + r.w > maxX) maxX = r.x + r.w;
    if (r.y + r.h > maxY) maxY = r.y + r.h;
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY)) return null;
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

/**
 * v0.19.8: the view that puts every rect on screen at once, centred.
 *
 * This is what a canvas should show when you arrive at it. Before this the Inbox
 * opened at a hardcoded `{ x: 0, y: 0, zoom: 1 }` on every mount — so app launch,
 * every rail click back to the Inbox, and every remount from a display change
 * dropped you at the world origin, which is nowhere in particular once cards have
 * been dragged or Sync has laid boxes out.
 *
 * `maxZoom` is capped at 1 by default and that is deliberate: fitting *out* to
 * show everything is the point, but fitting *in* would blow a lone card up to
 * fill the window, which reads as broken rather than helpful. Zooming past 1:1
 * stays a thing the user asks for.
 *
 * Returns null when there is nothing to fit — the caller keeps whatever view it
 * has rather than jumping to an arbitrary one.
 *
 * v0.30.7: `minZoom` is the readable floor. Fitting everything into a laptop window
 * could zoom a spread-out Vault down to half size, where card titles stop being
 * text; with a floor the fit stops there instead, still centred on the content, and
 * the edges run off screen. The floor never lifts the zoom past the 1:1 ceiling.
 */
export function fitView(
  rects: readonly Rect[],
  viewport: { w: number; h: number },
  opts: {
    padding?: number;
    range?: [number, number];
    maxZoom?: number;
    minZoom?: number;
    /** v0.34: extra room kept clear at the top, for the toolbar floating over the canvas. */
    topInset?: number;
  } = {},
): View | null {
  const b = contentBounds(rects);
  if (!b) return null;

  const padding = opts.padding ?? FIT_PADDING;
  const topInset = opts.topInset ?? 0;
  const [rangeMin, max] = opts.range ?? DEFAULT_ZOOM_RANGE;
  const ceiling = Math.min(max, opts.maxZoom ?? 1);
  const min = Math.min(ceiling, Math.max(rangeMin, opts.minZoom ?? rangeMin));

  // A viewport narrower than its own padding would otherwise ask for a negative
  // zoom; the clamp below turns that into `min`, which is the sane floor.
  const availW = viewport.w - padding * 2;
  const availH = viewport.h - padding * 2 - topInset;
  const needed = Math.min(
    b.w > 0 ? availW / b.w : Infinity,
    b.h > 0 ? availH / b.h : Infinity,
  );
  // Both dimensions zero (a single degenerate rect) leaves `needed` Infinity ->
  // ceiling, i.e. "centre it at 1:1", which is the only meaningful answer.
  const zoom = Math.min(ceiling, Math.max(min, needed));

  // v0.31.1: when the floor stops the fit short, the middle of the bounding box can
  // be empty canvas: the Inbox had Collection boxes at the top and a column of phone
  // captures far below, and opened on the gap between them. Show the part of the
  // content that fills the window best instead.
  const centre =
    needed < zoom
      ? busiestWindowCentre(rects, b, availW / zoom, availH / zoom)
      : { x: b.x + b.w / 2, y: b.y + b.h / 2 };

  // Solve `world * zoom + offset = viewport centre` for that point.
  return {
    x: viewport.w / 2 - centre.x * zoom,
    y: viewport.h / 2 + topInset / 2 - centre.y * zoom,
    zoom,
  };
}

/**
 * v0.31.1: the centre of the `winW` × `winH` world window that shows the most of
 * `rects`, each counted by the fraction of it inside (so one big box can't outweigh
 * the cards around it). Candidate windows line up with rect edges, which is where the
 * best one always sits; ties go to the one nearest the bounding box's centre, so
 * evenly spread content still opens where it used to.
 */
function busiestWindowCentre(
  rects: readonly Rect[],
  b: Rect,
  winW: number,
  winH: number,
): { x: number; y: number } {
  const clampX = (x: number) => Math.min(Math.max(x, b.x), Math.max(b.x, b.x + b.w - winW));
  const clampY = (y: number) => Math.min(Math.max(y, b.y), Math.max(b.y, b.y + b.h - winH));
  const xs = new Set<number>([clampX(b.x + b.w / 2 - winW / 2)]);
  const ys = new Set<number>([clampY(b.y + b.h / 2 - winH / 2)]);
  for (const r of rects) {
    xs.add(clampX(r.x));
    xs.add(clampX(r.x + r.w - winW));
    ys.add(clampY(r.y));
    ys.add(clampY(r.y + r.h - winH));
  }
  const mid = { x: b.x + b.w / 2, y: b.y + b.h / 2 };
  let best = { score: -1, dist: Infinity, x: mid.x, y: mid.y };
  for (const x of xs) {
    for (const y of ys) {
      let score = 0;
      for (const r of rects) {
        const iw = Math.min(x + winW, r.x + r.w) - Math.max(x, r.x);
        const ih = Math.min(y + winH, r.y + r.h) - Math.max(y, r.y);
        if (iw > 0 && ih > 0) score += r.w > 0 && r.h > 0 ? (iw * ih) / (r.w * r.h) : 1;
      }
      const cx = x + winW / 2;
      const cy = y + winH / 2;
      const dist = Math.hypot(cx - mid.x, cy - mid.y);
      if (score > best.score + 1e-9 || (Math.abs(score - best.score) <= 1e-9 && dist < best.dist)) {
        best = { score, dist, x: cx, y: cy };
      }
    }
  }
  return { x: best.x, y: best.y };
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
 * v0.46 (ADR-0065): a project's box holds boxes for its parts, so the smallest box the card
 * overlaps wins: dropped on a part, the card goes in the part, not in the box around it.
 */
export function hitTestBoxByOverlap<T extends Rect & { id: string }>(
  boxes: readonly T[],
  card: Rect,
): string | null {
  const area = card.w * card.h;
  if (area <= 0) return null;
  const needed = area * BOX_CLAIM_FRACTION;
  const over = boxes.filter((b) => {
    const ox = Math.min(card.x + card.w, b.x + b.w) - Math.max(card.x, b.x);
    const oy = Math.min(card.y + card.h, b.y + b.h) - Math.max(card.y, b.y);
    if (ox <= 0 || oy <= 0) return false;
    return ox * oy >= needed;
  });
  return over.reduce<T | null>((best, b) => (best && best.w * best.h <= b.w * b.h ? best : b), null)?.id ?? null;
}
