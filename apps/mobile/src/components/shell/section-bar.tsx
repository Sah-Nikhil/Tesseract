// v0.45.1: the top bar every section shares. Search on the left, the three sections in a pill, and
// the account circle on the right (Settings, until it gets its own sheet).
//
// It floats over the pager rather than sitting above it, so each section's own box is the whole
// window. That is what keeps `keyboardVerticalOffset={0}` right (`hooks/use-keyboard-open.ts`): a bar above
// the pager would push every section down by a height the keyboard arithmetic can't see. A section
// starts its content below it with `SectionTop`.

import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { type ReactNode, useSyncExternalStore } from 'react';
import { Easing, useAnimatedStyle, useDerivedValue, useReducedMotion, withSpring, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Pressable, View } from '@/tw';
import { Animated } from '@/tw/animated';
import { TopFade } from '@/components/shell/frame';
import { Bloom } from '@/components/ui/bloom';
import { PressableSurface, hitSlopFor } from '@/components/ui/pressable-surface';
import type { IoniconName } from '@/components/ui/primitives';
import { TesseractMark } from '@/components/ui/tesseract-mark';
import { Text } from '@/components/ui/text';
import { useTokens } from '@/hooks/use-tokens';
import { isBarSmall, setBarSmall, subscribeBarSmall } from '@/lib/bar-small';
import { SECTIONS } from '@/lib/sections';

const BAR_H = 44;
const SEGMENT_W = 66;
const PAD = 4;
const MARK_H = 26;
const SHRINK = { duration: 300, easing: Easing.bezier(0.2, 0.85, 0.25, 1) };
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

function Circle({ icon, label, onPress }: { icon: IoniconName; label: string; onPress: () => void }) {
  const tokens = useTokens();
  return (
    <PressableSurface
      onPress={onPress}
      scaleTo={0.9}
      hitSlop={hitSlopFor(BAR_H)}
      accessibilityLabel={label}
      className="items-center justify-center bg-surface-floating"
      style={{ width: BAR_H, height: BAR_H, borderRadius: BAR_H / 2, boxShadow: tokens['shadow-sm'] }}
    >
      <Ionicons name={icon} size={20} color={tokens.foreground} />
    </PressableSurface>
  );
}

/** One section in the pill. Shrunk, only the open one keeps its width. */
function Segment({
  route,
  label,
  focused,
  small,
  onPress,
}: {
  route: string;
  label: string;
  focused: boolean;
  small: boolean;
  onPress: () => void;
}) {
  const tokens = useTokens();
  const reduceMotion = useReducedMotion();
  const shown = focused || !small;
  const open = useDerivedValue(
    () => (reduceMotion ? (shown ? 1 : 0) : withTiming(shown ? 1 : 0, SHRINK)),
    [shown, reduceMotion],
  );
  const style = useAnimatedStyle(() => ({ width: SEGMENT_W * open.value, opacity: open.value }));
  return (
    <Animated.View
      style={[{ overflow: 'hidden' }, style]}
      pointerEvents={shown ? 'auto' : 'none'}
      accessibilityElementsHidden={!shown}
      importantForAccessibility={shown ? 'auto' : 'no-hide-descendants'}
    >
      <Pressable
        accessibilityRole="tab"
        accessibilityState={{ selected: focused }}
        accessibilityLabel={small ? `${label}. Show the other sections` : label}
        // The pill is 44dp; 2dp above and below make each segment a 48dp target.
        hitSlop={{ top: 2 + PAD, bottom: 2 + PAD }}
        android_ripple={null}
        className="flex-1 items-center justify-center"
        style={{ width: SEGMENT_W }}
        onPress={onPress}
      >
        {route === 'index' ? (
          <TesseractMark size={MARK_H} color={focused ? tokens['accent-text'] : tokens['muted-foreground']} />
        ) : (
          <Text variant="label" className={focused ? 'font-semibold text-accent-text' : 'font-semibold text-muted-foreground'}>
            {label}
          </Text>
        )}
      </Pressable>
    </Animated.View>
  );
}

export function SectionBar({ state, navigation }: SectionBarProps) {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const tokens = useTokens();
  const reduceMotion = useReducedMotion();
  const small = useSyncExternalStore(subscribeBarSmall, isBarSmall, isBarSmall);

  const x = small ? 0 : state.index * SEGMENT_W;
  const at = useDerivedValue(() => (reduceMotion ? x : small ? withTiming(x, SHRINK) : withSpring(x, SPRING)), [x, small, reduceMotion]);
  const scale = useDerivedValue(() => (reduceMotion ? 1 : withTiming(small ? 0.9 : 1, SHRINK)), [small, reduceMotion]);
  const knob = useAnimatedStyle(() => ({ transform: [{ translateX: at.value }] }));
  const pill = useAnimatedStyle(() => ({ transform: [{ scale: scale.value }] }));

  return (
    <>
      <TopFade height={insets.top + 8 + BAR_H + 14} />
      {/* The one light for all three sections. One each would show two during a swipe. */}
      <Bloom />
      <View
        pointerEvents="box-none"
        className="absolute left-0 right-0 flex-row items-center justify-between px-4"
        style={{ top: insets.top + 8, height: BAR_H, zIndex: 2 }}
      >
        <Circle icon="search" onPress={() => router.push('/search')} label="Search" />

        <Animated.View
          accessibilityRole="tablist"
          className="flex-row bg-surface-floating"
          style={[{ height: BAR_H, padding: PAD, borderRadius: BAR_H / 2, boxShadow: tokens['shadow-sm'] }, pill]}
        >
          <Animated.View
            className="absolute bg-accent-soft"
            style={[
              { top: PAD, bottom: PAD, left: PAD, width: SEGMENT_W, borderRadius: BAR_H / 2 - PAD },
              knob,
            ]}
          />
          {state.routes.map((route, index) => (
            <Segment
              key={route.key}
              route={route.name}
              label={SECTIONS.find((s) => s.route === route.name)?.label ?? route.name}
              focused={state.index === index}
              small={small}
              onPress={() => {
                // Shrunk, only the open section is there to tap: it brings the others back.
                if (small) {
                  setBarSmall(false);
                  return;
                }
                const event = navigation.emit({ type: 'tabPress', target: route.key, canPreventDefault: true });
                if (state.index !== index && !event.defaultPrevented) navigation.navigate(route.name);
              }}
            />
          ))}
        </Animated.View>

        <Circle icon="person-outline" onPress={() => router.push('/settings')} label="Settings" />
      </View>
    </>
  );
}
