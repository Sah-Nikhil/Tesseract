import { useState } from 'react';
import { KeyboardAvoidingView } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  activeLineIndex,
  canSaveTranscript,
  editedParagraphs,
  formatDuration,
  transcriptDraft,
  transcriptLines,
} from '@tesseract/shared';

import { ensureAttachmentDownloaded } from '@/api/attachments';
import { runSync } from '@/api/sync';
import { AudioPlayer } from '@/components/ui/audio-player';
import { Bloom } from '@/components/ui/bloom';
import { Button } from '@/components/ui/button';
import { playMemoFrom, useMemoPlayback } from '@/components/ui/memo-player';
import { ScreenHeader } from '@/components/ui/screen-header';
import { Surface } from '@/components/ui/surface';
import { shortDate } from '@/components/ui/object-row';
import { Text } from '@/components/ui/text';
import { getDb } from '@/db';
import { getObject, setMemoTranscript } from '@/db/queries';
import { useTokens } from '@/hooks/use-tokens';
import { isDraftTranscript, missingTranscriptLabel } from '@/lib/memo-bubble';
import { TYPE_META } from '@/lib/object-display';
import { textSelectionColors } from '@/lib/text-selection';
import { showToast } from '@/lib/toast';
import { contentParagraphs } from '@/lib/transcript-segments';
import { ScrollView, TextInput, View } from '@/tw';

/** Every list that shows a memo's transcript or its AI title (as `rename-title-dialog`'s
 *  list for titles): an edit touches one row that several surfaces render. */
const TRANSCRIPT_QUERY_KEYS = [['timeline'], ['captureStream'], ['notes'], ['collectionMembers'], ['search']];

/**
 * v0.20.8 — a Voice Memo's detail screen: play the recording, read the transcript.
 *
 * It exists because tapping a memo in Browse / Search / Timeline used to do nothing
 * (`isOpenable` admitted only `note` and `custom_canvas`), and routing it to
 * `/note/[id]` instead would have been worse: that screen's `unsupportedContentReasons`
 * treats a memo's transcript as ordinary prose and hands it to **tentap as editable
 * content**, which is the same class of mistake v0.18.1 fixed for Bookmarks.
 *
 * v0.31.31: the transcript can be edited here too (the user's decision, 1a), through its
 * own save path and never the note editor: Edit opens a plain text box (a blank line
 * between paragraphs), Save writes the words — never the title — marks them the user's
 * (`transcript_by = 'user'`, which nothing automatic overwrites on either device,
 * ADR-0049), clears the timings and pushes. And a memo with timings (ADR-0054) shows one
 * line per Whisper segment; a tap plays from that line, and the line playing is lit.
 */
export default function MemoViewScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const qc = useQueryClient();
  const tokens = useTokens();
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [thisYear] = useState(() => new Date().getFullYear());
  const playback = useMemoPlayback(id);

  const { data: memo } = useQuery({
    queryKey: ['note', id], // same key as the note screen — one cached row, not two
    queryFn: async () => {
      const db = await getDb();
      return getObject(db, id);
    },
  });

  // The kept AAC copy, via the same lazy-download path the Capture Stream uses. Null
  // while a memo pulled from the desktop is still fetching — `AudioPlayer` renders
  // disabled rather than absent, so the row doesn't reflow when the file lands.
  const { data: audioUri = null } = useQuery({
    queryKey: ['attachmentFile', id],
    queryFn: async () => {
      const db = await getDb();
      return ensureAttachmentDownloaded(db, id);
    },
    refetchInterval: (query) => (query.state.data ? false : 4000),
  });

  const paragraphs = contentParagraphs(memo?.content);
  const transcript = paragraphs.join('\n\n');
  const title = memo?.title ?? memo?.aiTitle ?? TYPE_META.voice_memo.label;
  // v0.31.10 (ADR-0049): the phone's short-window draft, until the desktop's arrives.
  const draftLabel = isDraftTranscript(memo?.transcriptBy, transcript.length > 0);
  const durationS = memo?.durationMs != null ? memo.durationMs / 1000 : null;
  // v0.31.31: lines to tap only with the audio here and segments that are these words.
  const lines = audioUri ? transcriptLines(paragraphs, memo?.transcriptSegments) : null;
  const heard = playback.playing || playback.currentTime > 0;
  const lit = lines && heard ? activeLineIndex(lines, playback.currentTime * 1000) : -1;

  const editing = draft !== null;
  const saveable = editing && canSaveTranscript(paragraphs, draft) && !saving;

  const save = async () => {
    if (draft === null || !saveable) return;
    setSaving(true);
    try {
      const db = await getDb();
      const written = await setMemoTranscript(db, id, editedParagraphs(draft));
      if (!written) {
        showToast('This memo has no transcript to edit any more.');
        return;
      }
      setDraft(null);
      void qc.invalidateQueries({ queryKey: ['note', id] });
      TRANSCRIPT_QUERY_KEYS.forEach((key) => void qc.invalidateQueries({ queryKey: key }));
      showToast('Transcript saved');
      // Best-effort: the row is flagged for the push, so a failure here only means the
      // next sync carries it (the rename dialog's rule).
      void runSync().catch(() => {});
    } catch (e) {
      // The edit stays in the box, so nothing typed is lost to a failed save.
      showToast(`Couldn't save the transcript: ${String(e)}`);
    } finally {
      setSaving(false);
    }
  };

  return (
    // v0.31.31: a text box now lives here, so the keyboard must not cover it
    // (`behavior="padding"`, offset 0, as every screen with one — see apps/mobile/CLAUDE.md).
    <KeyboardAvoidingView behavior="padding" keyboardVerticalOffset={0} style={{ flex: 1, backgroundColor: tokens.background }}>
      <Bloom />
      <ScreenHeader
        eyebrow={TYPE_META.voice_memo.label}
        title={title}
        titleLines={3}
        onBack={() => router.back()}
        className="pb-1"
      />

      <ScrollView className="flex-1" contentContainerClassName="px-4 pb-16" keyboardShouldPersistTaps="handled">
        {memo ? (
          <Text variant="caption" className="mb-3">
            Recorded {shortDate(memo.createdAt, thisYear)}
          </Text>
        ) : null}
        <Surface className="mb-6">
          <View className="p-4">
            <AudioPlayer memoId={id} uri={audioUri} durationMs={memo?.durationMs ?? null} />
          </View>
        </Surface>

        <View className="mb-2 flex-row items-center gap-2">
          <Text variant="overline">Transcript</Text>
          {draftLabel && !editing && (
            <Text
              variant="overline"
              className="text-accent-text"
              accessibilityLabel="Draft transcript. The desktop will replace it."
            >
              Draft
            </Text>
          )}
          {memo?.transcriptBy === 'user' && !editing && (
            <Text variant="overline" className="text-muted-foreground" accessibilityLabel="Edited by you">
              Edited
            </Text>
          )}
          <View className="flex-1" />
          {editing ? (
            <View className="flex-row gap-2">
              <Button label="Cancel" variant="ghost" size="sm" onPress={() => setDraft(null)} disabled={saving} />
              <Button label={saving ? 'Saving…' : 'Save'} size="sm" onPress={() => void save()} disabled={!saveable} />
            </View>
          ) : (
            transcript.length > 0 && (
              <Button
                label="Edit"
                icon="create-outline"
                variant="ghost"
                size="sm"
                onPress={() => setDraft(transcriptDraft(paragraphs))}
                className="-mr-3"
                accessibilityLabel="Edit the transcript. The memo's title stays as it is."
              />
            )
          )}
        </View>

        {editing ? (
          // No vertical padding on a multi-line TextInput (the cursor gets cut off):
          // the wrapper pads it (apps/mobile/CLAUDE.md § Recording voice memos).
          <View className="rounded-2xl border border-hairline-top bg-surface-raised px-3 py-2.5">
            <TextInput
              value={draft}
              onChangeText={setDraft}
              multiline
              autoFocus
              accessibilityLabel="Transcript"
              {...textSelectionColors(tokens.primary)}
              className="p-0 text-[15px] text-foreground"
              style={{ includeFontPadding: false, lineHeight: 23, minHeight: 160, textAlignVertical: 'top' }}
            />
          </View>
        ) : lines ? (
          // v0.31.35: the timed sentences run on as one paragraph (nested Text), so the
          // transcript reads as prose; a tap on a sentence still plays from there.
          <Text variant="body" className="leading-[23px]">
            {lines.map((line, i) => (
              <Text
                key={i}
                onPress={() => void playMemoFrom(id, audioUri, durationS, line.startMs / 1000)}
                accessibilityRole="button"
                accessibilityLabel={`Play from ${formatDuration(line.startMs) ?? '0:00'}`}
                accessibilityState={{ selected: i === lit }}
                style={i === lit ? { backgroundColor: tokens['accent-subtle'] } : undefined}
              >
                {i > 0 ? ' ' : ''}
                {line.text}
              </Text>
            ))}
          </Text>
        ) : (
          // Selectable, because the transcript is the one thing on this screen worth
          // copying out.
          <Text variant="body" className="leading-[23px]" selectable>
            {transcript ||
              // v0.31.11 (ADR-0050): a memo left for the desktop says so.
              missingTranscriptLabel(
                memo?.transcriptBy,
                'No transcript yet — it appears once the memo has been transcribed.',
              )}
          </Text>
        )}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
