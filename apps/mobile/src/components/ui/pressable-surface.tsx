// Press feedback for the whole app (ADR-0036).
//
// Before this, the app had almost no press feedback at all: the tab bar set
// `android_ripple={null}`, and exactly one unused component carried an
// `active:opacity-70`. Every row, button and card responded to a tap with
// nothing until the next screen appeared, which on a slow query reads as a
// dropped tap and gets tapped again.
//
// Opacity is the wrong feedback on this palette — fading a warm surface toward a
// near-black ground desaturates it and reads as "disabled", not "pressed". A
// small inward scale reads as physical depression, which is what matches a
// surface system built on light and edges.

import type { ReactNode } from 'react';
import type { StyleProp, ViewStyle } from 'react-native';
import {
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withSpring,
} from 'react-native-reanimated';

import { Animated } from '@/tw/animated';

/** Fast and slightly overdamped. A bouncy press reads as a toy; this should feel
 *  like a key, which means it must be visibly settled before the finger lifts. */
const SPRING = { damping: 20, stiffness: 420, mass: 0.5 } as const;

export interface PressableSurfaceProps {
  onPress?: () => void;
  onLongPress?: () => void;
  delayLongPress?: number;
  disabled?: boolean;
  accessibilityLabel?: string;
  accessibilityRole?: 'button' | 'link' | 'none';
  className?: string;
  style?: StyleProp<ViewStyle>;
  /** How far in the press goes. Default suits a card or row; a small control
   *  wants less travel, because the same ratio on a 32px target is a jump. */
  scaleTo?: number;
  children?: ReactNode;
}

export function PressableSurface({
  onPress,
  onLongPress,
  delayLongPress = 350,
  disabled = false,
  accessibilityLabel,
  accessibilityRole = 'button',
  className,
  style,
  scaleTo = 0.97,
  children,
}: PressableSurfaceProps) {
  const pressed = useSharedValue(0);
  // Reanimated's own hook rather than a hand-rolled AccessibilityInfo listener:
  // it already tracks the OS setting and is safe to read from a worklet.
  const reduceMotion = useReducedMotion();

  // Deliberately NOT wrapped in `useCallback`. Passing `pressed` as a hook
  // dependency and then writing `pressed.value` inside is a React Compiler
  // **error** here (`react-hooks/immutability`: "modifying a value previously
  // passed as an argument to a hook is not allowed"). The compiler is on
  // (`reactCompiler: true`), so it memoizes these for us anyway — the manual
  // wrapper bought nothing and cost a lint failure.
  const onPressIn = () => {
    pressed.value = withSpring(1, SPRING);
  };

  const onPressOut = () => {
    pressed.value = withSpring(0, SPRING);
  };

  const animatedStyle = useAnimatedStyle(() => {
    // Reduce-motion still gets feedback, just not movement — a tap that does
    // nothing visible is an accessibility regression, not an accommodation.
    if (reduceMotion) {
      return { opacity: 1 - pressed.value * 0.25 };
    }
    return { transform: [{ scale: 1 - pressed.value * (1 - scaleTo) }] };
  });

  return (
    // ONE node carries className, the press transform and the touch target.
    //
    // This used to be `<Pressable><Animated.View className={...}>`, and that split
    // silently broke layout: `flex-1` is `flex-basis: 0%`, so on a child of the
    // Pressable's column it zeroed the HEIGHT basis instead of claiming width in
    // the caller's row. The Timeline's cards collapsed to one line and clipped
    // every title away. A layout class must land on the element the caller thinks
    // it is styling — see `tw/animated.tsx`.
    <Animated.Pressable
      onPress={onPress}
      onLongPress={onLongPress}
      delayLongPress={delayLongPress}
      onPressIn={onPressIn}
      onPressOut={onPressOut}
      disabled={disabled}
      accessibilityLabel={accessibilityLabel}
      accessibilityRole={accessibilityRole}
      // The ripple is suppressed deliberately and app-wide: Android's ripple is
      // a stock teal-grey circle that ignores the palette entirely, and it fights
      // the rounded corners of every surface here.
      android_ripple={null}
      className={className}
      style={[style, animatedStyle]}
    >
      {children}
    </Animated.Pressable>
  );
}
