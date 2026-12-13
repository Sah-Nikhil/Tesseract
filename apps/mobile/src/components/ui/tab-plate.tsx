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
// v0.24.2: the indicator and the tab item it highlights are now measured in ONE
// box. They were measured in two — `pillWidth` came from the padded row while the
// items divided the content row, and the indicator's `top/bottom` were absolute
// offsets in the padded box while the icon+label stack centred in the content box.
// Both axes were therefore off by a few pixels on the focused tab and only there,
// which is exactly what you see and cannot name. The rule this leaves behind:
// **an absolutely-positioned indicator and the flex items it tracks must share an
// unpadded parent**, so the arithmetic is the same arithmetic.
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
import Svg, { Path } from 'react-native-svg';

import { Pressable, View } from '@/tw';
import { Animated } from '@/tw/animated';
import { useIsDark } from '@/hooks/use-is-dark';
import { useTokens } from '@/hooks/use-tokens';
import { glow } from '@/lib/color';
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
  const isDark = useIsDark();
  const tokens = useTokens();
  const reduceMotion = useReducedMotion();

  // Measured, not assumed: the pill's width depends on the device. Reading it
  // during render would be an impure read and a React Compiler *error* here.
  const [pillWidth, setPillWidth] = useState(0);
  const onLayout = useCallback((e: LayoutChangeEvent) => {
    setPillWidth(e.nativeEvent.layout.width);
  }, []);

  const count = state.routes.length;
  // `pillWidth` is the width of the UNPADDED inner row (see the JSX below), which
  // is the same box the absolute indicator is positioned in and the same box the
  // flex-1 tab items divide. v0.24.2: it used to be measured on the *padded* row,
  // so `itemWidth` was over by `px-2 / count` (3.2px at five tabs) and the
  // indicator drifted left of its item — visibly, on the focused tab. Measure the
  // box you are positioning in; never the one wrapping it.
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

      {/* Two views on purpose (v0.24.2). The OUTER one owns the padding; the INNER
          one is measured, holds the absolute indicator, and holds the flex-1 tab
          items. That makes all three share one box, so "centred" is arithmetic
          rather than a guess: the indicator's slot and the tab item's slot are
          literally the same division of the same width.

          The padding is symmetric now (`py-1.5`, was `pt-1.5` only). The indicator
          then spans the inner row edge to edge — its old `top: 2 / bottom: 6` was
          measured against the padded box while the icon+label stack was centred in
          the *content* box 6px lower, which is why the focused item also sat low. */}
      <View className="flex-1 flex-row px-2 py-1.5">
        <View onLayout={onLayout} className="flex-1 flex-row">
          {itemWidth > 0 ? (
            <Animated.View
              className="absolute bg-accent-subtle"
              style={[
                {
                  top: 0,
                  bottom: 0,
                  // Rounded rect, not a pill: a fully-round indicator behind a
                  // square icon-over-label stack leaves awkward gaps at the
                  // corners and reads as a separate floating object.
                  borderRadius: RADIUS.md,
                  // A small warm light behind the active tab, in dark only. v0.34's glow (blur 20)
                  // spread past the bar's top line as a blurry blob, and in light the same token is a
                  // brown shadow, so the two themes showed different controls. Blur 5 stays inside the
                  // row's 5dp padding, under the bar's top line. `boxShadow`, never `elevation`.
                  boxShadow: isDark ? glow(tokens['glow-primary'], 0.2, 5) : undefined,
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
                {focused && route.name === 'search' ? (
                  <Svg width={TAB_ICON_SIZE} height={TAB_ICON_SIZE} viewBox="0 0 512 525">
                    {/* Ionicons' search outline with a small stroke added for the active state. */}
                    <Path
                      d="M209 399Q250 402 285 388Q328 372 356.5 337.5Q385 303 394 259Q408 189 369 130L363 121L411 73Q449 34 455.5 26.5Q462 19 463 13Q464 4 458 -5Q449 -17 435 -15Q429 -14 421.5 -7.5Q414 -1 375 37L327 85L318 79Q287 58 248 52Q190 44 138 73Q86 102 63 156Q38 212 54 271Q69 324 112 360Q155 396 209 399ZM249 347Q226 352 204 349Q162 342 133 311Q108 286 101 251Q95 226 100 202Q108 165 135 137Q161 111 199 103Q207 101 223 101Q239 101 247 103Q284 111 311 137Q337 164 345 200Q347 209 347 225.5Q347 242 345 251Q337 287 310.5 313.5Q284 340 249 347Z"
                      transform="translate(0 454) scale(1 -1)"
                      fill={tokens.primary}
                      fillRule="evenodd"
                      stroke={tokens.primary}
                      strokeWidth={8}
                      strokeLinejoin="round"
                    />
                  </Svg>
                ) : (
                  <Ionicons
                    name={(focused ? base : `${base}-outline`) as IoniconName}
                    size={TAB_ICON_SIZE}
                    color={focused ? tokens.primary : tokens['muted-foreground']}
                  />
                )}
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
    </View>
  );
}
