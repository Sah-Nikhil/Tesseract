import { useEffect, useState } from 'react';
import { Ionicons } from '@expo/vector-icons';

import { View } from '@/tw';
import { Button } from '@/components/ui/button';
import { RADIUS } from '@/components/ui/surface';
import { Text } from '@/components/ui/text';
import { useTokens } from '@/hooks/use-tokens';
import { interruptedLabel } from '@/lib/recording-interrupt';

/** How long Discard waits for its second tap. */
const CONFIRM_MS = 4000;

export interface InterruptedRecordingCardProps {
  durationMs: number;
  /** False once Finish began (its parts may already be one file): only Finish and Discard. */
  canResume: boolean;
  /** A button of this card is working (the whole card dims and ignores taps). */
  busy: boolean;
  /** Another card's button is working. */
  locked: boolean;
  onResume: () => void;
  onFinish: () => void;
  onDiscard: () => void;
}

/**
 * v0.37 (ADR-0058, 2026-12-12): a recording the app was killed in, shown paused above the
 * composer until the user decides. Resume records on (the parts become one memo), Finish
 * makes it a memo now, Discard deletes it — with a second tap, because it cannot be undone.
 */
export function InterruptedRecordingCard({
  durationMs,
  canResume,
  busy,
  locked,
  onResume,
  onFinish,
  onDiscard,
}: InterruptedRecordingCardProps) {
  const tokens = useTokens();
  const [confirming, setConfirming] = useState(false);

  useEffect(() => {
    if (!confirming) return;
    const t = setTimeout(() => setConfirming(false), CONFIRM_MS);
    return () => clearTimeout(t);
  }, [confirming]);

  const disabled = busy || locked;

  return (
    <View
      className="gap-2 bg-surface-raised px-4 py-3"
      style={{
        borderRadius: RADIUS.md,
        borderWidth: 1,
        borderColor: tokens['hairline-top'],
        opacity: busy ? 0.6 : 1,
      }}
      accessibilityLabel={interruptedLabel(durationMs)}
    >
      <View className="flex-row items-center gap-2">
        <Ionicons name="pause-circle" size={20} color={tokens.primary} />
        <Text variant="bodyStrong" className="flex-1">
          {interruptedLabel(durationMs)}
        </Text>
      </View>
      <Text variant="caption">
        {canResume
          ? 'The app closed while you were recording. Resume adds to it; Finish keeps it as a memo.'
          : 'This recording could not be saved as a memo yet. Its audio is kept: Finish tries again, and you can record a new one.'}
      </Text>
      <View className="flex-row flex-wrap gap-2">
        {canResume ? <Button size="sm" icon="mic" label="Resume" onPress={onResume} disabled={disabled} /> : null}
        <Button size="sm" icon="checkmark" label="Finish" onPress={onFinish} disabled={disabled} />
        <Button
          size="sm"
          variant="destructive"
          icon="trash-outline"
          label={confirming ? 'Tap again to discard' : 'Discard'}
          accessibilityLabel={confirming ? 'Tap again to discard the recording' : 'Discard recording'}
          disabled={disabled}
          onPress={() => {
            if (!confirming) {
              setConfirming(true);
              return;
            }
            setConfirming(false);
            onDiscard();
          }}
        />
      </View>
    </View>
  );
}
