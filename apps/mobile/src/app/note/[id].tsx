import { useEffect, useRef, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { RichText, TenTapStartKit, useEditorBridge } from '@10play/tentap-editor';

import { View, Text, Pressable, ScrollView, TextInput } from '@/tw';
import { getDb } from '@/db';
import { getObject, patchLocalObject } from '@/db/queries';
import { flattenTiptap } from '@/db/flatten';
import { unsupportedContentReasons } from '@/lib/tiptap-mobile-compat';

const AUTOSAVE_DEBOUNCE_MS = 600; // matches desktop's autosave cadence (v0.2)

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

  const editor = useEditorBridge({
    bridgeExtensions: TenTapStartKit,
    initialContent: content ?? '',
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

  return <RichText editor={editor} />;
}

export default function NoteDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const qc = useQueryClient();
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
      <View className="flex-row items-center px-4 py-2 border-b border-border">
        <Pressable onPress={() => router.back()} className="pr-3 py-1">
          <Text className="text-primary">‹ Back</Text>
        </Pressable>
      </View>
      <View className="px-4 pt-3 pb-1">
        <TextInput
          value={title}
          onChangeText={setTitleDraft}
          onBlur={() => void onTitleBlur()}
          placeholder="Untitled"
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
