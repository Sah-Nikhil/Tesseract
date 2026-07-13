import { useCallback } from 'react';
import { FlatList } from 'react-native';
import { useRouter } from 'expo-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { TesseractObject } from '@tesseract/shared';

import { View, Text, Pressable } from '@/tw';
import { getDb } from '@/db';
import { createCapture, listObjectsByType } from '@/db/queries';
import { flattenTiptap } from '@/db/flatten';
import { uuidv7 } from '@/lib/uuid';

const NOTES_QUERY_KEY = ['notes'];

function NoteRow({ note, onPress }: { note: TesseractObject; onPress: () => void }) {
  const preview = flattenTiptap(note.content).slice(0, 80);
  return (
    <Pressable onPress={onPress} className="px-4 py-3 border-b border-border">
      <Text className="text-foreground font-medium" numberOfLines={1}>
        {note.title || note.aiTitle || 'Untitled'}
      </Text>
      {!!preview && (
        <Text className="text-muted-foreground text-sm mt-0.5" numberOfLines={1}>
          {preview}
        </Text>
      )}
    </Pressable>
  );
}

// v0.11 D9/§5.5: Notes tab — same sort rule as desktop (list_pinned first, then
// modified_at). The editor itself lives at /note/[id] (D2 parity gate applies there).
export default function NotesScreen() {
  const router = useRouter();
  const qc = useQueryClient();

  const { data: notes = [] } = useQuery({
    queryKey: NOTES_QUERY_KEY,
    queryFn: async () => {
      const db = await getDb();
      return listObjectsByType(db, 'note');
    },
  });

  const createNote = useCallback(async () => {
    const db = await getDb();
    const id = uuidv7();
    await createCapture(db, { id, type: 'note', title: null, content: null });
    await qc.invalidateQueries({ queryKey: NOTES_QUERY_KEY });
    router.push(`/note/${id}`);
  }, [qc, router]);

  return (
    <View className="flex-1 bg-background">
      <View className="flex-row items-center justify-between px-4 py-3 border-b border-border">
        <Text className="text-foreground text-lg font-semibold">Notes</Text>
        <Pressable onPress={() => void createNote()} className="px-3 py-1.5 bg-primary rounded-full">
          <Text className="text-primary-foreground font-medium">+ New</Text>
        </Pressable>
      </View>
      <FlatList
        data={notes}
        keyExtractor={(n) => n.id}
        renderItem={({ item }) => <NoteRow note={item} onPress={() => router.push(`/note/${item.id}`)} />}
        ListEmptyComponent={
          <View className="items-center justify-center py-20">
            <Text className="text-muted-foreground">No notes yet.</Text>
          </View>
        }
      />
    </View>
  );
}
