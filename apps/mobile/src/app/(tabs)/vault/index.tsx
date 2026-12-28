import { useCallback, useMemo, useState } from 'react';
import { FlatList, useWindowDimensions } from 'react-native';
import { useQuery } from '@tanstack/react-query';

import { View } from '@/tw';
import { useSectionTop } from '@/components/shell/section-bar';
import { GUTTER, VIEWS_BUTTON_CLEARANCE } from '@/components/shell/vault-views';
import { CollectionTile } from '@/components/ui/collection-tile';
import { EmptyState } from '@/components/ui/primitives';
import { OpenedGroup, type Empty } from '@/components/vault/opened-group';
import { useShrinkOnScroll } from '@/hooks/use-shrink-on-scroll';
import { getDb } from '@/db';
import {
  type CollectionWithCount,
  listCollectionMembers,
  listCollectionsWithCounts,
  unfiledCount,
  unfiledTypeCounts,
} from '@/db/queries';

const GRID_GAP = 12;
const GRID_COLUMNS = 2;

const EMPTY_COLLECTION: Empty = {
  icon: 'folder-open-outline',
  message: 'Nothing filed here yet',
  hint: 'Objects land in a Collection when you file them, or when Sync proposes it on the desktop.',
};

// The Vault's first view: every folder as a tile (v0.24.8), Unfiled in front. Tags were the other half
// of this screen until v0.45.1 and are a view of their own now (`tags.tsx`).
export default function FoldersScreen() {
  const [open, setOpen] = useState<{ id: string | null; name: string } | null>(null);
  const close = useCallback(() => setOpen(null), []);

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
  // v0.24.8: what is in Unfiled, by type. A separate query rather than a field on the one
  // above, because `unfiledCount` is read elsewhere and its shape shouldn't change for
  // this screen's sake.
  const { data: unfiledTypes = [] } = useQuery({
    queryKey: ['unfiledTypeCounts'],
    queryFn: async () => {
      const db = await getDb();
      return unfiledTypeCounts(db);
    },
  });
  const { data: members } = useQuery({
    queryKey: ['collectionMembers', open?.id ?? null],
    queryFn: async () => {
      const db = await getDb();
      return listCollectionMembers(db, open?.id ?? null);
    },
    enabled: open !== null,
  });

  const tiles = useMemo<CollectionWithCount[]>(() => {
    // "Unfiled" is a real destination, not a placeholder: it is every Object with a
    // NULL primary_collection_id, which is where a capture lives until it is filed. It
    // is dropped entirely only when there is nothing anywhere — otherwise a
    // fresh Vault would show one lone "Unfiled, 0" tile instead of the empty state.
    if (collections.length === 0 && unfiled === 0) return [];
    return [
      {
        id: '',
        name: 'Unfiled',
        createdBy: 'user' as const,
        createdAt: 0,
        canvasBox: null,
        memberCount: unfiled,
        typeCounts: unfiledTypes,
      },
      ...collections,
    ];
  }, [collections, unfiled, unfiledTypes]);

  if (open) return <OpenedGroup title={open.name} objects={members} empty={EMPTY_COLLECTION} onBack={close} />;
  return <FolderGrid tiles={tiles} onOpen={setOpen} />;
}

/** Its own component, so it starts from the top again after a folder was open (`useShrinkOnScroll`). */
function FolderGrid({
  tiles,
  onOpen,
}: {
  tiles: CollectionWithCount[];
  onOpen: (folder: { id: string | null; name: string }) => void;
}) {
  const top = useSectionTop();
  const shrink = useShrinkOnScroll();
  // Two columns of whatever the screen is wide, minus the gutters and the one gap
  // between them. Measured, not `flex: 1` — see `CollectionTile`'s `width` prop.
  const { width: screenWidth } = useWindowDimensions();
  const tileWidth = (screenWidth - GUTTER * 2 - GRID_GAP * (GRID_COLUMNS - 1)) / GRID_COLUMNS;

  return (
    <View className="flex-1 bg-background">
      <FlatList
        {...shrink}
        data={tiles}
        keyExtractor={(c) => c.id}
        numColumns={GRID_COLUMNS}
        showsVerticalScrollIndicator={false}
        // `className` is silently dropped on a raw react-native FlatList — every bit
        // of this spacing has to be a style prop (apps/mobile/CLAUDE.md).
        columnWrapperStyle={{ gap: GRID_GAP }}
        contentContainerStyle={{
          gap: GRID_GAP,
          paddingTop: top,
          paddingHorizontal: GUTTER,
          paddingBottom: VIEWS_BUTTON_CLEARANCE,
        }}
        renderItem={({ item }) => (
          <CollectionTile
            collection={item}
            width={tileWidth}
            // The Unfiled tile is the one with the synthetic empty id; it opens the
            // NULL-collection list, which is a different query from a real folder's.
            unfiled={item.id === ''}
            onPress={() => onOpen({ id: item.id === '' ? null : item.id, name: item.name })}
          />
        )}
        ListEmptyComponent={
          <EmptyState
            icon="folder-outline"
            message="No Collections yet"
            hint="Filing an Object on the desktop creates a Collection, and Sync proposes them as your Vault grows."
            className="py-24"
          />
        }
      />
    </View>
  );
}
