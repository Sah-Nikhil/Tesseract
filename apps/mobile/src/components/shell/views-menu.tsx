// v0.45.1: the Vault's Views button and its menu: labelled pills stacked above the button, which
// turns into a cross.

import { Ionicons } from '@expo/vector-icons';
import { usePathname, useRouter } from 'expo-router';
import { useEffect } from 'react';
import { BackHandler, Keyboard, StyleSheet } from 'react-native';
import { FadeIn, FadeInDown, FadeOut } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Pressable, View } from '@/tw';
import { Animated } from '@/tw/animated';
import { PressableSurface, hitSlopFor } from '@/components/ui/pressable-surface';
import { Text } from '@/components/ui/text';
import { useTokens } from '@/hooks/use-tokens';
import { castShadow, withAlpha } from '@/lib/color';
import { VIEWS, viewForPath } from '@/lib/sections';

/** The + button's size and height, on the other side. */
const SIZE = 58;
const PILL = 48;
const EDGE = 16;
const BOTTOM = 16;

export function ViewsButton({ open, onPress }: { open: boolean; onPress: () => void }) {
  const tokens = useTokens();
  const view = viewForPath(usePathname());
  return (
    <PressableSurface
      onPress={() => {
        Keyboard.dismiss();
        onPress();
      }}
      scaleTo={0.9}
      hitSlop={hitSlopFor(SIZE)}
      accessibilityLabel={open ? 'Close the views' : `Views. ${view.label} is open`}
      className="items-center justify-center bg-surface-floating"
      style={{
        width: SIZE,
        height: SIZE,
        borderRadius: SIZE / 2,
        boxShadow: castShadow(tokens['hairline-bottom'], 0.5, 22, 5),
      }}
    >
      <Ionicons name={open ? 'close' : view.icon} size={25} color={tokens['accent-text']} />
    </PressableSurface>
  );
}

export function ViewsMenu({ onClose }: { onClose: () => void }) {
  const tokens = useTokens();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const current = viewForPath(usePathname());

  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      onClose();
      return true;
    });
    return () => sub.remove();
  }, [onClose]);

  return (
    <Animated.View entering={FadeIn.duration(140)} exiting={FadeOut.duration(120)} style={StyleSheet.absoluteFill}>
      <Pressable
        onPress={onClose}
        accessibilityLabel="Close the views"
        style={[StyleSheet.absoluteFill, { backgroundColor: withAlpha(tokens.background, 0.86) }]}
      />
      <View
        pointerEvents="box-none"
        accessibilityRole="menu"
        className="absolute items-start gap-2.5"
        style={{ left: EDGE, bottom: insets.bottom + BOTTOM }}
      >
        {VIEWS.map((view, i) => {
          const selected = view === current;
          return (
            // The pill nearest the button leaves it first.
            <Animated.View key={view.href} entering={FadeInDown.delay((VIEWS.length - 1 - i) * 30).duration(200)}>
              <PressableSurface
                onPress={() => {
                  onClose();
                  if (!selected) router.navigate(view.href);
                }}
                accessibilityLabel={selected ? `${view.label}, open` : view.label}
                className="flex-row items-center gap-3 bg-surface-floating pl-[7px] pr-5"
                style={{ height: PILL, borderRadius: PILL / 2 }}
              >
                <View
                  className={`h-[34px] w-[34px] items-center justify-center rounded-full ${selected ? 'bg-primary' : 'bg-accent-subtle'}`}
                >
                  <Ionicons
                    name={view.icon}
                    size={18}
                    color={selected ? tokens['primary-foreground'] : tokens.primary}
                  />
                </View>
                <Text variant="bodyStrong">{view.label}</Text>
              </PressableSurface>
            </Animated.View>
          );
        })}
        <ViewsButton open onPress={onClose} />
      </View>
    </Animated.View>
  );
}
