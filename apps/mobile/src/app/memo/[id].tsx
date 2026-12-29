import { useEffect, useState } from 'react';
import { KeyboardAvoidingView } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  activeLineIndex,
  canSaveTranscript,
  editedParagraphs,
  formatDuration,
  BACK_TO_EDIT_ACTION,
  FROZEN_SCRIPT_NOTE,
  heardTranscript,
  OFFER_ORIGINAL_ACTION,
  OFFER_ORIGINAL_NOTE,
  SHOW_AS_HEARD,
  SHOW_CLEANED,
  SHOWING_ORIGINAL_NOTE,
  STALE_ORIGINAL_NOTE,
  answerSpellingAsk,
  SPELLING_KEPT,
  SPELLING_NO,
  SPELLING_YES,
  spellingQuestion,
  transcriptViewOffer,
  transcriptDraft,
  transcriptLines,
} from '@tesseract/shared';

import { ensureAttachmentDownloaded } from '@/api/attachments';
import { isSyncing, runSync, subscribeSyncActivity } from '@/api/sync';
import { AudioPlayer } from '@/components/ui/audio-player';
import { MemoProgress, useMemoView } from '@/components/memo/memo-progress';
import { Bloom } from '@/components/ui/bloom';
import { Button } from '@/components/ui/button';
import { playMemoFrom, useMemoPlayback } from '@/components/ui/memo-player';
import { ScreenHeader } from '@/components/ui/screen-header';
import { Surface } from '@/components/ui/surface';
import { shortDate } from '@/components/ui/object-row';
import { Text } from '@/components/ui/text';
import { getDb } from '@/db';
import { getMemo, learnSpelling, memoSpellingSuggestions, setMemoTranscript, setTranscriptView } from '@/db/queries';
import { useTokens } from '@/hooks/use-tokens';
import { desktopFailureFor, isDraftTranscript, missingTranscriptLabel } from '@/lib/memo-bubble';
import { onRunEnd } from '@/lib/local-refresh';
import { TYPE_META } from '@/lib/object-display';
import { textSelectionColors } from '@/lib/text-selection';
import { showToast } from '@/lib/toast';
import { contentParagraphs } from '@/lib/transcript-segments';
import { useHindiScript } from '@/lib/hindi-script-store';
import { ScrollView, TextInput, View } from '@/tw';

/** Every list that shows a memo's transcript or its AI title (as `rename-title-dialog`'s
 *  list for titles): an edit touches one row that several surfaces render. */
const TRANSCRIPT_QUERY_KEYS = [['timeline'], ['day'], ['notes'], ['collectionMembers'], ['search']];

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
  const [asHeard, setAsHeard] = useState(false);
  const [saving, setSaving] = useState(false);
  // v0.37.1 round 6: corrections of the last save that look like spelling fixes, to ask about.
  const [asks, setAsks] = useState<{ word: string; latin: string }[]>([]);
  const [answering, setAnswering] = useState<string | null>(null);
  const { value: hindiScript } = useHindiScript();
  const [thisYear] = useState(() => new Date().getFullYear());
  const playback = useMemoPlayback(id);

  const { data: memo } = useQuery({
    // Under the note screen's key, so whatever refreshes that refreshes this.
    queryKey: ['note', id, 'memo'],
    queryFn: async () => getMemo(await getDb(), id),
    // While the phone still has work to do on it, what it says changes by itself.
    refetchInterval: (query) => (query.state.data?.pendingPipeline ? 3000 : false),
  });
  // v0.37.2 review round 2 (S7): read the memo again when a sync run ends, so a screen left open
  // while the memo waits on the desktop shows the failure (or its clear, or the transcript) the
  // pull just stored. The note screen's pattern (`app/note/[id].tsx`).
  useEffect(
    () => subscribeSyncActivity(onRunEnd(isSyncing, () => void qc.invalidateQueries({ queryKey: ['note', id] }))),
    [qc, id],
  );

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

  const progress = useMemoView(memo, transcript.length > 0);

  const editing = draft !== null;
  const saveable = editing && canSaveTranscript(paragraphs, draft) && !saving;

  const save = async () => {
    if (draft === null || !saveable) return;
    setSaving(true);
    try {
      const db = await getDb();
      // v0.37.1 round 6 (B-1): what looks like a spelling fix is asked about after the save;
      // computed first, while the memo still shows its derived Latin.
      const edited = editedParagraphs(draft);
      const suggestions = await memoSpellingSuggestions(db, id, edited.join(' '));
      const written = await setMemoTranscript(db, id, edited);
      if (!written) {
        showToast('This memo has no transcript to edit any more.');
        return;
      }
      setDraft(null);
      setAsks(suggestions);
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

  // v0.37.1 round 6 (the user's decision of 2026-12-13): "Always write <word> as '<spelling>'?"
  // — nothing is learned without a yes, and a kept spelling applies to new memos only.
  // Round 7 (review S6): the question stays until the spelling is stored or the answer is No;
  // while a Yes is being stored, its buttons wait.
  const answer = async (word: string, latin: string, keep: boolean) => {
    if (answering !== null) return;
    setAnswering(word);
    const db = await getDb();
    const r = await answerSpellingAsk(asks, { word, latin }, keep, (a) => learnSpelling(db, a.word, a.latin));
    setAsks(r.asks);
    setAnswering(null);
    if (r.error) showToast(`Couldn't keep the spelling: ${r.error}`);
    if (r.kept) {
      void qc.invalidateQueries({ queryKey: ['learned-spellings'] });
      showToast(SPELLING_KEPT);
      void runSync().catch(() => {});
    }
  };

  // v0.37.1 round 4 (the user's decision of 2026-12-12): with Devanagari chosen, an edited Hindi
  // memo shows its kept edit or its original, by its synced view. Nothing is replaced, so nothing
  // to confirm.
  const offer = editing
    ? null
    : transcriptViewOffer(
        hindiScript,
        memo?.transcriptOriginal,
        memo?.transcriptBy,
        memo?.transcriptView,
        transcript,
        memo?.transcriptOriginalStale,
      );
  // v0.40: the words as heard, beside the clean version of them. Looking changes nothing. An original that
  // no longer matches the words is not what was heard for them.
  const heardWords = heardTranscript(memo?.transcriptOriginalStale ? null : memo?.transcriptOriginal, hindiScript, memo?.transcriptBy);
  const showHeard = asHeard && heardWords !== null && !editing;
  const chooseView = async (view: 'edit' | 'original') => {
    setSaving(true);
    try {
      const db = await getDb();
      await setTranscriptView(db, id, view, hindiScript);
      void qc.invalidateQueries({ queryKey: ['note', id] });
      TRANSCRIPT_QUERY_KEYS.forEach((key) => void qc.invalidateQueries({ queryKey: key }));
      void runSync().catch(() => {});
    } catch (e) {
      showToast(`Couldn't switch the transcript: ${String(e)}`);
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

        {memo && progress && !editing ? (
          <MemoProgress memo={memo} view={progress.view} addLanguages={progress.addLanguages} />
        ) : null}

        {/* No heading over nothing: without words, what is said above is all there is. */}
        <View className="mb-2 flex-row items-center gap-2" style={progress?.view.body === 'hidden' ? { display: 'none' } : undefined}>
          <Text variant="overline">Transcript</Text>
          {progress?.view.incompleteTranscript && !editing && (
            <Text
              variant="overline"
              className="text-accent-text"
              accessibilityLabel="Incomplete transcript. The transcription stopped early."
            >
              Incomplete
            </Text>
          )}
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
              <View className="-mr-3 flex-row">
                {heardWords !== null && (
                  <Button
                    label={showHeard ? SHOW_CLEANED : SHOW_AS_HEARD}
                    variant="ghost"
                    size="sm"
                    onPress={() => setAsHeard((v) => !v)}
                    accessibilityLabel={showHeard ? 'Show the cleaned-up transcript.' : 'Show every word as it was heard.'}
                  />
                )}
                <Button
                  label="Edit"
                  icon="create-outline"
                  variant="ghost"
                  size="sm"
                  onPress={() => setDraft(transcriptDraft(paragraphs))}
                  accessibilityLabel="Edit the transcript. The memo's title stays as it is."
                />
              </View>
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
        ) : showHeard ? (
          <Text variant="body" className="leading-[23px]" selectable>
            {heardWords}
          </Text>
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
            {transcript || progress?.view.body === 'hidden' ? (
              // Without words, what the phone is doing about it is already said above.
              transcript
            ) : (
              // v0.31.11 (ADR-0050): a memo left for the desktop says so.
              // v0.37.2: and one the desktop gave up on says why, and where to try again.
              missingTranscriptLabel(
                memo?.transcriptBy,
                'No transcript yet — it appears once the memo has been transcribed.',
                // v0.37.2 review round 2 (S8): the bubble's rule, so both say the same.
                desktopFailureFor({
                  transcriptBy: memo?.transcriptBy,
                  hasTranscript: false,
                  stage: memo?.pendingPipeline,
                  desktopTranscribeError: memo?.desktopTranscribeError,
                }),
              )
            )}
          </Text>
        )}
        {/* v0.37.1 (ADR-0060, 2026-12-10): an edited Hindi transcript no longer follows the
            Hindi script setting; say so where the user would look for the change. */}
        {offer === 'show-original' || offer === 'back-to-edit' ? (
          <View className="mt-3 gap-2">
            <Text variant="caption" className="text-muted-foreground">
              {offer === 'show-original' ? OFFER_ORIGINAL_NOTE : SHOWING_ORIGINAL_NOTE}
            </Text>
            <View className="flex-row">
              <Button
                label={offer === 'show-original' ? OFFER_ORIGINAL_ACTION : BACK_TO_EDIT_ACTION}
                variant="primary"
                size="sm"
                onPress={() => void chooseView(offer === 'show-original' ? 'original' : 'edit')}
                disabled={saving}
              />
            </View>
          </View>
        ) : offer === 'frozen' ? (
          <Text variant="caption" className="mt-3 text-muted-foreground">
            {FROZEN_SCRIPT_NOTE}
          </Text>
        ) : offer === 'stale' ? (
          <Text variant="caption" className="mt-3 text-muted-foreground">
            {STALE_ORIGINAL_NOTE}
          </Text>
        ) : null}
        {progress && progress.view.tags.length > 0 && !editing ? (
          <View className="mt-6">
            <Text variant="overline" className="mb-2">{progress.view.draftTags ? 'Tags, a first draft' : 'Tags'}</Text>
            <View className="flex-row flex-wrap gap-2">
              {progress.view.tags.map((tag) => (
                <View key={tag} className="rounded-full bg-accent-subtle px-3 py-1.5">
                  <Text variant="label">{tag}</Text>
                </View>
              ))}
            </View>
          </View>
        ) : null}
        {asks.map((a) => (
          <View key={a.word} className="mt-3 gap-2">
            <Text variant="body">{spellingQuestion(a.word, a.latin)}</Text>
            <View className="flex-row gap-2">
              <Button label={SPELLING_YES} variant="primary" size="sm" disabled={answering !== null} onPress={() => void answer(a.word, a.latin, true)} />
              <Button label={SPELLING_NO} variant="ghost" size="sm" disabled={answering !== null} onPress={() => void answer(a.word, a.latin, false)} />
            </View>
          </View>
        ))}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
