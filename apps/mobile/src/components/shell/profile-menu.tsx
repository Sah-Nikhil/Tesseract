// v0.45.1 (user, 2026-12-29, after the menu on siliconpowered.vercel.app): the profile circle stretches into a
// bar with the desktop's name and how the sync stands, a panel rolls down under it, and its rows rise one
// after another. Closing runs the same way back, quicker. The cross is where the circle was tapped.
//
// It starts from its own copy of the circle, drawn exactly over the one in the sections' bar, because it has
// to be above the + button, which is above every screen (`app-shell.tsx`).

import { Ionicons } from '@expo/vector-icons';
import { useQuery } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { useEffect, useEffectEvent, useState, type ReactNode } from 'react';
import { BackHandler, StyleSheet, useWindowDimensions } from 'react-native';
import {
  Easing,
  interpolate,
  runOnJS,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Pressable, ScrollView, View } from '@/tw';
import { Animated } from '@/tw/animated';
import { runSync } from '@/api/sync';
import { ProfileFace, SyncBadge } from '@/components/shell/profile-face';
import { BAR_EDGE, BAR_H, BAR_TOP } from '@/components/shell/section-bar';
import { PhoneSyncIcon, SyncSymbol } from '@/components/shell/sync-symbol';
import { PressableSurface } from '@/components/ui/pressable-surface';
import type { IoniconName } from '@/components/ui/primitives';
import { Text } from '@/components/ui/text';
import { getDb } from '@/db';
import { countPipelineQueue } from '@/db/queries';
import { TRANSCRIPTION_QUEUE_KEY } from '@/hooks/use-capture';
import { useSyncStatus } from '@/hooks/use-sync-status';
import { useTokens } from '@/hooks/use-tokens';
import { withAlpha } from '@/lib/color';
import { loadPairing } from '@/lib/pairing-store';
import { useProfile } from '@/lib/profile';
import { setProfileMenuOpen } from '@/lib/profile-menu';
import { syncLine, syncNotice } from '@/lib/sync-state';

const GAP = 8;
const ROW_H = 58;

/** About a second to open, half of that to close: between the website's speed and our first try. */
const FOLD = Easing.bezier(0.76, 0, 0.24, 1);
const RISE = Easing.bezierFn(0.22, 1, 0.36, 1);
const OPEN = { bar: 430, panel: 480, panelAfter: 240, shade: 400 } as const;
const CLOSE = { rows: 120, panel: 260, bar: 300, barAfter: 120, shade: 300 } as const;
/** When a row starts, counted from the tap, and how long it takes. */
const ROW_FIRST = 400;
const ROW_STEP = 70;
const ROW_MS = 670;
const ROWS_END = ROW_FIRST + 6 * ROW_STEP + ROW_MS;

/** One thing in the panel, rising into its place. `clock` is the time since the tap, in ms. */
function Rising({ index, clock, shown, children }: {
  index: number;
  clock: SharedValue<number>;
  shown: SharedValue<number>;
  children: ReactNode;
}) {
  const style = useAnimatedStyle(() => {
    const at = Math.min(1, Math.max(0, (clock.value - ROW_FIRST - index * ROW_STEP) / ROW_MS));
    return {
      opacity: Math.min(1, at * 1.8) * shown.value,
      transform: [{ translateY: (1 - RISE(at)) * 16 }],
    };
  });
  return <Animated.View style={style}>{children}</Animated.View>;
}

function Row({ icon, label, value, bad = false, line, disabled = false, link = true, accessibilityLabel, onPress }: {
  icon: ReactNode;
  label: string;
  value?: string | null;
  bad?: boolean;
  /** A line above it, unless it is the first. */
  line: boolean;
  disabled?: boolean;
  link?: boolean;
  accessibilityLabel?: string;
  onPress: () => void;
}) {
  const tokens = useTokens();
  return (
    <>
      {line ? <View style={{ height: 1, backgroundColor: withAlpha(tokens['accent-border'], 0.28) }} /> : null}
      <PressableSurface
        onPress={onPress}
        disabled={disabled}
        scaleTo={0.98}
        accessibilityLabel={accessibilityLabel ?? (value ? `${label}, ${value}` : label)}
        className="flex-row items-center gap-[15px] py-2"
        style={{ minHeight: ROW_H }}
      >
        <View className="items-center justify-center" style={{ width: 22, opacity: disabled ? 0.45 : 1 }}>{icon}</View>
        {/* Side by side while both fit; with large text the value goes under the label. */}
        <View className="flex-1 flex-row flex-wrap items-center justify-between gap-x-3" style={{ opacity: disabled ? 0.45 : 1 }}>
          <Text variant="body" className="font-medium" numberOfLines={2}>
            {label}
          </Text>
          {value ? <Text variant="detail" className={bad ? 'text-danger-text' : undefined}>{value}</Text> : null}
        </View>
        {link ? <Ionicons name="chevron-forward" size={16} color={tokens['muted-foreground']} /> : null}
      </PressableSurface>
    </>
  );
}

/** A clock for "2m ago", running only while the menu is open. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(t);
  }, []);
  return now;
}

export function ProfileMenu() {
  const tokens = useTokens();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const window = useWindowDimensions();
  const reduceMotion = useReducedMotion();
  const now = useNow();
  const { name } = useProfile();
  const { health, waiting, last } = useSyncStatus();
  const { data: pairing } = useQuery({ queryKey: ['pairing-info'], queryFn: loadPairing });
  const { data: queue = { pending: 0, failed: 0 } } = useQuery({
    queryKey: TRANSCRIPTION_QUEUE_KEY,
    queryFn: async () => countPipelineQueue(await getDb()),
    refetchInterval: 4000,
  });
  const desktop = pairing?.desktopName ?? 'Your desktop';
  // The last run's time means little while it runs, and `now` can lag behind it by a tick.
  const line = syncLine(health, last.at, Math.max(now, last.at ?? 0));
  const notice = syncNotice(health, last.status, waiting);

  const top = insets.top + BAR_TOP;
  const width = window.width - 2 * BAR_EDGE;
  const room = window.height - (top + BAR_H + GAP) - insets.bottom - BAR_EDGE;
  const [content, setContent] = useState(0);
  const height = Math.min(content, room);

  const bar = useSharedValue(0);
  const panel = useSharedValue(0);
  const shade = useSharedValue(0);
  const clock = useSharedValue(0);
  const shown = useSharedValue(1);
  const [closing, setClosing] = useState(false);

  const start = useEffectEvent(() => {
    if (reduceMotion) {
      for (const v of [bar, panel, shade]) v.set(1);
      clock.set(ROWS_END);
      return;
    }
    bar.set(withTiming(1, { duration: OPEN.bar, easing: FOLD }));
    panel.set(withDelay(OPEN.panelAfter, withTiming(1, { duration: OPEN.panel, easing: FOLD })));
    shade.set(withTiming(1, { duration: OPEN.shade }));
    clock.set(withTiming(ROWS_END, { duration: ROWS_END, easing: Easing.linear }));
  });
  useEffect(() => {
    start();
    // Whatever takes the menu away (a share opening a screen, a recording), it is closed and not waiting.
    return () => setProfileMenuOpen(false);
  }, []);

  const done = () => setProfileMenuOpen(false);
  const close = () => {
    if (closing) return;
    setClosing(true);
    if (reduceMotion) return done();
    shown.set(withTiming(0, { duration: CLOSE.rows }));
    panel.set(withTiming(0, { duration: CLOSE.panel, easing: FOLD }));
    shade.set(withTiming(0, { duration: CLOSE.shade }));
    bar.set(
      withDelay(
        CLOSE.barAfter,
        withTiming(0, { duration: CLOSE.bar, easing: FOLD }, (finished) => {
          if (finished) runOnJS(done)();
        }),
      ),
    );
  };
  const onBack = useEffectEvent(() => {
    close();
    return true;
  });
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => onBack());
    return () => sub.remove();
  }, []);

  // The screen that opens takes the menu's place at once: over a pushed screen it would only be in the way.
  const go = (href: '/profile' | '/transcription-queue' | '/settings') => {
    if (closing) return;
    done();
    router.push(href);
  };

  const shadeStyle = useAnimatedStyle(() => ({ opacity: shade.value }));
  const barStyle = useAnimatedStyle(() => ({ width: interpolate(bar.value, [0, 1], [BAR_H, width]) }));
  const wordsStyle = useAnimatedStyle(() => ({
    opacity: interpolate(bar.value, [0.35, 0.9], [0, 1], 'clamp'),
    transform: [{ translateX: interpolate(bar.value, [0.35, 1], [14, 0], 'clamp') }],
  }));
  const faceStyle = useAnimatedStyle(() => ({
    opacity: interpolate(bar.value, [0, 0.4], [1, 0], 'clamp'),
    transform: [{ scale: interpolate(bar.value, [0, 0.5], [1, 0.6], 'clamp') }],
  }));
  const crossStyle = useAnimatedStyle(() => ({
    opacity: interpolate(bar.value, [0.4, 0.8], [0, 1], 'clamp'),
    transform: [{ rotate: `${interpolate(bar.value, [0.3, 1], [-90, 0], 'clamp')}deg` }],
  }));
  const badgeStyle = useAnimatedStyle(() => ({ transform: [{ scale: interpolate(bar.value, [0, 0.3], [1, 0], 'clamp') }] }));
  const panelStyle = useAnimatedStyle(() => ({ height: panel.value * height }));

  const icon = (glyph: IoniconName) => <Ionicons name={glyph} size={21} color={tokens['accent-text']} />;
  const rows: ReactNode[] = [
    <Row key="profile" line={false} icon={<ProfileFace size={34} />} label={name || 'Add your name'} value={name ? 'Profile' : null} onPress={() => go('/profile')} />,
    <Row
      key="sync"
      line
      // Still: the one in the bar turns, and two moving at once is one too many (user, 2026-12-29).
      icon={<PhoneSyncIcon size={23} color={tokens['accent-text']} />}
      label="Sync now"
      disabled={health === 'syncing'}
      link={false}
      onPress={() => void runSync().catch(() => {})}
    />,
    <Row
      key="memos"
      line
      icon={icon('mic-outline')}
      label="Voice memos"
      value={
        queue.failed > 0
          ? `${queue.failed} failed`
          : queue.pending > 0
            ? `${queue.pending} waiting`
            : 'Nothing waiting'
      }
      bad={queue.failed > 0}
      onPress={() => go('/transcription-queue')}
    />,
    <Row key="settings" line icon={icon('options-outline')} label="Settings" onPress={() => go('/settings')} />,
  ];

  return (
    <View
      style={StyleSheet.absoluteFill}
      accessibilityViewIsModal
      onAccessibilityEscape={close}
      pointerEvents={closing ? 'none' : 'auto'}
    >
      <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: tokens.overlay }, shadeStyle]}>
        <Pressable onPress={close} accessibilityLabel="Close the menu" style={StyleSheet.absoluteFill} />
      </Animated.View>

      <Animated.View
        className="absolute overflow-hidden bg-surface-floating"
        style={[{ top: top + BAR_H + GAP, right: BAR_EDGE, width, borderRadius: 26 }, panelStyle]}
      >
        <View style={{ height: height || room }}>
          <ScrollView
            scrollEnabled={content > room}
            showsVerticalScrollIndicator={false}
            onContentSizeChange={(_w: number, h: number) => setContent(h)}
            contentContainerStyle={{ paddingHorizontal: 18, paddingVertical: 8 }}
          >
            {notice ? (
              <Rising index={0} clock={clock} shown={shown}>
                <View
                  className={notice.error ? 'bg-danger-subtle' : 'bg-accent-subtle'}
                  style={{ borderRadius: 20, paddingHorizontal: 15, paddingVertical: 12, marginTop: 10, marginBottom: 4 }}
                >
                  <Text variant="bodyStrong" className={notice.error ? 'text-danger-text' : undefined}>
                    {notice.title}
                  </Text>
                  <Text variant="detail" className={notice.error ? 'mt-0.5 text-danger-text' : 'mt-0.5'} selectable={notice.error}>
                    {notice.text}
                  </Text>
                </View>
              </Rising>
            ) : null}
            {rows.map((row, i) => (
              <Rising key={i} index={notice ? i + 1 : i} clock={clock} shown={shown}>
                {row}
              </Rising>
            ))}
          </ScrollView>
        </View>
      </Animated.View>

      <Animated.View className="absolute" style={[{ top, right: BAR_EDGE, height: BAR_H }, barStyle]}>
        <PressableSurface
          onPress={close}
          scaleTo={0.99}
          accessibilityLabel={`${desktop}. ${line}. Close the menu`}
          className="flex-1 overflow-hidden bg-surface-floating"
          style={{ borderRadius: BAR_H / 2, boxShadow: tokens['shadow-sm'] }}
        >
          <View className="absolute flex-row items-center" style={{ right: 0, top: 0, width, height: BAR_H, paddingLeft: 17 }}>
            <Animated.View className="flex-1 flex-row items-center gap-[9px]" style={wordsStyle}>
              <SyncSymbol health={health} ground={tokens['surface-floating']} />
              <Text variant="bodyStrong" numberOfLines={1} className="flex-shrink">
                {desktop}
              </Text>
              <Text variant="detail" numberOfLines={1}>
                {line}
              </Text>
            </Animated.View>
            <View style={{ width: BAR_H, height: BAR_H }}>
              <Animated.View style={[StyleSheet.absoluteFill, faceStyle]}>
                <ProfileFace size={BAR_H} plain />
              </Animated.View>
              <Animated.View className="items-center justify-center" style={[StyleSheet.absoluteFill, crossStyle]}>
                <Ionicons name="close" size={22} color={tokens.foreground} />
              </Animated.View>
            </View>
          </View>
        </PressableSurface>
        <Animated.View pointerEvents="none" className="absolute" style={[{ right: 0, top: 0, width: BAR_H, height: BAR_H }, badgeStyle]}>
          <SyncBadge health={health} />
        </Animated.View>
      </Animated.View>
    </View>
  );
}
