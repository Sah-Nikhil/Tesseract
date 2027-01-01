// v0.45.1: the + button and the four choices that slide out from under it, one after another, coming
// out at the bottom and travelling up the arc to their places (the user's mockup, 2026-12-28).
// The geometry is `lib/capture-arc.ts`.

import { Ionicons } from '@expo/vector-icons';
import { useState } from 'react';
import {
  Easing,
  useAnimatedStyle,
  useDerivedValue,
  useReducedMotion,
  withDelay,
  withSpring,
  withTiming,
} from 'react-native-reanimated';

import { Pressable, View } from '@/tw';
import { Animated } from '@/tw/animated';
import { PressableSurface } from '@/components/ui/pressable-surface';
import { Text } from '@/components/ui/text';
import { useTokens } from '@/hooks/use-tokens';
import { castShadow } from '@/lib/color';
import {
  ARC_CHOICES,
  ARC_CLOSE_MS,
  ARC_OUT_MS,
  ARC_STAGGER_MS,
  ARC_SWEEP_MS,
  arcPoint,
  type ArcKey,
} from '@/lib/capture-arc';

export const FAB = 58;
const CHOICE = 50;
/** How long + is held before it records. */
const HOLD_MS = 450;

function ArcChoice({
  choice,
  index,
  open,
  onPress,
}: {
  choice: (typeof ARC_CHOICES)[number];
  index: number;
  open: boolean;
  onPress: () => void;
}) {
  const tokens = useTokens();
  const reduceMotion = useReducedMotion();
  const [pressed, setPressed] = useState(false);

  const out = useDerivedValue(() => {
    if (reduceMotion) return open ? 1 : 0;
    return open
      ? withDelay(index * ARC_STAGGER_MS, withTiming(1, { duration: ARC_OUT_MS, easing: Easing.out(Easing.quad) }))
      : withTiming(0, { duration: ARC_CLOSE_MS, easing: Easing.in(Easing.quad) });
  }, [open, index, reduceMotion]);
  const swept = useDerivedValue(() => {
    if (reduceMotion) return open ? 1 : 0;
    return open
      ? withDelay(index * ARC_STAGGER_MS, withTiming(1, { duration: ARC_SWEEP_MS, easing: Easing.bezier(0.25, 0.9, 0.3, 1) }))
      : withTiming(0, { duration: ARC_CLOSE_MS, easing: Easing.in(Easing.quad) });
  }, [open, index, reduceMotion]);

  const style = useAnimatedStyle(() => {
    const p = arcPoint(choice.angle, out.value, swept.value);
    return {
      // Hidden the moment it is back under the button, so nothing shows round its edge.
      opacity: out.value > 0.02 ? 1 : 0,
      transform: [{ translateX: p.x }, { translateY: p.y }],
    };
  });

  return (
    <Animated.View
      pointerEvents={open ? 'auto' : 'none'}
      className="absolute items-center justify-center"
      style={[{ left: (FAB - CHOICE) / 2, top: (FAB - CHOICE) / 2, width: CHOICE, height: CHOICE }, style]}
    >
      {/* The icons speak for themselves; the name shows only under the finger. */}
      {pressed ? (
        <View pointerEvents="none" className="absolute items-center" style={{ bottom: CHOICE + 8, width: 120 }}>
          <View className="rounded-full bg-foreground px-3 py-1.5">
            <Text variant="label" className="text-background">
              {choice.label}
            </Text>
          </View>
        </View>
      ) : null}
      <Pressable
        onPress={onPress}
        onPressIn={() => setPressed(true)}
        onPressOut={() => setPressed(false)}
        accessibilityRole="button"
        accessibilityLabel={choice.label}
        android_ripple={null}
        className={`items-center justify-center border border-hairline-top ${pressed ? 'bg-accent-soft' : 'bg-surface-floating'}`}
        style={{
          width: CHOICE,
          height: CHOICE,
          borderRadius: CHOICE / 2,
          boxShadow: castShadow(tokens['hairline-bottom'], 0.5, 18, 4),
        }}
      >
        <Ionicons name={choice.icon} size={23} color={tokens.primary} />
      </Pressable>
    </Animated.View>
  );
}

export function CaptureArc({
  open,
  onToggle,
  onChoose,
  onHold,
}: {
  open: boolean;
  onToggle: () => void;
  onChoose: (key: ArcKey) => void;
  /** Holding + while it is closed. */
  onHold: () => void;
}) {
  const tokens = useTokens();
  const reduceMotion = useReducedMotion();
  const turn = useDerivedValue(
    () => (reduceMotion ? (open ? 45 : 0) : withSpring(open ? 45 : 0, { damping: 18, stiffness: 240 })),
    [open, reduceMotion],
  );
  const icon = useAnimatedStyle(() => ({ transform: [{ rotate: `${turn.value}deg` }] }));

  return (
    <View pointerEvents="box-none" style={{ width: FAB, height: FAB }}>
      <View
        pointerEvents="box-none"
        style={{ width: FAB, height: FAB, position: 'absolute' }}
        accessibilityElementsHidden={!open}
        importantForAccessibility={open ? 'auto' : 'no-hide-descendants'}
      >
        {ARC_CHOICES.map((choice, i) => (
          <ArcChoice key={choice.key} choice={choice} index={i} open={open} onPress={() => onChoose(choice.key)} />
        ))}
      </View>
      {/* After the choices, so they come out from under it. */}
      <PressableSurface
        onPress={onToggle}
        onLongPress={open ? undefined : onHold}
        delayLongPress={HOLD_MS}
        scaleTo={0.92}
        accessibilityLabel={open ? 'Close' : 'Capture. Hold to record a voice memo'}
        className="items-center justify-center bg-primary"
        style={{
          width: FAB,
          height: FAB,
          borderRadius: FAB / 2,
          boxShadow: castShadow(tokens['hairline-bottom'], 0.5, 22, 5),
        }}
      >
        <Animated.View style={icon}>
          <Ionicons name="add" size={30} color={tokens['primary-foreground']} />
        </Animated.View>
      </PressableSurface>
    </View>
  );
}
