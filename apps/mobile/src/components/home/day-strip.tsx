// v0.45.1: Home's day row: the open day in a pill in the middle, two days on each side. The row slides
// when a neighbour is tapped; the pill opens the month (`month-card.tsx`).

import { Easing, FadeIn, useAnimatedStyle, useDerivedValue, useReducedMotion, withTiming } from 'react-native-reanimated';

import { Pressable, View } from '@/tw';
import { Animated } from '@/tw/animated';
import { PressableSurface } from '@/components/ui/pressable-surface';
import { Text } from '@/components/ui/text';
import { useTokens } from '@/hooks/use-tokens';
import { dayTitle, STRIP_REACH, stripDays, stripPlace } from '@/lib/day-view';

const CELL = 44;
const ROW_H = 50;
const PILL_W = 146;
const PILL_H = 42;
const SLIDE = { duration: 380, easing: Easing.bezier(0.2, 0.85, 0.25, 1) };

function DayCell({ day, offset, onPress }: { day: number; offset: number; onPress: () => void }) {
  const reduceMotion = useReducedMotion();
  const { x, opacity } = stripPlace(offset);
  const at = useDerivedValue(() => (reduceMotion ? x : withTiming(x, SLIDE)), [x, reduceMotion]);
  const seen = useDerivedValue(() => (reduceMotion ? opacity : withTiming(opacity, SLIDE)), [opacity, reduceMotion]);
  const style = useAnimatedStyle(() => ({ opacity: seen.value, transform: [{ translateX: at.value }] }));
  const date = new Date(day);
  const shown = opacity > 0;
  return (
    <Animated.View
      pointerEvents={shown ? 'auto' : 'none'}
      accessibilityElementsHidden={!shown}
      importantForAccessibility={shown ? 'auto' : 'no-hide-descendants'}
      className="absolute"
      style={[{ left: '50%', top: 1, width: CELL, height: 48, marginLeft: -CELL / 2 }, style]}
    >
      <Pressable
        onPress={onPress}
        accessibilityRole="button"
        accessibilityLabel={date.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })}
        android_ripple={null}
        className="flex-1 items-center justify-center"
      >
        <Text variant="caption">{date.toLocaleDateString(undefined, { weekday: 'short' })}</Text>
        <Text variant="body" className="font-medium" style={{ fontVariant: ['tabular-nums'] }}>
          {date.getDate()}
        </Text>
      </Pressable>
    </Animated.View>
  );
}

export function DayStrip({
  day,
  today,
  monthOpen,
  onDay,
  onToggleMonth,
}: {
  day: number;
  today: number;
  monthOpen: boolean;
  onDay: (day: number) => void;
  onToggleMonth: () => void;
}) {
  const tokens = useTokens();
  const title = dayTitle(day, today);
  return (
    <View style={{ height: ROW_H, marginHorizontal: -4, marginBottom: 12, overflow: 'hidden' }}>
      {stripDays(day).map((d, i) => (
        // Keyed by the day, so a day that stays in the row slides to its new place.
        <DayCell key={d} day={d} offset={i - STRIP_REACH} onPress={() => onDay(d)} />
      ))}
      <View pointerEvents="box-none" className="absolute items-center" style={{ left: 0, right: 0, top: 4 }}>
        <PressableSurface
          onPress={onToggleMonth}
          scaleTo={0.95}
          hitSlop={{ top: 4, bottom: 4 }}
          accessibilityLabel={`${title}. ${monthOpen ? 'Close' : 'Open'} the month`}
          className="items-center justify-center"
          style={{
            minWidth: PILL_W,
            height: PILL_H,
            paddingHorizontal: 14,
            borderRadius: PILL_H / 2,
            backgroundColor: monthOpen ? tokens['accent-soft'] : tokens['surface-floating'],
            boxShadow: tokens['shadow-sm'],
          }}
        >
          <Animated.View key={day} entering={FadeIn.duration(220)}>
            <Text variant="heading" className={monthOpen ? 'text-accent-text' : undefined} numberOfLines={1}>
              {title}
            </Text>
          </Animated.View>
        </PressableSurface>
      </View>
    </View>
  );
}
