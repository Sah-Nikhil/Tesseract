// v0.46: the arithmetic of the way into the app, for worklets. One clock in milliseconds goes in; how
// big the logo is, where, and how much of it is left come out. The desktop's `Entering.tsx` does the same.

/** The page fades out. */
export const FADE = 600;
/** The logo comes to the middle. */
const MOVE = 1000;
/** It starts to fold just before it has arrived. */
const FOLD_AT = FADE + 850;
const FOLD = 2700;
/** The small cube rests, then flies past. */
const FLY_AT = FOLD_AT + FOLD + 300;
const FLY = 1700;
export const FLIGHT_MS = FLY_AT + FLY;

/** The mark's own height in its units, and the small cube's radius (`mark.ts`, `logo-lines.ts`). */
const MARK_H = 355;
const CUBE = 46.3;

export interface Flight {
  /** Scale of the mark's units, and where its middle is. */
  scale: number;
  x: number;
  y: number;
  /** How much of the logo is there, 1 to 0 (the small cube). */
  grown: number;
  /** 0 to 1 over the cube's flight. */
  fly: number;
  /** How much thinner a stroke is drawn than its scale says, so a close cube has edges, not beams. */
  thin: number;
}

export function flightAt(ms: number, from: { x: number; y: number; height: number }, width: number, height: number): Flight {
  'worklet';
  const unit = (t: number) => Math.min(1, Math.max(0, t));
  const ease = (t: number) => (t < 0.5 ? 2 * t * t : 1 - (2 - 2 * t) ** 2 / 2);
  const start = from.height / MARK_H;
  const big = Math.min(230, width * 0.58, height * 0.5) / MARK_H;
  // Large enough that the nearest side of the cube is past the corners of the screen.
  const last = (Math.hypot(width, height) / 2 / (CUBE * Math.cos(Math.PI / 6))) * 1.12;
  const moved = ease(unit((ms - FADE) / MOVE));
  const fly = unit((ms - FLY_AT) / FLY);
  // The same growth every moment reads as something coming closer: slow, then past.
  const scale = fly === 0 ? start + (big - start) * moved : big * (last / big) ** (fly * fly * (1.6 - 0.6 * fly));
  return {
    scale,
    x: from.x + (width / 2 - from.x) * moved,
    y: from.y + (height / 2 - from.y) * moved,
    grown: 1 - unit((ms - FOLD_AT) / FOLD),
    fly,
    thin: fly === 0 ? 1 : (big / scale) ** 0.45,
  };
}
