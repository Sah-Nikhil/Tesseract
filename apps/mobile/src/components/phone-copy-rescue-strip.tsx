// v0.35 round 13: the note screen's sign that this note is a phone copy that became a note
// of its own (`lib/phone-copy-rescue.ts`): its note was deleted on the desktop, or stayed in
// the Vault this phone was paired with before. It is an ordinary note; the strip only says
// where it came from, until the user dismisses it.

import { useState } from 'react';

import { View } from '@/tw';
import { Button } from '@/components/ui/button';
import { Text } from '@/components/ui/text';
import { rescueMessage, type PhoneCopyRescue } from '@/lib/phone-copy-rescue';
import { showToast } from '@/lib/toast';

export function PhoneCopyRescueStrip({
  rescue,
  dismiss,
}: {
  rescue: PhoneCopyRescue;
  dismiss: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <View className="gap-2 bg-muted px-4 py-2">
      <Text variant="caption" className="text-foreground">
        {rescueMessage(rescue)}
      </Text>
      <View className="flex-row justify-end">
        <Button
          label="Dismiss"
          size="sm"
          variant="ghost"
          disabled={busy}
          onPress={() => {
            setBusy(true);
            dismiss()
              .catch((e: unknown) => showToast(`Couldn't dismiss this (${String(e)})`))
              .finally(() => setBusy(false));
          }}
        />
      </View>
    </View>
  );
}
