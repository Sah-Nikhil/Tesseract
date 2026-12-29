// v0.45.1 (user, 2026-12-29): "Days you captured something", under the day's captures: the desktop
// Timeline's dot calendar laid on its side. One dot a day, stronger the more it holds; a tap opens that day,
// and older weeks are to the left.

import { useQuery } from '@tanstack/react-query';
import { memo } from 'react';
import { FlatList, PixelRatio, useWindowDimensions } from 'react-native';
import { dotStep } from '@tesseract/shared';

import { Pressable, View } from '@/tw';
import { ListLabel } from '@/components/shell/list-label';
import { GUTTER } from '@/components/shell/vault-views';
import { Text } from '@/components/ui/text';
import { getDb } from '@/db';
import { listCreatedAt } from '@/db/queries';
import { useTokens } from '@/hooks/use-tokens';
import { capturedWeeks, dayAt, gridSizes, WEEKS_SHOWN, type CapturedWeek, type GridSizes } from '@/lib/captured-days';
import { withAlpha } from '@/lib/color';
import { daysBetween } from '@/lib/day-view';

const MONTH_H = PixelRatio.roundToNearestPixel(20);
/** How strong each step of `dotStep` is, as on the desktop. */
const STRENGTH = [0.32, 0.55, 0.78, 1];

const Week = memo(function Week({ week, newest, busiest, pitch, dot, ring: ringWidth, today, selected, onDay }: GridSizes & {
  week: CapturedWeek;
  /** At the right edge, where a month's name has to run the other way. */
  newest: boolean;
  busiest: number;
  /** Which of its days is today or the open one, if any: 0 is Monday. */
  today: number | null;
  selected: number | null;
  onDay: (day: number) => void;
}) {
  const tokens = useTokens();
  return (
    <Pressable
      // One target a week, which works out the day itself: 112 of them would be slow to draw.
      onPress={(e) => {
        const day = dayAt(week, e.nativeEvent.locationY, MONTH_H, pitch);
        if (day !== null) onDay(day);
      }}
      android_ripple={null}
      style={{ width: pitch, height: MONTH_H + 7 * pitch }}
    >
      <View pointerEvents="none" style={{ height: MONTH_H }}>
        {week.month ? (
          // Wider than its column, over the empty space beside it.
          <View className="absolute" style={{ [newest ? 'right' : 'left']: (pitch - dot) / 2, width: pitch * 3 }}>
            <Text variant="caption" numberOfLines={1} style={{ textAlign: newest ? 'right' : 'left' }}>
              {week.month}
            </Text>
          </View>
        ) : null}
      </View>
      {week.counts.map((n, i) => {
        if (n === null) return null;
        const step = dotStep(n, busiest);
        const ring = i === today ? tokens.foreground : i === selected ? tokens.primary : null;
        return (
          <View
            key={i}
            pointerEvents="none"
            className="items-center justify-center"
            style={{ width: pitch, height: pitch, borderRadius: pitch / 2, borderWidth: ring ? ringWidth : 0, borderColor: ring ?? undefined }}
          >
            <View
              style={{
                width: dot,
                height: dot,
                borderRadius: dot / 2,
                backgroundColor: step === 0 ? withAlpha(tokens.foreground, 0.1) : withAlpha(tokens.primary, STRENGTH[step - 1]!),
              }}
            />
          </View>
        );
      })}
    </Pressable>
  );
});

/** Which day of `week` this is, or null when it is in another one. */
function within(week: CapturedWeek, day: number): number | null {
  const at = daysBetween(week.start, day);
  return at >= 0 && at < 7 ? at : null;
}

export function CapturedDays({ day, today, onDay }: { day: number; today: number; onDay: (day: number) => void }) {
  const { width, scale } = useWindowDimensions();
  const sizes = gridSizes(width - 2 * GUTTER, scale);
  const { pitch } = sizes;
  const { data: createdAts } = useQuery({
    // Under the month card's key, so whatever refreshes its dots refreshes these.
    queryKey: ['capturedDays', 'all'],
    queryFn: async () => listCreatedAt(await getDb(), { from: 0, to: Number.MAX_SAFE_INTEGER }),
  });
  if (!createdAts) return null;
  const { weeks, busiest } = capturedWeeks(createdAts, today);
  const recent = weeks.slice(0, WEEKS_SHOWN).flatMap((w) => w.counts).filter((n) => n !== null);

  return (
    <View
      // The month under the date says the same day by day, in words; this is the picture of it.
      accessible
      accessibilityLabel={`Days you captured something: ${recent.filter((n) => n > 0).length} of the last ${recent.length}. Open the month to choose a day.`}
      style={{ marginTop: 14 }}
    >
      <ListLabel>Days you captured something</ListLabel>
      <FlatList
        horizontal
        inverted
        data={weeks}
        keyExtractor={(w) => String(w.start)}
        renderItem={({ item, index }) => (
          <Week week={item} newest={index < 2} busiest={busiest} {...sizes} today={within(item, today)} selected={within(item, day)} onDay={onDay} />
        )}
        getItemLayout={(_, index) => ({ length: pitch, offset: pitch * index, index })}
        initialNumToRender={WEEKS_SHOWN}
        // Two screens of older weeks ready, not ten.
        windowSize={5}
        showsHorizontalScrollIndicator={false}
        style={{ height: MONTH_H + 7 * pitch }}
      />
    </View>
  );
}
