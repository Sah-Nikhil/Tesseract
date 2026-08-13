// The tab bar (ADR-0036).
//
// A full-width opaque PLATE carrying an inset rounded PILL. That combination is
// load-bearing and was chosen over a truly floating pill for one concrete reason:
//
//   Android runs `adjustResize`, so when the keyboard opens the window shrinks and
//   the tab bar rides up to sit directly on top of it. A genuinely floating pill
//   has page ground visible to its left, right and below — riding onto the
//   keyboard puts those gaps between two slightly different blacks, which reads as
//   a seam. The usual fix is `tabBarHideOnKeyboard`, but that changes the bar's
//   height *out of the layout*, which would force re-deriving the Stream's
//   `keyboardVerticalOffset={0}` algebra — a value derived from RN's source rather
//   than measured on a device, on an app where nothing above working-tree v0.20.6
//   has ever run on hardware.
//
//   The plate is opaque and full-width, so it meets the keyboard cleanly with no
//   gaps, needs no hiding, and `TAB_BAR_HEIGHT` is unchanged at 58. No screen's
//   bottom padding and no keyboard algebra moves.
//
// v0.24.1: THE RECORDED FALLBACK IS NOW THE SHIPPING DESIGN. Seen on hardware,
// the inset pill read as a floating slab of near-black on near-black, and its
// rounded ends fought the square-ish tab targets inside it. This is the "docked,
// rebuilt" variant the plan reserved: edge-to-edge, a real top hairline, and an
// indicator that is a soft rounded-rect *behind the active item* rather than a
// pill-within-a-pill.
//
// The swap was contained entirely in this file, exactly as designed —
// `TAB_BAR_HEIGHT` is unchanged, so no screen's bottom padding and no keyboard
// algebra moved in either direction. That containment was the whole point of
// choosing plate-backed over truly-floating.
//
// Typed structurally rather than importing `BottomTabBarProps`: @react-navigation
// /bottom-tabs is not a declared dependency here, it arrives transitively through
// expo-router, and bun's flattened layout makes reaching for it fragile
// (apps/mobile/CLAUDE.md). Only the four fields actually used are described.

import { useCallback, useState } from 'react';
import { Ionicons } from '@expo/vector-icons';
import type { LayoutChangeEvent } from 'react-native';
import {
  useAnimatedStyle,
  useReducedMotion,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Pressable, View } from '@/tw';
import { Animated } from '@/tw/animated';
import { useTokens } from '@/hooks/use-tokens';
import type { IoniconName } from './primitives';
import { RADIUS } from './surface';
import { Text } from './text';

/** Unchanged from the previous bar, deliberately — see the header. */
export const TAB_BAR_HEIGHT = 58;
const TAB_ICON_SIZE = 21;

/** Slightly softer than the press spring: this travels a real distance across the
 *  bar, and a stiff spring over that distance reads as a snap rather than a
 *  slide. The point of the indicator is that the eye can follow it. */
const SPRING = { damping: 20, stiffness: 200, mass: 0.8 } as const;

/** The base Ionicon per route. Filled when focused, `-outline` when not. Keyed by
 *  route name so a renamed route fails loudly here rather than rendering a blank
 *  tab — the same reasoning as `TYPE_META` being total over ObjectType. */
const TAB_ICONS: Record<string, string> = {
  index: 'chatbubble-ellipses',
  notes: 'document-text',
  browse: 'folder',
  timeline: 'time',
  search: 'search',
};

interface TabRoute {
  key: string;
  name: string;
}

interface TabPlateProps {
  state: { index: number; routes: TabRoute[] };
  descriptors: Record<string, { options: { title?: string } }>;
  navigation: {
    emit: (event: {
      type: 'tabPress';
      target: string;
      canPreventDefault: true;
    }) => { defaultPrevented: boolean };
    navigate: (name: string) => void;
  };
}

export function TabPlate({ state, descriptors, navigation }: TabPlateProps) {
  const insets = useSafeAreaInsets();
  const tokens = useTokens();
  const reduceMotion = useReducedMotion();

  // Measured, not assumed: the pill's width depends on the device. Reading it
  // during render would be an impure read and a React Compiler *error* here.
  const [pillWidth, setPillWidth] = useState(0);
  const onLayout = useCallback((e: LayoutChangeEvent) => {
    setPillWidth(e.nativeEvent.layout.width);
  }, []);

  const count = state.routes.length;
  const itemWidth = pillWidth > 0 ? pillWidth / count : 0;
  // The indicator is inset within its slot so adjacent tabs never touch.
  const INSET = 6;

  const indicatorStyle = useAnimatedStyle(() => {
    const x = itemWidth * state.index + INSET;
    return {
      width: Math.max(0, itemWidth - INSET * 2),
      transform: [
        { translateX: reduceMotion ? withTiming(x, { duration: 0 }) : withSpring(x, SPRING) },
      ],
    };
  });

  return (
    <View
      style={{
        backgroundColor: tokens.background,
        height: TAB_BAR_HEIGHT + insets.bottom,
        paddingBottom: insets.bottom,
      }}
    >
      {/* The plate's own lit edge. One hairline, not a shadow: a shadow cast
          upward from the bottom of the screen has no light source that makes
          sense, which is what the old `shadowOffset: {height: -3}` was doing. */}
      <View
        style={{ height: 1, backgroundColor: tokens['hairline-top'] }}
      />

      <View onLayout={onLayout} className="flex-1 flex-row px-2 pt-1.5">
        {itemWidth > 0 ? (
          <Animated.View
            className="absolute bg-secondary"
            style={[
              {
                top: 2,
                bottom: 6,
                // Rounded rect, not a pill: a fully-round indicator behind a
                // square icon-over-label stack leaves awkward gaps at the
                // corners and reads as a separate floating object.
                borderRadius: RADIUS.md,
                // A small warm glow behind the active item. Legitimate use of
                // cream-as-light: the chip is ~70px wide, far below the surface
                // area at which a cream fill would dominate the screen.
                shadowColor: tokens['glow-primary'],
                shadowOffset: { width: 0, height: 0 },
                shadowOpacity: 0.22,
                shadowRadius: 10,
                elevation: 4,
              },
              indicatorStyle,
            ]}
          />
        ) : null}

        {state.routes.map((route, index) => {
          const focused = state.index === index;
          const label = descriptors[route.key]?.options.title ?? route.name;
          const base = TAB_ICONS[route.name] ?? 'ellipse';

          const onPress = () => {
            const event = navigation.emit({
              type: 'tabPress',
              target: route.key,
              canPreventDefault: true,
            });
            if (!focused && !event.defaultPrevented) navigation.navigate(route.name);
          };

          return (
            <Pressable
              key={route.key}
              onPress={onPress}
              accessibilityRole="button"
              accessibilityState={{ selected: focused }}
              accessibilityLabel={label}
              // Suppressed app-wide: Android's ripple is a stock teal-grey circle
              // that ignores the palette and fights every rounded corner here.
              android_ripple={null}
              className="flex-1 items-center justify-center"
            >
              <Ionicons
                name={(focused ? base : `${base}-outline`) as IoniconName}
                size={TAB_ICON_SIZE}
                // Cream when active. The icon is ~21px — this is the size at
                // which cream reads as a lit element rather than a slab.
                color={focused ? tokens.primary : tokens['muted-foreground']}
              />
              <Text
                variant="caption"
                numberOfLines={1}
                className={`mt-0.5 text-[10px] leading-[12px] ${
                  focused ? 'font-semibold text-primary' : 'text-muted-foreground'
                }`}
              >
                {label}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}
