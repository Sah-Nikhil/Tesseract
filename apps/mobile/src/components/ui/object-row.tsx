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

export function ObjectRow({
  object,
  onPress,
  onLongPress,
  divider = false,
}: {
  object: TesseractObject;
  onPress: () => void;
  onLongPress?: () => void;
  /** Draws an inset rule ABOVE the row. Top rather than bottom, so a list can set
   *  it on every row except the first and never leave a stray rule hanging under
   *  the last one against the card's own edge — which is what a `border-b` per
   *  row always does and why the previous version's was removed. */
  divider?: boolean;
}) {
  const meta = TYPE_META[object.type];
  const tokens = useTokens();
  const snippet = snippetOf(object);
  const duration = formatDuration(object.durationMs);
  const tint = TYPE_TINTS_HEX[object.type] ?? TYPE_TINTS_HEX.note;

  return (
    <View>
      {divider ? <View className="ml-[68px] h-px bg-hairline-bottom" /> : null}
      <PressableSurface
        onPress={onPress}
        onLongPress={onLongPress}
        delayLongPress={350}
        accessibilityLabel={rowLabel(object)}
        className="flex-row items-center gap-3 px-4 py-3"
      >
        <View
          className="items-center justify-center"
          style={{
            width: 36,
            height: 36,
            borderRadius: 12,
            backgroundColor: tint,
            // The tint disc now carries the same lit-top-edge rule as every other
            // raised thing on screen. Without it the discs are the one element
            // that still reads as a flat sticker on a physical surface.
            borderTopWidth: 1,
            borderColor: withAlpha(tokens['tint-foreground'], 0.18),
          }}
        >
          <Ionicons name={meta.icon} size={17} color={tokens['tint-foreground']} />
        </View>
        <View className="flex-1">
          <Text variant="bodyStrong" numberOfLines={1}>
            {rowLabel(object)}
          </Text>
          {snippet ? (
            <Text variant="caption" className="mt-0.5" numberOfLines={1}>
              {snippet}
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
