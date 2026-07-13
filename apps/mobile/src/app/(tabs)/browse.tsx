import { useState } from 'react';
import { FlatList } from 'react-native';
import { useRouter } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import type { TesseractObject } from '@tesseract/shared';

import { View, Text, Pressable } from '@/tw';
import { getDb } from '@/db';
import {
  type CollectionWithCount,
  listCollectionMembers,
  listCollectionsWithCounts,
  listTags,
  unfiledCount,
} from '@/db/queries';

type Mode = 'folders' | 'tags';

function FolderRow({ collection, onPress }: { collection: CollectionWithCount; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} className="flex-row items-center justify-between px-4 py-3 border-b border-border">
      <Text className="text-foreground">
        {collection.createdBy === 'user' ? '👤' : '🤖'} {collection.name}
      </Text>
      <Text className="text-muted-foreground text-sm">{collection.memberCount}</Text>
    </Pressable>
  );
}

function MemberList({ objects }: { objects: TesseractObject[] }) {
  const router = useRouter();
  return (
    <FlatList
      data={objects}
      keyExtractor={(o) => o.id}
      renderItem={({ item }) => (
        <Pressable
          onPress={() => item.type === 'note' && router.push(`/note/${item.id}`)}
          className="px-4 py-3 border-b border-border"
        >
          <Text className="text-foreground" numberOfLines={1}>
            {item.title || item.aiTitle || `(${item.type})`}
          </Text>
        </Pressable>
      )}
      ListEmptyComponent={
        <View className="items-center justify-center py-16">
          <Text className="text-muted-foreground">Nothing here.</Text>
        </View>
      }
    />
  );
}

// v0.11 D9/§5.5: Folder view works fully (Collections + counts are synced). Tag
// view is vocabulary-only this phase — no bulk tag↔object membership sync exists
// yet (see KNOWN_ISSUES.md §v0.11), so tapping a tag has nowhere to go until a
// later phase adds it.
export default function BrowseScreen() {
  const [mode, setMode] = useState<Mode>('folders');
  const [openCollection, setOpenCollection] = useState<{ id: string | null; name: string } | null>(null);

  const { data: collections = [] } = useQuery({
    queryKey: ['collections'],
    queryFn: async () => {
      const db = await getDb();
      return listCollectionsWithCounts(db);
    },
  });
  const { data: unfiled = 0 } = useQuery({
    queryKey: ['unfiledCount'],
    queryFn: async () => {
      const db = await getDb();
      return unfiledCount(db);
    },
  });
  const { data: tags = [] } = useQuery({
    queryKey: ['tags'],
    queryFn: async () => {
      const db = await getDb();
      return listTags(db);
    },
  });
  const { data: members = [] } = useQuery({
    queryKey: ['collectionMembers', openCollection?.id ?? null],
    queryFn: async () => {
      const db = await getDb();
      return listCollectionMembers(db, openCollection?.id ?? null);
    },
    enabled: openCollection !== null,
  });

  if (openCollection) {
    return (
      <View className="flex-1 bg-background">
        <View className="flex-row items-center px-4 py-3 border-b border-border">
          <Pressable onPress={() => setOpenCollection(null)} className="pr-3">
            <Text className="text-primary">‹ Back</Text>
          </Pressable>
          <Text className="text-foreground font-semibold">{openCollection.name}</Text>
        </View>
        <MemberList objects={members} />
      </View>
    );
  }

  return (
    <View className="flex-1 bg-background">
      <View className="flex-row px-4 pt-3 pb-2 gap-2">
        <Pressable
          onPress={() => setMode('folders')}
          className={`px-3 py-1.5 rounded-full ${mode === 'folders' ? 'bg-primary' : 'bg-muted'}`}
        >
          <Text className={mode === 'folders' ? 'text-primary-foreground' : 'text-foreground'}>Folders</Text>
        </Pressable>
        <Pressable
          onPress={() => setMode('tags')}
          className={`px-3 py-1.5 rounded-full ${mode === 'tags' ? 'bg-primary' : 'bg-muted'}`}
        >
          <Text className={mode === 'tags' ? 'text-primary-foreground' : 'text-foreground'}>Tags</Text>
        </Pressable>
      </View>

      {mode === 'folders' ? (
        <FlatList
          data={collections}
          keyExtractor={(c) => c.id}
          ListHeaderComponent={
            <FolderRow
              collection={{ id: '', name: 'Unfiled', createdBy: 'user', createdAt: 0, canvasBox: null, memberCount: unfiled }}
              onPress={() => setOpenCollection({ id: null, name: 'Unfiled' })}
            />
          }
          renderItem={({ item }) => (
            <FolderRow collection={item} onPress={() => setOpenCollection({ id: item.id, name: item.name })} />
          )}
        />
      ) : (
        <FlatList
          data={tags}
          keyExtractor={(t) => t.id}
          renderItem={({ item }) => (
            <View className="px-4 py-3 border-b border-border">
              <Text className="text-foreground">🏷️ {item.name}</Text>
            </View>
          )}
          ListEmptyComponent={
            <View className="items-center justify-center py-16">
              <Text className="text-muted-foreground">No tags yet.</Text>
            </View>
          }
        />
      )}
    </View>
  );
}
