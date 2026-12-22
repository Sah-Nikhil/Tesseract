import { useCallback } from 'react';
import { FlatList, KeyboardAvoidingView } from 'react-native';
import { File } from 'expo-file-system';
import { useRouter } from 'expo-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { parseLinkCapture } from '@tesseract/shared';

import { useCSSVariable, View } from '@/tw';
import { EdgeFade } from '@/components/ui/edge-fade';
import { EmptyState, IconButton } from '@/components/ui/primitives';
import { Bloom } from '@/components/ui/bloom';
import { ScreenHeader } from '@/components/ui/screen-header';
import { getDb } from '@/db';
import {
  captureRowsExist,
  createCapture,
  createLocalAttachment,
  listCaptureStream,
  listPurgedStreamCaptures,
  listTrashedStreamCaptures,
  keepPartialTranscript,
  retryPipelineStage,
} from '@/db/queries';
import { ensureAttachmentDownloaded } from '@/api/attachments';
import { wrapPlainText } from '@/lib/tiptap';
import { uuidv7 } from '@/lib/uuid';
import { captureTranscription, shouldDiscardWav } from '@/lib/transcription-mode';
import { audioMimeForPath } from '@/lib/wav-repair';
import { currentTranscriptionMode } from '@/lib/transcription-mode-store';
import { runSync } from '@/api/sync';
import { runPipelineQueue } from '@/ai/pipeline';
import { sectionCaptureStream, type StreamRow } from '@/lib/stream-sections';
import { mergeStreamEntries, type StreamEntry } from '@/lib/stream-entries';
import { CaptureBubble, type StreamObject } from '@/components/stream/CaptureBubble';
import { DeletedBubble } from '@/components/stream/DeletedBubble';
import { InputBar } from '@/components/stream/InputBar';
import { SyncStatusDot, SYNC_STATUS_QUERY_KEY } from '@/components/stream/SyncStatusDot';
import {
  TranscriptionQueueDot,
  TRANSCRIPTION_QUEUE_KEY,
} from '@/components/stream/TranscriptionQueueDot';
import { Marker } from '@/components/ui/marker';
import { pickFilesIntoSpool } from '@modules/share-intent';
import { drainNewShareEntries } from '@/lib/share-drain';
import { ATTACH_MIME_TYPES, attachToast, parsePickResult, pickNeedsPipeline, spooledFiles } from '@/lib/attach-files';
import { showToast } from '@/lib/toast';

const STREAM_QUERY_KEY = ['captureStream'];

/**
 * v0.31.11 (ADR-0050): in `desktop` mode the raw WAV is nobody's input, so it goes as
 * soon as the memo's audio is safely stored. Only ever the WAV, and only while the kept
 * copy is on disk beside it; best effort, because a leftover WAV wastes space and
 * nothing else.
 */
function discardWav(wavPath: string, audioPath: string): void {
  try {
    if (!new File(audioPath).exists) return;
    // `File.delete()` is synchronous (see the same call in `ai/pipeline.ts`).
    new File(wavPath).delete();
  } catch {
    // kept: the pipeline's own cleanup never sees this file, but it is only disk space
  }
}

export default function StreamScreen() {
  const qc = useQueryClient();
  const router = useRouter();
  // KeyboardAvoidingView is a raw RN component (see the note at the JSX below) —
  // it takes `style`, never `className`, so the background token is read here.
  const background = useCSSVariable('--background');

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

  const refresh = useCallback(() => {
    void qc.invalidateQueries({ queryKey: STREAM_QUERY_KEY });
    void qc.invalidateQueries({ queryKey: SYNC_STATUS_QUERY_KEY });
    // v0.26: the header's second dot counts what is still waiting to be
    // transcribed, and a recording that just landed is exactly a change to it.
    void qc.invalidateQueries({ queryKey: TRANSCRIPTION_QUEUE_KEY });
  }, [qc]);

  const syncThenRefresh = useCallback(() => {
    // Fire-and-forget — sync.ts records the outcome in sync_meta (surfaced by
    // the header's SyncStatusDot) and unpushed rows retry on the automatic triggers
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

  // v0.31.13: the composer's Attach button. The native picker writes each picked file to
  // the share spool as a share would (`FilePick.kt`), so the drain is the one capture path
  // for picks and shares (ADR-0048) and a picked PDF becomes exactly the Object a shared
  // one does. Draining here, not on the next sync tick, puts the bubbles on screen at once.
  const onAttachFiles = useCallback(async () => {
    const pick = parsePickResult(await pickFilesIntoSpool(ATTACH_MIME_TYPES));
    if (spooledFiles(pick).length > 0) {
      // A failed drain leaves the entries in the spool; the next sync trigger retries.
      await drainNewShareEntries().catch(() => undefined);
      refresh();
      syncThenRefresh();
      // A picked audio file is queued for `decode`, like a shared voice note.
      if (pickNeedsPipeline(pick)) {
        void runPipelineQueue().then(() => {
          refresh();
          syncThenRefresh();
        });
      }
    }
    const message = attachToast(pick);
    if (message) showToast(message);
  }, [refresh, syncThenRefresh]);

  const onVoiceMemoRecorded = useCallback(
    async (
      localAudioPath: string,
      wavPath: string,
      durationMs: number,
      recordedAt?: number,
      ids?: { objectId: string; attachmentId: string },
    ) => {
      const db = await getDb();
      // v0.37 fix round 1 (ADR-0058, 2026-12-12): a recording's ids come from its finishing
      // record, so a delivery replayed after a kill writes only the rows still missing and
      // never a second memo. The recorder forgets the record only after this resolves.
      const objectId = ids?.objectId ?? uuidv7();
      const attachmentId = ids?.attachmentId ?? uuidv7();
      const have = ids ? await captureRowsExist(db, objectId, attachmentId) : { object: false, attachment: false };
      if (have.object && have.attachment) {
        refresh();
        return;
      }
      // v0.31.11 (ADR-0050): who transcribes this memo is decided now, from the mode
      // this phone knows, and written on the memo. `both` and `phone` queue the
      // phone's pipeline as before; `desktop` queues nothing and marks it for the
      // desktop, which transcribes it once the audio below has been uploaded.
      const transcription = captureTranscription(await currentTranscriptionMode(), 'recorded');
      if (!have.object) await createCapture(db, {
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
        ...(transcription.keepWav ? { wavPath } : {}),
        ...(transcription.pendingPipeline ? { pendingPipeline: transcription.pendingPipeline } : {}),
        ...(transcription.transcriptBy ? { transcriptBy: transcription.transcriptBy } : {}),
        // v0.31.20 (ADR-0050): the mode as it is now, written on the memo, so a switch
        // while this memo waits in the queue does not change what happens to it.
        transcriptionModeAtCapture: transcription.modeAtCapture,
        // v0.16.1: the recorded length, shown next to the memo on both apps and
        // pushed with the row (the duration the old placeholder title carried,
        // now a real field instead of a string baked into `title`).
        durationMs,
        // v0.37 (review N4): a recording rescued after an app kill is dated when it started.
        ...(recordedAt !== undefined ? { createdAt: recordedAt } : {}),
      });
      // v0.37 (review S3): the content type follows the file — a rescued memo's audio is its WAV.
      if (!have.attachment) await createLocalAttachment(db, {
        id: attachmentId,
        objectId,
        localPath: localAudioPath,
        mimeType: audioMimeForPath(localAudioPath),
      });
      // After the attachment row exists, never before: until then the WAV could be the
      // only trace of the recording this phone can find again.
      if (shouldDiscardWav(transcription, wavPath, localAudioPath)) discardWav(wavPath, localAudioPath);
      refresh();
      // The first sync pushes the memo row and its audio *before* the pipeline runs
      // (minutes of on-device inference), so the recording is safe on the desktop
      // even if the phone dies mid-transcribe. It costs nothing measurable against
      // that: a 64kbps m4a is well under a megabyte, and the upload is network-bound
      // while the pipeline is CPU-bound.
      syncThenRefresh();
      // v0.31.11: nothing queued in `desktop` mode, so there is no second sync to make.
      if (!transcription.pendingPipeline) return;
      // The second one pushes what the pipeline produced. Without it the transcript,
      // title, summary and tags sat locally until use-sync-trigger.ts's 60s tick —
      // up to a minute of extra latency tacked onto an already slow run, for free.
      void runPipelineQueue().then(() => {
        refresh();
        syncThenRefresh();
      });
    },
    [refresh, syncThenRefresh],
  );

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
    // v0.19.4: `style`, NOT `className`. Only the components wrapped in `src/tw`
    // (View/Text/Pressable/TextInput/...) go through react-native-css's
    // `useCssElement`; KeyboardAvoidingView is imported raw from react-native, so a
    // `className` on it is silently dropped — no `flex: 1`, no background. Without
    // `flex: 1` the KAV sized to its *content* instead of the screen, so once the
    // stream grew past one screen it overflowed the bottom and took the InputBar
    // (composer, camera, mic) off-screen entirely. It looked fine while the stream
    // was short, which is why it survived v0.18.2 → v0.19.3.
    <KeyboardAvoidingView behavior="padding" style={{ flex: 1, backgroundColor: background }}>
      {/* v0.24 (ADR-0036): the screen's one light source. It is absolutely positioned and
          `pointerEvents="none"`, so it never affects layout or touch. Exactly one
          per screen: a second would contradict the top-lit surface edges
          everywhere else. */}
      <Bloom />
      <ScreenHeader
        title="Stream"
        variant="hero"
        // v0.19.3: the sync state is a dot beside the title, not a banner under it —
        // a permanently-parked red strip costs a row of the Stream and stops being
        // read. `SyncStatusDot` owns the SYNC_STATUS_QUERY_KEY query now.
        accessory={
          <>
            <SyncStatusDot />
            {/* v0.26 (ADR-0041): the transcription queue's second entry point, which
                the user asked for alongside the one in Settings. A dot rather than a
                second bloom — `ui/bloom.tsx` is one per screen (ADR-0036) — and it
                renders nothing at all while the queue is empty. */}
            <TranscriptionQueueDot />
          </>
        }
        right={
          <IconButton
            icon="settings-outline"
            onPress={() => router.push('/settings')}
            accessibilityLabel="Settings"
          />
        }
      />
      <View className="flex-1">
        <FlatList<StreamRow<StreamEntry<StreamObject>>>
          // mergeStreamEntries returns newest-first (created_at DESC); an inverted list
          // renders data[0] at the bottom, so passing it straight through puts the
          // newest bubble at the bottom and older ones above — chat/inbox order. (An
          // extra .reverse() here was flipping it, stacking newest on top of older.)
          data={rows}
          keyExtractor={(r) => r.key}
          inverted
          contentContainerStyle={{ padding: 12 }}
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
              hint="Type a thought, snap a photo, or hold the mic. It syncs to the desktop whenever it's next reachable."
              className="py-24"
            />
          }
        />
        <EdgeFade />
      </View>
      <InputBar
        onSendText={onSendText}
        onPickImage={onPickImage}
        onAttachFiles={onAttachFiles}
        onVoiceMemoRecorded={onVoiceMemoRecorded}
      />
    </KeyboardAvoidingView>
  );
}
