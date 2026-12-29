// v0.45.1: Home's day row. The pill stays in the middle and the days move through it, under a finger or
// after a tap (the user's video, 2026-12-29): a day slides in under the pill's edge, its full date comes
// in on that side while the last one leaves, and letting go snaps to a day. The pill opens the month
// (`month-card.tsx`), and a double tap on it goes back to today. A drag here belongs to the row; anywhere else on Home it changes the section.
//
// Everything is drawn from one number, `at`: which day is in the middle, counted from the day the row
// was first shown, and anything in between while it moves. The places are `lib/day-view.ts`.

import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import {
  runOnJS,
  useAnimatedReaction,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withSpring,
  type SharedValue,
} from 'react-native-reanimated';

import { Pressable, View } from '@/tw';
import { Animated } from '@/tw/animated';
import { PressableSurface } from '@/components/ui/pressable-surface';
import { Text } from '@/components/ui/text';
import { useTokens } from '@/hooks/use-tokens';
import { daysBetween, dayTitle, DRAG_PER_DAY, pillPlace, restingDay, STRIP_REACH, stripPlace } from '@/lib/day-view';
import { addDays } from '@/lib/timeline-filter';

const CELL = 44;
const ROW_H = 50;
const PILL_W = 146;
const PILL_H = 42;
/** How soon the second tap of a double tap comes. */
const DOUBLE_MS = 260;
const BACK_TO_TODAY = [{ name: 'today', label: 'Go to today' }];
const SNAP = { damping: 24, stiffness: 230, mass: 0.8 } as const;

/** A small day beside the pill. */
function DayCell({ day, index, at, reachable, onPress }: {
  day: number;
  index: number;
  at: SharedValue<number>;
  reachable: boolean;
  onPress: () => void;
}) {
  const style = useAnimatedStyle(() => {
    const { x, opacity } = stripPlace(index - at.value);
    return { opacity, transform: [{ translateX: x }] };
  });
  const date = new Date(day);
  return (
    <Animated.View
      pointerEvents={reachable ? 'auto' : 'none'}
      accessibilityElementsHidden={!reachable}
      importantForAccessibility={reachable ? 'auto' : 'no-hide-descendants'}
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

/** A day's full date inside the pill. */
function PillDate({ title, index, at, warm }: { title: string; index: number; at: SharedValue<number>; warm: boolean }) {
  const style = useAnimatedStyle(() => {
    const { x, opacity } = pillPlace(index - at.value);
    return { opacity, transform: [{ translateX: x }] };
  });
  return (
    <Animated.View className="absolute inset-0 items-center justify-center" style={style}>
      <Text variant="heading" className={warm ? 'text-accent-text' : undefined} numberOfLines={1}>
        {title}
      </Text>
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
  const reduceMotion = useReducedMotion();
  const [first] = useState(day);
  const index = daysBetween(first, day);
  const at = useSharedValue(index);
  const grabbed = useSharedValue(0);
  /** The day nearest the middle now, which decides what is drawn. */
  const [middle, setMiddle] = useState(index);

  useAnimatedReaction(
    () => Math.round(at.value),
    (now, before) => {
      if (now !== before) runOnJS(setMiddle)(now);
    },
  );

  // The day changed from outside: a tap, the month, midnight. A far one comes in from the side it is on
  // instead of running past every day between.
  const moveTo = useEffectEvent((target: number) => {
    const from = at.get();
    if (reduceMotion) {
      at.set(target);
      return;
    }
    if (Math.abs(target - from) > 3) at.set(target - Math.sign(target - from) * 1.5);
    at.set(withSpring(target, SNAP));
  });
  useEffect(() => moveTo(index), [index]);

  const settle = (target: number) => onDay(addDays(first, target));

  const waiting = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stopWaiting = () => {
    if (waiting.current) clearTimeout(waiting.current);
    waiting.current = null;
  };
  useEffect(() => stopWaiting, []);
  const tapPill = () => {
    if (waiting.current) {
      stopWaiting();
      onDay(today);
      return;
    }
    // On today there is nowhere to go back to, so nothing to wait for.
    if (day === today) {
      onToggleMonth();
      return;
    }
    // Closing needs no wait, opening does, or the month would flash up on the way to today.
    if (monthOpen) onToggleMonth();
    waiting.current = setTimeout(() => {
      waiting.current = null;
      if (!monthOpen) onToggleMonth();
    }, DOUBLE_MS);
  };
  const drag = Gesture.Pan()
    // Sooner than the pager's own 16 dp, so the row wins a drag that starts on it.
    .activeOffsetX([-8, 8])
    // Wide, because a quick diagonal start would otherwise be given up and change the section.
    .failOffsetY([-26, 26])
    .onStart(() => {
      grabbed.set(at.get());
    })
    .onUpdate((e) => {
      at.set(grabbed.get() - e.translationX / DRAG_PER_DAY);
    })
    .onEnd((e, letGo) => {
      // Taken away rather than let go (a call, a notification shade): back to where it was.
      if (!letGo) {
        at.set(withSpring(Math.round(grabbed.get()), SNAP));
        return;
      }
      const target = restingDay(Math.round(grabbed.get()), at.get(), -e.velocityX / DRAG_PER_DAY);
      at.set(reduceMotion ? target : withSpring(target, SNAP));
      runOnJS(settle)(target);
    });

  const drawn = Array.from({ length: STRIP_REACH * 2 + 1 }, (_, i) => middle + i - STRIP_REACH);
  return (
    <GestureDetector gesture={drag}>
      <View collapsable={false} style={{ height: ROW_H, marginHorizontal: -4, marginBottom: 12, overflow: 'hidden' }}>
        {drawn.map((i) => (
          <DayCell
            key={i}
            day={addDays(first, i)}
            index={i}
            at={at}
            reachable={i !== middle && Math.abs(i - middle) <= 2}
            onPress={() => settle(i)}
          />
        ))}
        <View pointerEvents="box-none" className="absolute items-center" style={{ left: 0, right: 0, top: 4 }}>
          <PressableSurface
            onPress={tapPill}
            accessibilityActions={day === today ? undefined : BACK_TO_TODAY}
            onAccessibilityAction={() => onDay(today)}
            scaleTo={0.95}
            hitSlop={{ top: 4, bottom: 4 }}
            accessibilityLabel={`${dayTitle(day, today)}. ${monthOpen ? 'Close' : 'Open'} the month`}
            style={{
              width: PILL_W,
              height: PILL_H,
              borderRadius: PILL_H / 2,
              overflow: 'hidden',
              backgroundColor: monthOpen ? tokens['accent-soft'] : tokens['surface-floating'],
              boxShadow: tokens['shadow-sm'],
            }}
          >
            {[middle - 1, middle, middle + 1].map((i) => (
              <PillDate key={i} title={dayTitle(addDays(first, i), today)} index={i} at={at} warm={monthOpen} />
            ))}
          </PressableSurface>
        </View>
      </View>
    </GestureDetector>
  );
}
