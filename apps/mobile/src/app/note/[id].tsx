import { useEffect, useRef, useState } from 'react';
import { KeyboardAvoidingView, Platform } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { CoreBridge, RichText, TenTapStartKit, Toolbar, useEditorBridge } from '@10play/tentap-editor';
import type { Palette } from '@tesseract/shared';

import { View, Text, Pressable, ScrollView, TextInput } from '@/tw';
import { getDb } from '@/db';
import { getObject, patchLocalObject } from '@/db/queries';
import { flattenTiptap } from '@/db/flatten';
import { useIconMuted } from '@/components/ui/primitives';
import { useTokens } from '@/hooks/use-tokens';
import { parseInitialContent, unsupportedContentReasons } from '@/lib/tiptap-mobile-compat';

const AUTOSAVE_DEBOUNCE_MS = 600; // matches desktop's autosave cadence (v0.2)

// The editor body is a WebView, so it is NOT reachable by Tailwind classes or the
// app's CSS tokens — tentap styles it with injected CSS, and its stock
// `darkEditorTheme` hardcodes #1C1C1E, which is not our palette. Inject the shared
// tokens instead so the editor matches the app (and desktop) in both themes.
function editorCss(t: Palette): string {
  return `
  * {
    background-color: ${t.background};
    color: ${t.foreground};
  }
  blockquote {
    border-left: 3px solid ${t.border};
    padding-left: 1rem;
  }
  code {
    background-color: ${t['code-bg']};
    color: ${t['code-text']};
  }
  a {
    color: ${t['accent-text']};
  }
  .highlight-background {
    background-color: ${t['accent-subtle']};
  }
`;
}

function ReadOnlyNote({
  content,
  reasons,
  bannerText,
}: {
  content: string | null;
  reasons: string[];
  bannerText?: string;
}) {
  return (
    <View className="flex-1">
      <View className="bg-muted px-4 py-2">
        <Text className="text-muted-foreground text-xs">
          {bannerText ??
            `This note has ${reasons.join(' and ')} — not yet editable on mobile (v0.11). Open it on desktop to edit; nothing here will be changed or lost.`}
        </Text>
      </View>
      <ScrollView className="flex-1 px-4 py-3">
        <Text className="text-foreground">{flattenTiptap(content)}</Text>
      </ScrollView>
    </View>
  );
}

function EditableNote({ id, content }: { id: string; content: string | null }) {
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tokens = useTokens();
  const insets = useSafeAreaInsets();

  const editor = useEditorBridge({
    // A configured CoreBridge appended after the kit overrides the kit's own —
    // this is tentap's documented way to restyle the WebView's contents.
    bridgeExtensions: [...TenTapStartKit, CoreBridge.configureCSS(editorCss(tokens))],
    initialContent: parseInitialContent(content),
    theme: {
      webview: { backgroundColor: tokens.background },
      webviewContainer: { backgroundColor: tokens.background },
      toolbar: {
        toolbarBody: { backgroundColor: tokens.card, borderTopColor: tokens.border, borderBottomColor: tokens.border },
        icon: { tintColor: tokens.foreground },
        iconActive: { tintColor: tokens.primary },
        iconDisabled: { tintColor: tokens['muted-foreground'] },
        iconWrapperActive: { backgroundColor: tokens.accent },
      },
    },
    autofocus: false,
    // tentap fires this per-keystroke; debounce to match desktop's autosave
    // cadence (v0.2) rather than writing SQLite on every character.
    onChange: () => {
      if (saveTimer.current) clearTimeout(saveTimer.current);
      saveTimer.current = setTimeout(() => {
        void (async () => {
          const json = await editor.getJSON();
          const db = await getDb();
          await patchLocalObject(db, id, { content: JSON.stringify(json) });
        })();
      }, AUTOSAVE_DEBOUNCE_MS);
    },
  });

  useEffect(() => {
    return () => {
      if (saveTimer.current) clearTimeout(saveTimer.current);
    };
  }, []);

  return (
    <>
      <RichText editor={editor} />
      {/* tentap's Toolbar hides itself unless the keyboard is up AND the editor is
          focused, so it costs nothing when reading. It must sit outside RichText
          (which is a WebView) and ride the keyboard. */}
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        keyboardVerticalOffset={insets.bottom}
        style={{ position: 'absolute', left: 0, right: 0, bottom: 0 }}
      >
        <Toolbar editor={editor} />
      </KeyboardAvoidingView>
    </>
  );
}

export default function NoteDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const qc = useQueryClient();
  const insets = useSafeAreaInsets();
  const iconMuted = useIconMuted();
  const tokens = useTokens();
  const [titleDraft, setTitleDraft] = useState<string | null>(null);

  const { data: note } = useQuery({
    queryKey: ['note', id],
    queryFn: async () => {
      const db = await getDb();
      return getObject(db, id);
    },
  });

  if (!note) {
    return (
      <View className="flex-1 items-center justify-center bg-background">
        <Text className="text-muted-foreground">Loading…</Text>
      </View>
    );
  }

  // v0.13, ADR-0016: a markdown-format note's `content` is raw markdown, not
  // Tiptap JSON — `unsupportedContentReasons` would wrongly read it as "nothing
  // tentap-specific to worry about" (it treats any non-JSON string as plain text,
  // the voice-memo/bookmark case) and hand the raw string to tentap as editable
  // content, corrupting it. Gate on contentFormat first; no markdown editing on
  // mobile this phase (D-user-3 scope cut) — desktop owns the codec.
  const isMarkdown = note.contentFormat === 'markdown';
  const reasons = isMarkdown ? ['markdown formatting'] : unsupportedContentReasons(note.content);
  const title = titleDraft ?? note.title ?? note.aiTitle ?? '';

  const onTitleBlur = async () => {
    if (titleDraft === null || titleDraft === note.title) return;
    const db = await getDb();
    await patchLocalObject(db, note.id, { title: titleDraft || null });
    void qc.invalidateQueries({ queryKey: ['note', id] });
    void qc.invalidateQueries({ queryKey: ['notes'] });
  };

  return (
    <View className="flex-1 bg-background">
      {/* Root Stack is headerShown:false, so every screen owns its own top inset —
          same `insets.top + 12` header as settings.tsx / search.tsx / browse.tsx. */}
      <View
        className="flex-row items-center px-4 pb-3 border-b border-border"
        style={{ paddingTop: insets.top + 12 }}
      >
        <Pressable onPress={() => router.back()} className="mr-3" accessibilityLabel="Back" hitSlop={10}>
          <Ionicons name="arrow-back" size={22} color={iconMuted} />
        </Pressable>
      </View>
      <View className="px-4 pt-3 pb-1">
        <TextInput
          value={title}
          onChangeText={setTitleDraft}
          onBlur={() => void onTitleBlur()}
          placeholder="Untitled"
          placeholderTextColor={tokens['muted-foreground']}
          className="text-foreground text-xl font-semibold"
        />
      </View>
      {reasons.length > 0 ? (
        <ReadOnlyNote
          content={note.content}
          reasons={reasons}
          bannerText={isMarkdown ? 'Markdown note — edit on desktop.' : undefined}
        />
      ) : (
        <EditableNote id={note.id} content={note.content} />
      )}
    </View>
  );
}
