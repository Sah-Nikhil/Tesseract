import { useState } from 'react';
import { useRouter } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import { formatBadgeCount } from '@tesseract/shared';

import { View, Pressable } from '@/tw';
import { Button } from '@/components/ui/button';
import { Sheet } from '@/components/ui/sheet';
import { Text } from '@/components/ui/text';
import { useTokens } from '@/hooks/use-tokens';
import { getDb } from '@/db';
import { countPipelineQueue } from '@/db/queries';
import { usePipelineRunning } from '@/hooks/use-pipeline-activity';
import { SLOP_TOWARD_QUEUE } from './SyncStatusDot';

// v0.26 (ADR-0041): the Capture Stream's entry point into `/transcription-queue`.
//
// A dot beside the title, in `ScreenHeader`'s `accessory` slot — the same seam
// `SyncStatusDot` uses, and for the same reason ADR-0036 gives: `ui/bloom.tsx` is
// one per screen, so a second light source is not available and a second banner
// would cost a row of the Stream permanently.
//
// It renders nothing at all when the queue is empty. A status indicator that is
// always present stops being read, and "there is nothing being transcribed" is the
// normal state of this app.

export const TRANSCRIPTION_QUEUE_KEY = ['transcriptionQueueCounts'];

export function TranscriptionQueueDot() {
  const router = useRouter();
  const tokens = useTokens();
  const [open, setOpen] = useState(false);

  // Subscription, not a poll: a short memo's stage is often over inside the 4s
  // refetch below, so "working right now" would otherwise almost never show.
  const running = usePipelineRunning();

  const { data: counts = { pending: 0, failed: 0 } } = useQuery({
    queryKey: TRANSCRIPTION_QUEUE_KEY,
    queryFn: async () => {
      const db = await getDb();
      return countPipelineQueue(db);
    },
    refetchInterval: 4000,
  });

  const total = counts.pending + counts.failed;
  if (total === 0) return null;

  const color =
    counts.failed > 0 ? tokens.destructive : running ? tokens.primary : tokens['muted-foreground'];

  return (
    <>
      <Pressable
        onPress={() => setOpen(true)}
        accessibilityRole="button"
        accessibilityLabel={`Transcription queue: ${counts.pending} waiting, ${counts.failed} failed`}
        // v0.30.4: a dot and a digit are ~20dp tall; the same padding
        // `SyncStatusDot` beside it already carries. v0.31.1: only a sliver toward the
        // sync dot on the left, or this slop covers that dot and steals its tap.
        hitSlop={{ top: 12, bottom: 12, left: SLOP_TOWARD_QUEUE, right: 12 }}
        className="flex-row items-center gap-1.5 px-1 py-1"
      >
        <View className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: color }} />
        <Text variant="caption">{formatBadgeCount(total)}</Text>
      </Pressable>

      {/* Mounted only while open — the sheet's own header spells out why (a
          synchronous setState inside an effect is a lint error under the React
          Compiler, and mounting on open is how the dialogs this replaced avoided
          seeding state from props). */}
      {open ? (
        <Sheet open onClose={() => setOpen(false)} title="Transcription queue">
          <View className="gap-3 px-4 pb-4">
            <Text variant="body">
              {counts.pending} waiting
              {counts.failed > 0 ? `, ${counts.failed} failed` : ''}.
            </Text>
            <Text variant="caption">
              Transcription runs on this phone, one memo at a time. It keeps going with the screen
              off — a notification shows while it is working.
            </Text>
            <Button
              label="Open queue"
              icon="list"
              block
              onPress={() => {
                setOpen(false);
                router.push('/transcription-queue');
              }}
            />
          </View>
        </Sheet>
      ) : null}
    </>
  );
}
