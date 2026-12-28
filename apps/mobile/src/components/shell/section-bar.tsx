// v0.45.1: the top bar every section shares. Search on the left, the three sections in a pill, and
// the account circle on the right (Settings, until it gets its own sheet).
//
// It floats over the pager rather than sitting above it, so each section's own box is the whole
// window. That is what keeps `keyboardVerticalOffset={0}` right (`hooks/use-keyboard-open.ts`): a bar above
// the pager would push every section down by a height the keyboard arithmetic can't see. A section
// starts its content below it with `SectionTop`.

import { useRouter } from 'expo-router';
import type { ReactNode } from 'react';
import { useAnimatedStyle, useReducedMotion, withSpring, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Pressable, View } from '@/tw';
import { Animated } from '@/tw/animated';
import { IconButton } from '@/components/ui/primitives';
import { TesseractMark } from '@/components/ui/tesseract-mark';
import { Text } from '@/components/ui/text';
import { useTokens } from '@/hooks/use-tokens';
import { SECTIONS } from '@/lib/sections';

const BAR_H = 44;
const SEGMENT_W = 66;
const PAD = 4;
const MARK_H = 26;
const SPRING = { damping: 22, stiffness: 240, mass: 0.8 } as const;

/** Where a section's content starts: below the status bar and the floating bar. */
export function useSectionTop(): number {
  return useSafeAreaInsets().top + 8 + BAR_H + 12;
}

/** The space under the floating bar, with a view's own controls on its last line. */
export function SectionTop({ children }: { children?: ReactNode }) {
  const top = useSectionTop();
  return (
    <View style={{ paddingTop: top }}>
      {children ? (
        <View className="flex-row items-center justify-end gap-2 px-4 pb-2">{children}</View>
      ) : null}
    </View>
  );
}

export interface SectionBarProps {
  state: { index: number; routes: { key: string; name: string }[] };
  navigation: {
    emit: (event: { type: 'tabPress'; target: string; canPreventDefault: true }) => {
      defaultPrevented: boolean;
    };
    navigate: (name: string) => void;
  };
}

export function SectionBar({ state, navigation }: SectionBarProps) {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const tokens = useTokens();
  const reduceMotion = useReducedMotion();

  const knob = useAnimatedStyle(() => {
    const x = state.index * SEGMENT_W;
    return { transform: [{ translateX: reduceMotion ? withTiming(x, { duration: 0 }) : withSpring(x, SPRING) }] };
  });

  return (
    <View
      pointerEvents="box-none"
      className="absolute left-0 right-0 flex-row items-center justify-between px-4"
      style={{ top: insets.top + 8, height: BAR_H }}
    >
      <IconButton icon="search" onPress={() => router.push('/search')} accessibilityLabel="Search" />

      <View
        accessibilityRole="tablist"
        className="flex-row border border-hairline-top bg-surface-floating"
        style={{ height: BAR_H, padding: PAD - 1, borderRadius: BAR_H / 2 }}
      >
        <Animated.View
          className="absolute bg-accent-subtle"
          style={[
            { top: PAD - 1, bottom: PAD - 1, left: PAD - 1, width: SEGMENT_W, borderRadius: BAR_H / 2 - PAD },
            knob,
          ]}
        />
        {state.routes.map((route, index) => {
          const focused = state.index === index;
          const label = SECTIONS.find((s) => s.route === route.name)?.label ?? route.name;
          return (
            <Pressable
              key={route.key}
              accessibilityRole="tab"
              accessibilityState={{ selected: focused }}
              accessibilityLabel={label}
              // The pill is 44dp; 2dp above and below make each segment a 48dp target.
              hitSlop={{ top: 2 + PAD, bottom: 2 + PAD }}
              android_ripple={null}
              className="items-center justify-center"
              style={{ width: SEGMENT_W }}
              onPress={() => {
                const event = navigation.emit({ type: 'tabPress', target: route.key, canPreventDefault: true });
                if (!focused && !event.defaultPrevented) navigation.navigate(route.name);
              }}
            >
              {route.name === 'index' ? (
                <TesseractMark size={MARK_H} color={focused ? tokens.primary : tokens['muted-foreground']} />
              ) : (
                <Text variant="label" className={focused ? 'text-primary' : 'text-muted-foreground'}>
                  {label}
                </Text>
              )}
            </Pressable>
          );
        })}
      </View>

      <IconButton icon="person-outline" onPress={() => router.push('/settings')} accessibilityLabel="Settings" />
    </View>
  );
}
