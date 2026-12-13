import { cn } from '@/lib/cn';
import { excerptAround, highlightSegments } from '@/lib/highlight';
import { Ionicons } from '@expo/vector-icons';
import { formatDuration, TYPE_TINTS_HEX, type TesseractObject } from '@tesseract/shared';

import { flattenTiptap } from '@/db/flatten';
import { TYPE_META, rowLabel } from '@/lib/object-display';
import { useTokens } from '@/hooks/use-tokens';
import { withAlpha } from '@/lib/color';
import { Text } from './text';
import { PressableSurface } from './pressable-surface';
import { View } from '@/tw';

/**
 * v0.20.8: the list row for Browse, Search and Notes.
 *
 * Browse and Search each rendered a bare `<Text>{rowLabel(item)}</Text>` — one line,
 * no type, no preview. A voice memo, a photo and a note were three identical strings,
 * and an untitled Object read as the literal `(image)`. Reported as "in search I can
 * only see the title of the note". The Timeline already had icon + type + snippet;
 * this is that row, scaled down for a flat list, so the surfaces stop disagreeing
 * about what an Object looks like.
 *
 * v0.24 (ADR-0036): Notes joined them. It had a fourth private row idiom (`NoteRow`)
 * that showed a title and an 80-character preview and nothing else, which is the
 * exact situation this component was created to end.
 *
 * Also v0.24: the row no longer draws its own `border-b`. Rows now live inside a
 * `Group` card, which owns the dividers between its children — a row that draws its
 * own bottom border inside a Group produces a doubled line at every boundary and a
 * stray one under the last item.
 *
 * Kept separate from `TimelineRow` on purpose rather than extracted from it: that one
 * carries the spine, the entering animation and the day grouping, none of which mean
 * anything in a flat list.
 */

/** Preview line: the AI summary if there is one, else the body text. Same precedence
 *  the Timeline uses — a summary is about the Object, the body is just its start. */
export function snippetOf(o: TesseractObject): string | null {
  const summary = o.aiSummary?.trim();
  if (summary) return summary;
  const flat = flattenTiptap(o.content).trim();
  return flat || null;
}

/** Matched words stand out by role: a preview's are stronger than the grey around them, and
 *  a title is already strong, so its are in the warm text colour. No tinted background: a
 *  nested Text can't round one on Android. */
function Highlighted({ text, query, variant }: { text: string; query: string; variant: 'bodyStrong' | 'caption' }) {
  const marked = variant === 'caption' ? 'font-medium text-foreground' : 'text-accent-text';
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

export function ObjectRow({
  object,
  onPress,
  onLongPress,
  divider = false,
  showIcon = true,
  titleLines = 1,
  highlight,
  trailing,
}: {
  object: TesseractObject;
  onPress: () => void;
  onLongPress?: () => void;
  /** Draws an inset rule ABOVE the row. Top rather than bottom, so a list can set
   *  it on every row except the first and never leave a stray rule hanging under
   *  the last one against the card's own edge — which is what a `border-b` per
   *  row always does and why the previous version's was removed. */
  divider?: boolean;
  /** Hide the type disc on a SINGLE-TYPE list (v0.24.1). On Notes, every row is a
   *  note, so fourteen identical tinted discs carry no information at all — they
   *  just make the screen read as one repeating texture. The disc earns its place
   *  on Browse and Search, where types are mixed. */
  showIcon?: boolean;
  /** How many lines a long title may take before it's cut. */
  titleLines?: number;
  /** A keyword search's words, marked in the title and preview to show why this matched. */
  highlight?: string;
  /** Right-aligned slot. Used to put a date where the redundant disc was, so a
   *  single-type list still has something that varies down the column. */
  trailing?: React.ReactNode;
}) {
  const meta = TYPE_META[object.type];
  const tokens = useTokens();
  const snippet = snippetOf(object);
  const duration = formatDuration(object.durationMs);
  const tint = TYPE_TINTS_HEX[object.type] ?? TYPE_TINTS_HEX.note;

  return (
    <View>
      {/* Inset to the text it sits under and running to the right edge, like a `Group`'s. */}
      {divider ? <View className={cn('h-px bg-hairline-bottom', showIcon ? 'ml-[68px]' : 'ml-4')} /> : null}
      <PressableSurface
        onPress={onPress}
        onLongPress={onLongPress}
        delayLongPress={350}
        accessibilityLabel={rowLabel(object)}
        className="flex-row items-center gap-3 px-4 py-3"
      >
        {showIcon ? (
          <View
            className="items-center justify-center"
            style={{
              width: 36,
              height: 36,
              borderRadius: 18,
              backgroundColor: tint,
              // The tint disc now carries the same lit-top-edge rule as every
              // other raised thing on screen. Without it the discs are the one
              // element that still reads as a flat sticker on a physical surface.
              borderTopWidth: 1,
              borderColor: withAlpha(tokens['tint-foreground'], 0.18),
            }}
          >
            <Ionicons name={meta.icon} size={17} color={tokens['tint-foreground']} />
          </View>
        ) : null}
        <View className="flex-1">
          {/* The date shares the title's line and no other, so the preview below keeps the
              row's whole width instead of stopping short of an empty column. */}
          <View className="flex-row items-start">
            <Text variant="body" className="flex-1 font-medium" numberOfLines={titleLines}>
              {highlight ? <Highlighted text={rowLabel(object)} query={highlight} variant="bodyStrong" /> : rowLabel(object)}
            </Text>
            {trailing ? <View className="ml-3 min-w-[44px] items-end pt-[3px]">{trailing}</View> : null}
          </View>
          {snippet ? (
            <Text variant="caption" className="mt-0.5" numberOfLines={1}>
              {highlight ? (
                <Highlighted text={excerptAround(snippet, highlight)} query={highlight} variant="caption" />
              ) : (
                snippet
              )}
            </Text>
          ) : (
            // No preview to show (a photo, a PDF) — say what it is instead of
            // leaving the row a bare title, which made every type look alike.
            <Text variant="caption" className="mt-0.5">
              {duration ? `${meta.label} · ${duration}` : meta.label}
            </Text>
          )}
        </View>
      </PressableSurface>
    </View>
  );
}

/** Compact date for a list row: "6 Aug" within the year, "Aug 24" beyond it.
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
