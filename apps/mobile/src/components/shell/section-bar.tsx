// v0.45.1: the top bar every section shares. Search on the left, the three sections in a pill, and
// the profile circle on the right, which opens the profile menu (`profile-menu.tsx`).
//
// It floats over the pager rather than sitting above it, so each section's own box is the whole
// window. That is what keeps `keyboardVerticalOffset={0}` right (`hooks/use-keyboard-open.ts`): a bar above
// the pager would push every section down by a height the keyboard arithmetic can't see. A section
// starts its content below it with `SectionTop`.

import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useSyncExternalStore, type ReactNode } from 'react';
import { Keyboard } from 'react-native';
import { useAnimatedStyle, useReducedMotion, withSpring, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Pressable, View } from '@/tw';
import { Animated } from '@/tw/animated';
import { TopFade } from '@/components/shell/frame';
import { ProfileFace, SyncBadge } from '@/components/shell/profile-face';
import { Bloom } from '@/components/ui/bloom';
import { PressableSurface, hitSlopFor } from '@/components/ui/pressable-surface';
import type { IoniconName } from '@/components/ui/primitives';
import { TesseractMark } from '@/components/ui/tesseract-mark';
import { Text } from '@/components/ui/text';
import { useSyncStatus } from '@/hooks/use-sync-status';
import { useTokens } from '@/hooks/use-tokens';
import { profileMenuOpen, setProfileMenuOpen, subscribeProfileMenu } from '@/lib/profile-menu';
import { SECTIONS } from '@/lib/sections';
import { syncLine } from '@/lib/sync-state';

export const BAR_H = 44;
/** From the status bar down to the bar. */
export const BAR_TOP = 8;
/** From the screen's sides to the two circles. The profile menu starts from exactly there. */
export const BAR_EDGE = 14;
const SEGMENT_W = 66;
const PAD = 4;
const MARK_H = 26;
const SPRING = { damping: 22, stiffness: 240, mass: 0.8 } as const;

/** Where a section's content starts: below the status bar and the floating bar. */
export function useSectionTop(): number {
  return useSafeAreaInsets().top + BAR_TOP + BAR_H + 12;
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

export function BarCircle({ icon, label, onPress }: { icon: IoniconName; label: string; onPress: () => void }) {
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

function ProfileCircle() {
  const tokens = useTokens();
  const { health, last } = useSyncStatus();
  const open = useSyncExternalStore(subscribeProfileMenu, profileMenuOpen, profileMenuOpen);
  return (
    <PressableSurface
      onPress={() => {
        Keyboard.dismiss();
        setProfileMenuOpen(true);
      }}
      scaleTo={0.94}
      hitSlop={hitSlopFor(BAR_H)}
      // The state of the sync without how long ago: that would be read out changed at every glance.
      accessibilityLabel={`Your profile and desktop. ${health === 'ok' || health === 'pending' ? 'Synced' : syncLine(health, last.at, last.at ?? 0)}`}
      // The open menu draws its own over it.
      style={{ width: BAR_H, height: BAR_H, borderRadius: BAR_H / 2, boxShadow: tokens['shadow-sm'], opacity: open ? 0 : 1 }}
    >
      <ProfileFace size={BAR_H} plain />
      <SyncBadge health={health} />
    </PressableSurface>
  );
}

/** The pill alone: which section is open, and a way to each. The bar gives it the navigator's routes; the
 *  tour (v0.46) gives it its own. */
export function SectionPill({
  routes,
  index: current,
  onPress,
}: {
  routes: readonly { key: string; name: string }[];
  index: number;
  onPress: (index: number) => void;
}) {
  const tokens = useTokens();
  const reduceMotion = useReducedMotion();

  const knob = useAnimatedStyle(() => {
    const x = current * SEGMENT_W;
    return { transform: [{ translateX: reduceMotion ? withTiming(x, { duration: 0 }) : withSpring(x, SPRING) }] };
  });

  return (
    <View
      accessibilityRole="tablist"
      className="flex-row bg-surface-floating"
      style={{ height: BAR_H, padding: PAD, borderRadius: BAR_H / 2, boxShadow: tokens['shadow-sm'] }}
    >
      <Animated.View
        className="absolute bg-accent-soft"
        style={[
          { top: PAD, bottom: PAD, left: PAD, width: SEGMENT_W, borderRadius: BAR_H / 2 - PAD },
          knob,
        ]}
      />
      {routes.map((route, index) => {
        const focused = current === index;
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
            onPress={() => onPress(index)}
          >
            {route.name === 'index' ? (
              <TesseractMark size={MARK_H} color={focused ? tokens['accent-text'] : tokens['muted-foreground']} />
            ) : (
              <Text variant="label" className={focused ? 'font-semibold text-accent-text' : 'font-semibold text-muted-foreground'}>
                {label}
              </Text>
            )}
          </Pressable>
        );
      })}
    </View>
  );
}

export function SectionBar({ state, navigation }: SectionBarProps) {
  const insets = useSafeAreaInsets();
  const router = useRouter();

  return (
    <>
      <TopFade height={insets.top + BAR_TOP + BAR_H + 14} />
      {/* The one light for all three sections. One each would show two during a swipe. */}
      <Bloom />
      <View
        pointerEvents="box-none"
        className="absolute left-0 right-0 flex-row items-center justify-between"
        style={{ top: insets.top + BAR_TOP, height: BAR_H, paddingHorizontal: BAR_EDGE, zIndex: 2 }}
      >
        <BarCircle icon="search" onPress={() => router.push('/search')} label="Search" />

        {/* It keeps its size while a list scrolls (user, 2026-12-29). */}
        <SectionPill
          routes={state.routes}
          index={state.index}
          onPress={(index) => {
            const route = state.routes[index];
            if (!route) return;
            const event = navigation.emit({ type: 'tabPress', target: route.key, canPreventDefault: true });
            if (state.index !== index && !event.defaultPrevented) navigation.navigate(route.name);
          }}
        />

        <ProfileCircle />
      </View>
    </>
  );
}
