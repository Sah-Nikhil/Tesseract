import type { Rect, ZoomDetail } from "./canvasView";
import { textEm } from "./textWidth";
import type { Place } from "./ties";

/**
 * v0.44: how large the names of the Inbox's boxes are when it is zoomed out, and where they are.
 * `board.css` draws them; `nameRects` repeats its arithmetic, so that a line can keep clear of them.
 */

/** Name sizes for the zoomed-out tiles, in px on screen: `--text-xl` × 1.16, and two steps up. */
const TILE_PX = 20.9;
const INNER_PX = 15;
export const TILE_STEPS = [1, 1.28, 1.6];

/** A box's size decides its name's step: cards never change size, so a big box is a full one. */
export const stepFor = (b: Pick<Rect, "w" | "h">): number => {
  const side = Math.sqrt(b.w * b.h);
  return side < 620 ? TILE_STEPS[0] : side < 800 ? TILE_STEPS[1] : TILE_STEPS[2];
};

/** The narrowest column, in em, that holds a name in two lines. */
export function twoLineEm(name: string, em: (text: string) => number): number {
  const words = name.trim().split(/\s+/);
  let best = em(words.join(" "));
  for (let i = 1; i < words.length; i++)
    best = Math.min(best, Math.max(em(words.slice(0, i).join(" ")), em(words.slice(i).join(" "))));
  return best;
}

export type NameFit = { step: number; em: number; w: number; h: number };
/** Past this a name is cut with "…" instead of making every name beside it tiny. */
const LONGEST_EM = 9;

/**
 * Boxes of one step share one size: the largest at which the tightest of them still holds its name.
 * `w` ÷ `em` is that limit, and `h` the lowest box. `steps` off: one size for all.
 */
export function nameFits(
  boxes: readonly (Rect & { id: string; name: string })[],
  steps: boolean,
  em: (text: string) => number = (t) => textEm(t, "title"),
): Map<string, NameFit> {
  const groups = new Map<number, NameFit>();
  const of = (b: Rect) => (steps ? stepFor(b) : 1);
  for (const b of boxes) {
    const step = of(b);
    const need = Math.min(LONGEST_EM, twoLineEm(b.name, em) * 1.04) || 1;
    const g = groups.get(step);
    if (!g) groups.set(step, { step, em: need, w: b.w, h: b.h });
    else {
      if (b.w / need < g.w / g.em) Object.assign(g, { w: b.w, em: need });
      g.h = Math.min(g.h, b.h);
    }
  }
  return new Map(boxes.map((b) => [b.id, groups.get(of(b))!]));
}

/** Where each name, with the line beside or under it, is written: world px. */
export function nameRects(
  place: Place,
  detail: ZoomDetail,
  zoom: number,
  why: ReadonlyMap<string, string>,
  fits: ReadonlyMap<string, NameFit>,
): Map<string, Rect> {
  const out = new Map<string, Rect>();
  for (const b of place.boxes.values()) {
    const tile = detail === "boxes" || (detail === "inner" && b.kids.length === 0);
    const beside = detail === "inner" && !tile ? (textEm(why.get(b.id) ?? "00", "ui") * 12 + 8) / zoom : 0;
    const fit = fits.get(b.id);
    const inTile = () => {
      const px = b.parent ? INNER_PX : TILE_PX * (fit?.step ?? 1);
      return fit ? Math.min(px / zoom, (fit.w - 32 / zoom) / fit.em, fit.h * 0.33) : px / zoom;
    };
    const size = detail === "full" ? 18 : detail === "titles" ? Math.min(18 / zoom, 30) : tile ? inTile() : Math.min(19.8 / zoom, 46);
    const left = tile ? 16 / zoom : 24;
    const top = tile ? 14 / zoom : detail === "full" ? 20 : 14;
    const one = textEm(b.name, "title") * size;
    const wraps = tile && one > b.w - 2 * left;
    const under = tile ? Math.min(b.w - 2 * left, (textEm(why.get(b.id) ?? "", "ui") * 12) / zoom) : 0;
    const w = Math.max(under, wraps ? twoLineEm(b.name, (t) => textEm(t, "title")) * size : one + beside);
    out.set(b.id, { x: b.x + left, y: b.y + top, w: Math.max(0, Math.min(w, b.w - 2 * left)), h: size * 1.2 });
  }
  return out;
}
