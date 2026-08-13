import { useState } from 'react';
import { FlatList } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import type { TesseractObject } from '@tesseract/shared';

import { View } from '@/tw';
import { EmptyState, useIconMuted } from '@/components/ui/primitives';
import { Bloom } from '@/components/ui/bloom';
import { PressableSurface } from '@/components/ui/pressable-surface';
import { ScreenHeader } from '@/components/ui/screen-header';
import { Segmented } from '@/components/ui/segmented';
import { Surface } from '@/components/ui/surface';
import { Text } from '@/components/ui/text';
import {
  RenameTitleDialog,
  renameTargetFor,
  type RenameTarget,
} from '@/components/ui/rename-title-dialog';
import { getDb } from '@/db';
import { ObjectRow } from '@/components/ui/object-row';
import { isRenamable, openRouteFor } from '@/lib/object-display';
import {
  type CollectionWithCount,
  listCollectionMembers,
  listCollectionsWithCounts,
  listTags,
  unfiledCount,
} from '@/db/queries';

type Mode = 'folders' | 'tags';

const MODES = [
  { value: 'folders' as const, label: 'Folders' },
  { value: 'tags' as const, label: 'Tags' },
];

function FolderRow({
  collection,
  onPress,
  divider,
}: {
  collection: CollectionWithCount;
  onPress: () => void;
  divider: boolean;
}) {
  const iconMuted = useIconMuted();
  return (
    <View>
      {divider ? <View className="ml-4 h-px bg-hairline-bottom" /> : null}
      <PressableSurface
        onPress={onPress}
        accessibilityLabel={collection.name}
        className="flex-row items-center justify-between px-4 py-3.5"
      >
        <View className="flex-1 flex-row items-center gap-2.5">
          <Ionicons
            // A Collection the user made vs one Sync proposed — the distinction
            // is worth keeping visible, it's the difference between your filing
            // and the machine's guess (ADR-0024).
            name={collection.createdBy === 'user' ? 'person-outline' : 'sparkles-outline'}
            size={17}
            color={iconMuted}
          />
          <Text variant="bodyStrong" numberOfLines={1} className="flex-1">
            {collection.name}
          </Text>
        </View>
        <View className="ml-2 rounded-full bg-muted px-2 py-0.5">
          <Text variant="caption" className="font-semibold">
            {collection.memberCount}
          </Text>
        </View>
        <Ionicons name="chevron-forward" size={16} color={iconMuted} style={{ marginLeft: 6 }} />
      </PressableSurface>
    </View>
  );
}

function MemberList({ objects }: { objects: TesseractObject[] }) {
  const router = useRouter();
  const [renameTarget, setRenameTarget] = useState<RenameTarget | null>(null);
  return (
    <>
      <Surface fill className="mx-4 mb-3 mt-1">
        <FlatList
          data={objects}
          keyExtractor={(o) => o.id}
          contentContainerStyle={
            objects.length === 0 ? { flexGrow: 1, justifyContent: 'center' } : undefined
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
          ListEmptyComponent={
            <EmptyState
              icon="folder-open-outline"
              message="Nothing filed here yet"
              hint="Objects land in a Collection when you file them, or when Sync proposes it on the desktop."
            />
          }
        />
      </Surface>
      <RenameTitleDialog target={renameTarget} onClose={() => setRenameTarget(null)} />
    </>
  );
}

// v0.11 D9/§5.5: Folder view works fully (Collections + counts are synced). Tag
// view is vocabulary-only this phase — no bulk tag↔object membership sync exists
// yet (see KNOWN_ISSUES.md §v0.11), so tapping a tag has nowhere to go.
//
// v0.24: that inertness is now *stated* rather than merely true. A tag row used to
// be styled identically to a folder row — same padding, same divider, same weight —
// while doing nothing on tap, which made it read as a broken button. It now has no
// chevron, no press feedback, sits at reduced emphasis, and the list carries a
// footnote saying where tags do work. Nothing about the data changed; this is the
// screen no longer lying about what it can do.
export default function BrowseScreen() {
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
        <Bloom />
        {/* v0.24: the drill-in used its own hand-rolled header with a chevron AND
            the word "Back" — the only place in the app that spelled it out. It is
            the shared ScreenHeader now, like every other pushed screen. */}
        <ScreenHeader
          eyebrow="Collection"
          title={openCollection.name}
          onBack={() => setOpenCollection(null)}
        />
        <MemberList objects={members} />
      </View>
    );
  }

  return (
    <View className="flex-1 bg-background">
      <Bloom />
      <ScreenHeader eyebrow="Your filing" title="Browse" variant="hero" />

      <View className="px-4 pb-3 pt-1">
        <Segmented options={MODES} value={mode} onChange={setMode} />
      </View>

      {mode === 'folders' ? (
        <Surface fill className="mx-4 mb-3">
          <FlatList
            data={collections}
            keyExtractor={(c) => c.id}
            ListHeaderComponent={
              // "Unfiled" is a real destination, not a placeholder: it is every
              // Object with a NULL primary_collection_id, which is where a capture
              // lives until it is filed.
              <FolderRow
                collection={{
                  id: '',
                  name: 'Unfiled',
                  createdBy: 'user',
                  createdAt: 0,
                  canvasBox: null,
                  memberCount: unfiled,
                }}
                onPress={() => setOpenCollection({ id: null, name: 'Unfiled' })}
                divider={false}
              />
            }
            renderItem={({ item }) => (
              <FolderRow
                collection={item}
                onPress={() => setOpenCollection({ id: item.id, name: item.name })}
                // Always true: the "Unfiled" header row is above every item, so
                // even index 0 needs a rule separating it from that.
                divider
              />
            )}
          />
        </Surface>
      ) : (
        <View className="mx-4 mb-3 flex-1">
          <Surface fill>
            <FlatList
              data={tags}
              keyExtractor={(t) => t.id}
              contentContainerStyle={
                tags.length === 0 ? { flexGrow: 1, justifyContent: 'center' } : undefined
              }
              renderItem={({ item, index }) => (
                <View>
                  {index > 0 ? <View className="ml-4 h-px bg-hairline-bottom" /> : null}
                  {/* Deliberately a View, not a Pressable: there is nothing to
                      navigate to. No chevron and no press feedback, so the row
                      does not offer an interaction it cannot honour. */}
                  <View className="flex-row items-center gap-2.5 px-4 py-3">
                    <Ionicons name="pricetag-outline" size={16} color={iconMuted} />
                    <Text variant="body" className="text-muted-foreground">
                      {item.name}
                    </Text>
                  </View>
                </View>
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
          {tags.length > 0 ? (
            <Text variant="caption" className="ml-1 mt-2">
              Your Tag vocabulary. Filtering by Tag lives on the desktop for now.
            </Text>
          ) : null}
        </View>
      )}
    </View>
  );
}
