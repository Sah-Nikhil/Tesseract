// A short fade where scrolling content meets a fixed header, so a row cut at that edge
// reads as "more above" rather than as a rendering fault. It sits inside the list's own
// parent, draws the screen's ground colour, and takes no touches.
import { View } from 'react-native';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';

import { useTokens } from '@/hooks/use-tokens';

export function EdgeFade({ height = 40 }: { height?: number }) {
  const tokens = useTokens();
  return (
    <View pointerEvents="none" style={{ position: 'absolute', top: 0, left: 0, right: 0, height }}>
      <Svg width="100%" height="100%">
        <Defs>
          <LinearGradient id="edge-fade" x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0" stopColor={tokens.background} stopOpacity={1} />
            {/* Solid for the first stretch: a line half-faded right under the header reads
                as text ghosting through it. */}
            <Stop offset="0.4" stopColor={tokens.background} stopOpacity={1} />
            <Stop offset="0.6" stopColor={tokens.background} stopOpacity={0.8} />
            <Stop offset="0.8" stopColor={tokens.background} stopOpacity={0.35} />
            <Stop offset="1" stopColor={tokens.background} stopOpacity={0} />
          </LinearGradient>
        </Defs>
        <Rect x="0" y="0" width="100%" height="100%" fill="url(#edge-fade)" />
      </Svg>
    </View>
  );
}
