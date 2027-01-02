// v0.46: the growing logo as path strings, for worklets.
//
// The lines and when each one grows are shared with the desktop (`LOGO_LINES`). The desktop moves
// forty-odd line elements; here every layer is ONE path whose `d` is rebuilt each frame on the UI
// thread, so a frame sets four props instead of forty.
import { LOGO_LINES, MARK_STROKE, type LogoLine } from '@tesseract/shared';

/** The logo's layers, by stroke: a path has one width, so each width is a path. */
export const LOGO_LAYERS = {
  web: LOGO_LINES.filter((l) => l.width === MARK_STROKE.web),
  outer: LOGO_LINES.filter((l) => l.width === MARK_STROKE.outer),
  middle: LOGO_LINES.filter((l) => l.width === MARK_STROKE.middle),
  /** The small cube's rim, and apart from it the three edges that meet in its middle: those fade as
   *  the cube flies past, or they would stay in the middle of the screen however close it is. */
  rim: LOGO_LINES.filter((l) => l.cube && !(l.x1 === 0 && l.y1 === 0)),
  spokes: LOGO_LINES.filter((l) => l.cube && l.x1 === 0 && l.y1 === 0),
} as const satisfies Record<string, readonly LogoLine[]>;

/** `lines` as far as they have grown at `p` (0 the small cube, 1 all of it), scaled by `s` and centred
 *  on `cx`, `cy`. The growth is `grown` from the shared table, written out because a worklet can't call
 *  a plain imported function; a test holds the two together. */
export function logoPath(lines: readonly LogoLine[], p: number, s = 1, cx = 0, cy = 0): string {
  'worklet';
  // Never an empty string: a move draws nothing and is always a valid path.
  let d = 'M0 0';
  for (const l of lines) {
    const u = Math.min(1, Math.max(0, (p - l.from) / (l.to - l.from)));
    const t = u < 0.5 ? 2 * u * u : 1 - (2 - 2 * u) ** 2 / 2;
    // A line of no length would still show its round cap.
    if (t <= 0.002) continue;
    const x = l.x1 + (l.x2 - l.x1) * t;
    const y = l.y1 + (l.y2 - l.y1) * t;
    d += `M${(cx + l.x1 * s).toFixed(2)} ${(cy + l.y1 * s).toFixed(2)}L${(cx + x * s).toFixed(2)} ${(cy + y * s).toFixed(2)}`;
  }
  return d;
}
