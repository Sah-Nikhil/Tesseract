import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'expo-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import { useSharedValue, useAnimatedStyle, runOnJS, withTiming } from 'react-native-reanimated';
import { Ionicons } from '@expo/vector-icons';
import { formatDuration } from '@tesseract/shared';

import { View, ScrollView } from '@/tw';
import { Animated } from '@/tw/animated';
import { Bloom } from '@/components/ui/bloom';
import { Button } from '@/components/ui/button';
import { ScreenHeader } from '@/components/ui/screen-header';
import { Sheet } from '@/components/ui/sheet';
import { Surface, RADIUS } from '@/components/ui/surface';
import { Text } from '@/components/ui/text';
import { EmptyState } from '@/components/ui/primitives';
import { PressableSurface, hitSlopFor } from '@/components/ui/pressable-surface';
import { useTokens } from '@/hooks/use-tokens';
import { getDb } from '@/db';
import {
  countPipelineQueue,
  listPipelineQueue,
  retryAllStuckPipeline,
  retryPipelineStage,
  setPipelinePriority,
  type PipelineQueueRow,
} from '@/db/queries';
import { MISSING_SHARED_AUDIO_REASON, parseStage, stageLabel } from '@/ai/pipelineStage';
import { runPipelineQueue } from '@/ai/pipeline';
import { usePipelineCurrentMemo, usePipelineRunning } from '@/hooks/use-pipeline-activity';
import { moveToBottom, moveToIndex, moveToTop, type PriorityWrite } from '@/lib/queue-reorder';

// v0.26 (ADR-0041) D4: the queue is a route, not a sheet.
//
// Drag-to-reorder inside `ui/sheet.tsx` fights the sheet's own pan gesture — two
// vertical gestures on the same surface, where the one you did not mean is the one
// that wins — and the row needs enough width to show a stage, an attempt count and
// an error string at once. Settings and the Capture Stream header both link here
// (the user asked for both entry points); neither of them holds the list.

const QUEUE_KEY = ['transcriptionQueue'];

/** Fixed height is what makes a hand-rolled drag possible: the target index is
 *  `round(translationY / ROW_H)` and nothing has to be measured. */
const ROW_H = 84;

/** A ticking clock in state. `Date.now()` in render is an impure call the React
 *  Compiler rejects (see `SyncStatusDot`'s `useNow`), and a backoff countdown is
 *  exactly a thing that has to keep moving. */
function useNow(intervalMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), intervalMs);
    return () => {
      clearInterval(t);
    };
  }, [intervalMs]);
  return now;
}

function captureLabel(ms: number): string {
  // `new Date(ms)` with an argument, never a bare `new Date()`: same purity rule as
  // `useNow` above.
  return new Date(ms).toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function waitLabel(nextAt: number, now: number): string {
  const seconds = Math.max(0, Math.ceil((nextAt - now) / 1000));
  if (seconds >= 60) return `Retrying in ${Math.ceil(seconds / 60)} min`;
  return `Retrying in ${seconds}s`;
}

interface RowState {
  /** What the row is doing, in words. */
  status: string;
  /** Whether that status is a failure — drives the colour and the retry action. */
  failed: boolean;
  /** The reason, when there is one to show. */
  reason: string | null;
}

function rowState(
  row: PipelineQueueRow,
  working: boolean,
  queueRunning: boolean,
  now: number,
): RowState {
  const parsed = parseStage(row.stage);
  const label = stageLabel(parsed.step);

  if (working) return { status: `${label}…`, failed: false, reason: null };

  if (parsed.failed) {
    return {
      status: `${label} failed`,
      failed: true,
      // ADR-0030's fallback for a row that failed before the reason column existed.
      // "No reason" and "reason not recorded" are different claims and the screen
      // must not make the first one.
      reason: row.error ?? 'Reason not recorded.',
    };
  }

  if (row.nextAt !== null && row.nextAt > now) {
    return { status: waitLabel(row.nextAt, now), failed: false, reason: row.error };
  }

  // `pipeline_started_at` is stamped at the top of a stage and cleared when the stage
  // ends — so a row that still carries one while the queue is NOT running is a stage
  // that was interrupted: the app was killed, or Android froze the process, part-way
  // through. That is the exact condition this whole phase is about, and saying
  // "Queued" for it would hide the one case worth naming. It is not a failure and
  // needs no action: `pending_pipeline` is persisted, so the next drain picks it up
  // at the same stage.
  if (!queueRunning && row.startedAt !== null) {
    return { status: `${label} was interrupted — will resume`, failed: false, reason: row.error };
  }

  const attempt = parsed.attempts > 0 ? ` · attempt ${parsed.attempts + 1}` : '';
  return { status: `Queued for ${label.toLowerCase()}${attempt}`, failed: false, reason: row.error };
}

export default function TranscriptionQueueScreen() {
  const router = useRouter();
  const qc = useQueryClient();
  const tokens = useTokens();
  const now = useNow(1000);
  const workingId = usePipelineCurrentMemo();
  const queueRunning = usePipelineRunning();
  const [menuFor, setMenuFor] = useState<string | null>(null);

  const { data: rows = [] } = useQuery({
    queryKey: QUEUE_KEY,
    queryFn: async () => {
      const db = await getDb();
      return listPipelineQueue(db);
    },
    refetchInterval: 2000,
  });

  const { data: counts = { pending: 0, failed: 0 } } = useQuery({
    queryKey: [...QUEUE_KEY, 'counts'],
    queryFn: async () => {
      const db = await getDb();
      return countPipelineQueue(db);
    },
    refetchInterval: 2000,
  });

  const refresh = useCallback(() => {
    void qc.invalidateQueries({ queryKey: QUEUE_KEY });
  }, [qc]);

  const commitWrites = useCallback(
    async (writes: PriorityWrite[]) => {
      if (writes.length === 0) return;
      const db = await getDb();
      for (const w of writes) {
        await setPipelinePriority(db, w.id, w.priority);
      }
      refresh();
    },
    [refresh],
  );

  const onDrop = useCallback(
    (id: string, toIndex: number) => {
      void commitWrites(moveToIndex(rows, id, toIndex));
    },
    [commitWrites, rows],
  );

  const onRunNow = useCallback(() => {
    void runPipelineQueue().then(refresh);
    refresh();
  }, [refresh]);

  const onRetryAll = useCallback(() => {
    void (async () => {
      const db = await getDb();
      await retryAllStuckPipeline(db);
      refresh();
      await runPipelineQueue();
      refresh();
    })();
  }, [refresh]);

  const onRetryOne = useCallback(
    (id: string) => {
      setMenuFor(null);
      void (async () => {
        const db = await getDb();
        await retryPipelineStage(db, id);
        refresh();
        await runPipelineQueue();
        refresh();
      })();
    },
    [refresh],
  );

  return (
    <View className="flex-1 bg-background">
      <Bloom />
      {/* v0.30.4: no eyebrow. "On this phone" was said three times on one screen —
          eyebrow, summary line and empty-state hint. */}
      <ScreenHeader title="Transcription queue" onBack={() => router.back()} />

      <ScrollView className="flex-1" contentContainerClassName="px-4 pb-16 pt-1">
        {/* The actions appear only when there is something for them to act on. Both
            buttons used to show on an empty queue, "Retry all failed" disabled in a
            way that read as enabled. */}
        {counts.pending + counts.failed > 0 ? (
          <>
            <Text variant="caption" className="mb-3">
              {`${counts.pending} waiting${counts.failed > 0 ? `, ${counts.failed} failed` : ''}`}
            </Text>
            <View className="mb-5 flex-row gap-2">
              {counts.pending > 0 ? (
                <Button label="Run now" icon="play" onPress={onRunNow} size="sm" />
              ) : null}
              {counts.failed > 0 ? (
                <Button label="Retry all failed" icon="refresh" onPress={onRetryAll} size="sm" />
              ) : null}
            </View>
          </>
        ) : null}

        {rows.length === 0 ? (
          <EmptyState
            icon="mic-outline"
            message="Nothing to transcribe"
            // The mic starts on a tap (`InputBar`'s `onPress`); this said "Hold".
            hint="Tap the mic on the Stream to record a voice memo."
            className="py-16"
          />
        ) : (
          <View style={{ height: rows.length * ROW_H }}>
            {rows.map((row, index) => (
              <QueueRow
                key={row.id}
                row={row}
                index={index}
                count={rows.length}
                working={workingId === row.id}
                queueRunning={queueRunning}
                now={now}
                onDrop={onDrop}
                onOpenMenu={setMenuFor}
                handleColor={tokens['muted-foreground']}
              />
            ))}
          </View>
        )}
      </ScrollView>

      {/* Mounted only while open — the `RenameTitleDialog` pattern the sheet's own
          header spells out, and what keeps the row's actions from seeding state
          from props at launch. */}
      {menuFor ? (
        <RowMenu
          rows={rows}
          id={menuFor}
          onClose={() => setMenuFor(null)}
          onCommit={commitWrites}
          onRetry={onRetryOne}
        />
      ) : null}
    </View>
  );
}

function QueueRow({
  row,
  index,
  count,
  working,
  queueRunning,
  now,
  onDrop,
  onOpenMenu,
  handleColor,
}: {
  row: PipelineQueueRow;
  index: number;
  count: number;
  working: boolean;
  queueRunning: boolean;
  now: number;
  onDrop: (id: string, toIndex: number) => void;
  onOpenMenu: (id: string) => void;
  handleColor: string;
}) {
  const state = rowState(row, working, queueRunning, now);

  // Hand-rolled, not a drag-list package (D: `GestureHandlerRootView` has been
  // mounted since v0.20.7 and reanimated 4 is already here, so a `Gesture.Pan` over
  // fixed-height rows needs no npm dependency — and a stale drag-list library
  // against RN 0.85 / reanimated 4 would stack a native-linking risk on top of the
  // native module this phase already adds).
  //
  // **Both shared values are created in this component and mutated only here, and
  // that is forced.** `react-hooks/immutability` is an error in this app and it
  // refuses an assignment to anything the component did not create — a shared value
  // arriving as a prop *and* one declared at module scope are both rejected (checked
  // in that order). So there is no cross-row drag state, and therefore the rows
  // under the finger do not step aside: the dragged row simply rides over the slot
  // it will take, which is where it lands. The order is re-read from the database
  // after the drop, so what settles is what was persisted rather than an in-memory
  // arrangement.
  const dragY = useSharedValue(0);
  const dragging = useSharedValue(0);

  const pan = Gesture.Pan()
    // A long press to start: the list scrolls vertically and so does a drag, so
    // without this the two gestures are the same movement and the list cannot be
    // scrolled at all.
    .activateAfterLongPress(200)
    .onStart(() => {
      dragging.value = 1;
      dragY.value = 0;
    })
    .onUpdate((e) => {
      dragY.value = e.translationY;
    })
    .onEnd((e) => {
      const target = Math.max(0, Math.min(count - 1, index + Math.round(e.translationY / ROW_H)));
      if (target !== index) runOnJS(onDrop)(row.id, target);
    })
    .onFinalize(() => {
      dragging.value = 0;
      // Springs back to the slot it started in. The re-read that follows the drop is
      // what actually moves it, so an un-animated snap here would show the row
      // jumping home and then jumping again.
      dragY.value = withTiming(0, { duration: 140 });
    });

  const animatedStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: dragY.value }],
    zIndex: dragging.value === 1 ? 20 : 0,
    opacity: dragging.value === 1 ? 0.92 : 1,
  }));

  return (
    <Animated.View
      style={[{ position: 'absolute', left: 0, right: 0, top: index * ROW_H, height: ROW_H }, animatedStyle]}
    >
      {/* `fill` and the inner layout View are both load-bearing, and the row shipped
          without either. `Surface`'s className styles its OUTER box: the children
          live inside the fill view two levels down, so `flex-row items-center px-3`
          on the Surface laid out nothing, and the row's real children stacked in a
          column. In that column `flex-1` on the text block is `flex-basis: 0` on the
          HEIGHT — the same trap `tw/animated.tsx` records from the Timeline — so the
          title, the status and the reason were all present, measured zero and
          clipped by the fill view's `overflow: hidden`, leaving a card with a drag
          handle and nothing else. `fill` is what gives this View a definite height
          to grow into. */}
      <Surface fill radius={RADIUS.lg} className="mb-2">
        <View className="flex-1 flex-row items-center px-3">
          <GestureDetector gesture={pan}>
            {/* The handle is its own target: a drag that could start anywhere on the
                row would make the row un-tappable, and the menu lives on the far end
                of the same row. */}
            <View className="h-full justify-center pr-3" accessibilityLabel="Drag to reorder">
              <Ionicons name="reorder-three" size={22} color={handleColor} />
            </View>
          </GestureDetector>

          <View className="flex-1 pr-2">
            <View className="flex-row items-center gap-2">
              <Text variant="bodyStrong" numberOfLines={1} className="flex-shrink">
                {row.title ?? 'Voice memo'}
              </Text>
              {row.durationMs ? (
                <Text variant="caption">{formatDuration(row.durationMs)}</Text>
              ) : null}
            </View>
            <Text
              variant="caption"
              className={state.failed ? 'text-destructive' : undefined}
              numberOfLines={1}
            >
              {state.status}
            </Text>
            {state.reason ? (
              <Text variant="caption" numberOfLines={1} className="opacity-80">
                {state.reason}
              </Text>
            ) : (
              <Text variant="caption" numberOfLines={1} className="opacity-60">
                {captureLabel(row.createdAt)}
              </Text>
            )}
          </View>

          <PressableSurface
            onPress={() => onOpenMenu(row.id)}
            accessibilityLabel="Queue item actions"
            scaleTo={0.9}
            hitSlop={hitSlopFor(36)}
            className="h-[36px] w-[36px] items-center justify-center rounded-full bg-surface-raised"
          >
            <Ionicons name="ellipsis-horizontal" size={18} color={handleColor} />
          </PressableSurface>
        </View>
      </Surface>
    </Animated.View>
  );
}

/** The non-gesture path to every reorder the drag can do. A feature that can only
 *  be reached by a gesture is a feature some people cannot reach at all. */
function RowMenu({
  rows,
  id,
  onClose,
  onCommit,
  onRetry,
}: {
  rows: PipelineQueueRow[];
  id: string;
  onClose: () => void;
  onCommit: (writes: PriorityWrite[]) => Promise<void>;
  onRetry: (id: string) => void;
}) {
  const row = rows.find((r) => r.id === id);
  const parsed = row ? parseStage(row.stage) : null;
  const failed = parsed?.failed ?? false;
  // A `transcribe` row whose recording is gone cannot be retried into existence —
  // whisper.rn needs the 16 kHz WAV and there is no m4a decoder on the phone, so
  // offering the button would be offering something that cannot work. A `mold`
  // failure has the transcript already and is always retryable. v0.31: so is a
  // `decode` failure, unless it failed because the shared file itself is gone.
  const retryable =
    failed &&
    (row?.hasWav === true ||
      parsed?.step === 'mold' ||
      (parsed?.step === 'decode' && row?.error !== MISSING_SHARED_AUDIO_REASON));

  return (
    <Sheet open onClose={onClose} title="Queue item">
      <View className="gap-2 px-4 pb-4">
        <Button
          label="Move to top"
          icon="arrow-up"
          block
          onPress={() => {
            void onCommit(moveToTop(rows, id));
            onClose();
          }}
        />
        <Button
          label="Move to bottom"
          icon="arrow-down"
          block
          onPress={() => {
            void onCommit(moveToBottom(rows, id));
            onClose();
          }}
        />
        {retryable ? <Button label="Retry now" icon="refresh" block onPress={() => onRetry(id)} /> : null}
        {failed && !retryable ? (
          <Text variant="caption" className="px-1">
            The recording is no longer on this device, so this one cannot be retried.
          </Text>
        ) : null}
      </View>
    </Sheet>
  );
}
