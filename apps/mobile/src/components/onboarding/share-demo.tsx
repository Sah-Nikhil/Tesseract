import { Ionicons } from '@expo/vector-icons';
import {
  FadeIn,
  FadeOut,
  SlideInDown,
  SlideOutDown,
  useAnimatedStyle,
  useDerivedValue,
  withTiming,
} from 'react-native-reanimated';
import { ActivityIndicator, StyleSheet } from 'react-native';

import { Pressable, View } from '@/tw';
import { Animated } from '@/tw/animated';
import { Image } from '@/tw/image';
import type { IoniconName } from '@/components/ui/primitives';
import { Text } from '@/components/ui/text';
import { useTokens } from '@/hooks/use-tokens';
import { withAlpha } from '@/lib/color';
import type { Demo } from './use-demo';

/**
 * v0.46: "Save from any app". A web page, Android's share row, and Tesseract's own sheet, whose words
 * are `ShareActivity.kt`'s. The page and its address are invented (`.example` can never be a real site),
 * and nothing here saves anything.
 */
export const SHARE_BEATS = [
  900, // 1: a finger on Share
  1550, // 2: Android's row
  2400, // 3: a finger on Tesseract
  3050, // 4: Tesseract's sheet
  4200, // 5: a finger on Save
  4850, // 6: saving
  5500, // 7: saved
  6400, // 8: back on the page
] as const;
export const SHARE_STILL = 4;

const SITE = 'coast-notes.example';
const PARAGRAPHS = [
  'Quick-dry everything, one good bag, and a towel you don’t mind losing on the beach.',
  'The rain comes sideways, so leave the umbrella at home and bring a jacket with a hood that stays up.',
  'Shoes matter more than you think. Two pairs, neither of them white.',
];

/** Where the demo is touching: a ring that settles on the control it is about to press. */
function Touch({ on }: { on: boolean }) {
  const tokens = useTokens();
  const there = useDerivedValue(() => withTiming(on ? 1 : 0, { duration: 180 }), [on]);
  const style = useAnimatedStyle(() => ({ opacity: there.value, transform: [{ scale: 1.5 - there.value * 0.5 }] }));
  return (
    <View pointerEvents="none" className="absolute inset-0 items-center justify-center">
      <Animated.View
        className="h-[44px] w-[44px] rounded-full"
        style={[{ backgroundColor: withAlpha(tokens.foreground, 0.22), borderWidth: 1.5, borderColor: withAlpha(tokens.foreground, 0.42) }, style]}
      />
    </View>
  );
}

function AppIcon({ label, icon, onPress, touched = false }: { label: string; icon?: IoniconName; onPress?: () => void; touched?: boolean }) {
  const tokens = useTokens();
  return (
    <Pressable onPress={onPress} disabled={!onPress} accessibilityRole="button" accessibilityLabel={label} android_ripple={null} className="flex-1 items-center gap-2">
      <View className="h-[54px] w-[54px] items-center justify-center overflow-hidden bg-muted" style={{ borderRadius: 17 }}>
        {icon ? (
          <Ionicons name={icon} size={22} color={tokens['muted-foreground']} />
        ) : (
          <Image source={require('../../../assets/images/icon.png')} className="h-[54px] w-[54px]" />
        )}
        <Touch on={touched} />
      </View>
      <Text variant="caption" className={icon ? undefined : 'font-medium text-foreground'}>
        {label}
      </Text>
    </Pressable>
  );
}

export function ShareDemo({ demo }: { demo: Demo }) {
  const tokens = useTokens();
  const { phase, take } = demo;
  const system = phase === 2 || phase === 3;
  const ours = phase >= 4 && phase <= 7;
  const sheet = { backgroundColor: tokens['surface-floating'], borderTopLeftRadius: 28, borderTopRightRadius: 28 };

  return (
    // Its own ground, a little off the page's, so it reads as another app's screen.
    <View className="flex-1 overflow-hidden border border-border bg-surface-raised" style={{ borderRadius: 32 }}>
      <View className="mx-3 mt-3 h-[44px] flex-row items-center justify-between rounded-full bg-muted pl-4">
        <Text variant="label" className="text-muted-foreground">
          {SITE}
        </Text>
        <Pressable
          onPress={() => take(2)}
          accessibilityRole="button"
          accessibilityLabel="Share this page"
          android_ripple={null}
          className="h-[44px] w-[48px] items-center justify-center"
        >
          <Ionicons name="share-social-outline" size={20} color={tokens.foreground} />
          <Touch on={phase === 1} />
        </Pressable>
      </View>
      <View className="px-5 pt-5">
        <Text variant="title" className="mb-3">
          What to pack for the coast in the rains
        </Text>
        {PARAGRAPHS.map((p) => (
          <Text key={p} variant="body" className="mb-3 text-muted-foreground">
            {p}
          </Text>
        ))}
      </View>

      {system || ours ? (
        <Animated.View entering={FadeIn.duration(200)} exiting={FadeOut.duration(200)} style={StyleSheet.absoluteFill}>
          <Pressable className="flex-1" style={{ backgroundColor: tokens.overlay }} onPress={() => take(8)} accessibilityLabel="Close" android_ripple={null} />
        </Animated.View>
      ) : null}

      {system ? (
        <Animated.View key="system" entering={SlideInDown.duration(320)} exiting={FadeOut.duration(120)} className="absolute bottom-0 left-0 right-0 flex-row px-3 pb-6 pt-6" style={sheet}>
          <AppIcon label="Messages" icon="chatbubble-outline" />
          <AppIcon label="Tesseract" onPress={() => take(4)} touched={phase === 3} />
          <AppIcon label="Mail" icon="mail-outline" />
          <AppIcon label="Copy" icon="copy-outline" />
        </Animated.View>
      ) : null}

      {ours ? (
        <Animated.View key="ours" entering={SlideInDown.duration(320)} exiting={SlideOutDown.duration(260)} className="absolute bottom-0 left-0 right-0 px-5 pb-5 pt-5" style={sheet}>
          <Text variant="heading" className="mb-3">
            Save to Tesseract
          </Text>
          <View className="mb-4 flex-row items-center gap-3">
            <View className="h-[44px] w-[44px] items-center justify-center bg-accent-subtle" style={{ borderRadius: 13 }}>
              <Ionicons name="link-outline" size={20} color={tokens['accent-text']} />
            </View>
            <View>
              <Text variant="body" className="font-medium">
                {SITE}
              </Text>
              <Text variant="caption">Link</Text>
            </View>
          </View>
          <View className="mb-4 h-[46px] justify-center rounded-xl bg-muted px-4">
            <Text variant="body" className="text-muted-foreground">
              Add a note (optional)
            </Text>
          </View>
          <View className="flex-row items-center justify-end gap-2">
            <Pressable onPress={() => take(8)} accessibilityRole="button" accessibilityLabel="Cancel" android_ripple={null} className="h-[46px] items-center justify-center px-5">
              <Text variant="body" className="font-medium text-muted-foreground">
                Cancel
              </Text>
            </Pressable>
            <Pressable
              onPress={() => take(6, true)}
              disabled={phase >= 6}
              accessibilityRole="button"
              accessibilityLabel="Save"
              accessibilityState={{ busy: phase === 6 }}
              android_ripple={null}
              className="h-[46px] w-[104px] items-center justify-center rounded-full bg-accent-soft"
            >
              {phase === 6 ? (
                <ActivityIndicator size="small" color={tokens['accent-text']} />
              ) : phase === 7 ? (
                <Animated.View entering={FadeIn.duration(180)}>
                  <Ionicons name="checkmark" size={24} color={tokens['accent-text']} />
                </Animated.View>
              ) : (
                <Text variant="bodyStrong" className="text-accent-text">
                  Save
                </Text>
              )}
              <Touch on={phase === 5} />
            </Pressable>
          </View>
        </Animated.View>
      ) : null}
    </View>
  );
}
