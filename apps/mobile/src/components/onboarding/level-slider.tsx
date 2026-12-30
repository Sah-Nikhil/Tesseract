import { memo, useState } from 'react';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import {
  useAnimatedProps,
  useAnimatedStyle,
  useFrameCallback,
  useReducedMotion,
  useSharedValue,
  withSpring,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';
import Svg from 'react-native-svg';
import { CUBE_RADIUS, MARK_STROKE, MEMO_CLEANUP_OPTIONS, type LogoLine, type MemoCleanup } from '@tesseract/shared';

import { Pressable, View } from '@/tw';
import { Animated } from '@/tw/animated';
import { Text } from '@/components/ui/text';
import { useTokens } from '@/hooks/use-tokens';
import { castShadow } from '@/lib/color';
import { LOGO_LAYERS, logoPath } from '@/lib/logo-path';
import { STRANDS, strandsPath, type Strand } from '@/lib/level-strands';
import { AnimatedPath } from './logo';

const HEIGHT = 84;
const MID = HEIGHT / 2;
const BUBBLE = 54;
/** Half the bubble, so that it never hangs over either end. */
const PAD = BUBBLE / 2;
const LAST = MEMO_CLEANUP_OPTIONS.length - 1;
const SPRING = { damping: 24, stiffness: 260, mass: 0.9 } as const;
/** The drift is slow, so thirty pictures a second are plenty; the bubble still follows the finger at
 *  the screen's own rate, because moving it redraws too. */
const DRIFT_MS = 33;
/** The most one picture may move the drift on, so a pause (the app in the background) is no leap. */
const DRIFT_MOST_MS = 100;

const BOLD = STRANDS.filter((_, i) => i % 2 === 0);
const FAINT = STRANDS.filter((_, i) => i % 2 === 1);

interface Moving {
  /** 0 to 1 along the slider. */
  position: SharedValue<number>;
  seconds: SharedValue<number>;
  width: number;
}

function Strands({ strands, side, color, opacity, strokeWidth, position, seconds, width }: Moving & { strands: readonly Strand[]; side: 'before' | 'after'; color: string; opacity: number; strokeWidth: number }) {
  const props = useAnimatedProps(() => {
    const x = PAD + (width - 2 * PAD) * Math.min(1, Math.max(0, position.value));
    return { d: side === 'before' ? strandsPath(strands, width, MID, seconds.value, 0, x) : strandsPath(strands, width, MID, seconds.value, x, width) };
  });
  return <AnimatedPath animatedProps={props} fill="none" stroke={color} strokeOpacity={opacity} strokeWidth={strokeWidth} strokeLinecap="round" />;
}

/**
 * The threads and their drift. Apart from the slider, and with a clock of its own, so that picking a
 * level never touches them: Reanimated starts `timeSinceFirstFrame` at 0 again whenever the component
 * with the frame callback renders, which made the threads jump each time the slider reached a level.
 */
const Threads = memo(function Threads({ position, width }: { position: SharedValue<number>; width: number }) {
  const tokens = useTokens();
  const calm = useReducedMotion();
  const seconds = useSharedValue(0);
  const drawnAt = useSharedValue(0);

  useFrameCallback(({ timestamp }) => {
    const since = timestamp - drawnAt.value;
    if (since < DRIFT_MS) return;
    drawnAt.value = timestamp;
    seconds.value += Math.min(since, DRIFT_MOST_MS) / 1000;
  }, !calm);

  const moving = { position, seconds, width };
  return (
    <Svg width={width} height={HEIGHT}>
      <Strands {...moving} strands={FAINT} side="after" color={tokens['muted-foreground']} opacity={0.3} strokeWidth={1} />
      <Strands {...moving} strands={BOLD} side="after" color={tokens['muted-foreground']} opacity={0.55} strokeWidth={1} />
      <Strands {...moving} strands={FAINT} side="before" color={tokens.primary} opacity={0.5} strokeWidth={1.35} />
      <Strands {...moving} strands={BOLD} side="before" color={tokens.primary} opacity={0.95} strokeWidth={1.35} />
    </Svg>
  );
});

/** What there is of the logo always fills the bubble: one cube, two, then all of it. */
function BubbleLayer({ lines, width, least, color, position }: { lines: readonly LogoLine[]; width: number; least: number; color: string; position: SharedValue<number> }) {
  const props = useAnimatedProps(() => {
    const u = Math.min(1, Math.max(0, position.value));
    const one = 11.5 / CUBE_RADIUS;
    const two = 15 / 96;
    const all = 18.5 / 171.5;
    const scale = u < 0.5 ? one + (two - one) * u * 2 : two + (all - two) * (u * 2 - 1);
    return { d: logoPath(lines, u, scale), strokeWidth: Math.max(width * scale, least) };
  });
  return <AnimatedPath animatedProps={props} fill="none" stroke={color} strokeLinecap="round" strokeLinejoin="round" />;
}

/**
 * v0.46: the AI level, as the desktop's first run shows it. Drag the bubble, tap anywhere on the line,
 * or tap a name; TalkBack changes it with its own up and down.
 */
export function LevelSlider({ level, onChange, label }: { level: MemoCleanup; onChange: (level: MemoCleanup) => void; label: string }) {
  const tokens = useTokens();
  const calm = useReducedMotion();
  const at = MEMO_CLEANUP_OPTIONS.findIndex((o) => o.value === level);
  const [width, setWidth] = useState(0);
  const position = useSharedValue(at / LAST);
  const held = useSharedValue(0);

  const settle = (n: number) => {
    const next = Math.min(LAST, Math.max(0, n));
    position.value = calm ? next / LAST : withSpring(next / LAST, SPRING);
    const picked = MEMO_CLEANUP_OPTIONS[next]?.value;
    if (picked && picked !== level) onChange(picked);
  };
  const along = (x: number) => (width > 2 * PAD ? Math.min(1, Math.max(0, (x - PAD) / (width - 2 * PAD))) : 0);

  const pan = Gesture.Pan()
    // The page scrolls up and down on a small phone, so only a sideways drag is the slider's.
    .activeOffsetX([-6, 6])
    .failOffsetY([-14, 14])
    .runOnJS(true)
    .onStart(() => {
      held.value = withTiming(1, { duration: 120 });
    })
    .onUpdate((e) => {
      const u = along(e.x);
      position.value = u;
      const near = MEMO_CLEANUP_OPTIONS[Math.round(u * LAST)]?.value;
      if (near && near !== level) onChange(near);
    })
    .onFinalize((e, success) => {
      held.value = withTiming(0, { duration: 160 });
      // A touch that became a scroll or a tap ends here too, and must not move anything.
      if (success) settle(Math.round(along(e.x) * LAST));
    });
  const tap = Gesture.Tap()
    .runOnJS(true)
    .onEnd((e, success) => {
      if (success) settle(Math.round(along(e.x) * LAST));
    });

  const bubble = useAnimatedStyle(() => ({
    transform: [
      { translateX: (width - 2 * PAD) * Math.min(1, Math.max(0, position.value)) },
      { scale: 1 + held.value * 0.1 },
    ],
  }));

  return (
    <View>
      <GestureDetector gesture={Gesture.Exclusive(pan, tap)}>
        <View
          style={{ height: HEIGHT }}
          onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
          accessible
          accessibilityRole="adjustable"
          accessibilityLabel={label}
          accessibilityValue={{ text: MEMO_CLEANUP_OPTIONS[at]?.label }}
          accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
          onAccessibilityAction={(e) => settle(at + (e.nativeEvent.actionName === 'increment' ? 1 : -1))}
        >
          {width > 0 ? (
            <>
              <Threads position={position} width={width} />
              <Animated.View
                pointerEvents="none"
                className="absolute left-0 items-center justify-center rounded-full bg-primary"
                style={[{ top: MID - PAD, width: BUBBLE, height: BUBBLE, boxShadow: castShadow(tokens['hairline-bottom'], 1, 16, 4) }, bubble]}
              >
                <Svg width={BUBBLE} height={BUBBLE} viewBox={`${-PAD} ${-PAD} ${BUBBLE} ${BUBBLE}`}>
                  <BubbleLayer lines={LOGO_LAYERS.web} width={MARK_STROKE.web} least={0.55} color={tokens['primary-foreground']} position={position} />
                  <BubbleLayer lines={LOGO_LAYERS.outer} width={MARK_STROKE.outer} least={1.5} color={tokens['primary-foreground']} position={position} />
                  <BubbleLayer lines={LOGO_LAYERS.middle} width={MARK_STROKE.middle} least={1.5} color={tokens['primary-foreground']} position={position} />
                  <BubbleLayer lines={LOGO_LAYERS.rim} width={MARK_STROKE.inner} least={1.3} color={tokens['primary-foreground']} position={position} />
                  <BubbleLayer lines={LOGO_LAYERS.spokes} width={MARK_STROKE.inner} least={1.3} color={tokens['primary-foreground']} position={position} />
                </Svg>
              </Animated.View>
            </>
          ) : null}
        </View>
      </GestureDetector>
      {/* TalkBack has the slider itself; these are the same choice for a finger. */}
      <View className="flex-row" importantForAccessibility="no-hide-descendants">
        {MEMO_CLEANUP_OPTIONS.map((o, i) => (
          <Pressable key={o.value} onPress={() => settle(i)} android_ripple={null} className="h-[40px] flex-1 justify-center">
            <Text
              variant="body"
              className={i === at ? 'font-semibold' : 'text-muted-foreground'}
              style={{ textAlign: i === 0 ? 'left' : i === LAST ? 'right' : 'center' }}
            >
              {o.label}
            </Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}
