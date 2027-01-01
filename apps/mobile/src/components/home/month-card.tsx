// v0.45.1: the month under Home's day row. A dot marks a day with something captured on it.

import { Ionicons } from '@expo/vector-icons';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { FadeInUp, FadeOut } from 'react-native-reanimated';

import { Pressable, View } from '@/tw';
import { Animated } from '@/tw/animated';
import { PressableSurface } from '@/components/ui/pressable-surface';
import { RADIUS } from '@/components/ui/surface';
import { Text } from '@/components/ui/text';
import { getDb } from '@/db';
import { listCreatedAt } from '@/db/queries';
import { useTokens } from '@/hooks/use-tokens';
import { daysOf, monthRange, monthWeeks } from '@/lib/day-view';
import { shiftMonth, WEEKDAY_INITIALS } from '@/lib/timeline-filter';

const CELL_H = 36;

export function MonthCard({ day, today, onDay }: { day: number; today: number; onDay: (day: number) => void }) {
  const tokens = useTokens();
  const [shown, setShown] = useState(() => {
    const d = new Date(day);
    return { year: d.getFullYear(), month: d.getMonth() };
  });
  const { data: captured } = useQuery({
    queryKey: ['capturedDays', shown.year, shown.month],
    queryFn: async () => listCreatedAt(await getDb(), monthRange(shown.year, shown.month)),
  });
  const dots = daysOf(captured ?? []);
  const name = new Date(shown.year, shown.month, 1).toLocaleDateString(
    undefined,
    shown.year === new Date(today).getFullYear() ? { month: 'long' } : { month: 'long', year: 'numeric' },
  );

  return (
    <Animated.View
      entering={FadeInUp.duration(240)}
      exiting={FadeOut.duration(120)}
      style={{
        borderRadius: RADIUS.tile,
        borderCurve: 'continuous',
        backgroundColor: tokens['surface-floating'],
        paddingHorizontal: 14,
        paddingTop: 8,
        paddingBottom: 12,
        marginBottom: 16,
      }}
    >
      <View className="flex-row items-center justify-between" style={{ height: 40, paddingLeft: 9 }}>
        <Text variant="bodyStrong">{name}</Text>
        <View className="flex-row">
          {([-1, 1] as const).map((step) => (
            <PressableSurface
              key={step}
              onPress={() => setShown(shiftMonth(shown.year, shown.month, step))}
              scaleTo={0.85}
              hitSlop={{ top: 4, bottom: 4 }}
              accessibilityLabel={step < 0 ? 'Month before' : 'Month after'}
              className="h-[40px] w-[44px] items-center justify-center"
            >
              <Ionicons name={step < 0 ? 'chevron-back' : 'chevron-forward'} size={17} color={tokens['muted-foreground']} />
            </PressableSurface>
          ))}
        </View>
      </View>

      <View className="flex-row" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        {WEEKDAY_INITIALS.map((initial, i) => (
          <View key={i} className="flex-1 items-center pb-[3px]">
            <Text variant="caption">{initial}</Text>
          </View>
        ))}
      </View>

      {monthWeeks(shown.year, shown.month).map((week, w) => (
        <View key={w} className="flex-row">
          {week.map((cell, i) => {
            if (cell === null) return <View key={i} className="flex-1" style={{ height: CELL_H }} />;
            const selected = cell === day;
            const label = new Date(cell).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
            return (
              <Pressable
                key={i}
                onPress={() => onDay(cell)}
                accessibilityRole="button"
                accessibilityState={{ selected }}
                accessibilityLabel={dots.has(cell) ? `${label}, has captures` : label}
                android_ripple={null}
                className="flex-1 items-center pt-[7px]"
                style={{ height: CELL_H, borderRadius: 13, backgroundColor: selected ? tokens['accent-soft'] : undefined }}
              >
                <Text
                  variant="label"
                  className={selected || cell === today ? 'font-bold text-accent-text' : undefined}
                  style={{ fontVariant: ['tabular-nums'] }}
                >
                  {new Date(cell).getDate()}
                </Text>
                {dots.has(cell) ? (
                  <View className="absolute rounded-full" style={{ bottom: 5, width: 4, height: 4, backgroundColor: tokens['accent-border'] }} />
                ) : null}
              </Pressable>
            );
          })}
        </View>
      ))}
    </Animated.View>
  );
}
