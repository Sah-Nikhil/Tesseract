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
import type { AccessibilityActionInfo, Insets, StyleProp, ViewStyle } from 'react-native';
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

/** Android's minimum touch target, in dp (Material: 48dp). */
export const MIN_TARGET_DP = 48;

/** The `hitSlop` that pads a `size`dp control's hit area out to `MIN_TARGET_DP`
 *  without changing what is drawn.
 *
 *  v0.30.4: every round icon button in the app was written `h-9 w-9` on the belief
 *  that it is 36px. NativeWind resolves 1rem to **14px** here, so it was 31.5dp —
 *  measured on the phone's UI tree, the Stream's Settings button is 74px at 2.34x —
 *  and 16dp short of Material's minimum. Sizes are now written in px (`h-[36px]`)
 *  so the number in the class is the number on screen, and this closes the gap. */
export function hitSlopFor(size: number): number {
  return Math.max(0, Math.ceil((MIN_TARGET_DP - size) / 2));
}

export interface PressableSurfaceProps {
  onPress?: () => void;
  onLongPress?: () => void;
  delayLongPress?: number;
  disabled?: boolean;
  accessibilityLabel?: string;
  accessibilityRole?: 'button' | 'link' | 'none';
  /** What a screen reader offers besides the tap, all handled by the one callback. */
  accessibilityActions?: AccessibilityActionInfo[];
  onAccessibilityAction?: () => void;
  className?: string;
  style?: StyleProp<ViewStyle>;
  /** How far in the press goes. Default suits a card or row; a small control
   *  wants less travel, because the same ratio on a 32px target is a jump. */
  scaleTo?: number;
  /** Extra touch area around the drawn control, in dp. Use `hitSlopFor(size)` for a
   *  square control; pass insets to pad one axis only (a row of pills must not
   *  have their hit areas overlap sideways). */
  hitSlop?: number | Insets;
  children?: ReactNode;
}

export function PressableSurface({
  onPress,
  onLongPress,
  delayLongPress = 350,
  disabled = false,
  accessibilityLabel,
  accessibilityRole = 'button',
  accessibilityActions,
  onAccessibilityAction,
  className,
  style,
  scaleTo = 0.97,
  hitSlop,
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
      accessibilityActions={accessibilityActions}
      onAccessibilityAction={onAccessibilityAction}
      // The ripple is suppressed deliberately and app-wide: Android's ripple is
      // a stock teal-grey circle that ignores the palette entirely, and it fights
      // the rounded corners of every surface here.
      android_ripple={null}
      hitSlop={hitSlop}
      className={className}
      style={[style, animatedStyle]}
    >
      {children}
    </Animated.Pressable>
  );
}
