// Segmented control (ADR-0036).
//
// Replaces two hand-rolled pill rows that looked alike and behaved alike but
// shared no code: Browse's Folders/Tags switch and Settings' System/Light/Dark
// switch. Both were a row of `Pressable`s that swapped `bg-primary` for
// `bg-muted`, which is the flat-fill idiom this design drops — and a hard fill
// swap has no way to show that the two options are the *same* control, so it
// reads as two buttons where one happens to be on.
//
// The indicator slides. That is the whole difference: a moving object says these
// options are positions of one thing, and it also gives the eye something to
// follow so the change of state is never missed.

import { useCallback, useState } from 'react';
import {
  useAnimatedStyle,
  useReducedMotion,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import type { LayoutChangeEvent } from 'react-native';

import { Pressable, View } from '@/tw';
import { Animated } from '@/tw/animated';
import { useIsDark } from '@/hooks/use-is-dark';
import { cn } from '@/lib/cn';
import { useTokens } from '@/hooks/use-tokens';
import { castShadow } from '@/lib/color';
import { Text } from './text';
import { RADIUS } from './surface';

const SPRING = { damping: 22, stiffness: 260, mass: 0.7 } as const;

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
}

export interface SegmentedProps<T extends string> {
  options: SegmentedOption<T>[];
  value: T;
  onChange: (value: T) => void;
  className?: string;
}

export function Segmented<T extends string>({
  options,
  value,
  onChange,
  className,
}: SegmentedProps<T>) {
  // Measured rather than assumed: the segments are equal-width, but the track's
  // own width depends on its parent, and reading it during render would be a
  // React Compiler error (impure read). One layout pass, then the indicator is
  // driven off state.
  const [trackWidth, setTrackWidth] = useState(0);
  const reduceMotion = useReducedMotion();
  const tokens = useTokens();
  const isDark = useIsDark();

  const onLayout = useCallback((e: LayoutChangeEvent) => {
    setTrackWidth(e.nativeEvent.layout.width);
  }, []);

  const index = Math.max(
    0,
    options.findIndex((o) => o.value === value),
  );
  // Padding is 3 on each side of the track; the indicator lives inside that.
  const segmentWidth = trackWidth > 0 ? (trackWidth - 6) / options.length : 0;

  const indicatorStyle = useAnimatedStyle(() => {
    const x = segmentWidth * index;
    return {
      width: segmentWidth,
      transform: [
        { translateX: reduceMotion ? withTiming(x, { duration: 0 }) : withSpring(x, SPRING) },
      ],
    };
  });

  return (
    // v0.24.1: the track was `bg-muted` (#222222) and the indicator
    // `bg-surface-floating` (#23211f) — one value step apart, so the whole control
    // read as a single flat shape with no visible selection. A segmented control
    // only works if the track is clearly RECESSED relative to the thing sliding in
    // it, so the track is now the app's darkest ground and the indicator keeps its
    // lit top edge like every other raised object.
    <View
      onLayout={onLayout}
      className={cn('flex-row p-[3px]', isDark ? 'bg-muted' : 'bg-secondary')}
      style={{ borderRadius: RADIUS.pill }}
    >
      {segmentWidth > 0 ? (
        <Animated.View
          className={cn('absolute', isDark ? 'border border-accent-border bg-accent-subtle' : 'bg-surface-floating')}
          style={[
            {
              top: 3,
              left: 3,
              bottom: 3,
              borderRadius: RADIUS.pill,
              ...(isDark ? null : { borderTopWidth: 1, borderColor: tokens['hairline-top'] }),
              // `boxShadow`, never `elevation` (v0.31.32, see `castShadow`): the
              // indicator is a pill.
              boxShadow: castShadow(tokens['hairline-bottom'], 0.4, 6, 1),            },
            indicatorStyle,
          ]}
        />
      ) : null}

      {options.map((option) => {
        const active = option.value === value;
        return (
          <Pressable
            key={option.value}
            onPress={() => {
              onChange(option.value);
            }}
            accessibilityRole="button"
            accessibilityState={{ selected: active }}
            android_ripple={null}
            // v0.30.4: each segment is ~32dp tall; padded vertically to 48dp. Not
            // sideways — the segments touch, so horizontal slop would steal taps
            // from the neighbour.
            hitSlop={{ top: 8, bottom: 8 }}
            className="flex-1 items-center justify-center py-2"
          >
            <Text
              variant="label"
              // The indicator carries the state, so the label only has to stop
              // competing with it — a colour swap as well would be saying the
              // same thing twice and would make the unselected labels look
              // disabled rather than available.
              className={active ? 'text-foreground' : 'text-muted-foreground'}
            >
              {option.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}
