import { useEffect, useRef, useState } from 'react';
import { KeyboardAvoidingView, Linking, Platform } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { CoreBridge, RichText, TenTapStartKit, Toolbar, useEditorBridge } from '@10play/tentap-editor';
import type { Palette } from '@tesseract/shared';
import { UNTITLED_LABEL } from '@tesseract/shared';

import { View, Pressable, ScrollView, TextInput } from '@/tw';
import { getDb } from '@/db';
import { getObject, patchLocalObject, setBookmarkComment } from '@/db/queries';
import { flattenTiptap } from '@/db/flatten';
import { Bloom } from '@/components/ui/bloom';
import { ScreenHeader } from '@/components/ui/screen-header';
import { Text } from '@/components/ui/text';
import { useTokens } from '@/hooks/use-tokens';
import { TYPE_META, hasNoMobileViewer } from '@/lib/object-display';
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

/**
 * v0.18.1: a Bookmark's detail view. Its `content` is a URL, not a note body —
 * before this it fell through `unsupportedContentReasons`' "any non-JSON string is
 * plain text" branch and was handed to tentap as **editable prose**, so tapping a
 * link opened an editor inviting you to typo your own URL. Rare while links were
 * only ever created on the desktop; the default outcome now that a pasted link on
 * the phone becomes a Bookmark.
 *
 * v0.18.2: gained the comment box. The title field above it is the link's *name*
 * (empty until the desktop's preview fetch fills `ai_title`); the comment is your
 * remark about it. Two fields, deliberately — v0.18.1 briefly conflated them.
 */
function BookmarkDetail({
  id,
  url,
  comment,
}: {
  id: string;
  url: string | null;
  comment: string | null;
}) {
  const qc = useQueryClient();
  const tokens = useTokens();
  const [draft, setDraft] = useState<string | null>(null);
  const value = draft ?? comment ?? '';

  const open = () => {
    if (url) void Linking.openURL(url).catch(() => {});
  };

  // v0.18.2: saved on blur, like the desktop Inspector's comment box — a remark is
  // written in one go, and each save bumps `modified_at` + `needs_push`, so
  // per-keystroke autosave would churn the sync cursor for nothing.
  const onCommentBlur = async () => {
    if (draft === null || draft === (comment ?? '')) return;
    const db = await getDb();
    await setBookmarkComment(db, id, draft || null);
    void qc.invalidateQueries({ queryKey: ['note', id] });
    void qc.invalidateQueries({ queryKey: ['captureStream'] });
  };

  return (
    <ScrollView className="flex-1 px-4 py-3" keyboardShouldPersistTaps="handled">
      <Text className="text-muted-foreground text-xs mb-1">Link</Text>
      <Text className="text-foreground mb-4" selectable>
        {url ?? 'No URL on this bookmark.'}
      </Text>
      {url && (
        <Pressable
          onPress={open}
          className="flex-row items-center justify-center gap-2 bg-primary rounded-full px-4 py-3"
          accessibilityLabel="Open link in browser"
        >
          <Ionicons name="open-outline" size={18} color={tokens['primary-foreground']} />
          <Text className="text-primary-foreground font-medium">Open link</Text>
        </Pressable>
      )}

      <Text className="text-muted-foreground text-xs mt-6 mb-1">Comment</Text>
      <TextInput
        value={value}
        onChangeText={setDraft}
        onBlur={() => void onCommentBlur()}
        placeholder="Your notes on this link…"
        placeholderTextColor={tokens['muted-foreground']}
        multiline
        textAlignVertical="top"
        className="text-foreground bg-muted rounded-xl px-3 py-2 min-h-24"
      />
    </ScrollView>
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
  // v0.17, ADR-0020: a `custom_canvas` Object syncs to the phone like any other, but
  // there is no canvas UI on mobile (plan §10 item 3 — explicitly out of scope). Gate
  // it FIRST: its `content` is not a note body at all, so neither the markdown branch
  // nor `unsupportedContentReasons` says anything meaningful about it. Same read-only
  // fallback the markdown path already uses — the children of the canvas are ordinary
  // Objects and remain reachable in Timeline / Search / Folders.
  // v0.18.1: gate bookmarks alongside canvases, and for the same reason — `content`
  // is a URL, so neither the markdown branch nor `unsupportedContentReasons` says
  // anything meaningful about it (the latter would call it "plain text" and hand it
  // to the editor).
  // v0.20.8: this screen is now reachable for EVERY type except image and voice_memo
  // (which have surfaces of their own — `openRouteFor`). A PDF, a video or a drawing
  // is a binary file the phone can't render, and its `content` is not prose, so it is
  // gated first for exactly the reason the canvas branch below is: neither the
  // markdown branch nor `unsupportedContentReasons` says anything meaningful about it,
  // and the latter would call it "plain text" and hand it to the editor.
  const isLink = note.type === 'bookmark' || note.type === 'website';
  const isCanvas = note.type === 'custom_canvas';
  const isFileOnly = hasNoMobileViewer(note.type);
  const isMarkdown = note.contentFormat === 'markdown';
  const reasons = isFileOnly
    ? [`a ${TYPE_META[note.type].label.toLowerCase()}`]
    : isCanvas
      ? ['a canvas']
      : isMarkdown
        ? ['markdown formatting']
        : unsupportedContentReasons(note.content);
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
      <Bloom height={0.3} />
      {/* v0.24: the fourth hand-rolled `insets.top + 12` header, now the shared
          ScreenHeader. The title is NOT passed to it — this screen's title is an
          editable field, so the header carries only the back affordance and the
          type, and the field below stays the thing you tap. */}
      <ScreenHeader title="" eyebrow={TYPE_META[note.type].label} onBack={() => router.back()} />
      <View className="px-4 pb-2">
        {/* A Custom Canvas's name lives in TWO places on the desktop (`objects.title`
            and `canvases.name`, written together by `rename_custom_canvas`). Mobile
            can only push the first, so an edit here would silently diverge the card
            title from the breadcrumb — render it read-only instead. */}
        {isCanvas ? (
          <Text variant="title">{title || UNTITLED_LABEL[note.type]}</Text>
        ) : (
          <TextInput
            value={title}
            onChangeText={setTitleDraft}
            onBlur={() => void onTitleBlur()}
            placeholder="Untitled"
            placeholderTextColor={tokens['muted-foreground']}
            cursorColor={tokens.primary}
            selectionColor={tokens.primary}
            className="p-0 text-[22px] font-semibold leading-[27px] text-foreground"
            style={{ includeFontPadding: false }}
          />
        )}
      </View>
      {isLink ? (
        <BookmarkDetail
          id={note.id}
          url={note.content}
          comment={note.extBookmark?.comment ?? null}
        />
      ) : reasons.length > 0 ? (
        <ReadOnlyNote
          content={isCanvas || isFileOnly ? null : note.content}
          reasons={reasons}
          bannerText={
            isFileOnly
              ? `${TYPE_META[note.type].label} — the phone can't display this file yet. Open it on desktop; it stays searchable and filable here.`
              : isCanvas
                ? 'Canvas — open it on desktop. Everything on it syncs here as ordinary Objects, so its contents still show up in Timeline, Search and Folders.'
                : isMarkdown
                  ? 'Markdown note — edit on desktop.'
                  : undefined
          }
        />
      ) : (
        <EditableNote id={note.id} content={note.content} />
      )}
    </View>
  );
}
