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
    <View
      onLayout={onLayout}
      className="flex-row bg-muted p-[3px]"
      style={{ borderRadius: RADIUS.pill }}
    >
      {segmentWidth > 0 ? (
        <Animated.View
          className="absolute bg-surface-floating"
          style={[
            {
              top: 3,
              left: 3,
              bottom: 3,
              borderRadius: RADIUS.pill,
            },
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
