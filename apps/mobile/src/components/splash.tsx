// The launch screen (v0.24.4).
//
// ## The idea
//
// There are two splashes and they are one gesture. Android draws the first from
// `Theme.App.SplashScreen` before a line of JS runs: the ground, and the mark's outer
// hexagon and middle cube (`NATIVE_LAYERS`). That is already the whole logo, so a
// launch that never reaches JS still shows a finished thing. This component mounts
// over the app, lands on that frame exactly, and **completes the projection**: the
// innermost cube arrives inside the middle one, then the web of edges that links the
// shells lights up, and the room's one warm light comes up behind all of it.
//
// The mark is a hypercube projected down a dimension — nested cubes plus the edges
// between them. Building it inward, connections last, is the shape's own logic and
// the product's: Objects first, then what relates them. It is also the only honest
// way to animate a mark the system splash has already drawn. A fade-in would have
// meant un-drawing it first; instead the hand-off is where the gesture *starts*.
//
// `ui/tesseract-mark.tsx` holds the layer split and the framing contract. The two
// halves must agree about which layers are native — see `NATIVE_LAYERS`.
//
// ## Reduce motion
//
// With the setting on this screen does not animate at all — the complete mark, held,
// then a cut. Not a compromise: reanimated collapses every `withTiming` here to its
// final value on its own (`ReduceMotion.System`), so a design that tried to keep "just
// the cross-dissolves" would not survive contact with the library, and a device with
// animations off cuts between activities anyway. Matching the platform is correct.
//
// The branches are therefore explicit rather than left to the library, which is the
// call `stream/SyncStatusDot.tsx` and `ui/pressable-surface.tsx` already make. Four
// consequences, and they are the whole of the accessibility work here:
//
//   1. The mark renders as ONE `TesseractMark` instead of three stacked layers.
//      Nothing is animating, so the split has no purpose and costs three views.
//   2. `FADE_MS.reduced` is 0. Without it the overlay's opacity would jump to 0 while
//      the component stayed mounted for a fade that never ran — an invisible view
//      swallowing taps.
//   3. The hold is shortened. With nothing arriving, the full hold reads as a stall.
//   4. Nothing waits on an animation to finish. See below.
//
// `useReducedMotion` is reanimated's own hook and not a hand-rolled
// AccessibilityInfo listener, for the reason given in `pressable-surface.tsx`.
//
// ## Cost
//
// This is on screen once per launch and it is deliberately cheap. Three SVG views at
// 160dp and one full-screen gradient, each **drawn once**; every animation is opacity
// or transform driven by reanimated on the UI thread, so a busy JS thread cannot
// stutter them and nothing re-rasterises per frame. No new dependency —
// react-native-svg was already on every screen via `ui/bloom.tsx`.
//
// The one thing that costs launch time is `HOLD_MS`, and it is bounded and
// self-cancelling: see its comment. The heavy background work that used to run
// against this — the AI pipeline queue, sync, the OTA check — is deferred until this
// component is gone (`app/_layout.tsx`).
//
// ## The splash must always be able to leave
//
// Every path off this screen is a JS timer. Nothing waits on an animation callback,
// because with animations disabled — at the OS level, by an emulator, by battery
// saver — an animation is exactly the thing that might not run, and a splash that
// cannot leave is a dead app with no error message. On top of that `SAFETY_MS`
// unmounts it unconditionally. Same call `_layout.tsx` makes for a font error.

import { useCallback, useEffect, useState } from 'react';
import * as SplashScreen from 'expo-splash-screen';
import {
  Easing,
  useAnimatedStyle,
  useDerivedValue,
  useReducedMotion,
  withDelay,
  withRepeat,
  withSequence,
  withTiming,
} from 'react-native-reanimated';

import { View } from '@/tw';
import { Animated } from '@/tw/animated';
import { Bloom } from '@/components/ui/bloom';
import { Text } from '@/components/ui/text';
import { MARK_DP, NATIVE_LAYERS, TesseractMark } from '@/components/ui/tesseract-mark';
import { useTokens } from '@/hooks/use-tokens';

/** How long the splash stays put once the app is ready.
 *
 *  **This is the only thing here that costs launch time, and it is bounded and
 *  self-cancelling.** The timer runs from mount and the exit needs `ready && held`,
 *  so on a cold start — where fonts and the theme take longer than the hold — it has
 *  already elapsed by the time it is consulted and costs exactly nothing. It is only
 *  ever spent on a warm start, which is the case that had the budget.
 *
 *  It is set to just outrun the assembly (the web lands at 490ms) so the gesture is
 *  never cut off mid-way. Nothing else is choosing this number. */
const HOLD_MS = { motion: 500, reduced: 220 } as const;
/** The fade out, and the delay before this component unmounts — the two must stay
 *  equal, which is why they are one number. Zero under reduce motion: the fade would
 *  not run, and the difference would be an invisible view still eating taps. */
const FADE_MS = { motion: 240, reduced: 0 } as const;

/** The assembly, in milliseconds from mount. Read this as a score: the light starts
 *  coming up immediately, the innermost cube lands inside the middle one, the web
 *  connecting the shells follows it, and the name arrives with the last of them. */
const STEP = {
  bloom: { delay: 0, duration: 480 },
  inner: { delay: 100, duration: 320 },
  web: { delay: 190, duration: 300 },
  word: { delay: 230, duration: 240 },
} as const;

/** Everything eases out of an already-moving state rather than starting hard. */
const EASE = Easing.out(Easing.cubic);

/** The wordmark's resting opacity, folded into its fade target rather than applied as
 *  a second `opacity` on the Text — one animated value, not two multiplied.
 *
 *  It is `text-primary` dimmed rather than `text-muted-foreground` because
 *  muted-foreground is a neutral grey (#b4b4b4 in dark), and neutral grey on a
 *  warm-lit ground is the one thing this palette never does — it would be the only
 *  cold pixel on the screen, under a cream mark, inside a warm bloom. */
const WORDMARK_OPACITY = 0.55;

/** The innermost cube arrives slightly small, as if settling into place. */
const INNER_FROM = 0.82;
/** A very slow breath once the mark is complete, so a long cold start is not staring
 *  at a frozen frame. Delayed past the assembly, so on a warm start it never begins —
 *  it only exists in the case that needs it. */
const BREATH = { delay: 520, duration: 1600, amount: 0.012 } as const;

/** The splash overrides `Bloom`'s default 0.42 height, and it is the one place that
 *  should. Every other screen anchors its content to the top, so a light covering the
 *  top 42% lands on the content. Here the subject is dead centre — the native splash
 *  centres its icon and this frame has to match it — so at 0.42 the ramp finishes
 *  well above the mark and leaves it in flat unlit ground, pasted on rather than lit.
 *  0.62 puts the mark in the lower half of the falloff: lit from above with the ground
 *  still going dark below it, which is the premise `ui/surface.tsx`'s lit top edge is
 *  built on. Still ONE light, same component, same off-centre `cx` — only the reach. */
const BLOOM_HEIGHT = 0.62;

/** Backstop. Nothing should ever reach it; if something does, the app is visible and
 *  broken rather than invisible and broken. */
const SAFETY_MS = 6000;

const FILL = { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 } as const;
const WEB_ONLY = ['web'] as const;
const INNER_ONLY = ['inner'] as const;

export interface SplashProps {
  /** Everything the first frame needs is loaded (fonts settled, theme applied). */
  ready: boolean;
  /** Fonts specifically. The wordmark is the one thing here that is type, so it is
   *  held back until Switzer is registered — if font loading *fails*, `ready` still
   *  goes true and the splash simply never shows a wordmark, which is a better
   *  outcome than a frame of Roboto on the launch screen. */
  fontsLoaded: boolean;
  /** Called once the fade has finished and the overlay can be removed. */
  onFinished: () => void;
}

export function Splash({ ready, fontsLoaded, onFinished }: SplashProps) {
  const tokens = useTokens();
  const reduceMotion = useReducedMotion();

  const holdMs = reduceMotion ? HOLD_MS.reduced : HOLD_MS.motion;
  const fadeMs = reduceMotion ? FADE_MS.reduced : FADE_MS.motion;

  // `lit` flips on the frame after mount so the entrance has a 0 to start from.
  // Without it a `useDerivedValue` initialised straight to its target has nothing to
  // animate and every layer simply appears.
  const [lit, setLit] = useState(false);
  const [held, setHeld] = useState(false);

  useEffect(() => {
    const frame = requestAnimationFrame(() => setLit(true));
    return () => cancelAnimationFrame(frame);
  }, []);

  useEffect(() => {
    const t = setTimeout(() => setHeld(true), holdMs);
    return () => clearTimeout(t);
  }, [holdMs]);

  const exiting = ready && held;

  useEffect(() => {
    if (!exiting) return;
    const t = setTimeout(onFinished, fadeMs);
    return () => clearTimeout(t);
  }, [exiting, fadeMs, onFinished]);

  useEffect(() => {
    const t = setTimeout(onFinished, SAFETY_MS);
    return () => clearTimeout(t);
  }, [onFinished]);

  // The native splash is dismissed only once this view has been laid out. Doing it
  // any earlier — on mount, or from `_layout.tsx` — uncovers the app for however many
  // frames it takes this to appear, which is the flash the arrangement exists to
  // avoid.
  //
  // The `.catch` is not laziness: `hideAsync` rejects if the splash has already gone
  // (a fast refresh, a dev-client relaunch), and an unhandled rejection there would
  // take the app down over a cosmetic concern — same reasoning as
  // `preventAutoHideAsync` in `app/_layout.tsx`.
  const handleLayout = useCallback(() => {
    void SplashScreen.hideAsync().catch(() => {});
  }, []);

  // `useDerivedValue` throughout rather than assigning `.value` in an effect: the
  // React Compiler's `react-hooks/immutability` rule makes that an error when the
  // hook lists the shared value as a dependency. See `stream/SyncStatusDot.tsx`.
  const bloomIn = useDerivedValue(
    () => withDelay(STEP.bloom.delay, withTiming(lit ? 1 : 0, { duration: STEP.bloom.duration, easing: EASE })),
    [lit],
  );
  const innerIn = useDerivedValue(
    () => withDelay(STEP.inner.delay, withTiming(lit ? 1 : 0, { duration: STEP.inner.duration, easing: EASE })),
    [lit],
  );
  const webIn = useDerivedValue(
    () => withDelay(STEP.web.delay, withTiming(lit ? 1 : 0, { duration: STEP.web.duration, easing: EASE })),
    [lit],
  );
  const wordIn = useDerivedValue(
    () =>
      withDelay(
        STEP.word.delay,
        withTiming(lit && fontsLoaded ? 1 : 0, { duration: STEP.word.duration, easing: EASE }),
      ),
    [lit, fontsLoaded],
  );
  // Gated on `reduceMotion` explicitly rather than left to `ReduceMotion.System`,
  // because an infinite `withRepeat` is the case where relying on the library is
  // least safe — the same reason `SyncStatusDot`'s pulse branches.
  const breath = useDerivedValue(() => {
    if (reduceMotion || !lit) return withTiming(0, { duration: 0 });
    return withDelay(
      BREATH.delay,
      withRepeat(
        withSequence(
          withTiming(1, { duration: BREATH.duration, easing: Easing.inOut(Easing.quad) }),
          withTiming(0, { duration: BREATH.duration, easing: Easing.inOut(Easing.quad) }),
        ),
        -1,
        false,
      ),
    );
  }, [reduceMotion, lit]);
  const exitIn = useDerivedValue(
    () => withTiming(exiting ? 1 : 0, { duration: fadeMs, easing: Easing.in(Easing.quad) }),
    [exiting, fadeMs],
  );

  // Written as amplitudes rather than as branches inside the worklets, so every
  // animated style keeps ONE shape whichever way the setting goes — a
  // `useAnimatedStyle` returning `{}` on one render and `{transform}` on the next
  // leaves the last transform applied instead of clearing it.
  const markLift = reduceMotion ? 0 : 0.05;
  const wordRise = reduceMotion ? 0 : 8;

  const rootStyle = useAnimatedStyle(() => ({ opacity: 1 - exitIn.value }));
  const bloomStyle = useAnimatedStyle(() => ({ opacity: bloomIn.value }));
  // Breath and exit share one scale: the mark keeps breathing right up to the moment
  // it pushes in, rather than snapping back to 1 when the fade takes over.
  const markStyle = useAnimatedStyle(() => ({
    transform: [{ scale: 1 + breath.value * BREATH.amount + exitIn.value * markLift }],
  }));
  const innerStyle = useAnimatedStyle(() => ({
    opacity: innerIn.value,
    transform: [{ scale: INNER_FROM + innerIn.value * (1 - INNER_FROM) }],
  }));
  const webStyle = useAnimatedStyle(() => ({ opacity: webIn.value }));
  const wordStyle = useAnimatedStyle(() => ({
    opacity: wordIn.value * WORDMARK_OPACITY,
    transform: [{ translateY: (1 - wordIn.value) * wordRise }],
  }));

  return (
    // Taps are swallowed while the splash is opaque, or a stray touch during launch
    // lands on a screen the user cannot see — but released the moment the fade starts,
    // because by then the app underneath is live and the alternative is `FADE_MS` of a
    // screen that looks ready and ignores you.
    <Animated.View
      className="absolute inset-0 bg-background"
      style={rootStyle}
      pointerEvents={exiting ? 'none' : 'auto'}
      onLayout={handleLayout}
    >
      {/* ONE bloom, and deliberately the same component every screen uses. Congruent
          with the bloom on the screen underneath, the cross-fade reads as a single
          light staying put rather than two lights swapping. */}
      <Animated.View style={[FILL, bloomStyle]} pointerEvents="none">
        <Bloom height={BLOOM_HEIGHT} />
      </Animated.View>

      <View className="flex-1 items-center justify-center">
        {/* A fixed box, so the wordmark can hang beneath the mark without moving it.
            The native splash put the mark dead centre; it must not shift a pixel when
            this takes over. */}
        <Animated.View style={[{ width: MARK_DP, height: MARK_DP }, markStyle]}>
          {reduceMotion ? (
            <TesseractMark color={tokens.primary} />
          ) : (
            <>
              {/* Three stacked SVGs in one viewBox, back to front. Each is drawn once
                  and then only ever transformed, so animating the innermost cube does
                  not re-rasterise the hexagon it sits in. */}
              <Animated.View style={[FILL, webStyle]}>
                <TesseractMark color={tokens.primary} layers={WEB_ONLY} />
              </Animated.View>
              <View style={FILL}>
                {/* Exactly what the native drawable already has on screen. */}
                <TesseractMark color={tokens.primary} layers={NATIVE_LAYERS} />
              </View>
              <Animated.View style={[FILL, innerStyle]}>
                <TesseractMark color={tokens.primary} layers={INNER_ONLY} />
              </Animated.View>
            </>
          )}
        </Animated.View>

        {fontsLoaded ? (
          <Animated.View
            pointerEvents="none"
            style={[
              { position: 'absolute', top: '50%', left: 0, right: 0, alignItems: 'center' },
              { marginTop: MARK_DP / 2 + 22 },
              wordStyle,
            ]}
          >
            {/* `overline`, not `title`. ADR-0036's hierarchy is one very large thing
                against one very small tracked one — here the mark is the large thing,
                so the name must not compete with it. */}
            <Text variant="overline" className="text-primary">
              Tesseract
            </Text>
          </Animated.View>
        ) : null}
      </View>
    </Animated.View>
  );
}
