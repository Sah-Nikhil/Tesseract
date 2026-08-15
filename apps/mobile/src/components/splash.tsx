// The launch screen (v0.24.4; v0.24.5's rebuild reverted in v0.24.6).
//
// **Do not re-split this into animated layers.** v0.24.5 tried it: the native
// drawables were cut back to the outer hexagon and the middle cube, and this
// component brought the innermost cube and the connecting web in over the top, so
// the hand-off from the system splash became the start of an assembly rather than a
// seam to hide. It read badly on a real launch — the native frame is on screen long
// enough to be perceived as the logo, so the mark arrives as a bare cube-in-a-hexagon
// and then grows parts, and the whole thing looks unfinished rather than deliberate.
// That is the v0.24.4 design restored, verbatim: the native splash draws the COMPLETE
// mark, and this component's only job is to land on that frame exactly and add what a
// system splash cannot — the bloom and the wordmark. The rationale for the layer
// split is in `docs/plans/`; the reason it lost is that a splash is seen for ~400ms
// and a gesture that needs a second to make sense has nowhere to happen.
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
// Four consequences, and they are the whole of the accessibility work here:
//
//   1. `FADE_MS.reduced` is 0. Without it the overlay's opacity would jump to 0
//      while the component stayed mounted for the length of a fade that never ran —
//      an invisible view swallowing taps.
//   2. The hold is shortened. With nothing arriving on screen, the same 620ms reads
//      as a stall rather than as a launch screen.
//   3. `WORD_DWELL_MS.reduced` drops the fade it would otherwise wait out, keeping
//      only the beat — the wordmark is already at full opacity on arrival.
//   4. Nothing waits on an animation to finish. See below.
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
//
// The exit has three gates — `ready`, `held`, and `wordmarkSettled` (v0.24.6) — and
// every one of them is a JS timer or a prop, never an animation callback. Each new
// gate is a new way to hang, so each carries its own escape: `ready` is `_layout.tsx`'s
// problem and it treats a font error as ready; `held` is an unconditional timer from
// mount; `wordmarkSettled` is short-circuited when no wordmark is coming. `SAFETY_MS`
// sits under all three. **Do not add a fourth gate without an escape for it.**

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
/** How long the wordmark gets, measured from the frame it starts arriving on, before
 *  the splash is allowed to leave (v0.24.6).
 *
 *  **This exists because the wordmark's entrance and the splash's exit were triggered
 *  by the same signal.** The wordmark waits for `fontsLoaded`; `ready` in
 *  `app/_layout.tsx` is `(fontsLoaded || fontError) && themeHydrated`. So on any launch
 *  where the four Switzer faces are the last thing to settle — the normal case for a
 *  cold start — `fontsLoaded` flipped true and started a 340ms fade-in at the exact
 *  moment it also made `exiting` true and started the 300ms fade-OUT. The two opacities
 *  multiply, so the name ghosted in at perhaps a third of full and then died with the
 *  overlay. It was never visible on the launch it was written for, and the faster the
 *  rest of the launch got, the worse it looked.
 *
 *  The fix is a floor, not a delay: the hold is still measured from mount, and this is
 *  only ever consulted when the wordmark arrived too late to have been seen. It is the
 *  fade plus a beat at full opacity, because a thing that fades in and immediately
 *  fades out has not been shown. Under reduce motion there is no fade to wait out —
 *  reanimated has already collapsed it — so it is the beat alone. */
const WORD_DWELL_MS = { motion: WORDMARK_MS + 140, reduced: 140 } as const;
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
  const dwellMs = reduceMotion ? WORD_DWELL_MS.reduced : WORD_DWELL_MS.motion;

  // `lit` flips on the frame after mount so the entrance animations have a 0 to
  // start from. Without it a `useDerivedValue` initialised straight to its target
  // has nothing to animate and the bloom simply appears.
  const [lit, setLit] = useState(false);
  const [held, setHeld] = useState(false);
  const [wordDwelt, setWordDwelt] = useState(false);

  useEffect(() => {
    const frame = requestAnimationFrame(() => setLit(true));
    return () => cancelAnimationFrame(frame);
  }, []);

  useEffect(() => {
    const t = setTimeout(() => setHeld(true), holdMs);
    return () => clearTimeout(t);
  }, [holdMs]);

  // Runs from the wordmark's arrival rather than from mount, which is the whole point
  // — see `WORD_DWELL_MS`. On a launch where the fonts were ready early this has long
  // since elapsed by the time `held` and `ready` agree, and costs nothing.
  useEffect(() => {
    if (!lit || !fontsLoaded) return;
    const t = setTimeout(() => setWordDwelt(true), dwellMs);
    return () => clearTimeout(t);
  }, [lit, fontsLoaded, dwellMs]);

  // **A wordmark that is never coming must not hold the splash.** `fontsLoaded` false
  // while `ready` is true means `_layout.tsx` saw a font *error* and treated it as
  // ready on purpose; there will be no wordmark, so there is nothing to wait for.
  // Waiting anyway would park every font-error launch on the 6s backstop, which is
  // exactly the failure this file exists to refuse.
  const wordmarkSettled = fontsLoaded ? wordDwelt : true;
  const exiting = ready && held && wordmarkSettled;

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
    // Taps are swallowed while the splash is opaque, or a stray touch during launch
    // lands on a screen the user cannot see — but released the moment the fade starts,
    // because by then the app underneath is live and the alternative is `FADE_MS` of a
    // screen that looks ready and ignores you. (Kept from v0.24.5; it is behaviour,
    // not visuals, so the revert above does not reach it.)
    <Animated.View
      className="absolute inset-0 bg-background"
      style={rootStyle}
      pointerEvents={exiting ? 'none' : 'auto'}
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
