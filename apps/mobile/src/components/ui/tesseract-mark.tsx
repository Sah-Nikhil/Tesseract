// The Tesseract mark, as geometry rather than an image — and separable, because the
// splash animates it a layer at a time.
//
// Source: `packages/shared/assets/logo-3cube-mono.svg`. This file and the two Android
// vector drawables in `assets/splash/` are renderings of one shape and must change
// together — react-native-svg cannot read an Android vector drawable, and the native
// splash runs before React exists, so the duplication is structural rather than lazy.
//
// **The framing is the contract.** The viewBox is the mark's own bounding box —
// ±154.5 in x, ±177.5 in y, i.e. the extreme vertices plus half the widest stroke —
// so `size` is literally the rendered height in dp, with no padding to guess at.
// `assets/splash/splashscreen_logo.xml` scales the identical 355-unit box into the
// same 160dp on its 288dp canvas. That equality is the only reason the hand-off from
// the native splash to the JS one reads as one continuous image, so changing
// `MARK_DP` here without changing the 0.4507 group scale there (160/355) breaks it
// silently — nothing will fail to build.
//
// **The layer split is not decoration.** The mark is a hypercube projection: nested
// cubes plus the edges connecting them. The native splash draws `NATIVE_LAYERS` — the
// outer hexagon and the middle cube, which is already the whole logo — and
// `components/splash.tsx` brings `ASSEMBLED_LAYERS` in over it: the innermost cube,
// then the web that links the shells. So the hand-off from the system splash to the
// JS one is where the gesture *starts* rather than something to disguise, and what
// arrives is the two features that make the shape a tesseract instead of a cube in a
// hexagon. **If you change which layers the drawables carry, change `NATIVE_LAYERS`
// in the same edit** — they are one decision recorded in two languages, and a
// disagreement shows up as a layer that pops or one that never appears.

import Svg, { G, Path } from 'react-native-svg';

/** Height of the mark on the splash, in dp. Mirrored by the native drawables. */
export const MARK_DP = 160;

export type MarkLayer = 'web' | 'outer' | 'middle' | 'inner';

interface LayerSpec {
  d: string;
  width: number;
  /** Stroke alpha. Only the web is under 1 — see below. */
  alpha?: number;
}

const LAYERS: Record<MarkLayer, LayerSpec> = {
  /** The tesseract's projected edges: what connects one shell to the next. Nearly
   *  invisible by design — it is what stops the mark reading as a plain hexagon with
   *  a cube in it, and it is the last thing to arrive on the splash because a
   *  connection means nothing before the things it connects are there. */
  web: {
    width: 2.2,
    alpha: 0.9,
    d: 'M-148.49,-85.73 L-83.16,-48.01 M0,-171.46 L0,-96.02 M148.49,-85.73 L83.16,-48.01 M148.49,85.73 L83.16,48.01 M0,171.46 L0,96.02 M-148.49,85.73 L-83.16,48.01 M-148.49,-85.73 L0,-96.02 M0,-171.46 L-83.16,-48.01 M0,-171.46 L83.16,-48.01 M148.49,-85.73 L0,-96.02 M148.49,-85.73 L83.16,48.01 M148.49,85.73 L83.16,-48.01 M148.49,85.73 L0,96.02 M0,171.46 L83.16,48.01 M0,171.46 L-83.16,48.01 M-148.49,85.73 L0,96.02 M-148.49,85.73 L-83.16,-48.01 M-148.49,-85.73 L-83.16,48.01 M0,-96.02 L0,-46.3 M0,96.02 L0,46.3 M83.16,48.01 L40.09,23.15 M-83.16,48.01 L-40.09,23.15',
  },
  outer: {
    width: 12,
    d: 'M-148.49,-85.73 L0,-171.46 M0,-171.46 L148.49,-85.73 M148.49,-85.73 L148.49,85.73 M148.49,85.73 L0,171.46 M0,171.46 L-148.49,85.73 M-148.49,85.73 L-148.49,-85.73',
  },
  middle: {
    width: 9,
    d: 'M-83.16,-48.01 L0,-96.02 M0,-96.02 L83.16,-48.01 M83.16,-48.01 L83.16,48.01 M83.16,48.01 L0,96.02 M0,96.02 L-83.16,48.01 M-83.16,48.01 L-83.16,-48.01 M0,0 L-83.16,-48.01 M0,0 L83.16,-48.01 M0,0 L0,96.02',
  },
  inner: {
    width: 4,
    d: 'M-40.09,-23.15 L0,-46.3 M0,-46.3 L40.09,-23.15 M40.09,-23.15 L40.09,23.15 M40.09,23.15 L0,46.3 M0,46.3 L-40.09,23.15 M-40.09,23.15 L-40.09,-23.15 M0,0 L-40.09,-23.15 M0,0 L40.09,-23.15 M0,0 L0,46.3',
  },
};

/** Painter's order, back to front. Timing is the splash's business; stacking is not —
 *  the web sits behind the solid shells whenever it happens to arrive. */
export const MARK_STACK: readonly MarkLayer[] = ['web', 'outer', 'middle', 'inner'];

/** What `assets/splash/splashscreen_logo.xml` and its night twin draw, and therefore
 *  what is already on screen before React exists. */
export const NATIVE_LAYERS: readonly MarkLayer[] = ['outer', 'middle'];

/** What the JS splash brings in over the native frame. */
export const ASSEMBLED_LAYERS: readonly MarkLayer[] = ['inner', 'web'];

export interface TesseractMarkProps {
  /** Rendered height in dp. Defaults to the splash's `MARK_DP`. */
  size?: number;
  /** Stroke colour. Always pass a token (`useTokens().primary`), never a literal. */
  color: string;
  /** Which layers to draw. Defaults to the whole mark. Every subset renders into the
   *  SAME viewBox at the SAME size, so several of these stacked absolutely
   *  reconstitute the complete mark pixel-for-pixel — which is what lets the splash
   *  animate one layer without re-rasterising the others. */
  layers?: readonly MarkLayer[];
}

export function TesseractMark({ size = MARK_DP, color, layers = MARK_STACK }: TesseractMarkProps) {
  return (
    <Svg width={size} height={size} viewBox="-177.5 -177.5 355 355">
      <G fill="none" stroke={color} strokeLinecap="round" strokeLinejoin="round">
        {MARK_STACK.filter((l) => layers.includes(l)).map((l) => (
          <Path key={l} d={LAYERS[l].d} strokeWidth={LAYERS[l].width} strokeOpacity={LAYERS[l].alpha ?? 1} />
        ))}
      </G>
    </Svg>
  );
}
