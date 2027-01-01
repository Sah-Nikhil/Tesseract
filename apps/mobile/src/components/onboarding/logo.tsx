import RNAnimated, { useAnimatedProps, type SharedValue } from 'react-native-reanimated';
import Svg, { Path } from 'react-native-svg';
import { MARK_BOX, MARK_STROKE, type LogoLine } from '@tesseract/shared';

import { LOGO_LAYERS, logoPath } from '@/lib/logo-path';

export const AnimatedPath = RNAnimated.createAnimatedComponent(Path);

function Layer({ lines, width, opacity = 1, color, progress }: { lines: readonly LogoLine[]; width: number; opacity?: number; color: string; progress: SharedValue<number> }) {
  const props = useAnimatedProps(() => ({ d: logoPath(lines, progress.value) }));
  return (
    <AnimatedPath animatedProps={props} fill="none" stroke={color} strokeWidth={width} strokeOpacity={opacity} strokeLinecap="round" strokeLinejoin="round" />
  );
}

/**
 * v0.46: the logo at `progress`, 0 the small cube alone and 1 all of it. Framed exactly like
 * `ui/tesseract-mark.tsx` (same box, same strokes), so at 1 it is the mark the splash screen shows.
 */
export function GrowingLogo({ progress, size, color }: { progress: SharedValue<number>; size: number; color: string }) {
  return (
    <Svg width={size} height={size} viewBox={`${MARK_BOX.y} ${MARK_BOX.y} ${MARK_BOX.h} ${MARK_BOX.h}`}>
      <Layer lines={LOGO_LAYERS.web} width={MARK_STROKE.web} opacity={MARK_STROKE.webAlpha} color={color} progress={progress} />
      <Layer lines={LOGO_LAYERS.outer} width={MARK_STROKE.outer} color={color} progress={progress} />
      <Layer lines={LOGO_LAYERS.middle} width={MARK_STROKE.middle} color={color} progress={progress} />
      <Layer lines={LOGO_LAYERS.rim} width={MARK_STROKE.inner} color={color} progress={progress} />
      <Layer lines={LOGO_LAYERS.spokes} width={MARK_STROKE.inner} color={color} progress={progress} />
    </Svg>
  );
}
