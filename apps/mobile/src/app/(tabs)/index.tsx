import { useCallback } from 'react';
import { FlatList } from 'react-native';
import { useRouter } from 'expo-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';

import { View, Text } from '@/tw';
import { IconButton, TabHeader } from '@/components/ui/primitives';
import { getDb } from '@/db';
import { createCapture, createLocalAttachment, listCaptureStream, retryPipelineStage } from '@/db/queries';
import { ensureAttachmentDownloaded } from '@/api/attachments';
import { wrapPlainText } from '@/lib/tiptap';
import { uuidv7 } from '@/lib/uuid';
import { runSync } from '@/api/sync';
import { runPipelineQueue } from '@/ai/pipeline';
import { CaptureBubble, type StreamObject } from '@/components/stream/CaptureBubble';
import { InputBar } from '@/components/stream/InputBar';

const STREAM_QUERY_KEY = ['captureStream'];

// v0.11 D6 (ADR-0007): Capture Stream is a filtered, bubble-rendered view of real
// Objects — an inverted FlatList over `source='capture_stream'`, newest at the
// bottom. No message table; `useMemoRecorder` (D7) and the sync engine (D4) do all
// the actual work, this screen just wires capture → local write → background push.
export default function StreamScreen() {
  const qc = useQueryClient();
  const router = useRouter();

  const { data: objects = [] } = useQuery({
    queryKey: STREAM_QUERY_KEY,
    queryFn: async () => {
      const db = await getDb();
      return listCaptureStream(db);
    },
    refetchInterval: 4000, // cheap local read; picks up sync-pulled state changes
  });

  // D4/§5.7: lazy download on first render — resolves to a local URI once the
  // file's on disk (immediately for a just-captured photo; a beat later for one
  // pulled from the desktop, since it fetches metadata + bytes on demand).
  const imageIds = objects.filter((o) => o.type === 'image').map((o) => o.id);
  const { data: attachmentPaths = {} } = useQuery({
    queryKey: [...STREAM_QUERY_KEY, 'attachments', imageIds.join(',')],
    queryFn: async () => {
      const db = await getDb();
      const entries = await Promise.all(
        imageIds.map(async (id) => [id, await ensureAttachmentDownloaded(db, id)] as const),
      );
      return Object.fromEntries(entries);
    },
    enabled: imageIds.length > 0,
    refetchInterval: 4000, // retries a failed/pending download alongside the stream refetch
  });

  const refresh = useCallback(() => {
    void qc.invalidateQueries({ queryKey: STREAM_QUERY_KEY });
  }, [qc]);

  const syncThenRefresh = useCallback(() => {
    // Fire-and-forget — the sync engine retries unpushed rows next cycle on
    // failure (D4); the UI already reflects the local write immediately.
    void runSync()
      .catch(() => {})
      .finally(refresh);
  }, [refresh]);

  const onSendText = useCallback(
    async (text: string) => {
      const db = await getDb();
      const firstLine = text.split('\n')[0]?.slice(0, 80) ?? null;
      await createCapture(db, { id: uuidv7(), type: 'note', title: firstLine, content: wrapPlainText(text) });
      refresh();
      syncThenRefresh();
    },
    [refresh, syncThenRefresh],
  );

  const onPickImage = useCallback(
    async (uri: string, mimeType: string) => {
      const db = await getDb();
      const objectId = uuidv7();
      await createCapture(db, { id: objectId, type: 'image', title: null, content: null });
      await createLocalAttachment(db, { id: uuidv7(), objectId, localPath: uri, mimeType });
      refresh();
      syncThenRefresh();
    },
    [refresh, syncThenRefresh],
  );

  const onVoiceMemoRecorded = useCallback(
    async (localAudioPath: string, wavPath: string, durationMs: number) => {
      const db = await getDb();
      const objectId = uuidv7();
      const minutes = Math.floor(durationMs / 60000);
      const seconds = Math.round((durationMs % 60000) / 1000);
      await createCapture(db, {
        id: objectId,
        type: 'voice_memo',
        title: `Voice memo (${minutes}:${seconds.toString().padStart(2, '0')})`,
        content: null,
        // v0.12 D3: queues the on-device transcribe→mold pipeline immediately —
        // wavPath is the transcription input, deleted once whisper.rn has run.
        wavPath,
        pendingPipeline: 'transcribe',
      });
      await createLocalAttachment(db, { id: uuidv7(), objectId, localPath: localAudioPath, mimeType: 'audio/m4a' });
      refresh();
      syncThenRefresh();
      void runPipelineQueue().then(refresh);
    },
    [refresh, syncThenRefresh],
  );

  const onRetryPipeline = useCallback(
    async (id: string) => {
      const db = await getDb();
      await retryPipelineStage(db, id);
      refresh();
      void runPipelineQueue().then(refresh);
    },
    [refresh],
  );

  return (
    <View className="flex-1 bg-background">
      <TabHeader
        title="Stream"
        right={
          <IconButton
            icon="settings-outline"
            onPress={() => router.push('/settings')}
            accessibilityLabel="Settings"
          />
        }
      />
      <FlatList<StreamObject>
        // listCaptureStream returns newest-first (created_at DESC); an inverted list
        // renders data[0] at the bottom, so passing it straight through puts the
        // newest bubble at the bottom and older ones above — chat/inbox order. (An
        // extra .reverse() here was flipping it, stacking newest on top of older.)
        data={objects}
        keyExtractor={(o) => o.id}
        inverted
        contentContainerStyle={{ padding: 12 }}
        renderItem={({ item }) => (
          <CaptureBubble object={item} imageUri={attachmentPaths[item.id] ?? null} onRetryPipeline={onRetryPipeline} />
        )}
        ListEmptyComponent={
          <View className="items-center justify-center py-20">
            <Text className="text-muted-foreground">Capture a note, photo, or voice memo to get started.</Text>
          </View>
        }
      />
      <InputBar onSendText={onSendText} onPickImage={onPickImage} onVoiceMemoRecorded={onVoiceMemoRecorded} />
    </View>
  );
}
