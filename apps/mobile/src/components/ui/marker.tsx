import { Ionicons } from '@expo/vector-icons';

import { View } from '@/tw';
import { cn } from '@/lib/cn';
import { Text } from './text';
import { useIconMuted, type IoniconName } from './primitives';

// RN port of shadcn/ui's chat Marker — labeled separators (day boundaries) and
// centered system notes (sync status, "Filed") in the Capture Stream.

/** `separator` draws the hairline rules either side of the label (day
 * boundaries); without it the Marker is a bare centered system note. */
export function Marker({
  label,
  icon,
  separator = false,
  className,
}: {
  label: string;
  icon?: IoniconName;
  separator?: boolean;
  className?: string;
}) {
  const iconMuted = useIconMuted();
  const content = (
    // v0.24: the day label sits in a small raised chip rather than floating bare
    // between two rules. In an inverted stream of cards, an unbacked label reads
    // as a stray line of text belonging to the bubble above it.
    <View className="flex-row items-center gap-1.5 rounded-full bg-surface-raised px-2.5 py-1">
      {icon ? <Ionicons name={icon} size={12} color={iconMuted} /> : null}
      <Text variant="overline">{label}</Text>
    </View>
  );
  if (!separator) {
    return <View className={cn('items-center py-1.5', className)}>{content}</View>;
  }
  return (
    <View className={cn('flex-row items-center gap-3 py-3', className)}>
      <View className="h-px flex-1 bg-hairline-bottom" />
      {content}
      <View className="h-px flex-1 bg-hairline-bottom" />
    </View>
  );
}
