import { useLocalSearchParams, useRouter } from 'expo-router';
import { useQuery } from '@tanstack/react-query';

import { ensureAttachmentDownloaded } from '@/api/attachments';
import { AudioPlayer } from '@/components/ui/audio-player';
import { Bloom } from '@/components/ui/bloom';
import { ScreenHeader } from '@/components/ui/screen-header';
import { Surface } from '@/components/ui/surface';
import { Text } from '@/components/ui/text';
import { getDb } from '@/db';
import { flattenTiptap } from '@/db/flatten';
import { getObject } from '@/db/queries';
import { isDraftTranscript, missingTranscriptLabel } from '@/lib/memo-bubble';
import { TYPE_META } from '@/lib/object-display';
import { ScrollView, View } from '@/tw';

/**
 * v0.20.8 — a Voice Memo's detail screen: play the recording, read the transcript.
 *
 * It exists because tapping a memo in Browse / Search / Timeline used to do nothing
 * (`isOpenable` admitted only `note` and `custom_canvas`), and routing it to
 * `/note/[id]` instead would have been worse: that screen's `unsupportedContentReasons`
 * treats a memo's transcript as ordinary prose and hands it to **tentap as editable
 * content**, which is the same class of mistake v0.18.1 fixed for Bookmarks. A memo's
 * transcript is machine output; it has a player, and the desktop's own `MemoView`
 * settled that shape already.
 *
 * Read-only on purpose — the desktop's transcript isn't editable yet either
 * (KNOWN_ISSUES § v0.18), and adding an editor here would be the phone claiming an
 * affordance the Vault's other half doesn't have.
 */
export default function MemoViewScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();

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

  const transcript = memo ? flattenTiptap(memo.content).trim() : '';
  const title = memo?.title ?? memo?.aiTitle ?? TYPE_META.voice_memo.label;
  // v0.31.10 (ADR-0049): the phone's short-window draft, until the desktop's arrives.
  const draft = isDraftTranscript(memo?.transcriptBy, transcript.length > 0);

  return (
    <View className="flex-1 bg-background">
      <Bloom />
      {/* v0.24: was one of four hand-rolled `insets.top + 12` headers with a bare
          `arrow-back` glyph and a hard bottom border. All four are `ScreenHeader`
          now — the root Stack is still headerShown:false. */}
      <ScreenHeader
        eyebrow={TYPE_META.voice_memo.label}
        title={title}
        titleLines={3}
        onBack={() => router.back()}
      />

      <ScrollView className="flex-1" contentContainerClassName="px-4 pb-16">
        <Surface className="mb-6">
          <View className="p-4">
            <AudioPlayer memoId={id} uri={audioUri} durationMs={memo?.durationMs ?? null} />
          </View>
        </Surface>

        <View className="mb-2 flex-row items-center gap-2">
          <Text variant="overline">Transcript</Text>
          {draft && (
            <Text
              variant="overline"
              className="text-accent-text"
              accessibilityLabel="Draft transcript. The desktop will replace it."
            >
              Draft
            </Text>
          )}
        </View>
        {/* Read-only on purpose — see the header comment. Selectable, because the
            transcript is the one thing on this screen worth copying out. */}
        <Text variant="body" className="leading-[23px]" selectable>
          {transcript ||
            // v0.31.11 (ADR-0050): a memo left for the desktop says so.
            missingTranscriptLabel(
              memo?.transcriptBy,
              'No transcript yet — it appears once the memo has been transcribed.',
            )}
        </Text>
      </ScrollView>
    </View>
  );
}
