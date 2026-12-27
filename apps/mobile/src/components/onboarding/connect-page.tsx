import { useCallback, useRef, useState } from 'react';
import { Share } from 'react-native';
import { useCameraPermissions } from 'expo-camera';
import { useFocusEffect } from 'expo-router';
import {
  Easing,
  useAnimatedStyle,
  useDerivedValue,
  useReducedMotion,
  withDelay,
  withTiming,
} from 'react-native-reanimated';
import Svg, { Path } from 'react-native-svg';
import { HEX } from '@tesseract/shared';

import { ScrollView, View } from '@/tw';
import { Animated } from '@/tw/animated';
import { Button } from '@/components/ui/button';
import { Sheet } from '@/components/ui/sheet';
import { Text } from '@/components/ui/text';
import { useIsDark } from '@/hooks/use-is-dark';
import { useTokens } from '@/hooks/use-tokens';
import type { OnboardingPlace } from '@/lib/onboarding';
import { DOWNLOAD_PAGE } from '@/lib/updates';
import { OnboardingFrame } from './frame';

/** A picture of a QR code, not a code: a fixed scatter around the three corner squares. */
const QR = (() => {
  const n = 25;
  let seed = 7;
  const next = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  const corner = (x: number, y: number) => (x < 8 && y < 8) || (x > 16 && y < 8) || (x < 8 && y > 16);
  let d = '';
  for (let y = 0; y < n; y += 1) for (let x = 0; x < n; x += 1) if (!corner(x, y) && next() > 0.52) d += `M${x} ${y}h1v1h-1z`;
  for (const [x, y] of [[0, 0], [18, 0], [0, 18]] as const) {
    d += `M${x} ${y}h7v7h-7zM${x + 1} ${y + 1}v5h5v-5zM${x + 2} ${y + 2}h3v3h-3z`;
  }
  return d;
})();

/** Black on white in both themes, as the desktop draws the real one: a scanner needs the contrast. */
function Code({ size }: { size: number }) {
  const tokens = useTokens();
  const pad = Math.round(size * 0.075);
  return (
    <View style={{ width: size, height: size, padding: pad, borderRadius: size * 0.1, backgroundColor: tokens['destructive-foreground'] }}>
      <Svg width={size - pad * 2} height={size - pad * 2} viewBox="0 0 25 25">
        <Path d={QR} fill={tokens['code-bg']} fillRule="evenodd" />
      </Svg>
    </View>
  );
}

/** What is about to happen: the computer shows a code, and the phone comes up and reads it. */
function Picture() {
  const tokens = useTokens();
  const isDark = useIsDark();
  const calm = useReducedMotion();
  const come = useDerivedValue(() => (calm ? 1 : withDelay(450, withTiming(1, { duration: 900, easing: Easing.out(Easing.cubic) }))), [calm]);
  const read = useDerivedValue(() => (calm ? 1 : withDelay(1300, withTiming(1, { duration: 380, easing: Easing.out(Easing.cubic) }))), [calm]);
  const phone = useAnimatedStyle(() => ({
    opacity: come.value,
    transform: [{ translateX: (1 - come.value) * 60 }, { translateY: (1 - come.value) * 60 }, { rotate: `${(1 - come.value) * 12}deg` }],
  }));
  const seen = useAnimatedStyle(() => ({ opacity: read.value }));
  const frame = useAnimatedStyle(() => ({ opacity: 0.35 + read.value * 0.65, transform: [{ scale: 1.35 - read.value * 0.35 }] }));
  const metal = isDark ? tokens['surface-floating'] : tokens.secondary;

  return (
    <View className="mb-6 mt-1 h-[232px]" accessible accessibilityRole="image" accessibilityLabel="A computer showing a code, and a phone reading it">
      <View className="absolute left-0 right-[64px] top-[4px] h-[172px] items-center justify-center pr-[46px]" style={{ borderRadius: 20, backgroundColor: metal }}>
        <Code size={122} />
      </View>
      <View className="absolute left-0 right-[64px] top-[176px] items-center">
        <View className="h-[26px] w-[44px]" style={{ backgroundColor: metal, opacity: 0.8 }} />
        <View className="h-[8px] w-[112px] rounded-full" style={{ backgroundColor: metal }} />
      </View>
      <Animated.View
        className="absolute right-[4px] top-[24px] h-[202px] w-[104px] items-center justify-center"
        style={[{ borderRadius: 24, borderWidth: 5, borderColor: isDark ? tokens['accent-border'] : tokens.foreground, backgroundColor: tokens['code-bg'] }, phone]}
      >
        <Animated.View style={seen}>
          <Code size={58} />
        </Animated.View>
        <Animated.View className="absolute" style={frame}>
          {/* The phone in the picture is dark in both themes, so its corners are always the dark theme's cream. */}
          <ScanCorners size={78} stroke={2.5} color={HEX.dark.primary} />
        </Animated.View>
      </Animated.View>
    </View>
  );
}

/** The four corners of a scan frame. */
function ScanCorners({ size, stroke, color }: { size: number; stroke: number; color: string }) {
  const s = stroke / 2;
  const e = size - s;
  const arm = size * 0.2;
  const r = size * 0.1;
  return (
    <Svg width={size} height={size}>
      <Path
        d={`M${s} ${arm}V${s + r}a${r} ${r} 0 0 1 ${r} ${-r}H${arm}M${size - arm} ${s}H${e - r}a${r} ${r} 0 0 1 ${r} ${r}V${arm}M${e} ${size - arm}V${e - r}a${r} ${r} 0 0 1 ${-r} ${r}H${size - arm}M${arm} ${e}H${s + r}a${r} ${r} 0 0 1 ${-r} ${-r}V${size - arm}`}
        fill="none"
        stroke={color}
        strokeWidth={stroke}
        strokeLinecap="round"
      />
    </Svg>
  );
}

// Phone sync is off until someone turns it on, and the code's button is only there while it is on.
const HOW: readonly [before: string, name: string, after?: string][] = [
  ['On your computer, open ', 'Settings'],
  ['Go to ', 'Phone sync', ' and turn it on'],
  ['Press ', 'Show pairing code'],
];

/** v0.46: where the code is, before the camera opens. The scanner itself is the pairing screen. */
export function ConnectPage({ place, onBack, onScan }: { place: OnboardingPlace; onBack: () => void; onScan: () => void }) {
  const [permission, requestPermission] = useCameraPermissions();
  const [getting, setGetting] = useState(false);

  // Asked for here, where the reason is on screen. Whatever the answer, the pairing screen opens: it
  // already says what is missing and offers the way to allow it.
  // One scanner at a time: a second tap while Android asks would open another on top of the first.
  const opening = useRef(false);
  useFocusEffect(
    useCallback(() => {
      opening.current = false;
    }, []),
  );
  const scan = async () => {
    if (opening.current) return;
    opening.current = true;
    if (!permission?.granted) await requestPermission().catch(() => undefined);
    onScan();
  };

  return (
    <OnboardingFrame
      place={place}
      onBack={onBack}
      title="Connect your desktop"
      footer={
        <>
          <Button label="Scan the code" variant="lead" size="lg" block onPress={() => void scan()} />
          <Button label="Not on your computer yet?" variant="ghost" block className="mt-1" onPress={() => setGetting(true)} />
        </>
      }
    >
      <ScrollView className="flex-1" showsVerticalScrollIndicator={false}>
        <Picture />
        {HOW.map(([before, name, after], i) => (
          <View key={name} className="flex-row items-center gap-[14px] py-[7px]">
            <View className="h-[28px] w-[28px] items-center justify-center rounded-full bg-accent-subtle">
              <Text variant="label" className="font-semibold text-accent-text">
                {i + 1}
              </Text>
            </View>
            <Text variant="body" className="flex-1 text-muted-foreground">
              {before}
              <Text variant="bodyStrong">{name}</Text>
              {after}
            </Text>
          </View>
        ))}
      </ScrollView>
      <Sheet open={getting} onClose={() => setGetting(false)} title="Get Tesseract for your computer">
        <Text variant="body" className="mb-5 text-muted-foreground">
          Your Vault lives on your computer, so this phone needs it to finish. Send yourself the link and come back to this page.
        </Text>
        <Button
          label="Send the link"
          icon="share-social-outline"
          variant="lead"
          size="lg"
          block
          onPress={() => {
            setGetting(false);
            void Share.share({ message: DOWNLOAD_PAGE }).catch(() => undefined);
          }}
        />
        <Button label="Close" variant="ghost" block className="mt-1" onPress={() => setGetting(false)} />
      </Sheet>
    </OnboardingFrame>
  );
}
