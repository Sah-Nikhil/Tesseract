// v0.35 round 12: the note screen's sign that the desktop refused this note's pending push
// (`lib/push-refusal.ts`). A background sync keeps the phone's edit pending instead of
// clearing it, so nothing is overwritten; this strip says so and opens History, where
// "Take the desktop's version" resolves the conflict and keeps the phone's version on the
// note (`components/phone-copy-strip.tsx`).

import { View } from '@/tw';
import { Button } from '@/components/ui/button';
import { Text } from '@/components/ui/text';
import { PUSH_REFUSED_MESSAGE } from '@/lib/push-refusal';

export function PushRefusedStrip({ onOpenHistory }: { onOpenHistory: () => void }) {
  return (
    <View className="gap-2 bg-muted px-4 py-2">
      <Text variant="caption" className="text-foreground">
        {PUSH_REFUSED_MESSAGE}
      </Text>
      <View className="flex-row justify-end">
        <Button label="Open History" icon="time-outline" size="sm" variant="ghost" onPress={onOpenHistory} />
      </View>
    </View>
  );
}
