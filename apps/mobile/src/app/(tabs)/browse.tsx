import { useState } from 'react';
import { FlatList } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useQuery } from '@tanstack/react-query';
import type { TesseractObject } from '@tesseract/shared';

import { View, Text, Pressable } from '@/tw';
import { useIconMuted } from '@/components/ui/primitives';
import {
  RenameTitleDialog,
  renameTargetFor,
  type RenameTarget,
} from '@/components/ui/rename-title-dialog';
import { getDb } from '@/db';
import { isOpenable, isRenamable, rowLabel } from '@/lib/object-display';
import {
  type CollectionWithCount,
  listCollectionMembers,
  listCollectionsWithCounts,
  listTags,
  unfiledCount,
} from '@/db/queries';

type Mode = 'folders' | 'tags';

function FolderRow({ collection, onPress }: { collection: CollectionWithCount; onPress: () => void }) {
  const iconMuted = useIconMuted();
  return (
    <Pressable onPress={onPress} className="flex-row items-center justify-between px-4 py-3 border-b border-border">
      <View className="flex-row items-center gap-2">
        <Ionicons
          name={collection.createdBy === 'user' ? 'person-outline' : 'sparkles-outline'}
          size={16}
          color={iconMuted}
        />
        <Text className="text-foreground">{collection.name}</Text>
      </View>
      <Text className="text-muted-foreground text-sm">{collection.memberCount}</Text>
    </Pressable>
  );
}

function MemberList({ objects }: { objects: TesseractObject[] }) {
  const router = useRouter();
  const [renameTarget, setRenameTarget] = useState<RenameTarget | null>(null);
  return (
    <>
      <FlatList
        data={objects}
        keyExtractor={(o) => o.id}
        renderItem={({ item }) => (
          // Long-press renames (v0.16.1), same gesture as the Timeline's rows.
          <Pressable
            onPress={() => isOpenable(item.type) && router.push(`/note/${item.id}`)}
            onLongPress={() => isRenamable(item.type) && setRenameTarget(renameTargetFor(item))}
            delayLongPress={350}
            accessibilityHint="Press and hold to rename"
            className="px-4 py-3 border-b border-border"
          >
            <Text className="text-foreground" numberOfLines={1}>
              {rowLabel(item)}
            </Text>
          </Pressable>
        )}
        ListEmptyComponent={
          <View className="items-center justify-center py-16">
            <Text className="text-muted-foreground">Nothing here.</Text>
          </View>
        }
      />
      <RenameTitleDialog target={renameTarget} onClose={() => setRenameTarget(null)} />
    </>
  );
}

// v0.11 D9/§5.5: Folder view works fully (Collections + counts are synced). Tag
// view is vocabulary-only this phase — no bulk tag↔object membership sync exists
// yet (see KNOWN_ISSUES.md §v0.11), so tapping a tag has nowhere to go until a
// later phase adds it.
export default function BrowseScreen() {
  const insets = useSafeAreaInsets();
  // Hoisted: one of the two uses below is inside a FlatList renderItem callback,
  // where a hook call would break the Rules of Hooks.
  const iconMuted = useIconMuted();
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
        <View
          className="flex-row items-center px-4 pb-3 border-b border-border"
          style={{ paddingTop: insets.top + 12 }}
        >
          <Pressable
            onPress={() => setOpenCollection(null)}
            className="flex-row items-center pr-3"
            accessibilityLabel="Back"
          >
            <Ionicons name="chevron-back" size={20} color={iconMuted} />
            <Text className="text-primary">Back</Text>
          </Pressable>
          <Text className="text-foreground font-semibold">{openCollection.name}</Text>
        </View>
        <MemberList objects={members} />
      </View>
    );
  }

  return (
    <View className="flex-1 bg-background">
      <View className="flex-row px-4 pb-2 gap-2" style={{ paddingTop: insets.top + 12 }}>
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
            <View className="flex-row items-center gap-2 px-4 py-3 border-b border-border">
              <Ionicons name="pricetag-outline" size={16} color={iconMuted} />
              <Text className="text-foreground">{item.name}</Text>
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
