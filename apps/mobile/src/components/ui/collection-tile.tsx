import { Ionicons } from '@expo/vector-icons';

import { View } from '@/tw';
import { coverGlyphs } from '@/db/collectionCounts';
import type { CollectionWithCount } from '@/db/queries';
import { useTokens } from '@/hooks/use-tokens';
import { withAlpha } from '@/lib/color';
import { TYPE_META } from '@/lib/object-display';
import { PressableSurface } from './pressable-surface';
import type { IoniconName } from './primitives';
import { RADIUS } from './surface';
import { Text } from './text';

/**
 * v0.24.8 — the folder tile on Browse.
 *
 * This is the desktop's `components/CollectionCard.tsx` (v0.20 D16) on the phone, and
 * the two must stay the same object: a **drawn folder** — a back tab plus a front body —
 * with the name beneath it and type-count chips beneath that, where a file manager
 * prints "5 files". Don't hand-roll a second folder anywhere.
 *
 * Three things about it are decisions, not styling:
 *
 * 1. **The art is drawn, never a photo.** A mosaic of member images was the reference
 *    (Spotify's Library) and was rejected: `thumbnailPath` is a desktop filesystem path
 *    and never reaches the phone, so photo art would mean lazily downloading full-size
 *    ORIGINALS through `GET /attachments/:id`, one per tile. A drawn folder needs no
 *    bytes and can never be blank, stale or spinning.
 * 2. **The tab is `border` and the body is `secondary`** because `border` is darker than
 *    `secondary` in BOTH palettes, so the tab reads as *behind* the body either way.
 *    Same pairing as the desktop's CSS; the tokens are shared, so the two folders are
 *    literally the same colours.
 * 3. **The body carries the lit top edge** (ADR-0036) rather than being a `Surface`:
 *    `Surface`'s gradient ring is a padded container and would fight the absolutely
 *    positioned tab. This is the idiom `object-row.tsx`'s tint disc already uses.
 *
 * There is deliberately no total-object count on the face of it — the chips sum to it by
 * construction, since both numbers share the `deleted_at IS NULL` guard. The desktop
 * parks the total in a `title` tooltip; a phone has no hover, so here it lives in the
 * accessibility label and nowhere else.
 */

const MAX_GLYPHS = 3;

/** Where the tab ends and the body begins, as a fraction of the art's height. Same
 *  proportions as `folders.css`'s `.collection-card-tab` / `.collection-card-body`. */
const TAB_W = '46%';
const TAB_H = '20%';
const BODY_TOP = '13%';

function Chip({ icon, label }: { icon: IoniconName; label: string }) {
  const tokens = useTokens();
  return (
    <View className="flex-row items-center gap-1 rounded-full bg-muted px-1.5 py-0.5">
      <Ionicons name={icon} size={11} color={tokens['muted-foreground']} />
      <Text variant="caption">{label}</Text>
    </View>
  );
}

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
  /** The Unfiled pseudo-folder: a real destination (every NULL `primary_collection_id`),
   *  so it is a tile like any other — but it is not something the user or Sync *made*,
   *  which is what the origin glyph otherwise reports. */
  unfiled?: boolean;
}) {
  const tokens = useTokens();
  const cover = coverGlyphs(collection.typeCounts, MAX_GLYPHS);

  const originIcon: IoniconName = unfiled
    ? // The literal in-tray. Not `tray-outline`, which this Ionicons version does not
      // have — typing this as `IoniconName` is what turns that into a typecheck error
      // rather than a glyph that silently fails to draw.
      'file-tray-outline'
    : // A Collection the user made vs one Sync proposed — the distinction is worth
      // keeping visible, it's the difference between your filing and the machine's
      // guess (ADR-0024). Same mapping the list row carried before this phase.
      collection.createdBy === 'user'
      ? 'person-outline'
      : 'sparkles-outline';

  return (
    <PressableSurface
      onPress={onPress}
      accessibilityLabel={`${collection.name}, ${collection.memberCount} ${
        collection.memberCount === 1 ? 'object' : 'objects'
      }`}
      style={{ width }}
    >
      <View style={{ width: '100%', aspectRatio: 2.1 }}>
        <View
          style={{
            position: 'absolute',
            left: 0,
            top: 0,
            width: TAB_W,
            height: TAB_H,
            backgroundColor: tokens.border,
            borderTopLeftRadius: 8,
            borderTopRightRadius: 8,
          }}
        />
        <View
          className="items-center justify-center"
          style={{
            position: 'absolute',
            left: 0,
            right: 0,
            top: BODY_TOP,
            bottom: 0,
            backgroundColor: tokens['accent-subtle'],
            borderRadius: RADIUS.md,
            // Square under the tab, so the tab and body read as one folder. A rounded
            // corner here left the tab poking out beside it as a notch.
            borderTopLeftRadius: 0,
            borderTopWidth: 1,
            borderColor: withAlpha(tokens['tint-foreground'], 0.18),
          }}
        >
          <Ionicons name={originIcon} size={22} color={tokens['secondary-foreground']} />
        </View>
      </View>

      <Text variant="bodyStrong" numberOfLines={2} className="mt-2">
        {collection.name}
      </Text>

      <View className="mt-1 flex-row flex-wrap items-center gap-1">
        {cover.glyphs.map((t) => (
          <Chip key={t.type} icon={TYPE_META[t.type].icon} label={String(t.count)} />
        ))}
        {cover.rest > 0 ? <Chip icon="ellipsis-horizontal" label={`+${cover.rest}`} /> : null}
        {/* Not the tray glyph the Unfiled tile uses — an empty folder and the unfiled
            pile are different things and must not share a symbol. */}
        {cover.glyphs.length === 0 ? <Chip icon="remove-outline" label="empty" /> : null}
      </View>
    </PressableSurface>
  );
}
