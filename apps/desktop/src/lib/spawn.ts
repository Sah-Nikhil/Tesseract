/**
 * v0.18.3: where a newly created or pasted card lands.
 *
 * Every create path used to spawn at the raw viewport centre (or, off-canvas, at
 * `100 + Math.random()*120`), so pasting twice, or making three notes in a row,
 * buried each card under the next — the new one covers the old one exactly, and
 * the only way to find out you had two was to drag the top one away.
 *
 * The fix is a spiral: start at the point the caller wants, and if a card is
 * already sitting there, walk outward ring by ring on a card-sized grid until a
 * free slot turns up. Nearest-first, so a card still lands where you are looking;
 * self-healing, because the occupied set is recomputed each time (drag the pile
 * apart and the next spawn drops straight back into the hole).
 *
 * Pure and DOM-free on purpose — `canvasView.ts`'s reasoning applies here too.
 * Positions are card top-left corners in world coordinates, matching
 * `objects.canvas_x/y` and what `CanvasSurface` positions a `.board-card` by.
 */

import { useCallback, useRef } from "react";

export type Point = { x: number; y: number };

/** `.board-card`'s CSS width (object-card.css). */
export const CARD_W = 240;
/**
 * A card's *assumed* height. Real ones vary (a bookmark with a thumbnail is
 * taller than a bare task), and the surface knows the true height only after
 * layout — which is one frame too late to choose a spawn point. Slightly
 * generous, so the common case leaves a visible gap rather than a hairline.
 */
export const CARD_H = 160;
const GAP = 16;

export interface SpawnOptions {
  /** Grid pitch. Defaults to a card plus a gap in each axis. */
  stepX?: number;
  stepY?: number;
  /** Overlap box: a candidate is blocked by anything closer than this. */
  clearX?: number;
  clearY?: number;
  /** How far out to search before giving up (rings, not px). */
  maxRing?: number;
  /**
   * v0.31.24: Collection boxes a new card must not land inside. A card dropped in a
   * box's frame is filed into it (`fileIfInsideBox`), so "+ Note" and Ctrl+V on a busy
   * Inbox kept filing new cards into whatever box the view was over (the user's report,
   * 2026-10-04). The Rust spiral (`arrival_spot`) has always avoided boxes.
   */
  boxes?: Rect[];
}

/** Grid offsets making up ring `r` of a square spiral, nearest-first. */
function ring(r: number): Point[] {
  if (r === 0) return [{ x: 0, y: 0 }];
  const cells: Point[] = [];
  for (let dx = -r; dx <= r; dx++) {
    for (let dy = -r; dy <= r; dy++) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) === r) cells.push({ x: dx, y: dy });
    }
  }
  // Euclidean order inside the ring: straight up/down/left/right before the
  // diagonals, so a single occupied spot pushes the new card one slot sideways
  // rather than off on a diagonal.
  return cells.sort((a, b) => a.x * a.x + a.y * a.y - (b.x * b.x + b.y * b.y));
}

/**
 * The nearest point to `desired` on a card-sized grid that no card in `occupied`
 * overlaps. Returns `desired` unchanged when nothing is in the way, and when the
 * search area is somehow full (`maxRing` rings ≈ 625 slots) — at which point a
 * perfect answer matters less than not hanging.
 */
export function freeSpot(desired: Point, occupied: Point[], opts: SpawnOptions = {}): Point {
  const {
    stepX = CARD_W + GAP,
    stepY = CARD_H + GAP,
    clearX = CARD_W,
    clearY = CARD_H,
    maxRing = 12,
    boxes = [],
  } = opts;

  // Only cards that could possibly collide with some candidate in range — a board
  // with thousands of cards otherwise re-scans all of them per candidate.
  const near = occupied.filter(
    (p) =>
      Math.abs(p.x - desired.x) < (maxRing + 1) * stepX + clearX &&
      Math.abs(p.y - desired.y) < (maxRing + 1) * stepY + clearY,
  );

  // v0.31.24: a card at (x, y) must keep a GAP clear of every box's frame.
  const outsideBoxes = (x: number, y: number) =>
    !boxes.some(
      (r) => x < r.x + r.w + GAP && x + clearX + GAP > r.x && y < r.y + r.h + GAP && y + clearY + GAP > r.y,
    );
  if (near.length === 0 && outsideBoxes(desired.x, desired.y)) return desired;

  const free = (x: number, y: number) =>
    outsideBoxes(x, y) && !near.some((p) => Math.abs(p.x - x) < clearX && Math.abs(p.y - y) < clearY);

  for (let r = 0; r <= maxRing; r++) {
    for (const cell of ring(r)) {
      const x = desired.x + cell.x * stepX;
      const y = desired.y + cell.y * stepY;
      if (free(x, y)) return { x, y };
    }
  }
  return desired;
}

/** The size of a new Collection box. Not the smallest one may get (`MIN_BOX_W` in Rust). */
export const BOX_W = 480;
export const BOX_H = 360;

export type Rect = { x: number; y: number; w: number; h: number };

/**
 * v0.31.1: where a new box goes — the nearest top-left to `desired` at which a `w`×`h`
 * box overlaps nothing in `obstacles` (every box, and every card), keeping a GAP.
 *
 * ＋ Box used to drop the box at the raw view centre, which on a busy Inbox is often
 * inside another box's frame: the new box sat on top of the old one, and a card
 * dropped in its middle was filed into the box underneath. The same ring walk as
 * `freeSpot`, on a half-box grid so the answer stays close to where you are looking.
 */
export function freeBoxSpot(desired: Point, w: number, h: number, obstacles: Rect[], maxRing = 24): Point {
  const stepX = (w + GAP) / 2;
  const stepY = (h + GAP) / 2;
  const clear = (x: number, y: number) =>
    !obstacles.some(
      (r) => x < r.x + r.w + GAP && x + w + GAP > r.x && y < r.y + r.h + GAP && y + h + GAP > r.y,
    );
  for (let r = 0; r <= maxRing; r++) {
    for (const cell of ring(r)) {
      const x = desired.x + cell.x * stepX;
      const y = desired.y + cell.y * stepY;
      if (clear(x, y)) return { x, y };
    }
  }
  return desired;
}

/**
 * A spawn point for the live canvas, remembering the last few it handed out.
 *
 * The memory is the point: `cards` comes from a React-Query cache that only
 * catches up after the create round-trips, so three fast Ctrl+V presses would
 * each see the same "empty" board and pick the same slot — exactly the stacking
 * this module exists to stop. Entries expire after 10s, by which time the real
 * card has long since arrived in `cards` (and if the user dragged it away, the
 * ghost stops blocking that slot).
 */
export function useSpawnPoint(cards: Point[], worldCenter: () => Point, boxes: Rect[] = NO_BOXES): () => Point {
  const recent = useRef<{ p: Point; t: number }[]>([]);
  return useCallback(() => {
    const now = Date.now();
    recent.current = recent.current.filter((r) => now - r.t < 10_000);
    const p = freeSpot(worldCenter(), [...cards, ...recent.current.map((r) => r.p)], { boxes });
    recent.current.push({ p, t: now });
    return p;
  }, [cards, worldCenter, boxes]);
}

/** A stable empty list, so a canvas with no boxes doesn't rebuild the callback each render. */
const NO_BOXES: Rect[] = [];
