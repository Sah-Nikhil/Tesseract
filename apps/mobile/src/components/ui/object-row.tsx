import type { TesseractObject } from '@tesseract/shared';
import { Ionicons } from '@expo/vector-icons';

import { View } from '@/tw';
import { useTokens } from '@/hooks/use-tokens';
import { highlightSegments } from '@/lib/highlight';
import { cardText, matchedDetail } from '@/lib/object-card';
import { TYPE_META } from '@/lib/object-display';
import type { IoniconName } from './primitives';
import { PressableSurface } from './pressable-surface';
import { RADIUS } from './surface';
import { Text } from './text';

/**
 * An Object in a list: Home, every view of the Vault, an open folder or Tag, and Search.
 *
 * v0.45.1 (user, 2026-12-28): a card of its own, as in the approved mock-up. Before, rows shared one
 * card with lines between them, and the Timeline had cards of a second kind on a thread. The words are
 * `lib/object-card.ts`; the corner and colour here are the app's one card.
 */

/** Matched words stand out by role: a detail's are stronger than the grey around them, and
 *  a title is already strong, so its are in the warm text colour. No tinted background: a
 *  nested Text can't round one on Android. */
function Highlighted({ text, query, variant }: { text: string; query: string; variant: 'body' | 'bodyStrong' | 'detail' }) {
  const marked = variant === 'detail' ? 'font-medium text-foreground' : 'text-accent-text';
  return (
    <>
      {highlightSegments(text, query).map((segment, i) =>
        segment.match ? (
          <Text key={i} variant={variant} className={marked}>
            {segment.text}
          </Text>
        ) : (
          segment.text
        ),
      )}
    </>
  );
}

export interface ObjectRowProps {
  object: TesseractObject;
  onPress: () => void;
  onLongPress?: () => void;
  /** A keyword search's words, marked in the title and preview to show why this matched. */
  highlight?: string;
  /** Offered to a screen reader as "Move to Trash". By touch it is a swipe (`vault/trash-row.tsx`). */
  onDelete?: () => void;
}

const TRASH_ACTION = [{ name: 'trash', label: 'Move to Trash' }];

export function ObjectRow({ object, onPress, onLongPress, highlight, onDelete }: ObjectRowProps) {
  const tokens = useTokens();
  const card = cardText(object);
  const titleVariant = card.plain ? 'body' : 'bodyStrong';
  const detail = highlight ? matchedDetail(object, card, highlight) : card.detail;

  return (
    <PressableSurface
      onPress={onPress}
      onLongPress={onLongPress}
      delayLongPress={350}
      accessibilityActions={onDelete ? TRASH_ACTION : undefined}
      onAccessibilityAction={onDelete}
      accessibilityLabel={detail ? `${card.title}, ${detail}` : card.title}
      className="mb-[9px] flex-row items-start gap-[12px] bg-accent-subtle px-[15px] py-[13px]"
      style={{ borderRadius: RADIUS.card, borderCurve: 'continuous' }}
    >
      {card.plain ? null : (
        <Ionicons name={`${TYPE_META[object.type].icon}-outline` as IoniconName} size={21} color={tokens['accent-text']} />
      )}
      <View className="flex-1">
        <Text variant={titleVariant} numberOfLines={card.plain ? 4 : 2}>
          {highlight ? <Highlighted text={card.title} query={highlight} variant={titleVariant} /> : card.title}
        </Text>
        {detail ? (
          <Text variant="detail" className="mt-px" numberOfLines={2}>
            {highlight ? <Highlighted text={detail} query={highlight} variant="detail" /> : detail}
          </Text>
        ) : null}
      </View>
    </PressableSurface>
  );
}

/** Compact date: "6 Aug" within the year, "Aug 24" beyond it.
 *
 *  Takes the timestamp as an argument and formats only that — deliberately no
 *  `Date.now()` anywhere, because an impure call during render is a React
 *  Compiler **error** in this app (see apps/mobile/CLAUDE.md). "2 days ago" would
 *  need the current time and therefore a ticking state; an absolute date needs
 *  neither and does not go stale on screen. */
export function shortDate(ms: number, nowYear: number): string {
  const d = new Date(ms);
  return d.getFullYear() === nowYear
    ? d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
    : d.toLocaleDateString(undefined, { month: 'short', year: 'numeric' });
}
