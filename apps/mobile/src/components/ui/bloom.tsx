// The one light source (ADR-0036).
//
// Every screen is lit by exactly one warm bloom, anchored above the content. This
// is the component that makes the ground read as a room rather than a black
// rectangle, and it is the reason the surface edges in `surface.tsx` are lit on
// top: the two only make sense together.
//
// ONE PER SCREEN. Two blooms means two light sources, at which point the top-lit
// edges everywhere else become a lie and the whole illusion collapses into
// "gradients on a dark background", which is the generic look this replaces.
//
// It is an SVG radial gradient, not a stack of translucent Views and not
// `expo-linear-gradient`: linear can't do radial at all, and the View stack
// approach bands visibly on an OLED panel at these very low alphas — the exact
// place a cheap fake is most obvious.

import Svg, { Defs, RadialGradient, Rect, Stop } from 'react-native-svg';

import { View } from '@/tw';
import { useTokens } from '@/hooks/use-tokens';
import { useIsDark } from '@/hooks/use-is-dark';

export interface BloomProps {
  /** Fraction of the parent's height the light covers. The default puts the
   *  falloff just below a screen header, so content scrolls up out of the light
   *  rather than through a visible edge. */
  height?: number;
  /** Horizontal center, 0-1. Defaults to slightly left of center: dead-center
   *  reads as a vignette or a spotlight effect, off-center reads as a lamp. */
  cx?: number;
  /** Multiplies the whole ramp. For a screen that wants the world without the
   *  drama — a dense list, say. */
  intensity?: number;
}

/** Peak alpha at the center of the bloom.
 *
 *  Small on purpose, and chosen against the ground it sits on: cream at 9% over #111111
 *  is a warm lift you read as atmosphere; at 20% it reads as a coloured overlay and the
 *  screen stops looking black.
 *
 *  Dark only since v0.35 (ADR-0036's amendment). In light the ground is already warm and
 *  there's almost nothing to light: a wash this faint spans a few 8-bit levels, so the
 *  only thing anyone could see of it was the steps between them, as faint rings. */
const PEAK = 0.09;

/**
 * Absolutely positioned and non-interactive — drop it as the first child of a
 * screen's root View. It never affects layout.
 *
 * v0.35: it draws ABOVE the screen's content, by `zIndex`. Under it, anything opaque (the
 * note editor's WebView, a sticky Timeline heading, `EdgeFade`) cut the light off in a
 * straight line across the screen. At these opacities it barely tints what it lands on.
 */
export function Bloom({ height = 0.42, cx = 0.42, intensity = 1 }: BloomProps) {
  const tokens = useTokens();
  const isDark = useIsDark();

  if (!isDark) return null;

  const peak = PEAK * intensity;

  return (
    <View
      pointerEvents="none"
      style={{
        position: 'absolute',
        top: 0,
        left: 0,
        right: 0,
        zIndex: 1,
        height: `${Math.round(height * 100)}%`,
      }}
    >
      <Svg width="100%" height="100%">
        <Defs>
          <RadialGradient id="bloom" cx={`${cx * 100}%`} cy="0%" rx="85%" ry="100%">
            <Stop offset="0%" stopColor={tokens.bloom} stopOpacity={peak} />
            {/* The midpoint is what stops this looking like a hard-edged
                spotlight. A two-stop ramp falls off linearly and shows a visible
                ring; pulling 55% down to a third of peak approximates the
                inverse-square falloff real light has. */}
            <Stop offset="55%" stopColor={tokens.bloom} stopOpacity={peak * 0.32} />
            <Stop offset="100%" stopColor={tokens.bloom} stopOpacity={0} />
          </RadialGradient>
        </Defs>
        <Rect x="0" y="0" width="100%" height="100%" fill="url(#bloom)" />
      </Svg>
    </View>
  );
}
