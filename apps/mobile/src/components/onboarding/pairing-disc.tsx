import { Ionicons } from '@expo/vector-icons';
import RNAnimated, {
  Easing,
  useAnimatedProps,
  useAnimatedStyle,
  useDerivedValue,
  useReducedMotion,
  withRepeat,
  withTiming,
  ZoomIn,
} from 'react-native-reanimated';
import Svg, { Circle } from 'react-native-svg';

import { View } from '@/tw';
import { Animated } from '@/tw/animated';
import { useTokens } from '@/hooks/use-tokens';

const DISC = 108;
const RING = 124;
const R = 59;
const ROUND = 2 * Math.PI * R;
const AnimatedCircle = RNAnimated.createAnimatedComponent(Circle);

/**
 * v0.46: waiting for someone to press Approve, then a check. The wait is a person walking to another
 * machine (ADR-0032's long-poll), so it has to look alive: a still page here is what makes people
 * force-quit halfway through pairing. With Reduce motion on the arc stands still and the words say it.
 */
export function PairingDisc({ connected }: { connected: boolean }) {
  const tokens = useTokens();
  const calm = useReducedMotion();
  const turn = useDerivedValue(
    () => (calm || connected ? 0 : withRepeat(withTiming(1, { duration: 1200, easing: Easing.linear }), -1, false)),
    [calm, connected],
  );
  const arc = useDerivedValue(() => withTiming(connected ? 1 : 0.26, { duration: calm ? 0 : 420, easing: Easing.out(Easing.cubic) }), [connected, calm]);
  const spin = useAnimatedStyle(() => ({ transform: [{ rotate: `${turn.value * 360 - 90}deg` }] }));
  const ring = useAnimatedProps(() => ({ strokeDashoffset: ROUND * (1 - arc.value) }));

  return (
    <View style={{ width: RING, height: RING }} className="items-center justify-center">
      <Animated.View className="absolute" style={spin}>
        <Svg width={RING} height={RING}>
          <AnimatedCircle
            animatedProps={ring}
            cx={RING / 2}
            cy={RING / 2}
            r={R}
            fill="none"
            stroke={tokens.primary}
            strokeWidth={3}
            strokeLinecap="round"
            strokeDasharray={[ROUND, ROUND]}
          />
        </Svg>
      </Animated.View>
      <View
        className="items-center justify-center rounded-full"
        style={{ width: DISC, height: DISC, backgroundColor: connected ? tokens['accent-soft'] : tokens['surface-floating'] }}
      >
        {connected ? (
          <Animated.View key="check" entering={ZoomIn.duration(260)}>
            <Ionicons name="checkmark" size={46} color={tokens['accent-text']} />
          </Animated.View>
        ) : (
          <Ionicons name="desktop-outline" size={38} color={tokens['accent-text']} />
        )}
      </View>
    </View>
  );
}
