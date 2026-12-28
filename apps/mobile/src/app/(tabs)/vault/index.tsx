import { type ComponentProps, useCallback, useMemo, useState } from 'react';
import { BackHandler, FlatList, useWindowDimensions } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useRouter } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import type { TagCount, TesseractObject } from '@tesseract/shared';

import { View } from '@/tw';
import { EmptyState, useIconMuted } from '@/components/ui/primitives';
import { Bloom } from '@/components/ui/bloom';
import { PressableSurface } from '@/components/ui/pressable-surface';
import { ScreenHeader } from '@/components/ui/screen-header';
import { SectionTop, useSectionTop } from '@/components/shell/section-bar';
import { VIEWS_BUTTON_CLEARANCE } from '@/components/shell/vault-views';
import { Segmented } from '@/components/ui/segmented';
import { Surface } from '@/components/ui/surface';
import { Text } from '@/components/ui/text';
import {
  RenameTitleDialog,
  renameTargetFor,
  type RenameTarget,
} from '@/components/ui/rename-title-dialog';
import { getDb } from '@/db';
import { CollectionTile } from '@/components/ui/collection-tile';
import { ObjectRow } from '@/components/ui/object-row';
import { isRenamable, openRouteFor } from '@/lib/object-display';
import {
  type CollectionWithCount,
  listCollectionMembers,
  listCollectionsWithCounts,
  listTagMembers,
  listTagsWithCounts,
  unfiledCount,
  unfiledTypeCounts,
} from '@/db/queries';

type Mode = 'folders' | 'tags';

const MODES = [
  { value: 'folders' as const, label: 'Folders' },
  { value: 'tags' as const, label: 'Tags' },
];

// v0.24.8: the Folders tab is a two-column grid of folder tiles, not a list of rows.
// The screen's own gutter and the gap between the two columns; the tile width is
// whatever is left, measured rather than `flex: 1` — see `CollectionTile`.
const GRID_GUTTER = 16;
const GRID_GAP = 12;
const GRID_COLUMNS = 2;

type Empty = { icon: ComponentProps<typeof Ionicons>['name']; message: string; hint: string };

const EMPTY_COLLECTION: Empty = {
  icon: 'folder-open-outline',
  message: 'Nothing filed here yet',
  hint: 'Objects land in a Collection when you file them, or when Sync proposes it on the desktop.',
};

// v0.31.30: a Tag whose Objects are all trashed, or haven't reached this phone yet,
// opens to this rather than to a blank card.
const EMPTY_TAG: Empty = {
  icon: 'pricetag-outline',
  message: 'Nothing on this phone carries this Tag',
  hint: 'Tags are added on the desktop, and reach the phone with the Objects they are on.',
};

// v0.31.30: a Collection's and a Tag's Objects are the same list, as on the desktop
// (both render `ContentRow`); only the empty state says which one this is.
function MemberList({ objects, empty }: { objects: TesseractObject[]; empty: Empty }) {
  const router = useRouter();
  const [renameTarget, setRenameTarget] = useState<RenameTarget | null>(null);
  return (
    <>
      <Surface fill className="mx-4 mb-3 mt-1">
        <FlatList
          data={objects}
          keyExtractor={(o) => o.id}
          contentContainerStyle={
            objects.length === 0
              ? { flexGrow: 1, justifyContent: 'center' }
              : { paddingBottom: VIEWS_BUTTON_CLEARANCE }
          }
          // The list is inside a card, and tapping a row navigates — so a tap
          // that lands between rows should not be swallowed by the scroll view.
          keyboardShouldPersistTaps="handled"
          renderItem={({ item, index }) => (
            // Long-press renames (v0.16.1), same gesture as the Timeline's rows.
            // v0.20.8: every type opens now — `openRouteFor` fans out to the photo
            // viewer, the memo screen or the general detail screen.
            <ObjectRow
              object={item}
              divider={index > 0}
              onPress={() => router.push(openRouteFor(item.type, item.id))}
              onLongPress={() => isRenamable(item.type) && setRenameTarget(renameTargetFor(item))}
            />
          )}
          ListEmptyComponent={<EmptyState icon={empty.icon} message={empty.message} hint={empty.hint} />}
        />
      </Surface>
      <RenameTitleDialog target={renameTarget} onClose={() => setRenameTarget(null)} />
    </>
  );
}

/** v0.31.30: one Tag in the Tags list: its name, how many live Objects carry it, and a
 *  chevron, because a tap opens them. The desktop's Tags tab shows the same two facts. */
function TagRow({ tag, divider, onPress }: { tag: TagCount; divider: boolean; onPress: () => void }) {
  const iconMuted = useIconMuted();
  return (
    <View>
      {divider ? <View className="ml-4 h-px bg-hairline-bottom" /> : null}
      <PressableSurface
        onPress={onPress}
        accessibilityLabel={`Tag ${tag.name}, ${tag.count} ${tag.count === 1 ? 'Object' : 'Objects'}`}
        scaleTo={0.98}
        className="flex-row items-center gap-2.5 px-4 py-3"
      >
        <Ionicons name="pricetag-outline" size={16} color={iconMuted} />
        <Text variant="body" className="flex-1" numberOfLines={1}>
          {tag.name}
        </Text>
        <Text variant="caption">{tag.count}</Text>
        <Ionicons name="chevron-forward" size={16} color={iconMuted} />
      </PressableSurface>
    </View>
  );
}

// v0.11 D9/§5.5: Folder view works fully (Collections + counts are synced).
//
// v0.31.30: so does the Tag view. Tapping a Tag opens its Objects, newest edit first,
// the list the desktop's Tags tab shows for a selected Tag. The links had been on the
// phone since v0.15 Part A2 (the pull writes `object_tags`); until now the row was a
// deliberately inert View (v0.24) with a footnote sending you to the desktop.
export default function BrowseScreen() {
  const top = useSectionTop();
  const [mode, setMode] = useState<Mode>('folders');
  const [openCollection, setOpenCollection] = useState<{ id: string | null; name: string } | null>(null);
  const [openTag, setOpenTag] = useState<{ id: string; name: string } | null>(null);
  // v0.31.17: Android's Back inside a folder goes back to the grid, like the header's
  // own back button. The folder is this screen's state, not a route, so Back used to
  // reach the tab navigator, whose `firstRoute` rule sends it to the Stream (2026-10-02
  // phone run). Only while Browse is focused: the screen stays mounted under the other
  // tabs, and a handler left behind would swallow their Back too. v0.31.30: an open
  // Tag is the same kind of state, and Back leaves it the same way.
  useFocusEffect(
    useCallback(() => {
      if (!openCollection && !openTag) return;
      const sub = BackHandler.addEventListener('hardwareBackPress', () => {
        setOpenCollection(null);
        setOpenTag(null);
        return true;
      });
      return () => sub.remove();
    }, [openCollection, openTag]),
  );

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
  // v0.24.8: the Unfiled tile's chips. A separate query rather than a field on the one
  // above, because `unfiledCount` is read elsewhere and its shape shouldn't change for
  // this screen's sake. Both this and `listCollectionsWithCounts` run the same single
  // GROUP BY over local rows, which is cheap enough that sharing it would be the more
  // fragile choice.
  const { data: unfiledTypes = [] } = useQuery({
    queryKey: ['unfiledTypeCounts'],
    queryFn: async () => {
      const db = await getDb();
      return unfiledTypeCounts(db);
    },
  });
  const { data: tags = [] } = useQuery({
    queryKey: ['tags'],
    queryFn: async () => {
      const db = await getDb();
      return listTagsWithCounts(db);
    },
  });
  // Two columns of whatever the screen is wide, minus the gutters and the one gap
  // between them. Measured, not `flex: 1` — see `CollectionTile`'s `width` prop.
  const { width: screenWidth } = useWindowDimensions();
  const tileWidth =
    (screenWidth - GRID_GUTTER * 2 - GRID_GAP * (GRID_COLUMNS - 1)) / GRID_COLUMNS;

  const tiles = useMemo<CollectionWithCount[]>(() => {
    // "Unfiled" is a real destination, not a placeholder: it is every Object with a
    // NULL primary_collection_id, which is where a capture lives until it is filed. It
    // leads the grid as a tile rather than sitting above it, because a
    // `ListHeaderComponent` spans both columns and would hang a full-width row over the
    // grid. It is dropped entirely only when there is nothing anywhere — otherwise a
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

  const { data: members = [] } = useQuery({
    queryKey: ['collectionMembers', openCollection?.id ?? null],
    queryFn: async () => {
      const db = await getDb();
      return listCollectionMembers(db, openCollection?.id ?? null);
    },
    enabled: openCollection !== null,
  });
  const { data: tagMembers = [] } = useQuery({
    queryKey: ['tagMembers', openTag?.id ?? null],
    queryFn: async () => {
      const db = await getDb();
      return openTag ? listTagMembers(db, openTag.id) : [];
    },
    enabled: openTag !== null,
  });

  if (openTag) {
    return (
      <View className="flex-1 bg-background">
        <Bloom />
        <ScreenHeader
          top={top}
          eyebrow="Tag"
          title={openTag.name}
          titleEllipsize="middle"
          onBack={() => setOpenTag(null)}
        />
        <MemberList objects={tagMembers} empty={EMPTY_TAG} />
      </View>
    );
  }

  if (openCollection) {
    return (
      <View className="flex-1 bg-background">
        <Bloom />
        {/* v0.24: the drill-in used its own hand-rolled header with a chevron AND
            the word "Back" — the only place in the app that spelled it out. It is
            the shared ScreenHeader now, like every other pushed screen. */}
        <ScreenHeader
          top={top}
          eyebrow="Collection"
          title={openCollection.name}
          titleEllipsize="middle"
          onBack={() => setOpenCollection(null)}
        />
        <MemberList objects={members} empty={EMPTY_COLLECTION} />
      </View>
    );
  }

  return (
    <View className="flex-1 bg-background">
      <Bloom />
      <SectionTop />

      <View className="px-4 pb-4 pt-1">
        <Segmented options={MODES} value={mode} onChange={setMode} />
      </View>

      {mode === 'folders' ? (
        // No `Surface` around the grid: `Surface fill` exists so a virtualized list of
        // ROWS can live inside one continuous card, and a card drawn around folder art
        // reads as two nested containers (v0.20 D16). The tiles sit on the ground.
        <FlatList
          data={tiles}
          keyExtractor={(c) => c.id}
          numColumns={GRID_COLUMNS}
          // `className` is silently dropped on a raw react-native FlatList — every bit
          // of this spacing has to be a style prop (apps/mobile/CLAUDE.md).
          columnWrapperStyle={{ gap: GRID_GAP }}
          contentContainerStyle={
            tiles.length === 0
              ? { flexGrow: 1, justifyContent: 'center' }
              : { gap: GRID_GAP, paddingHorizontal: GRID_GUTTER, paddingBottom: VIEWS_BUTTON_CLEARANCE }
          }
          renderItem={({ item }) => (
            <CollectionTile
              collection={item}
              width={tileWidth}
              // The Unfiled tile is the one with the synthetic empty id; it opens the
              // NULL-collection list, which is a different query from a real folder's.
              unfiled={item.id === ''}
              onPress={() =>
                setOpenCollection(
                  item.id === '' ? { id: null, name: item.name } : { id: item.id, name: item.name },
                )
              }
            />
          )}
          ListEmptyComponent={
            // Previously nothing at all: a Vault with no Collections drew an empty card
            // and no words.
            <EmptyState
              icon="folder-outline"
              message="No Collections yet"
              hint="Filing an Object on the desktop creates a Collection, and Sync proposes them as your Vault grows."
            />
          }
        />
      ) : (
        <View className="mx-4 mb-3 flex-1">
          <Surface fill>
            <FlatList
              data={tags}
              keyExtractor={(t) => t.id}
              contentContainerStyle={
                tags.length === 0
                  ? { flexGrow: 1, justifyContent: 'center' }
                  : { paddingBottom: VIEWS_BUTTON_CLEARANCE }
              }
              keyboardShouldPersistTaps="handled"
              renderItem={({ item, index }) => (
                <TagRow
                  tag={item}
                  divider={index > 0}
                  onPress={() => setOpenTag({ id: item.id, name: item.name })}
                />
              )}
              ListEmptyComponent={
                <EmptyState
                  icon="pricetag-outline"
                  message="No tags yet"
                  hint="Tags arrive from the desktop — filing an Object into a Collection stamps that Collection's name as a Tag."
                />
              }
            />
          </Surface>
        </View>
      )}
    </View>
  );
}
