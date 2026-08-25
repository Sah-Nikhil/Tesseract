// The Tesseract mark, as geometry rather than an image.
//
// **The path data is no longer here.** It comes from `@tesseract/shared`'s
// `mark.ts`, which `bun run brand` generates from `brand/geometry.ts` — the same
// file that emits the two Android vector drawables under `assets/splash/`, the
// launcher layers, and every icon in the repo. The three renderings of this shape
// still exist (react-native-svg cannot read an Android vector drawable, and the
// native splash runs before React exists, so the duplication is structural) but
// they can no longer disagree about what the shape *is*.
//
// **The framing is the contract, and it is now generated on both sides.** The
// viewBox is the mark's own bounding box (`MARK_BOX`) — the extreme vertices plus
// half the widest stroke — so `size` is literally the rendered height in dp, with
// no padding to guess at. `assets/splash/splashscreen_logo.xml` scales the
// identical 355-unit box into the same `MARK_DP` on its 288dp canvas, and its
// group scale is emitted as `MARK_DP / MARK_BOX.h` rather than typed out. Before
// that, changing `MARK_DP` here without changing `0.4507` there broke the
// native-to-JS hand-off silently — clean typecheck, clean lint, clean bundle, and
// a mark that jumps at launch. Changing `MARK_DP` now means editing
// `brand/geometry.ts` and re-running `bun run brand`, which moves both.
//
// **This draws the whole mark and takes no `layers` prop, deliberately (v0.24.6).**
// v0.24.5 made it layer-addressable so the splash could animate the inner cube and the
// web in over a native frame that drew only the hexagon and the middle cube. It was
// reverted: on a real launch the native frame is read as *the logo*, so the mark
// arrived looking unfinished and then grew parts. Adding the prop back means bringing
// that design back with it — see `components/splash.tsx`'s header for the argument.
//
// The icon generator's optical sizing (thicker strokes and dropped layers below
// 128px, `brand/geometry.ts`'s `tierFor`) deliberately does not reach here. That
// exists so a 16px taskbar raster is drawn rather than smeared; this component is
// never rendered below `MARK_DP`.

import Svg, { G, Path } from 'react-native-svg';
import {
  MARK_BOX,
  MARK_DP,
  MARK_INNER,
  MARK_MIDDLE,
  MARK_OUTER,
  MARK_STROKE,
  MARK_WEB,
} from '@tesseract/shared';

export { MARK_DP };

export interface TesseractMarkProps {
  /** Rendered height in dp. Defaults to the splash's `MARK_DP`. */
  size?: number;
  /** Stroke colour. Always pass a token (`useTokens().primary`), never a literal.
   *  The icon's metallic gradient (`MARK_GRADIENT`) is deliberately not available
   *  here: the splash must equal `primary`, because the native frame this replaces
   *  is drawn flat and any difference is a visible flash at the hand-off. */
  color: string;
}

export function TesseractMark({ size = MARK_DP, color }: TesseractMarkProps) {
  return (
    <Svg
      width={size}
      height={size}
      viewBox={`${MARK_BOX.y} ${MARK_BOX.y} ${MARK_BOX.h} ${MARK_BOX.h}`}
    >
      <G fill="none" stroke={color} strokeLinecap="round" strokeLinejoin="round">
        <Path d={MARK_WEB} strokeWidth={MARK_STROKE.web} strokeOpacity={MARK_STROKE.webAlpha} />
        <Path d={MARK_OUTER} strokeWidth={MARK_STROKE.outer} />
        <Path d={MARK_MIDDLE} strokeWidth={MARK_STROKE.middle} />
        <Path d={MARK_INNER} strokeWidth={MARK_STROKE.inner} />
      </G>
    </Svg>
  );
}
