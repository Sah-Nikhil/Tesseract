import { useCallback, useEffect, useRef, useState } from 'react';
import { BackHandler, StyleSheet, View as RNView, type LayoutChangeEvent } from 'react-native';
import {
  Easing,
  useAnimatedProps,
  useAnimatedStyle,
  useDerivedValue,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';
import Svg from 'react-native-svg';
import { MARK_STROKE, type LogoLine } from '@tesseract/shared';

import { Pressable } from '@/tw';
import { Animated } from '@/tw/animated';
import { useTokens } from '@/hooks/use-tokens';
import { FADE, FLIGHT_MS, flightAt } from '@/lib/entering-flight';
import { endEntering, enterApp, useEntering, type EnteringFrom } from '@/lib/entering-store';
import { LOGO_LAYERS, logoPath } from '@/lib/logo-path';
import { AnimatedPath } from './logo';

const REVEAL = 420;

interface Stage {
  from: EnteringFrom;
  width: number;
  height: number;
}

function FlyingLayer({ lines, width, opacity = 1, fades = false, color, clock, stage }: { lines: readonly LogoLine[]; width: number; opacity?: number; fades?: boolean; color: string; clock: SharedValue<number>; stage: Stage }) {
  const props = useAnimatedProps(() => {
    const f = flightAt(clock.value, stage.from, stage.width, stage.height);
    return {
      d: logoPath(lines, f.grown, f.scale, f.x, f.y),
      strokeWidth: width * f.scale * f.thin,
      // The edges that meet in the cube's middle would stay in the middle, however close it is.
      strokeOpacity: fades ? Math.max(0, 1 - f.fly * 2) : opacity,
    };
  });
  return <AnimatedPath animatedProps={props} fill="none" stroke={color} strokeLinecap="round" strokeLinejoin="round" />;
}

function Flight({ from }: { from: EnteringFrom }) {
  const tokens = useTokens();
  const [stage, setStage] = useState<Stage | null>(null);
  const [leaving, setLeaving] = useState(false);
  const entered = useRef(false);
  const root = useRef<RNView>(null);

  /** The app takes the page's place under the cover. Once only: a skip can come before its timer. */
  const enter = useCallback(() => {
    if (entered.current) return;
    entered.current = true;
    enterApp();
  }, []);
  const leave = useCallback(() => {
    enter();
    setLeaving(true);
  }, [enter]);

  // Every step is a timer and none waits for an animation, as on the splash: a phone that doesn't run
  // the animation must still end up in the app.
  useEffect(() => {
    const timers = [setTimeout(enter, FADE + 60), setTimeout(leave, FLIGHT_MS)];
    return () => timers.forEach(clearTimeout);
  }, [enter, leave]);
  useEffect(() => {
    if (!leaving) return;
    const timer = setTimeout(endEntering, REVEAL);
    return () => clearTimeout(timer);
  }, [leaving]);
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      leave();
      return true;
    });
    return () => sub.remove();
  }, [leave]);

  const running = stage !== null;
  const clock = useDerivedValue(() => (running ? withTiming(FLIGHT_MS, { duration: FLIGHT_MS, easing: Easing.linear }) : 0), [running]);
  const gone = useDerivedValue(() => withTiming(leaving ? 1 : 0, { duration: REVEAL, easing: Easing.out(Easing.quad) }), [leaving]);
  const whole = useAnimatedStyle(() => ({ opacity: 1 - gone.value }));
  const cover = useAnimatedStyle(() => ({ opacity: Math.min(1, clock.value / FADE) }));

  const onLayout = (e: LayoutChangeEvent) => {
    // The page measured itself in the window; this view may start a status bar lower than that. An
    // answer that can't be had is taken as no difference: a logo a little off beats one that never moves.
    const { width, height } = e.nativeEvent.layout;
    const begin = (x: number, y: number) => setStage((s) => s ?? { from: { ...from, x: from.x - x, y: from.y - y }, width, height });
    if (root.current) root.current.measureInWindow((x, y) => begin(x || 0, y || 0));
    else begin(0, 0);
  };

  return (
    <RNView ref={root} collapsable={false} style={StyleSheet.absoluteFill} pointerEvents={leaving ? 'none' : 'auto'} onLayout={onLayout}>
      <Animated.View style={[StyleSheet.absoluteFill, whole]}>
        <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: tokens.background }, cover]} />
        {stage ? (
          <Svg style={StyleSheet.absoluteFill} width={stage.width} height={stage.height}>
            <FlyingLayer lines={LOGO_LAYERS.web} width={MARK_STROKE.web} opacity={MARK_STROKE.webAlpha} color={tokens.primary} clock={clock} stage={stage} />
            <FlyingLayer lines={LOGO_LAYERS.outer} width={MARK_STROKE.outer} color={tokens.primary} clock={clock} stage={stage} />
            <FlyingLayer lines={LOGO_LAYERS.middle} width={MARK_STROKE.middle} color={tokens.primary} clock={clock} stage={stage} />
            <FlyingLayer lines={LOGO_LAYERS.rim} width={MARK_STROKE.inner} color={tokens.primary} clock={clock} stage={stage} />
            <FlyingLayer lines={LOGO_LAYERS.spokes} width={MARK_STROKE.inner} fades color={tokens.primary} clock={clock} stage={stage} />
          </Svg>
        ) : null}
        {/* A tap skips it. Nothing under the cover can be touched until then. */}
        <Pressable style={StyleSheet.absoluteFill} onPress={leave} accessibilityRole="button" accessibilityLabel="Skip to Tesseract" android_ripple={null} />
      </Animated.View>
    </RNView>
  );
}

/**
 * v0.46: from the first run into the app, as on the desktop: the page fades, its logo comes to the
 * middle and folds into the smallest cube, the cube flies past, and the app is there.
 *
 * Mounted once in the root layout, over the navigator. `lib/entering-store.ts` starts it.
 */
export function Entering() {
  const from = useEntering();
  return from ? <Flight from={from} /> : null;
}
