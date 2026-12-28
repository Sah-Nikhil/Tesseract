import { useEffect, useState } from 'react';
import { SectionList } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useNavigation, useRouter } from 'expo-router';
import { useInfiniteQuery } from '@tanstack/react-query';

import { View } from '@/tw';
import { EmptyState, IconButton } from '@/components/ui/primitives';
import { PressableSurface, hitSlopFor } from '@/components/ui/pressable-surface';
import { ListLabel } from '@/components/shell/list-label';
import { useSectionTop } from '@/components/shell/section-bar';
import { GUTTER, VIEWS_BUTTON_CLEARANCE } from '@/components/shell/vault-views';
import { ObjectRow } from '@/components/ui/object-row';
import { Text } from '@/components/ui/text';
import {
  RenameTitleDialog,
  renameTargetFor,
  type RenameTarget,
} from '@/components/ui/rename-title-dialog';
import { useTokens } from '@/hooks/use-tokens';
import { useShrinkOnScroll } from '@/hooks/use-shrink-on-scroll';
import { getDb } from '@/db';
import { listTimeline } from '@/db/queries';
import { bucketTimeline } from '@/lib/timeline-buckets';
import { TimelineFilterSheet } from '@/components/timeline/FilterSheet';
import {
  ALL_FILTER,
  filterLabel,
  isFiltered,
  nextTimelineCursor,
  resolveFilter,
  type TimelineFilter,
} from '@/lib/timeline-filter';
import { isRenamable, openRouteFor } from '@/lib/object-display';

const PAGE_SIZE = 100;

export default function TimelineScreen() {
  const router = useRouter();
  const tokens = useTokens();
  const top = useSectionTop();
  const shrink = useShrinkOnScroll();
  const [renameTarget, setRenameTarget] = useState<RenameTarget | null>(null);
  // v0.24.10: screen-local, so arriving at the Timeline always shows everything —
  // the same rule Browse's drill-in follows. A filter that survived a tab switch
  // would mean opening the Timeline days later, seeing four rows, and reasonably
  // concluding that sync had broken.
  const [filter, setFilter] = useState<TimelineFilter>(ALL_FILTER);
  const [filterOpen, setFilterOpen] = useState(false);
  // v0.31.1: the reset has to happen on leaving the tab. Tab screens stay mounted, so
  // "screen-local" state survived a trip to the Stream and back (2026-09-29 phone run:
  // "Today" was still on). The navigator's `blur` event is the leaving.
  const navigation = useNavigation();
  useEffect(
    () =>
      navigation.addListener('blur', () => {
        setFilter(ALL_FILTER);
        setFilterOpen(false);
      }),
    [navigation],
  );
  // Lazy initialiser, not a render-time read: `Date.now()` in render is an impure
  // call the React Compiler rejects (see `SyncStatusDot`'s `useNow`). It is only
  // used to decide whether a chip's dates need a year on them.
  const [mountedAt] = useState(() => Date.now());

  const { data, fetchNextPage, hasNextPage, isFetchingNextPage } = useInfiniteQuery({
    // The filter is part of the key: changing it is a different query, not a
    // different view of the same rows.
    queryKey: ['timeline', filter],
    initialPageParam: null as number | null,
    queryFn: async ({ pageParam }) => {
      const db = await getDb();
      // Resolved here rather than in render, so "Today" means the day the query
      // runs even if the screen has been mounted since yesterday — and so the
      // impure clock read stays out of the render path.
      const range = resolveFilter(filter, Date.now());
      // Pushed into SQL, never applied to the result: `PAGE_SIZE` caps each read,
      // so filtering afterwards would answer "which of the newest 100 Objects are
      // from March?" and render March as empty on any Vault with 100 newer
      // captures. See `listTimeline`.
      return listTimeline(db, pageParam, PAGE_SIZE, range);
    },
    // v0.31.1: pages, not one capped read (`nextTimelineCursor`).
    getNextPageParam: (last) => nextTimelineCursor(last, PAGE_SIZE),
  });
  const objects = data?.pages.flat() ?? [];

  const sections = bucketTimeline(objects);
  const filtered = isFiltered(filter);

  // The filter sits on the first label's line. An active one is never silent: a screen quietly hiding most
  // of its rows looks just like one with nothing in it. The ✕ is a separate target, so clearing it does
  // not require reopening the sheet.
  const control = filtered ? (
    <View className="flex-row items-center gap-2">
      <PressableSurface
        onPress={() => setFilterOpen(true)}
        accessibilityLabel={`Date filter: ${filterLabel(filter, mountedAt)}. Change it.`}
        scaleTo={0.94}
        // Padded vertically only, so it can't swallow the ✕ beside it.
        hitSlop={{ top: 8, bottom: 8 }}
        className="h-[34px] flex-row items-center gap-1.5 rounded-full bg-accent-soft px-3"
      >
        <Ionicons name="calendar-outline" size={14} color={tokens['accent-text']} />
        <Text variant="label" className="text-accent-text">
          {filterLabel(filter, mountedAt)}
        </Text>
      </PressableSurface>
      <PressableSurface
        onPress={() => setFilter(ALL_FILTER)}
        accessibilityLabel="Clear date filter"
        scaleTo={0.9}
        hitSlop={hitSlopFor(34)}
        className="h-[34px] w-[34px] items-center justify-center rounded-full bg-secondary"
      >
        <Ionicons name="close" size={16} color={tokens['muted-foreground']} />
      </PressableSurface>
    </View>
  ) : (
    <IconButton icon="calendar-outline" size={18} onPress={() => setFilterOpen(true)} accessibilityLabel="Filter by date" />
  );

  return (
    <View className="flex-1 bg-background">
      <SectionList
        {...shrink}
        sections={sections}
        keyExtractor={(item) => item.id}
        stickySectionHeadersEnabled={false}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingTop: top, paddingHorizontal: GUTTER, paddingBottom: VIEWS_BUTTON_CLEARANCE }}
        onEndReached={() => {
          if (hasNextPage && !isFetchingNextPage) void fetchNextPage();
        }}
        onEndReachedThreshold={0.5}
        ListHeaderComponent={sections.length === 0 ? <View className="items-end">{control}</View> : null}
        renderSectionHeader={({ section }) => {
          const first = section.title === sections[0]?.title;
          return (
            <ListLabel first={first} right={first ? control : undefined}>
              {section.title}
            </ListLabel>
          );
        }}
        renderItem={({ item }) => (
          <ObjectRow
            object={item}
            onPress={() => router.push(openRouteFor(item.type, item.id))}
            onLongPress={() => isRenamable(item.type) && setRenameTarget(renameTargetFor(item))}
          />
        )}
        ListEmptyComponent={
          // Not before the first read, or it would flash. Then two different emptinesses, and saying "Nothing captured yet" for the
          // filtered one would be a lie about the Vault rather than a fact about
          // the range.
          !data ? null : filtered ? (
            <EmptyState
              icon="calendar-outline"
              message="Nothing in this range"
              hint="Try a wider range, or clear the filter to see everything again."
              className="py-24"
            />
          ) : (
            <EmptyState
              icon="time-outline"
              message="Nothing captured yet"
              hint="Everything you capture lands here, newest first, grouped by day."
              className="py-24"
            />
          )
        }
      />
      <TimelineFilterSheet
        open={filterOpen}
        filter={filter}
        onApply={setFilter}
        onClose={() => {
          setFilterOpen(false);
        }}
      />
      <RenameTitleDialog target={renameTarget} onClose={() => setRenameTarget(null)} />
    </View>
  );
}
