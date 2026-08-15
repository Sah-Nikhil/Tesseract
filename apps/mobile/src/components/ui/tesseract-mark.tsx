// The Tesseract mark, as geometry rather than an image.
//
// Source: `packages/shared/assets/logo-3cube-mono.svg`. This file and the two
// Android vector drawables in `assets/splash/` are three renderings of one shape
// and must change together — react-native-svg cannot read an Android vector
// drawable, and the native splash runs before React exists, so the duplication is
// structural rather than lazy.
//
// **The framing is the contract.** The viewBox is the mark's own bounding box —
// ±154.5 in x, ±177.5 in y, i.e. the extreme vertices plus half the widest stroke —
// so `size` is literally the rendered height in dp, with no padding to guess at.
// `assets/splash/splashscreen_logo.xml` scales the identical 355-unit box into the
// same 160dp on its 288dp canvas. That equality is the only reason the hand-off
// from the native splash to the JS one reads as one continuous image instead of a
// jump, so changing `MARK_DP` here without changing the 0.4507 group scale there
// (160/355) breaks it silently — nothing will fail to build.
//
// **This draws the whole mark and takes no `layers` prop, deliberately (v0.24.6).**
// v0.24.5 made it layer-addressable so the splash could animate the inner cube and the
// web in over a native frame that drew only the hexagon and the middle cube. It was
// reverted: on a real launch the native frame is read as *the logo*, so the mark
// arrived looking unfinished and then grew parts. Adding the prop back means bringing
// that design back with it — see `components/splash.tsx`'s header for the argument.

import Svg, { G, Path } from 'react-native-svg';

/** Height of the mark on the splash, in dp. Mirrored by the native drawables. */
export const MARK_DP = 160;

/** The tesseract's projected edges. Near-invisible by design; it is what stops the
 *  mark reading as a plain hexagon with a cube in it. */
const WEB =
  'M-148.49,-85.73 L-83.16,-48.01 M0,-171.46 L0,-96.02 M148.49,-85.73 L83.16,-48.01 M148.49,85.73 L83.16,48.01 M0,171.46 L0,96.02 M-148.49,85.73 L-83.16,48.01 M-148.49,-85.73 L0,-96.02 M0,-171.46 L-83.16,-48.01 M0,-171.46 L83.16,-48.01 M148.49,-85.73 L0,-96.02 M148.49,-85.73 L83.16,48.01 M148.49,85.73 L83.16,-48.01 M148.49,85.73 L0,96.02 M0,171.46 L83.16,48.01 M0,171.46 L-83.16,48.01 M-148.49,85.73 L0,96.02 M-148.49,85.73 L-83.16,-48.01 M-148.49,-85.73 L-83.16,48.01 M0,-96.02 L0,-46.3 M0,96.02 L0,46.3 M83.16,48.01 L40.09,23.15 M-83.16,48.01 L-40.09,23.15';

const OUTER =
  'M-148.49,-85.73 L0,-171.46 M0,-171.46 L148.49,-85.73 M148.49,-85.73 L148.49,85.73 M148.49,85.73 L0,171.46 M0,171.46 L-148.49,85.73 M-148.49,85.73 L-148.49,-85.73';

const MIDDLE =
  'M-83.16,-48.01 L0,-96.02 M0,-96.02 L83.16,-48.01 M83.16,-48.01 L83.16,48.01 M83.16,48.01 L0,96.02 M0,96.02 L-83.16,48.01 M-83.16,48.01 L-83.16,-48.01 M0,0 L-83.16,-48.01 M0,0 L83.16,-48.01 M0,0 L0,96.02';

const INNER =
  'M-40.09,-23.15 L0,-46.3 M0,-46.3 L40.09,-23.15 M40.09,-23.15 L40.09,23.15 M40.09,23.15 L0,46.3 M0,46.3 L-40.09,23.15 M-40.09,23.15 L-40.09,-23.15 M0,0 L-40.09,-23.15 M0,0 L40.09,-23.15 M0,0 L0,46.3';

export interface TesseractMarkProps {
  /** Rendered height in dp. Defaults to the splash's `MARK_DP`. */
  size?: number;
  /** Stroke colour. Always pass a token (`useTokens().primary`), never a literal. */
  color: string;
}

export function TesseractMark({ size = MARK_DP, color }: TesseractMarkProps) {
  return (
    <Svg width={size} height={size} viewBox="-177.5 -177.5 355 355">
      <G fill="none" stroke={color} strokeLinecap="round" strokeLinejoin="round">
        <Path d={WEB} strokeWidth={2.2} strokeOpacity={0.9} />
        <Path d={OUTER} strokeWidth={12} />
        <Path d={MIDDLE} strokeWidth={9} />
        <Path d={INNER} strokeWidth={4} />
      </G>
    </Svg>
  );
}
