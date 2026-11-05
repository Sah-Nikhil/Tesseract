import { useCallback, useState } from 'react';
import { FlatList } from 'react-native';
import { useRouter } from 'expo-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';

import { View } from '@/tw';
import { EmptyState } from '@/components/ui/primitives';
import { Bloom } from '@/components/ui/bloom';
import { Button } from '@/components/ui/button';
import { ObjectRow, shortDate } from '@/components/ui/object-row';
import { ScreenHeader } from '@/components/ui/screen-header';
import { Surface } from '@/components/ui/surface';
import { Text } from '@/components/ui/text';
import { getDb } from '@/db';
import { createCapture, listObjectsByType } from '@/db/queries';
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
  // Read once into state, not per render: `new Date().getFullYear()` in a render
  // body is an impure call and a React Compiler ERROR here. The year is stable
  // enough that a lazy initialiser is the whole answer.
  const [thisYear] = useState(() => new Date().getFullYear());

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
      <Bloom />
      <ScreenHeader
        title="Notes"
        // v0.24.2: `hero`, like every other tab. Notes was the one tab root that
        // rendered its title at `title` scale while Stream, Browse, Timeline and
        // Search all rendered `display` — so moving between tabs made the title
        // jump size, which is what "the Notes header looks off" was. A tab root IS
        // the screen its tab is about; that is exactly what `hero` means here.
        variant="hero"
        right={
          // `lead`, this screen's one main action. Not a cream fill: ADR-0036's
          // accent rule reserves cream fills for targets small enough that the
          // brightness reads as a light rather than a slab.
          <Button label="New" icon="add" size="sm" variant="lead" onPress={() => void createNote()} />
        }
      />
      {/* The list lives INSIDE one continuous card rather than each row being its
          own card: these are all the same kind of thing, so they are parts of one
          object. `shrink` is what lets a virtualized list do that — the alternative
          (a card per row) both looks like noise and defeats the grouping. An empty list
          has no height of its own, so it needs `fill` to centre its empty state. */}
      <Surface fill={notes.length === 0} shrink={notes.length > 0} className="mx-4 mb-3 mt-1">
        <FlatList
          data={notes}
          keyExtractor={(n) => n.id}
          contentContainerStyle={notes.length === 0 ? { flexGrow: 1, justifyContent: 'center' } : undefined}
          renderItem={({ item, index }) => (
            // v0.24.1: no type disc here. Every row on this screen is a note, so
            // the disc was fourteen identical brown squares carrying zero
            // information — the whole reason the screen read as one flat texture.
            // The date takes its place: it actually varies down the column.
            <ObjectRow
              object={item}
              divider={index > 0}
              showIcon={false}
              titleLines={2}
              trailing={
                <Text variant="caption" className="tabular-nums">
                  {shortDate(item.modifiedAt, thisYear)}
                </Text>
              }
              onPress={() => router.push(`/note/${item.id}`)}
            />
          )}
          ListEmptyComponent={
            <EmptyState
              icon="document-text-outline"
              message="No notes yet"
              hint="Tap New to start one. Notes written on the desktop show up here too."
            />
          }
        />
      </Surface>
    </View>
  );
}
