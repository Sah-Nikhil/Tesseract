// v0.35 (ADR-0055): one earlier version of a Note, read-only.
//
// The body comes from the desktop (`GET /objects/:id/versions/:versionId`) and is
// never written to the phone's database. Tiptap content the phone's editor fully
// supports is drawn by tentap with editing off, so it looks like the note screen;
// anything else is plain text with a line saying why (`versionBody`).
//
// v0.35 amendment (2026-11-17): the phone can restore it too (`RestoreVersionControl`).

import { ActivityIndicator } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import { CoreBridge, RichText, TenTapStartKit, useEditorBridge } from '@10play/tentap-editor';

import { ScrollView, View } from '@/tw';
import { fetchNoteVersion } from '@/api/client';
import { RestoreVersionControl } from '@/components/restore-version';
import { Bloom } from '@/components/ui/bloom';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/primitives';
import { ScreenHeader } from '@/components/ui/screen-header';
import { Text } from '@/components/ui/text';
import { useTokens } from '@/hooks/use-tokens';
import { editorCss } from '@/lib/editor-css';
import { editorTheme } from '@/lib/editor-theme';
import { getCredentialGeneration } from '@/lib/pairing-store';
import {
  absoluteTime,
  historyFailureCopy,
  historyScreenState,
  sourceBadge,
  versionBody,
  versionTitle,
} from '@/lib/note-history';
import { parseInitialContent } from '@/lib/tiptap-mobile-compat';

/** The note screen's renderer with editing switched off. Mounted only once the body
 *  is in hand: tentap reads `initialContent` once, on creation. */
function ReadOnlyRichText({ content }: { content: string }) {
  const tokens = useTokens();
  const editor = useEditorBridge({
    bridgeExtensions: [...TenTapStartKit, CoreBridge.configureCSS(editorCss(tokens))],
    initialContent: parseInitialContent(content),
    theme: editorTheme(tokens),
    editable: false,
    autofocus: false,
  });
  return <RichText editor={editor} />;
}

function Banner({ text }: { text: string }) {
  return (
    <View className="bg-muted px-4 py-2">
      <Text variant="caption">{text}</Text>
    </View>
  );
}

export default function NoteVersionScreen() {
  const { id, versionId } = useLocalSearchParams<{ id: string; versionId: string }>();
  const router = useRouter();
  const tokens = useTokens();

  // Restore uses the pairing that supplied the version on this screen.
  const query = useQuery({
    queryKey: ['noteVersion', id, versionId],
    queryFn: async () => {
      const generation = getCredentialGeneration();
      const outcome = await fetchNoteVersion(id, versionId, generation);
      return { generation, outcome };
    },
    retry: false,
  });
  const state = historyScreenState(query.data?.outcome);
  const version = state.kind === 'ready' ? state.value : null;
  const body = version ? versionBody(version) : null;

  return (
    <View className="flex-1 bg-background">
      <Bloom height={0.3} />
      <ScreenHeader
        title={version ? versionTitle(version.title) : ''}
        titleLines={2}
        eyebrow={
          version ? `${sourceBadge(version.source).label} · ${absoluteTime(version.createdAt)}` : 'Earlier version'
        }
        onBack={() => router.back()}
      />

      {state.kind === 'loading' || (query.isFetching && state.kind !== 'ready') ? (
        <View className="flex-1 items-center justify-center gap-3 px-8">
          <ActivityIndicator color={tokens.primary} />
          <Text variant="caption">Asking the desktop…</Text>
        </View>
      ) : state.kind === 'error' ? (
        <View className="flex-1 justify-center">
          <EmptyState
            icon={
              state.reason === 'offline'
                ? 'cloud-offline-outline'
                : state.reason === 'cleartext'
                  ? 'lock-open-outline'
                  : 'alert-circle-outline'
            }
            message={historyFailureCopy(state.reason).message}
            hint={historyFailureCopy(state.reason).hint}
          />
          {historyFailureCopy(state.reason).retry ? (
            <View className="mt-5 items-center">
              <Button
                label="Try again"
                icon="refresh"
                variant="ghost"
                size="sm"
                onPress={() => void query.refetch()}
              />
            </View>
          ) : null}
        </View>
      ) : (
        <View className="flex-1">
          <View className="flex-row flex-wrap items-center justify-between gap-2 bg-muted px-4 py-2">
            <Text variant="caption" className="flex-1">
              Earlier version, read-only.
            </Text>
            {query.data && <RestoreVersionControl noteId={id} versionId={versionId} generation={query.data.generation} />}
          </View>
          {body?.kind === 'rich' ? (
            <>
              {/* Images the phone can't load were replaced with words by `versionBody`
                  before this mounts; the strip says so. */}
              {body.banner ? <Banner text={body.banner} /> : null}
              <ReadOnlyRichText content={body.content} />
            </>
          ) : body ? (
            <>
              {body.banner ? <Banner text={body.banner} /> : null}
              <ScrollView className="flex-1 px-4 py-3">
                <Text selectable>{body.text}</Text>
              </ScrollView>
            </>
          ) : null}
        </View>
      )}
    </View>
  );
}
