import { useCallback } from 'react';
import { Alert, FlatList, KeyboardAvoidingView } from 'react-native';
import { useRouter } from 'expo-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { parseLinkCapture } from '@tesseract/shared';

import { View, Text, Pressable } from '@/tw';
import { IconButton, TabHeader } from '@/components/ui/primitives';
import { getDb } from '@/db';
import {
  countPendingPush,
  createCapture,
  createLocalAttachment,
  listCaptureStream,
  retryPipelineStage,
} from '@/db/queries';
import { ensureAttachmentDownloaded } from '@/api/attachments';
import { wrapPlainText } from '@/lib/tiptap';
import { uuidv7 } from '@/lib/uuid';
import { getLastSyncInfo, runSync } from '@/api/sync';
import { runPipelineQueue } from '@/ai/pipeline';
import { formatSyncStatusLine } from '@/lib/sync-state';
import { sectionCaptureStream, type StreamRow } from '@/lib/stream-sections';
import { CaptureBubble, type StreamObject } from '@/components/stream/CaptureBubble';
import { InputBar } from '@/components/stream/InputBar';
import { Marker } from '@/components/ui/marker';

const STREAM_QUERY_KEY = ['captureStream'];
const SYNC_STATUS_QUERY_KEY = ['syncStatus'];

/** One-line sync summary under the header — the answer to "did my capture reach
 * the desktop?". Tap surfaces the last error verbatim when the last run failed. */
function SyncStatusLine() {
  const { data } = useQuery({
    queryKey: SYNC_STATUS_QUERY_KEY,
    queryFn: async () => {
      const db = await getDb();
      const [pendingCount, last] = await Promise.all([countPendingPush(db), getLastSyncInfo()]);
      return { pendingCount, last };
    },
    refetchInterval: 4000, // cheap local reads, same cadence as the stream query
  });
  if (!data) return null;

  const failed = data.last.status !== null && data.last.status !== 'ok';
  const line = formatSyncStatusLine({
    pendingCount: data.pendingCount,
    lastSyncAt: data.last.at,
    lastSyncStatus: data.last.status,
  });
  return (
    <Pressable
      disabled={!failed}
      onPress={() => Alert.alert('Sync error', data.last.status ?? '')}
      accessibilityLabel="Sync status"
      className="px-4 py-1 border-b border-border"
    >
      <Text className={`text-xs ${failed ? 'text-destructive' : 'text-muted-foreground'}`}>{line}</Text>
    </Pressable>
  );
}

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
  // v0.16.1: voice memos join images here — the bubble's audio player needs the
  // same lazily-downloaded primary-attachment path (the kept AAC copy). A memo
  // recorded on this phone already has it locally; one pulled from the desktop
  // downloads on first render, same as a photo.
  const mediaIds = objects.filter((o) => o.type === 'image' || o.type === 'voice_memo').map((o) => o.id);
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

  const refresh = useCallback(() => {
    void qc.invalidateQueries({ queryKey: STREAM_QUERY_KEY });
    void qc.invalidateQueries({ queryKey: SYNC_STATUS_QUERY_KEY });
  }, [qc]);

  const syncThenRefresh = useCallback(() => {
    // Fire-and-forget — sync.ts records the outcome in sync_meta (surfaced by
    // SyncStatusLine) and unpushed rows retry on the automatic triggers
    // (use-sync-trigger.ts); the UI already reflects the local write immediately.
    void runSync()
      .catch(() => {})
      .finally(refresh);
  }, [refresh]);

  const onSendText = useCallback(
    async (text: string) => {
      const db = await getDb();

      // v0.18.1: a link is a Bookmark, not a Note whose body happens to be a URL.
      // `content` carries the URL (what `openUrl` reads on both apps); v0.18.2 puts
      // the words typed around it in `object_ext_bookmark.comment`, a field of its
      // own that renders beside the link rather than standing in for its name.
      //
      // The desktop does the rest on arrival for free: its `enqueue_enrichment` sees
      // a `bookmark` with no `ai_title` and queues `fetch_link_preview`, so a link
      // sent from the phone comes back with a title and a cached thumbnail.
      const link = parseLinkCapture(text);
      if (link) {
        await createCapture(db, {
          id: uuidv7(),
          type: 'bookmark',
          // v0.18.2: `title` stays null so the desktop's fetched og:title can fill
          // it; your words are a *comment*, a field of its own beside the link.
          title: null,
          content: link.url,
          comment: link.comment,
        });
        refresh();
        syncThenRefresh();
        return;
      }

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
      await createCapture(db, {
        id: objectId,
        type: 'voice_memo',
        // Deliberately null, NOT a "Voice memo (0:12)" placeholder: `title` is the
        // user-owned field and wins over `ai_title` everywhere it's displayed
        // (objectLabel/titleFor on desktop, the same chain on mobile), so writing a
        // placeholder there permanently masked the title the mold step produces.
        // Null ⇒ the type label shows until mold lands, then the AI title does, and
        // a rename still overrides both (D4/D11's ai-vs-user-owned split).
        title: null,
        content: null,
        // v0.12 D3: queues the on-device transcribe→mold pipeline immediately —
        // wavPath is the transcription input, deleted once whisper.rn has run.
        wavPath,
        pendingPipeline: 'transcribe',
        // v0.16.1: the recorded length, shown next to the memo on both apps and
        // pushed with the row (the duration the old placeholder title carried,
        // now a real field instead of a string baked into `title`).
        durationMs,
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

  // Day Markers interleave with the bubbles; the helper emits them in
  // inverted-list order (marker after its day's oldest item).
  const rows = sectionCaptureStream(objects);

  return (
    // v0.18.2: the Stream had NO keyboard handling at all — the input bar (and with
    // it the camera/photo/mic buttons) sat under the keyboard, so you couldn't see
    // what you were typing or reach the attach controls.
    //
    // It used to work by accident: Android's `adjustResize` shrank the window and
    // the flex layout followed. Expo SDK 54+ enforces **edge-to-edge** on Android,
    // where the window no longer resizes for the keyboard — the app is expected to
    // inset itself. So this needs to be explicit on both platforms now.
    //
    // v0.19.2: `keyboardVerticalOffset` must be 0 here, not the tab bar's height —
    // it was the wrong sign, and it left a tab-bar-sized black band between the
    // composer and the keyboard. KAV's arithmetic (RN 0.85
    // `KeyboardAvoidingView.js:110`) is
    //     padding = frame.y + frame.height - (keyboard.screenY - offset)
    // where `frame` is this view's own **onLayout** box, i.e. already relative to
    // the tab navigator's screen container — so `frame.height` is the window height
    // *minus* the tab bar, and `keyboard.screenY` is `windowHeight - keyboardHeight`.
    // That reduces to `keyboardHeight - tabBar + offset`, and `keyboardHeight -
    // tabBar` is exactly the padding wanted: the tab bar's own strip of the keyboard
    // is already below this view. Any non-zero offset is pure surplus gap.
    //
    // `behavior: padding` on both platforms (not the usual iOS-only split) because
    // under edge-to-edge `height` fights the inverted list.
    <KeyboardAvoidingView behavior="padding" className="flex-1 bg-background">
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
      <SyncStatusLine />
      <FlatList<StreamRow<StreamObject>>
        // listCaptureStream returns newest-first (created_at DESC); an inverted list
        // renders data[0] at the bottom, so passing it straight through puts the
        // newest bubble at the bottom and older ones above — chat/inbox order. (An
        // extra .reverse() here was flipping it, stacking newest on top of older.)
        data={rows}
        keyExtractor={(r) => r.key}
        inverted
        contentContainerStyle={{ padding: 12 }}
        renderItem={({ item }) =>
          item.kind === 'marker' ? (
            <Marker label={item.label} separator />
          ) : (
            <CaptureBubble
              object={item.object}
              attachmentUri={attachmentPaths[item.object.id] ?? null}
              onRetryPipeline={onRetryPipeline}
            />
          )
        }
        ListEmptyComponent={
          <View className="items-center justify-center py-20">
            <Text className="text-muted-foreground">Capture a note, photo, or voice memo to get started.</Text>
          </View>
        }
      />
      <InputBar onSendText={onSendText} onPickImage={onPickImage} onVoiceMemoRecorded={onVoiceMemoRecorded} />
    </KeyboardAvoidingView>
  );
}
