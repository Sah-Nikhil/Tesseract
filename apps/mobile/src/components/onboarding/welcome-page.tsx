import { useWindowDimensions } from 'react-native';
import {
  Easing,
  useAnimatedStyle,
  useDerivedValue,
  useReducedMotion,
  withDelay,
  withSequence,
  withTiming,
} from 'react-native-reanimated';

import { View } from '@/tw';
import { Animated } from '@/tw/animated';
import { Button } from '@/components/ui/button';
import { Text } from '@/components/ui/text';
import { MARK_DP } from '@/components/ui/tesseract-mark';
import { useTokens } from '@/hooks/use-tokens';
import { useLaunched } from '@/lib/onboarding-store';
import { OnboardingFrame } from './frame';
import { GrowingLogo } from './logo';

const HOLD = 260;
const FOLD = 800;
const REST = 200;
const BUILD = 2600;
/** How far above the middle the logo comes to rest, to leave room for the name. */
const LIFT = 96;

/**
 * v0.46: the first page. The splash leaves the whole logo in the middle of the screen, so this page
 * starts from that same frame: the logo folds into its smallest cube, rises, and builds itself again.
 *
 * Continue works from the first frame, and with Reduce motion on the logo is simply there.
 */
export function WelcomePage({ onNext }: { onNext: () => void }) {
  const tokens = useTokens();
  const calm = useReducedMotion();
  const launched = useLaunched();
  const { height } = useWindowDimensions();
  const moving = launched && !calm;
  const lift = Math.min(LIFT, height * 0.13);

  const progress = useDerivedValue<number>(
    () =>
      moving
        ? withSequence(
            withDelay(HOLD, withTiming(0, { duration: FOLD, easing: Easing.inOut(Easing.quad) })),
            withDelay(REST, withTiming(1, { duration: BUILD, easing: Easing.linear })),
          )
        : 1,
    [moving],
  );
  const raised = useDerivedValue<number>(
    () => (moving ? withDelay(HOLD, withTiming(1, { duration: FOLD + REST, easing: Easing.inOut(Easing.quad) })) : calm ? 1 : 0),
    [moving, calm],
  );
  const named = useDerivedValue<number>(
    () => (moving ? withDelay(HOLD + FOLD + REST + BUILD * 0.72, withTiming(1, { duration: 620, easing: Easing.out(Easing.quad) })) : calm ? 1 : 0),
    [moving, calm],
  );
  const logo = useAnimatedStyle(() => ({ transform: [{ translateY: -lift * raised.value }] }));
  const name = useAnimatedStyle(() => ({ opacity: named.value, transform: [{ translateY: (1 - named.value) * 10 }] }));

  return (
    <View className="flex-1 bg-background">
      <OnboardingFrame footer={<Button label="Continue" variant="lead" size="lg" block onPress={onNext} />} />
      {/* Centred on the whole screen, not on what the frame leaves, because the splash's mark is. */}
      <View pointerEvents="none" className="absolute inset-0 items-center justify-center">
        <Animated.View style={[{ width: MARK_DP, height: MARK_DP }, logo]} accessible accessibilityRole="image" accessibilityLabel="Tesseract">
          <GrowingLogo progress={progress} size={MARK_DP} color={tokens.primary} />
        </Animated.View>
        <Animated.View className="absolute left-0 right-0 items-center px-8" style={[{ top: '50%', marginTop: MARK_DP / 2 - lift + 36 }, name]}>
          <Text variant="display" className="text-center" accessibilityRole="header">
            Welcome to{'\n'}Tesseract
          </Text>
        </Animated.View>
      </View>
    </View>
  );
}
