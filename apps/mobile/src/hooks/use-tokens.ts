import { HEX } from '@tesseract/shared';
import type { Palette } from '@tesseract/shared';

import { useColorScheme } from '@/hooks/use-color-scheme';

/** The current theme's palette as hex, from the same source as the CSS tokens
 *  (packages/shared/src/tokens.ts → `bun run tokens`).
 *
 *  Use this ONLY where a raw color string is unavoidable — Ionicons `color`,
 *  `shadowColor`, tentap's editor theme. Anything styleable should use a Tailwind
 *  class (`text-muted-foreground`, `bg-card`), which resolves the same token
 *  through global.css. A literal hex in a component is always a bug now: it can't
 *  follow the theme and it silently drifts from desktop. */
export function useTokens(): Palette {
  const scheme = useColorScheme();
  return HEX[scheme === 'dark' ? 'dark' : 'light'];
}
