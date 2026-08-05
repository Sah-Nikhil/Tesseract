import { Ionicons } from '@expo/vector-icons';
import { formatDuration, TYPE_TINTS_HEX, type TesseractObject } from '@tesseract/shared';

import { flattenTiptap } from '@/db/flatten';
import { TYPE_META, rowLabel } from '@/lib/object-display';
import { useTokens } from '@/hooks/use-tokens';
import { Pressable, Text, View } from '@/tw';

/**
 * v0.20.8: the list row for Browse and Search.
 *
 * Both screens rendered a bare `<Text>{rowLabel(item)}</Text>` — one line, no type,
 * no preview. A voice memo, a photo and a note were three identical strings, and an
 * untitled Object read as the literal `(image)`. Reported as "in search I can only
 * see the title of the note". The Timeline already had icon + type + snippet; this is
 * that row, scaled down for a flat list, so the three surfaces stop disagreeing about
 * what an Object looks like.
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
}: {
  object: TesseractObject;
  onPress: () => void;
  onLongPress?: () => void;
}) {
  const meta = TYPE_META[object.type];
  const tokens = useTokens();
  const snippet = snippetOf(object);
  const duration = formatDuration(object.durationMs);
  const tint = TYPE_TINTS_HEX[object.type] ?? TYPE_TINTS_HEX.note;

  return (
    <Pressable
      onPress={onPress}
      onLongPress={onLongPress}
      delayLongPress={350}
      accessibilityHint={onLongPress ? 'Press and hold to rename' : undefined}
      className="flex-row items-center gap-3 px-4 py-3 border-b border-border"
    >
      <View
        className="items-center justify-center rounded-full"
        style={{ width: 32, height: 32, backgroundColor: tint }}
      >
        <Ionicons name={meta.icon} size={16} color={tokens['tint-foreground']} />
      </View>
      <View className="flex-1">
        <Text className="text-foreground" numberOfLines={1}>
          {rowLabel(object)}
        </Text>
        {snippet ? (
          <Text className="text-muted-foreground text-xs mt-0.5" numberOfLines={1}>
            {snippet}
          </Text>
        ) : (
          // No preview to show (a photo, a PDF) — say what it is instead of leaving
          // the row a bare title, which is what made every type look alike.
          <Text className="text-muted-foreground text-xs mt-0.5">
            {duration ? `${meta.label} · ${duration}` : meta.label}
          </Text>
        )}
      </View>
    </Pressable>
  );
}
