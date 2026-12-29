// v0.45.1: what every section shares behind its content and in front of it: the one warm light, and the
// two fades that lists scroll away under.

import { LinearGradient } from '@/tw';
import { useTokens } from '@/hooks/use-tokens';
import { withAlpha } from '@/lib/color';

/** Under the top bar. Solid behind the bar itself, so nothing reads through it. */
export function TopFade({ height }: { height: number }) {
  const ground = useTokens().background;
  return (
    <LinearGradient
      pointerEvents="none"
      colors={[ground, ground, withAlpha(ground, 0)]}
      locations={[0, 0.84, 1]}
      style={{ position: 'absolute', top: 0, left: 0, right: 0, height }}
    />
  );
}

/** Behind the Views and + buttons. Drawn by the screen, before its own buttons. */
export function BottomFade() {
  const ground = useTokens().background;
  return (
    <LinearGradient
      pointerEvents="none"
      colors={[withAlpha(ground, 0), withAlpha(ground, 0.85)]}
      locations={[0, 0.7]}
      style={{ position: 'absolute', bottom: 0, left: 0, right: 0, height: 104 }}
    />
  );
}
