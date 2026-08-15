// The launch screen (v0.24.4).
//
// There are two splashes and they are meant to look like one. The FIRST is native:
// Android draws `Theme.App.SplashScreen` (res/values/styles.xml) before a line of JS
// runs — a `--background` ground with the tesseract mark at `MARK_DP`, and nothing
// else, because a system splash cannot do anything else. The SECOND is this
// component, which mounts over the app, reproduces that frame exactly, and then adds
// what the native one couldn't: the warm bloom coming up behind the mark and the
// wordmark under it. `hideAsync` is called from this view's own `onLayout`, so the
// native splash is not dismissed until its replacement is on screen. Get the mark's
// size or position wrong here and the hand-off becomes a visible jump — see
// `ui/tesseract-mark.tsx` for the shared framing.
//
// ## Reduce motion
//
// With the setting on this screen does not animate at all — it is a still frame that
// holds and then cuts. That is not a compromise: reanimated collapses every
// `withTiming` here to its final value on its own (`ReduceMotion.System` is the
// default), so a "we'll keep the fades, they're only cross-dissolves" design would
// not survive contact with the library, and a device with animations off cuts
// between activities anyway. Matching the platform is the correct answer.
//
// The branches below are therefore explicit rather than left to the library, which
// is the same call `stream/SyncStatusDot.tsx` and `ui/pressable-surface.tsx` make.
// Three consequences, and they are the whole of the accessibility work here:
//
//   1. `FADE_MS.reduced` is 0. Without it the overlay's opacity would jump to 0
//      while the component stayed mounted for the length of a fade that never ran —
//      an invisible view swallowing taps.
//   2. The hold is shortened. With nothing arriving on screen, the same 620ms reads
//      as a stall rather than as a launch screen.
//   3. Nothing waits on an animation to finish. See below.
//
// `useReducedMotion` is reanimated's own hook and not a hand-rolled
// AccessibilityInfo listener, for the reason given in `pressable-surface.tsx`.
//
// ## The splash must always be able to leave
//
// Every path off this screen is a JS timer. Nothing here waits on an animation
// callback, because with animations disabled — at the OS level, or by the emulator,
// or by a device in battery saver — an animation is exactly the thing that might not
// run, and a splash that cannot leave is a dead app with no error message. On top of
// that `SAFETY_MS` unmounts it unconditionally. This is the same call `_layout.tsx`
// makes when it treats a font *error* as ready.

import { useCallback, useEffect, useState } from 'react';
import { StyleSheet } from 'react-native';
import * as SplashScreen from 'expo-splash-screen';
import {
  Easing,
  useAnimatedStyle,
  useDerivedValue,
  useReducedMotion,
  withTiming,
} from 'react-native-reanimated';

import { View } from '@/tw';
import { Animated } from '@/tw/animated';
import { Bloom } from '@/components/ui/bloom';
import { Text } from '@/components/ui/text';
import { MARK_DP, TesseractMark } from '@/components/ui/tesseract-mark';
import { useTokens } from '@/hooks/use-tokens';

/** How long the splash stays put once the app is ready, so a warm start still shows
 *  a launch screen instead of a flicker. Shorter with reduce motion: without the
 *  bloom rising there is less to watch, and a long static hold reads as a stall. */
const HOLD_MS = { motion: 620, reduced: 380 } as const;
/** The fade out, and the delay before this component unmounts — the two must stay
 *  equal, which is why they are one number. Zero under reduce motion: the fade
 *  would not run, and the difference would be an invisible view still eating taps. */
const FADE_MS = { motion: 300, reduced: 0 } as const;
/** The bloom coming up. Deliberately longer than the hold so it is still arriving
 *  when the fade begins — it should feel like the room lighting, not a step. */
const BLOOM_MS = 760;
const WORDMARK_MS = 340;
/** Backstop. Nothing should ever reach it; if something does, the app is visible
 *  and broken rather than invisible and broken. */
const SAFETY_MS = 6000;

export interface SplashProps {
  /** Everything the first frame needs is loaded (fonts settled, theme applied). */
  ready: boolean;
  /** Fonts specifically. The wordmark is the one thing here that is type, so it is
   *  held back until Switzer is registered — if font loading *fails*, `ready` still
   *  goes true and the splash simply never shows a wordmark, which is a better
   *  outcome than one frame of Roboto on the launch screen. */
  fontsLoaded: boolean;
  /** Called once the fade has finished and the overlay can be removed. */
  onFinished: () => void;
}

export function Splash({ ready, fontsLoaded, onFinished }: SplashProps) {
  const tokens = useTokens();
  const reduceMotion = useReducedMotion();

  const holdMs = reduceMotion ? HOLD_MS.reduced : HOLD_MS.motion;
  const fadeMs = reduceMotion ? FADE_MS.reduced : FADE_MS.motion;

  // `lit` flips on the frame after mount so the entrance animations have a 0 to
  // start from. Without it a `useDerivedValue` initialised straight to its target
  // has nothing to animate and the bloom simply appears.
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

  // The native splash is only dismissed once this view has been laid out. Doing it
  // any earlier — on mount, or from `_layout.tsx` — uncovers the app for however
  // many frames it takes this to appear, which is the flash the whole arrangement
  // exists to avoid.
  //
  // The `.catch` is not laziness: `hideAsync` rejects if the splash has already
  // gone (a fast refresh, a dev-client relaunch), and an unhandled rejection there
  // would take the app down over a cosmetic concern — same reasoning as
  // `preventAutoHideAsync` in `app/_layout.tsx`.
  const handleLayout = useCallback(() => {
    void SplashScreen.hideAsync().catch(() => {});
  }, []);

  // `useDerivedValue` rather than assigning `.value` in an effect: the React
  // Compiler's `react-hooks/immutability` rule makes that an error when the hook
  // lists the shared value as a dependency. See `stream/SyncStatusDot.tsx`.
  const bloomIn = useDerivedValue(
    () => withTiming(lit ? 1 : 0, { duration: BLOOM_MS, easing: Easing.out(Easing.quad) }),
    [lit],
  );
  const wordIn = useDerivedValue(
    () =>
      withTiming(lit && fontsLoaded ? 1 : 0, {
        duration: WORDMARK_MS,
        easing: Easing.out(Easing.quad),
      }),
    [lit, fontsLoaded],
  );
  const exitIn = useDerivedValue(
    () => withTiming(exiting ? 1 : 0, { duration: fadeMs, easing: Easing.in(Easing.quad) }),
    [exiting, fadeMs],
  );

  // The two movements. Written as an amplitude rather than as a branch inside the
  // worklet, so the animated styles keep ONE shape whichever way the setting goes —
  // a `useAnimatedStyle` that returns `{}` on one render and `{transform}` on the
  // next leaves the last transform applied rather than clearing it.
  const markLift = reduceMotion ? 0 : 0.05;
  const wordRise = reduceMotion ? 0 : 8;

  const rootStyle = useAnimatedStyle(() => ({ opacity: 1 - exitIn.value }));
  const bloomStyle = useAnimatedStyle(() => ({ opacity: bloomIn.value }));
  // The mark pushes in slightly as the splash leaves, so the app arrives from
  // behind it rather than the mark simply evaporating.
  const markStyle = useAnimatedStyle(() => ({
    transform: [{ scale: 1 + exitIn.value * markLift }],
  }));
  const wordStyle = useAnimatedStyle(() => ({
    opacity: wordIn.value,
    transform: [{ translateY: (1 - wordIn.value) * wordRise }],
  }));

  return (
    // Not `pointerEvents="none"`: while this is up it should swallow taps, or a
    // stray touch during launch lands on a screen the user cannot see.
    <Animated.View
      className="absolute inset-0 bg-background"
      style={rootStyle}
      onLayout={handleLayout}
    >
      {/* ONE bloom, and deliberately the same one every screen has (`ui/bloom.tsx`
          — default height and cx). Congruent with the bloom on the screen
          underneath, the cross-fade reads as a single light staying put rather
          than two lights swapping. */}
      <Animated.View style={[StyleSheet.absoluteFill, bloomStyle]} pointerEvents="none">
        <Bloom />
      </Animated.View>

      <View className="flex-1 items-center justify-center">
        {/* Fixed box so the wordmark can hang beneath the mark without moving it.
            The native splash put the mark dead centre; it must not shift a pixel
            when this takes over. */}
        <View style={{ width: MARK_DP, height: MARK_DP }}>
          <Animated.View style={markStyle}>
            <TesseractMark color={tokens.primary} />
          </Animated.View>
        </View>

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
                against one very small tracked one — here the mark is the large
                thing, so the name must not compete with it. */}
            <Text variant="overline">Tesseract</Text>
          </Animated.View>
        ) : null}
      </View>
    </Animated.View>
  );
}
