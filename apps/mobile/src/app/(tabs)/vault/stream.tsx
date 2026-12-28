import { useCallback } from 'react';
import { FlatList } from 'react-native';
import { useQuery } from '@tanstack/react-query';

import { View } from '@/tw';
import { EdgeFade } from '@/components/ui/edge-fade';
import { EmptyState } from '@/components/ui/primitives';
import { Bloom } from '@/components/ui/bloom';
import { SectionTop } from '@/components/shell/section-bar';
import { VIEWS_BUTTON_CLEARANCE } from '@/components/shell/vault-views';
import { getDb } from '@/db';
import {
  listCaptureStream,
  listPurgedStreamCaptures,
  listTrashedStreamCaptures,
  keepPartialTranscript,
  retryPipelineStage,
} from '@/db/queries';
import { ensureAttachmentDownloaded } from '@/api/attachments';
import { runPipelineQueue } from '@/ai/pipeline';
import { STREAM_QUERY_KEY, useCaptureRefresh } from '@/hooks/use-capture';
import { sectionCaptureStream, type StreamRow } from '@/lib/stream-sections';
import { mergeStreamEntries, type StreamEntry } from '@/lib/stream-entries';
import { CaptureBubble, type StreamObject } from '@/components/stream/CaptureBubble';
import { DeletedBubble } from '@/components/stream/DeletedBubble';
import { SyncStatusDot } from '@/components/stream/SyncStatusDot';
import { TranscriptionQueueDot } from '@/components/stream/TranscriptionQueueDot';
import { Marker } from '@/components/ui/marker';

// v0.45.1: captures are made with the + button now (`components/capture/`), so this is only the list.
// It goes once the memo actions it alone has are on the memo's own screen.
export default function StreamScreen() {
  const { refresh, syncThenRefresh } = useCaptureRefresh();

  // v0.20.1 (ADR-0027): three reads, one list. The Stream shows live captures AND a
  // Deletion Marker wherever a capture used to be — trashed ones still have an
  // `objects` row (soft delete, ADR-0014), purged ones survive only as the local
  // `stream_tombstones` stub the sync's tombstone step copied out before deleting
  // the row. Kept as separate queries rather than one UNION because each selects a
  // deliberately different column set: `listCaptureStream` alone reads content, and
  // a deleted capture's content is never SELECTed at all.
  const { data: entries = [] } = useQuery({
    queryKey: STREAM_QUERY_KEY,
    queryFn: async () => {
      const db = await getDb();
      const live = await listCaptureStream(db);
      const trashed = await listTrashedStreamCaptures(db);
      const purged = await listPurgedStreamCaptures(db);
      return mergeStreamEntries(live, trashed.concat(purged));
    },
    refetchInterval: 4000, // cheap local read; picks up sync-pulled state changes
  });

  // D4/§5.7: lazy download on first render — resolves to a local URI once the
  // file's on disk (immediately for a just-captured photo; a beat later for one
  // pulled from the desktop, since it fetches metadata + bytes on demand).
  // v0.16.1: voice memos join images here — the bubble's audio player needs the
  // same lazily-downloaded primary-attachment path (the kept AAC copy). A memo
  // recorded on this phone already has it locally; one pulled from the desktop
  // downloads on first render, same as a photo.
  // v0.20.1: live entries only — asking for a deleted capture's attachment would
  // hit `GET /objects/:id/attachments` for something the desktop has trashed or
  // purged, once every 4 seconds, forever.
  const mediaIds = entries
    .filter((e) => e.kind === 'live' && (e.object.type === 'image' || e.object.type === 'voice_memo'))
    .map((e) => e.id);
  const { data: attachmentPaths = {} } = useQuery({
    queryKey: [...STREAM_QUERY_KEY, 'attachments', mediaIds.join(',')],
    queryFn: async () => {
      const db = await getDb();
      const entries = await Promise.all(
        mediaIds.map(async (id) => [id, await ensureAttachmentDownloaded(db, id)] as const),
      );
      return Object.fromEntries(entries);
    },
    enabled: mediaIds.length > 0,
    refetchInterval: 4000, // retries a failed/pending download alongside the stream refetch
  });

  const onRetryPipeline = useCallback(
    async (id: string) => {
      const db = await getDb();
      await retryPipelineStage(db, id);
      refresh();
      void runPipelineQueue().then(() => {
        refresh();
        syncThenRefresh();
      });
    },
    [refresh, syncThenRefresh],
  );

  // v0.37 (ADR-0058, 2026-12-08): "Keep this text" on an incomplete memo. The mark goes, the
  // push tells the desktop (which then titles it), the WAV kept for a re-run is released, and
  // the queue drafts the title here as after a complete run.
  const onKeepTranscript = useCallback(
    async (id: string) => {
      const db = await getDb();
      // Releases the kept WAV inside (`releaseWav`), never when it is the memo's only audio.
      await keepPartialTranscript(db, id);
      refresh();
      void runPipelineQueue().then(() => {
        refresh();
        syncThenRefresh();
      });
    },
    [refresh, syncThenRefresh],
  );

  // Day Markers interleave with the bubbles; the helper emits them in
  // inverted-list order (marker after its day's oldest item). It is generic over
  // `{id, createdAt}`, which a StreamEntry satisfies at the top level — so a
  // Deletion Marker gets a day separator exactly like a live capture, and a day
  // whose only survivor is a deletion still gets its date.
  const rows = sectionCaptureStream(entries);

  return (
    <View className="flex-1 bg-background">
      {/* v0.24 (ADR-0036): the screen's one light source. It is absolutely positioned and
          `pointerEvents="none"`, so it never affects layout or touch. Exactly one
          per screen: a second would contradict the top-lit surface edges
          everywhere else. */}
      <Bloom />
      <SectionTop>
        {/* v0.19.3: the sync state is a dot, not a banner — a permanently-parked red strip costs
            a row of the Stream and stops being read. `SyncStatusDot` owns the
            SYNC_STATUS_QUERY_KEY query. v0.45.1 part 3 moves both dots to the account circle. */}
        <SyncStatusDot />
        {/* v0.26 (ADR-0041): the transcription queue's second entry point, which the user asked
            for alongside the one in Settings. It renders nothing while the queue is empty. */}
        <TranscriptionQueueDot />
      </SectionTop>
      <View className="flex-1">
        <FlatList<StreamRow<StreamEntry<StreamObject>>>
          // mergeStreamEntries returns newest-first (created_at DESC); an inverted list
          // renders data[0] at the bottom, so passing it straight through puts the
          // newest bubble at the bottom and older ones above — chat/inbox order. (An
          // extra .reverse() here was flipping it, stacking newest on top of older.)
          data={rows}
          keyExtractor={(r) => r.key}
          inverted
          // Inverted, so the top of the content is what sits at the bottom of the screen.
          contentContainerStyle={{ padding: 12, paddingTop: VIEWS_BUTTON_CLEARANCE }}
          renderItem={({ item }) => {
            if (item.kind === 'marker') return <Marker label={item.label} separator />;
            // v0.20.1: two bubble kinds now. A deleted capture never reaches
            // CaptureBubble at all — DeletedBubble is handed only a type and a
            // timestamp, so there is no path by which its content could render.
            if (item.object.kind === 'deleted') return <DeletedBubble deleted={item.object.deleted} />;
            return (
              <CaptureBubble
                object={item.object.object}
                attachmentUri={attachmentPaths[item.object.id] ?? null}
                onRetryPipeline={onRetryPipeline}
                onKeepTranscript={onKeepTranscript}
              />
            );
          }}
          ListEmptyComponent={
            // NOTE: this list is `inverted`, and VirtualizedList composes its own
            // `scaleY: -1` counter-transform onto ListEmptyComponent via the
            // **`style`** prop. `EmptyState` must therefore forward `style` to its
            // root, or the empty state renders upside down. Do not add a manual
            // flip here — that double-inverts it.
            <EmptyState
              icon="sparkles-outline"
              message="Nothing captured yet"
              hint="Tap + for a thought, a photo or a file, or hold it to record. It syncs to the desktop whenever it's next reachable."
              className="py-24"
            />
          }
        />
        <EdgeFade />
      </View>
    </View>
  );
}
