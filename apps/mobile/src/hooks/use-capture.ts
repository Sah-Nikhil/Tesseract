import { File } from 'expo-file-system';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';
import { parseLinkCapture } from '@tesseract/shared';
import { pickFilesIntoSpool } from '@modules/share-intent';

import { runPipelineQueue } from '@/ai/pipeline';
import { runSync } from '@/api/sync';
import { SYNC_STATUS_QUERY_KEY } from '@/components/stream/SyncStatusDot';
import { TRANSCRIPTION_QUEUE_KEY } from '@/components/stream/TranscriptionQueueDot';
import { getDb } from '@/db';
import { captureRowsExist, createCapture, createLocalAttachment } from '@/db/queries';
import { refreshLocalLists } from '@/hooks/use-refresh-local-lists';
import { ATTACH_MIME_TYPES, attachToast, parsePickResult, pickNeedsPipeline, spooledFiles } from '@/lib/attach-files';
import { showTodayOnHome } from '@/lib/home-day';
import { drainNewShareEntries } from '@/lib/share-drain';
import { startOfDay } from '@/lib/timeline-filter';
import { wrapPlainText } from '@/lib/tiptap';
import { showToast } from '@/lib/toast';
import { captureTranscription, shouldDiscardWav } from '@/lib/transcription-mode';
import { currentTranscriptionMode } from '@/lib/transcription-mode-store';
import { uuidv7 } from '@/lib/uuid';
import { audioMimeForPath } from '@/lib/wav-repair';

// v0.45.1: every way the phone captures something, moved here from the Stream so the + button can
// use it from any section. What each one does is unchanged.

export const STREAM_QUERY_KEY = ['captureStream'];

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

/** Reads what a capture changed again, now and after the sync that sends it. */
export function useCaptureRefresh(): { refresh: () => void; syncThenRefresh: () => void } {
  const qc = useQueryClient();

  const refreshCaptures = useCallback(() => {
    void qc.invalidateQueries({ queryKey: STREAM_QUERY_KEY });
    void qc.invalidateQueries({ queryKey: SYNC_STATUS_QUERY_KEY });
    // v0.26: the header's second dot counts what is still waiting to be
    // transcribed, and a recording that just landed is exactly a change to it.
    void qc.invalidateQueries({ queryKey: TRANSCRIPTION_QUEUE_KEY });
  }, [qc]);

  const refresh = useCallback(() => {
    refreshCaptures();
    // v0.45.1: a capture can land while the Timeline or Notes is on screen, and only a change
    // of section would have read those again.
    refreshLocalLists(qc);
  }, [qc, refreshCaptures]);

  const syncThenRefresh = useCallback(() => {
    // Fire-and-forget — sync.ts records the outcome in sync_meta (surfaced by
    // the SyncStatusDot) and unpushed rows retry on the automatic triggers
    // (use-sync-trigger.ts); the UI already reflects the local write immediately.
    void runSync()
      .catch(() => {})
      // The sections read their lists again when a run ends (`useRefreshAfterSync`).
      .finally(refreshCaptures);
  }, [refreshCaptures]);

  return { refresh, syncThenRefresh };
}

export function useCapture() {
  const { refresh, syncThenRefresh } = useCaptureRefresh();

  const saveText = useCallback(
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
      } else {
        const firstLine = text.split('\n')[0]?.slice(0, 80) ?? null;
        await createCapture(db, { id: uuidv7(), type: 'note', title: firstLine, content: wrapPlainText(text) });
      }
      showTodayOnHome();
      refresh();
      syncThenRefresh();
    },
    [refresh, syncThenRefresh],
  );

  const saveImage = useCallback(
    async (uri: string, mimeType: string) => {
      const db = await getDb();
      const objectId = uuidv7();
      await createCapture(db, { id: objectId, type: 'image', title: null, content: null });
      await createLocalAttachment(db, { id: uuidv7(), objectId, localPath: uri, mimeType });
      showTodayOnHome();
      refresh();
      syncThenRefresh();
    },
    [refresh, syncThenRefresh],
  );

  // v0.31.13: the native picker writes each picked file to
  // the share spool as a share would (`FilePick.kt`), so the drain is the one capture path
  // for picks and shares (ADR-0048) and a picked PDF becomes exactly the Object a shared
  // one does. Draining here, not on the next sync tick, puts the captures on screen at once.
  const attachFiles = useCallback(async () => {
    const pick = parsePickResult(await pickFilesIntoSpool(ATTACH_MIME_TYPES));
    if (spooledFiles(pick).length > 0) {
      // A failed drain leaves the entries in the spool; the next sync trigger retries.
      await drainNewShareEntries().catch(() => undefined);
      showTodayOnHome();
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

  const saveMemo = useCallback(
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
      if (recordedAt === undefined || recordedAt >= startOfDay(Date.now())) showTodayOnHome();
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

  return { saveText, saveImage, attachFiles, saveMemo };
}
