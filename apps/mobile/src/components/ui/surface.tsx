// The surface system (ADR-0036) — the one component that makes this app's dark
// theme read as physical rather than flat.
//
// The problem it solves: on a #111111 ground, a card drawn as a single fill plus
// a uniform 1px border reads as a *hole*, not an object. Real objects are lit
// from somewhere. Here everything is lit by one warm source above (see
// `bloom.tsx`), so a raised surface catches that light on its top edge and not
// on its bottom edge.
//
// RN has no `border-image`, and per-side `borderTopColor`/`borderBottomColor`
// renders unpredictably where it meets a `borderRadius` corner on Android. So the
// edge is a 1px LinearGradient *behind* the fill — a padded gradient container
// with the surface inset inside it. That gives a true top-lit/bottom-dark ring
// that follows the corner radius exactly, which is the whole point.
//
// Cost is one extra View per surface. That is affordable in a list row and is the
// reason the shadow is cast only on `floating` — a shadow per row in a long
// FlatList is what actually costs frames on Android, not the extra view.

import type { ReactNode } from 'react';
import { BlurView } from 'expo-blur';

// `LinearGradient` comes from `@/tw`, NOT from `expo-linear-gradient` — it is the
// element this component hands `className` to, and a raw one drops it silently
// (metro.config.js: `globalClassNamePolyfill: false`). See the wrapper's own note.
import { View, LinearGradient } from '@/tw';
import { useTokens } from '@/hooks/use-tokens';
import { useIsDark } from '@/hooks/use-is-dark';
import { castShadow, withAlpha } from '@/lib/color';

/** Corner language. 20 on cards and 28 on pills/sheets is deliberately larger
 *  than the 8px `--radius` the shared palette carries for desktop: a phone is
 *  held, its own corners are round, and a 20px card sits inside that. Desktop's
 *  radius is unchanged and unrelated. */
export const RADIUS = { sm: 12, md: 16, lg: 20, xl: 28, card: 26, tile: 30, pill: 999 } as const;

/** BLUR KILL SWITCH.
 *
 *  `expo-blur` on Android is backed by RenderEffect (API 31+) and degrades to a
 *  flat tint below that. It is genuinely expensive underneath a scrolling list.
 *  This app has never been profiled on the target device — nothing above
 *  working-tree v0.20.6 has run on hardware at all — so blur ships behind one
 *  constant. Flip this to `false` and every `floating` surface falls back to an
 *  opaque fill with no other change anywhere in the app. */
export const BLUR_ENABLED = true;

export type SurfaceElevation = 'sunken' | 'raised' | 'floating';

export interface SurfaceProps {
  elevation?: SurfaceElevation;
  radius?: number;
  /** Styles the surface's OUTER box — margins, and the flex it claims from its own
   *  parent. It does **not** lay the children out: they render inside the fill view
   *  two levels down, so a `flex-row` here makes a row of one thing (that fill) and
   *  a `px-3` pads the gradient rather than the content. Put layout on a `View`
   *  inside the surface, the way `group.tsx` and the Timeline card both do. */
  className?: string;
  /** Turns off the gradient edge. For a surface that is butted against another
   *  one, where two adjacent lit edges read as a seam. */
  edgeless?: boolean;
  /** Makes the surface a flex container that fills its parent, so a virtualized
   *  list can live *inside* one continuous card rather than the card being drawn
   *  per row. That distinction matters: a long list of individually-carded rows
   *  reads as noise, and wrapping each row in its own card is the mistake this
   *  prop exists to make unnecessary. */
  fill?: boolean;
  /** Ends at its content, and shrinks to scroll when the content outgrows the parent.
   *  For a virtualized list with few rows, where `fill` leaves an empty slab below. */
  shrink?: boolean;
  children?: ReactNode;
}

/**
 * `sunken`   — the ground itself. No fill, no edge. Use it to *remove* elevation
 *              from something that would otherwise inherit a card.
 * `raised`   — cards, row groups, bubbles. The default.
 * `floating` — anything over scrolling content: composer, tab plate, sheets.
 *              Blurred when `BLUR_ENABLED`, and the only elevation that casts.
 */
export function Surface({
  elevation = 'raised',
  radius = RADIUS.lg,
  className,
  edgeless = false,
  fill = false,
  shrink = false,
  children,
}: SurfaceProps) {
  const tokens = useTokens();
  const isDark = useIsDark();

  const flex = fill ? ({ flex: 1 } as const) : shrink ? ({ flexShrink: 1 } as const) : null;

  if (elevation === 'sunken') {
    return (
      <View className={className} style={[{ borderRadius: radius }, flex]}>
        {children}
      </View>
    );
  }

  const floating = elevation === 'floating';
  const bg = floating ? tokens['surface-floating'] : tokens['surface-raised'];

  const body = floating && BLUR_ENABLED ? (
    <BlurView
      // `intensity` is deliberately modest and the fill underneath stays nearly
      // opaque: this is depth, not frosted glass. A high-intensity blur over a
      // near-black ground mostly renders as grey haze and loses the warm tint.
      intensity={isDark ? 24 : 32}
      tint={isDark ? 'dark' : 'light'}
      style={[{ borderRadius: radius - 1, overflow: 'hidden' }, flex]}
    >
      {/* Nearly opaque over the blur. Through `withAlpha`, not string concat:
          a token that already carries alpha would otherwise become a 10-char
          string, which RN renders as fully transparent without erroring. */}
      <View style={[{ backgroundColor: withAlpha(bg, 0.9) }, flex]}>{children}</View>
    </BlurView>
  ) : (
    <View
      style={[
        { backgroundColor: bg, borderRadius: radius - 1, overflow: 'hidden' },
        flex,
      ]}
    >
      {children}
    </View>
  );

  if (edgeless) {
    return (
      <View
        className={className}
        style={[floating ? shadowFor(tokens, isDark) : null, flex]}
      >
        {body}
      </View>
    );
  }

  return (
    <LinearGradient
      colors={[tokens['hairline-top'], tokens['hairline-bottom']]}
      // Straight down. The light is above; a diagonal here would imply a second
      // source and immediately stop reading as physical.
      start={{ x: 0, y: 0 }}
      end={{ x: 0, y: 1 }}
      style={[
        { borderRadius: radius, padding: 1 },
        floating ? shadowFor(tokens, isDark) : null,
        flex,
      ]}
      className={className}
    >
      {body}
    </LinearGradient>
  );
}

/** Warm-tinted rather than neutral black. A pure black shadow under a warm card
 *  on a warm-black ground is the other half of what makes a dark UI look cold. */
function shadowFor(tokens: ReturnType<typeof useTokens>, isDark: boolean) {
  return {
    // `boxShadow`, never `elevation` (v0.31.32, see `castShadow`).
    boxShadow: castShadow(
      isDark ? tokens['hairline-bottom'] : tokens['glow-primary'],
      isDark ? 0.5 : 0.14,
      32,
      6,
    ),
  };
}
