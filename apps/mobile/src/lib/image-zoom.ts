// Pure pan/zoom arithmetic for the full-screen image viewer (v0.20.7).
//
// Split out of the screen for the same reason `moldParse.ts` was split out of
// `molding.ts` (see apps/mobile/CLAUDE.md): the screen imports
// react-native-gesture-handler and react-native-reanimated, neither of which jest
// can load here, and this arithmetic is the half worth pinning.
//
// **Every function carries the `'worklet'` directive on purpose.** Reanimated runs
// gesture callbacks on the UI thread, and the babel plugin does NOT auto-workletize
// a plain function imported from another module — calling one from a gesture handler
// throws at runtime ("tried to synchronously call a non-worklet function"). Under
// jest the directive is an ordinary string-literal statement, so these stay directly
// unit-testable.

export const MIN_SCALE = 1;
export const MAX_SCALE = 6;
/** What a double-tap zooms to, and what a second double-tap comes back from. */
export const DOUBLE_TAP_SCALE = 2.5;

export interface Size {
  width: number;
  height: number;
}

/** Clamped to [MIN_SCALE, MAX_SCALE]. A pinch can hand us NaN when it starts with
 *  two pointers already on the glass; that collapses to MIN_SCALE rather than
 *  poisoning every downstream offset with NaN. */
export function clampScale(scale: number): number {
  'worklet';
  if (!Number.isFinite(scale)) return MIN_SCALE;
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));
}

/**
 * The size an image is actually drawn at inside `box` under `contentFit: "contain"`.
 *
 * This is what the pan bounds have to be computed against, not the container: a
 * portrait photo in a landscape window is letterboxed, so using the container's own
 * width would let it be dragged sideways into empty space at 1×.
 */
export function fitContain(imageW: number, imageH: number, boxW: number, boxH: number): Size {
  'worklet';
  if (imageW <= 0 || imageH <= 0 || boxW <= 0 || boxH <= 0) return { width: 0, height: 0 };
  const ratio = Math.min(boxW / imageW, boxH / imageH);
  return { width: imageW * ratio, height: imageH * ratio };
}

/**
 * How far, along one axis, the content may be dragged from centre before an edge
 * comes inside the container — i.e. half the overflow. Zero when the scaled content
 * still fits, which is what makes panning a no-op at 1× without a separate guard.
 */
export function maxOffset(contentSize: number, containerSize: number, scale: number): number {
  'worklet';
  const overflow = contentSize * scale - containerSize;
  if (!Number.isFinite(overflow) || overflow <= 0) return 0;
  return overflow / 2;
}

/** `offset` clamped into ±`maxOffset` for that axis. */
export function clampOffset(
  offset: number,
  contentSize: number,
  containerSize: number,
  scale: number,
): number {
  'worklet';
  if (!Number.isFinite(offset)) return 0;
  const limit = maxOffset(contentSize, containerSize, scale);
  const clamped = Math.min(limit, Math.max(-limit, offset));
  // `Math.max(-0, -120)` is -0, and -0 propagates through every later comparison
  // as a value that is `=== 0` but not `Object.is` 0. Normalised here so "centred"
  // has exactly one representation.
  return clamped === 0 ? 0 : clamped;
}
