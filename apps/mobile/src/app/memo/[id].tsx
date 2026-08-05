import { Ionicons } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ensureAttachmentDownloaded } from '@/api/attachments';
import { AudioPlayer } from '@/components/ui/audio-player';
import { useIconMuted } from '@/components/ui/primitives';
import { getDb } from '@/db';
import { flattenTiptap } from '@/db/flatten';
import { getObject } from '@/db/queries';
import { TYPE_META } from '@/lib/object-display';
import { Pressable, ScrollView, Text, View } from '@/tw';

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
  const insets = useSafeAreaInsets();
  const iconMuted = useIconMuted();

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

  return (
    <View className="flex-1 bg-background">
      {/* Root Stack is headerShown:false — same `insets.top + 12` header as /note/[id]. */}
      <View
        className="flex-row items-center px-4 pb-3 border-b border-border"
        style={{ paddingTop: insets.top + 12 }}
      >
        <Pressable onPress={() => router.back()} className="mr-3" accessibilityLabel="Back" hitSlop={10}>
          <Ionicons name="arrow-back" size={22} color={iconMuted} />
        </Pressable>
      </View>

      <ScrollView className="flex-1 px-4 py-3">
        <View className="flex-row items-center gap-2 mb-1">
          <Ionicons name={TYPE_META.voice_memo.icon} size={14} color={iconMuted} />
          <Text className="text-muted-foreground text-xs">{TYPE_META.voice_memo.label}</Text>
        </View>
        <Text className="text-foreground text-xl font-semibold mb-4">{title}</Text>

        <AudioPlayer uri={audioUri} durationMs={memo?.durationMs ?? null} />

        <Text className="text-muted-foreground text-xs mt-6 mb-1">Transcript</Text>
        <Text className="text-foreground" selectable>
          {transcript || 'No transcript yet — it appears once the memo has been transcribed.'}
        </Text>
      </ScrollView>
    </View>
  );
}
