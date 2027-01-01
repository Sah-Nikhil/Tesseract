import { coverSummary } from '@/db/collectionCounts';
import type { CollectionWithCount } from '@/db/queries';
import { useTokens } from '@/hooks/use-tokens';
import { PressableSurface } from './pressable-surface';
import { RADIUS } from './surface';
import { Text } from './text';

/**
 * A folder in the Vault: its name at the top and its contents in words at the bottom.
 *
 * v0.45.1 (user, 2026-12-28): a plain rounded tile, as in the approved mock-up. It was the desktop's
 * drawn folder (v0.24.8) until then, so the two apps now draw a folder differently on purpose. The
 * words are still the desktop's (`coverSummary`), and who made it is said to a screen reader only.
 */
export function CollectionTile({
  collection,
  width,
  onPress,
  unfiled = false,
}: {
  collection: CollectionWithCount;
  /** Measured by the caller from `useWindowDimensions`, never `flex: 1` — a lone tile
   *  in the last row of a two-column grid would otherwise stretch to full width, which
   *  is the common case whenever the Collection count is odd. */
  width: number;
  onPress: () => void;
  /** Everything not in a folder yet: outlined, because it isn't a folder anyone made. */
  unfiled?: boolean;
}) {
  const tokens = useTokens();
  const origin = unfiled ? null : collection.createdBy === 'user' ? 'created by you' : 'created by Sync';
  return (
    <PressableSurface
      onPress={onPress}
      accessibilityLabel={[
        collection.name,
        origin,
        `${collection.memberCount} ${collection.memberCount === 1 ? 'object' : 'objects'}`,
      ]
        .filter(Boolean)
        .join(', ')}
      className="justify-between gap-3 px-[16px] py-[15px]"
      style={{
        width,
        // Not a fixed height: large text needs more.
        minHeight: 104,
        borderRadius: RADIUS.tile,
        borderCurve: 'continuous',
        ...(unfiled
          ? { borderWidth: 1.5, borderColor: tokens['accent-border'] }
          : { backgroundColor: tokens['accent-subtle'] }),
      }}
    >
      <Text variant="bodyStrong" numberOfLines={2}>
        {collection.name}
      </Text>
      <Text variant="detail" numberOfLines={2}>
        {coverSummary(collection.typeCounts)}
      </Text>
    </PressableSurface>
  );
}
