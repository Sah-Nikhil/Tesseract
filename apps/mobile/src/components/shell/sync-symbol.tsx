// v0.45.1 (user, 2026-12-29): how the sync stands, as a shape and not only a colour. All well is a plain dot,
// so a symbol always means there is something to look at.
//
// The syncing one is the phone's own: the logo's hexagon with a dot for each device, which swap places, and
// the phone upright in the middle. Not the desktop's Orbit, which is the button that organises the Vault.

import type { ReactNode } from 'react';
import { Easing, useAnimatedStyle, useDerivedValue, useReducedMotion, withRepeat, withTiming } from 'react-native-reanimated';
import Svg, { Circle, Path, Rect } from 'react-native-svg';

import { View } from '@/tw';
import { Animated } from '@/tw/animated';
import { useTokens } from '@/hooks/use-tokens';
import type { SyncHealth } from '@/lib/sync-state';

const FILL = { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 } as const;

/** The hexagon with the phone in it, 24 units like every icon here. `turning` while a sync runs. */
export function PhoneSyncIcon({ size, color, solid = false, turning = false }: {
  size: number;
  color: string;
  /** For small sizes: an outlined phone that small is a smudge. */
  solid?: boolean;
  turning?: boolean;
}) {
  const reduceMotion = useReducedMotion();
  const moving = turning && !reduceMotion;
  const turn = useDerivedValue(
    () => (moving ? withRepeat(withTiming(180, { duration: 1300, easing: Easing.bezier(0.65, 0, 0.35, 1) }), -1, false) : 0),
    [moving],
  );
  const style = useAnimatedStyle(() => ({ transform: [{ rotate: `${turn.value}deg` }] }));
  const line = { stroke: color, strokeWidth: solid ? 2.4 : 1.7, strokeLinecap: 'round', strokeLinejoin: 'round', fill: 'none' } as const;
  return (
    <View style={{ width: size, height: size }}>
      <Animated.View style={[FILL, style]}>
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Path d="M20.2 9.7V16.75L12 21.5L8 19.2M3.8 14.3V7.25L12 2.5L16 4.8" {...line} />
          <Circle cx={20.2} cy={7.25} r={2} {...line} />
          <Circle cx={3.8} cy={16.75} r={2} {...line} />
        </Svg>
      </Animated.View>
      <View style={FILL}>
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Rect x={9.3} y={7.6} width={5.4} height={8.8} rx={1.4} {...line} {...(solid ? { fill: color, stroke: 'none' } : null)} />
          {solid ? null : <Path d="M11.5 14h1" {...line} />}
        </Svg>
      </View>
    </View>
  );
}

/** `ground` is what it lies on: the marks inside a symbol are cut out in it. */
export function SyncSymbol({ health, ground, size = 18 }: { health: SyncHealth; ground: string; size?: number }) {
  const tokens = useTokens();
  const cut = { stroke: ground, strokeWidth: 2.1, strokeLinecap: 'round', strokeLinejoin: 'round', fill: 'none' } as const;
  const disc = (color: string, inside: ReactNode) => (
    <Svg width={size} height={size} viewBox="0 0 20 20">
      <Circle cx={10} cy={10} r={9} fill={color} />
      {inside}
    </Svg>
  );
  switch (health) {
    case 'syncing':
      return <PhoneSyncIcon size={size + 3} color={tokens.info} solid turning />;
    // A PC that is off is no error, so this one is grey (user, 2026-12-29).
    case 'away':
    case 'never':
      return disc(tokens['muted-foreground'], <Rect x={4.8} y={8.3} width={10.4} height={3.4} rx={1} fill={ground} />);
    case 'paused':
      return disc(tokens.warn, <Path d="M10 4.7v6.2M7.1 8.3l2.9 2.9 2.9-2.9M6.3 14.5h7.4" {...cut} strokeWidth={1.9} />);
    case 'failed':
      return disc(
        tokens.destructive,
        <>
          <Path d="M10 5.6v5" {...cut} />
          <Circle cx={10} cy={14} r={1.3} fill={ground} />
        </>,
      );
    case 'pending':
    case 'ok':
      return <View style={{ width: 11, height: 11, borderRadius: 5.5, backgroundColor: tokens.success }} />;
  }
}
