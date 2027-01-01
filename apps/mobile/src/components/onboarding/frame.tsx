import type { ReactNode } from 'react';
import { Ionicons } from '@expo/vector-icons';
import { useAnimatedStyle, useDerivedValue, useReducedMotion, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { View } from '@/tw';
import { Animated } from '@/tw/animated';
import { Bloom } from '@/components/ui/bloom';
import { PressableSurface } from '@/components/ui/pressable-surface';
import { Text } from '@/components/ui/text';
import { useTokens } from '@/hooks/use-tokens';
import { ONBOARDING_STEPS, placeProgress, type OnboardingPlace } from '@/lib/onboarding';

const DOT = 7;
const DOT_ON = 34;

/** One dot per step. The current one is a short bar, which the tour fills part by part. */
function StepDot({ state, fill }: { state: 'done' | 'on' | 'ahead'; fill: number }) {
  const tokens = useTokens();
  const reduceMotion = useReducedMotion();
  const duration = reduceMotion ? 0 : 320;
  const width = useDerivedValue(() => withTiming(state === 'on' ? DOT_ON : DOT, { duration }), [state, duration]);
  const filled = useDerivedValue(() => withTiming(state === 'on' ? fill : 0, { duration }), [state, fill, duration]);
  const bar = useAnimatedStyle(() => ({ width: width.value }));
  const inside = useAnimatedStyle(() => ({ width: filled.value * DOT_ON }));
  return (
    <Animated.View style={[{ height: DOT, borderRadius: DOT, overflow: 'hidden', backgroundColor: state === 'done' ? tokens['accent-border'] : tokens.input }, bar]}>
      <Animated.View style={[{ height: DOT, borderRadius: DOT, backgroundColor: tokens.primary }, inside]} />
    </Animated.View>
  );
}

export function StepDots({ place }: { place: OnboardingPlace }) {
  const { index, fill } = placeProgress(place);
  return (
    <View
      className="flex-row items-center gap-[7px]"
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={`Step ${index + 1} of ${ONBOARDING_STEPS.length}`}
    >
      {ONBOARDING_STEPS.map((step, i) => (
        <StepDot key={step} state={i < index ? 'done' : i === index ? 'on' : 'ahead'} fill={fill} />
      ))}
    </View>
  );
}

export interface OnboardingFrameProps {
  /** Left out on the tour's replay, which is not part of the five steps. */
  place?: OnboardingPlace;
  onBack?: () => void;
  /** The quiet way past this page, at the top right ("Skip tour", "Not now"). */
  aside?: { label: string; onPress: () => void };
  title?: string;
  /** Beside the title (Play again). */
  titleRight?: ReactNode;
  footer?: ReactNode;
  children?: ReactNode;
}

/** v0.46: the frame of every onboarding page. Back, the dots and the button sit in the same place on
 *  each one, so only what is between them changes. */
export function OnboardingFrame({ place, onBack, aside, title, titleRight, footer, children }: OnboardingFrameProps) {
  const insets = useSafeAreaInsets();
  const tokens = useTokens();
  return (
    <View className="flex-1 bg-background px-5" style={{ paddingTop: insets.top + 4, paddingBottom: insets.bottom + 18 }}>
      <Bloom />
      <View className="h-[48px] flex-row items-center">
        <View className="flex-1 items-start">
          {onBack ? (
            <PressableSurface onPress={onBack} accessibilityLabel="Go back" scaleTo={0.9} className="-ml-[12px] h-[48px] w-[48px] items-center justify-center">
              <Ionicons name="chevron-back" size={22} color={tokens.foreground} />
            </PressableSurface>
          ) : null}
        </View>
        {place ? <StepDots place={place} /> : null}
        <View className="flex-1 items-end">
          {aside ? (
            <PressableSurface onPress={aside.onPress} scaleTo={0.95} className="h-[48px] justify-center pl-3">
              <Text variant="label" className="text-muted-foreground">
                {aside.label}
              </Text>
            </PressableSurface>
          ) : null}
        </View>
      </View>
      {title ? (
        <View className="mb-[14px] mt-[6px] min-h-[44px] flex-row items-center justify-between">
          <Text variant="headline" className="flex-1" accessibilityRole="header">
            {title}
          </Text>
          {titleRight}
        </View>
      ) : null}
      <View className="min-h-0 flex-1">{children}</View>
      {footer ? <View className="pt-[14px]">{footer}</View> : null}
    </View>
  );
}
