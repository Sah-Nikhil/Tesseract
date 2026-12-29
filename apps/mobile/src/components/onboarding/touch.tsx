import { useAnimatedStyle, useDerivedValue, withTiming } from 'react-native-reanimated';

import { Animated } from '@/tw/animated';
import { useTokens } from '@/hooks/use-tokens';
import { withAlpha } from '@/lib/color';

const RING = 44;

/** v0.46: where a demo is touching: a ring that settles on what it is about to press. `drag` is how far
 *  it then moves sideways, for a swipe. */
export function TouchRing({ on, drag = 0 }: { on: boolean; drag?: number }) {
  const tokens = useTokens();
  const there = useDerivedValue(() => withTiming(on ? 1 : 0, { duration: 180 }), [on]);
  const along = useDerivedValue(() => withTiming(drag, { duration: drag === 0 ? 0 : 520 }), [drag]);
  const style = useAnimatedStyle(() => ({ opacity: there.value, transform: [{ translateX: along.value }, { scale: 1.5 - there.value * 0.5 }] }));
  return (
    <Animated.View
      pointerEvents="none"
      className="rounded-full"
      style={[
        { width: RING, height: RING, backgroundColor: withAlpha(tokens.foreground, 0.22), borderWidth: 1.5, borderColor: withAlpha(tokens.foreground, 0.42) },
        style,
      ]}
    />
  );
}
