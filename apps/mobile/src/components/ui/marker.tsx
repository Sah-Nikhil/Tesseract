import { Ionicons } from '@expo/vector-icons';

import { Text, View } from '@/tw';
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
    <View className="flex-row items-center gap-1.5">
      {icon ? <Ionicons name={icon} size={12} color={iconMuted} /> : null}
      <Text className="text-muted-foreground text-xs font-medium">{label}</Text>
    </View>
  );
  if (!separator) {
    return <View className={`items-center py-1.5 ${className ?? ''}`}>{content}</View>;
  }
  return (
    <View className={`flex-row items-center gap-3 py-2 ${className ?? ''}`}>
      <View className="flex-1 h-px bg-border" />
      {content}
      <View className="flex-1 h-px bg-border" />
    </View>
  );
}
