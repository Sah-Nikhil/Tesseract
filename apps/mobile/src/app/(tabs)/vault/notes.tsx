import { useCallback } from 'react';
import { FlatList } from 'react-native';
import { useRouter } from 'expo-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';

import { View } from '@/tw';
import { EmptyState } from '@/components/ui/primitives';
import { Button } from '@/components/ui/button';
import { ObjectRow } from '@/components/ui/object-row';
import { ListLabel } from '@/components/shell/list-label';
import { useSectionTop } from '@/components/shell/section-bar';
import { GUTTER, VIEWS_BUTTON_CLEARANCE } from '@/components/shell/vault-views';
import { getDb } from '@/db';
import { createCapture, listObjectsByType } from '@/db/queries';
import { useShrinkOnScroll } from '@/hooks/use-shrink-on-scroll';
import { uuidv7 } from '@/lib/uuid';

const NOTES_QUERY_KEY = ['notes'];

// v0.11 D9/§5.5: Notes tab — same sort rule as desktop (list_pinned first, then
// modified_at). The editor itself lives at /note/[id] (D2 parity gate applies there).
//
// v0.24 (ADR-0036): the private `NoteRow` is gone. It was the fourth row idiom in an
// app whose CLAUDE.md explicitly forbids a fourth — a note here and the same note in
// Search were visibly different objects. This uses the shared `ObjectRow`, so a note
// looks like a note everywhere.
export default function NotesScreen() {
  const router = useRouter();
  const qc = useQueryClient();
  const top = useSectionTop();
  const shrink = useShrinkOnScroll();

  const { data: notes } = useQuery({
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
      <FlatList
        {...shrink}
        data={notes ?? []}
        keyExtractor={(n) => n.id}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingTop: top, paddingHorizontal: GUTTER, paddingBottom: VIEWS_BUTTON_CLEARANCE }}
        ListHeaderComponent={
          <ListLabel
            first
            // `lead`, this screen's one main action. Not a cream fill: ADR-0036's accent rule
            // reserves cream fills for targets small enough that the brightness reads as a light
            // rather than a slab.
            right={<Button label="New" icon="add" size="sm" variant="lead" onPress={() => void createNote()} />}
          >
            Notes
          </ListLabel>
        }
        renderItem={({ item }) => <ObjectRow object={item} onPress={() => router.push(`/note/${item.id}`)} />}
        ListEmptyComponent={
          notes ? (
            <EmptyState
              icon="document-text-outline"
              message="No notes yet"
              hint="Tap New to start one. Notes written on the desktop show up here too."
              className="py-24"
            />
          ) : null
        }
      />
    </View>
  );
}
