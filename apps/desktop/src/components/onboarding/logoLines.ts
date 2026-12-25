import { MARK_INNER, MARK_MIDDLE, MARK_OUTER, MARK_STROKE, MARK_WEB } from "@tesseract/shared";

/**
 * v0.43: the logo as lines that grow, so that it can be built from its smallest cube and folded back
 * into it. The shape itself is the generated `packages/shared/src/mark.ts`; only the order is here.
 */
export interface LogoLine {
  /** Where it starts growing from, and where it ends. */
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  width: number;
  opacity: number;
  /** When it grows, from 0 (the small cube alone) to 1 (the whole logo). */
  from: number;
  to: number;
  cube: boolean;
}

/** The radius of the small cube, and of the one around it. */
export const CUBE_RADIUS = 46.3;
const MIDDLE_RADIUS = 96.02;
/** How far in the second cube is finished, which is what the slider shows at Balanced. */
export const TWO_CUBES = 0.5;

const segments = (path: string) =>
  [...path.matchAll(/M([-\d.]+),([-\d.]+) L([-\d.]+),([-\d.]+)/g)].map((m) => m.slice(1).map(Number));

function build(): LogoLine[] {
  const out: LogoLine[] = [];
  const add = (l: number[], width: number, from: number, to: number, o: { flip?: boolean; opacity?: number; cube?: boolean } = {}) => {
    const [x1, y1, x2, y2] = o.flip ? [l[2], l[3], l[0], l[1]] : l;
    out.push({ x1, y1, x2, y2, width, opacity: o.opacity ?? 1, from, to, cube: o.cube ?? false });
  };
  // The three corners the small cube reaches out from: its top, and the two at the bottom's sides.
  const tip = (x: number, y: number) => (x === 0 ? y < 0 : y > 0);
  const at = (x: number, y: number, radius: number) => Math.abs(Math.hypot(x, y) - radius) < 1.5;

  for (const l of segments(MARK_INNER)) add(l, MARK_STROKE.inner, -1, 0, { cube: true });
  for (const l of segments(MARK_MIDDLE)) {
    // The rim from the three tips both ways, then the edges in to the middle.
    if (l[0] === 0 && l[1] === 0) add(l, MARK_STROKE.middle, 0.38, TWO_CUBES, { flip: true });
    else add(l, MARK_STROKE.middle, 0.2, 0.38, { flip: !tip(l[0], l[1]) });
  }
  for (const l of segments(MARK_OUTER)) add(l, MARK_STROKE.outer, 0.62, 0.82);
  for (const l of segments(MARK_WEB)) {
    const thin = { opacity: MARK_STROKE.webAlpha };
    const radial = Math.abs(l[0] * l[3] - l[1] * l[2]) < 60;
    if (at(l[0], l[1], MIDDLE_RADIUS) && at(l[2], l[3], CUBE_RADIUS)) {
      if (tip(l[0], l[1])) add(l, MARK_STROKE.web, 0.05, 0.2, { ...thin, flip: true });
      else add(l, MARK_STROKE.web, 0.82, 0.92, thin);
    } else if (radial) add(l, MARK_STROKE.web, TWO_CUBES, 0.63, { ...thin, flip: true });
    else add(l, MARK_STROKE.web, 0.8, 1, thin);
  }
  return out;
}
export const LOGO_LINES: readonly LogoLine[] = build();

export const clamp01 = (t: number) => Math.min(1, Math.max(0, t));
export const smooth = (t: number) => (t < 0.5 ? 2 * t * t : 1 - (2 - 2 * t) ** 2 / 2);
/** How much of a line is there at `p`, 0 to 1. */
export const grown = (l: LogoLine, p: number) => smooth(clamp01((p - l.from) / (l.to - l.from)));

/** Shows the logo at `p` on lines drawn by `LogoLines`. Straight to the DOM: it runs every frame. */
export function drawLogo(g: SVGGElement, p: number): void {
  LOGO_LINES.forEach((l, i) => {
    const el = g.children[i] as SVGLineElement;
    const t = grown(l, p);
    el.setAttribute("x2", String(l.x1 + (l.x2 - l.x1) * t));
    el.setAttribute("y2", String(l.y1 + (l.y2 - l.y1) * t));
    // A line of no length still shows its round cap.
    el.style.visibility = t > 0.002 ? "visible" : "hidden";
  });
}

/** Calls `frame` with the milliseconds since it began, until it returns true. */
export function animate(frame: (ms: number) => boolean): () => void {
  let id = 0;
  let from = -1;
  const step = (now: number) => {
    if (from < 0) from = now;
    if (!frame(now - from)) id = requestAnimationFrame(step);
  };
  id = requestAnimationFrame(step);
  return () => cancelAnimationFrame(id);
}
