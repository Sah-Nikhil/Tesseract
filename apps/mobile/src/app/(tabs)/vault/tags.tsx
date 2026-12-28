import { useCallback, useState } from 'react';
import { ScrollView } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import type { TagCount } from '@tesseract/shared';

import { View } from '@/tw';
import { useSectionTop } from '@/components/shell/section-bar';
import { GUTTER, VIEWS_BUTTON_CLEARANCE } from '@/components/shell/vault-views';
import { PressableSurface } from '@/components/ui/pressable-surface';
import { EmptyState } from '@/components/ui/primitives';
import { Text } from '@/components/ui/text';
import { OpenedGroup, type Empty } from '@/components/vault/opened-group';
import { useShrinkOnScroll } from '@/hooks/use-shrink-on-scroll';
import { getDb } from '@/db';
import { listTagMembers, listTagsWithCounts } from '@/db/queries';

// v0.31.30: a Tag whose Objects are all trashed, or haven't reached this phone yet,
// opens to this rather than to a blank screen.
const EMPTY_TAG: Empty = {
  icon: 'pricetag-outline',
  message: 'Nothing on this phone carries this Tag',
  hint: 'Tags are added on the desktop, and reach the phone with the Objects they are on.',
};

// v0.45.1: every Tag as a pill with its count. Tapping one opens its Objects, newest edit first, the
// list the desktop's Tags tab shows for it (v0.31.30).
export default function TagsScreen() {
  const [open, setOpen] = useState<{ id: string; name: string } | null>(null);
  const close = useCallback(() => setOpen(null), []);

  const { data: tags } = useQuery({
    queryKey: ['tags'],
    queryFn: async () => {
      const db = await getDb();
      return listTagsWithCounts(db);
    },
  });
  const { data: members } = useQuery({
    queryKey: ['tagMembers', open?.id ?? null],
    queryFn: async () => {
      const db = await getDb();
      return open ? listTagMembers(db, open.id) : [];
    },
    enabled: open !== null,
  });

  if (open) return <OpenedGroup title={open.name} objects={members} empty={EMPTY_TAG} onBack={close} />;
  return <TagPills tags={tags} onOpen={setOpen} />;
}

/** Its own component, so it starts from the top again after a Tag was open (`useShrinkOnScroll`). */
function TagPills({ tags, onOpen }: { tags: TagCount[] | undefined; onOpen: (tag: { id: string; name: string }) => void }) {
  const top = useSectionTop();
  const shrink = useShrinkOnScroll();
  return (
    <View className="flex-1 bg-background">
      <ScrollView
        {...shrink}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingTop: top, paddingHorizontal: GUTTER, paddingBottom: VIEWS_BUTTON_CLEARANCE }}
      >
        <View className="flex-row flex-wrap gap-[9px]">
          {tags?.map((tag) => (
            <PressableSurface
              key={tag.id}
              onPress={() => onOpen({ id: tag.id, name: tag.name })}
              accessibilityLabel={`Tag ${tag.name}, ${tag.count} ${tag.count === 1 ? 'Object' : 'Objects'}`}
              hitSlop={{ top: 3, bottom: 3 }}
              className="max-w-full flex-row items-center gap-2 bg-accent-subtle px-[16px]"
              style={{ height: 42, borderRadius: 21 }}
            >
              <Text variant="body" className="flex-shrink font-medium" numberOfLines={1}>
                {tag.name}
              </Text>
              <Text variant="detail">{tag.count}</Text>
            </PressableSurface>
          ))}
        </View>
        {tags?.length === 0 ? (
          <EmptyState
            icon="pricetag-outline"
            message="No tags yet"
            hint="Tags arrive from the desktop — filing an Object into a Collection stamps that Collection's name as a Tag."
            className="py-24"
          />
        ) : null}
      </ScrollView>
    </View>
  );
}
