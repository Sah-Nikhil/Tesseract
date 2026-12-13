import { Ionicons } from '@expo/vector-icons';

import { View } from '@/tw';
import { coverSummary } from '@/db/collectionCounts';
import type { CollectionWithCount } from '@/db/queries';
import { useIsDark } from '@/hooks/use-is-dark';
import { useTokens } from '@/hooks/use-tokens';
import { withAlpha } from '@/lib/color';
import type { IoniconName } from './primitives';
import { PressableSurface } from './pressable-surface';
import { RADIUS } from './surface';
import { Text } from './text';

/**
 * v0.24.8 — the folder tile on Browse.
 *
 * This is the desktop's `components/CollectionCard.tsx` (v0.20 D16) on the phone, and
 * the two must stay the same object: a **drawn folder** — a back tab plus a front body —
 * with the name beneath it and its contents in words beneath that ("2 Notes · 1 PDF", since
 * v0.35, as the desktop has said since v0.34). Don't hand-roll a second folder anywhere.
 *
 * Three things about it are decisions, not styling:
 *
 * 1. **The art is drawn, never a photo.** A mosaic of member images was the reference
 *    (Spotify's Library) and was rejected: `thumbnailPath` is a desktop filesystem path
 *    and never reaches the phone, so photo art would mean lazily downloading full-size
 *    ORIGINALS through `GET /attachments/:id`, one per tile. A drawn folder needs no
 *    bytes and can never be blank, stale or spinning.
 * 2. **The tab and body are one colour, `accent-subtle`,** with the tab a step darker so it
 *    reads as behind the body in both palettes.
 * 3. **It stays folder-shaped, 1.6:1.** 4:3 left a lot of empty face, but 2.1:1 turned the
 *    tile into a wide box with a sliver of tab, so don't shorten it further for density.
 *
 * There is deliberately no total-object count on the face of it. The desktop parks the
 * total in a `title` tooltip; a phone has no hover, so here it lives in the accessibility
 * label and nowhere else.
 */

/** Where the tab ends and the body begins, as a fraction of the art's height. Same
 *  proportions as `folders.css`'s `.collection-card-tab` / `.collection-card-back` (the desktop's front panel sits lower,
 *  over two drawn sheets, which the phone doesn't draw). */
const TAB_W = '46%';
const TAB_H = '20%';
const BODY_TOP = '13%';

/** The origin glyph and the words a screen reader hears for it. */
const ORIGIN = {
  user: { icon: 'person-outline', label: 'created by you' },
  sync: { icon: 'sync-outline', label: 'created by Sync' },
} as const satisfies Record<string, { icon: IoniconName; label: string }>;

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
  const isDark = useIsDark();

  // An initial tells folders apart; the same icon on each said nothing, and none at all
  // looked unfinished. Unfiled isn't a folder anyone named, so it keeps its tray.
  const initial = Array.from(collection.name.trim())[0]?.toUpperCase() ?? '';
  // Who made it, on every folder rather than only Sync's (ADR-0024): a mark on some tiles
  // and nothing on the rest read as decoration. Sync's mark is the sync glyph, not sparkles:
  // `createdBy` says only that the Sync process made it (CONTEXT.md), not that a model
  // did, so sparkles overclaimed. The words match the desktop's Folder header
  // ("Created by you" / "Created by Sync").
  const origin = unfiled ? null : collection.createdBy === 'user' ? ORIGIN.user : ORIGIN.sync;

  return (
    <PressableSurface
      onPress={onPress}
      accessibilityLabel={[
        collection.name,
        origin?.label,
        `${collection.memberCount} ${collection.memberCount === 1 ? 'object' : 'objects'}`,
      ]
        .filter(Boolean)
        .join(', ')}
      style={{ width }}
    >
      <View style={{ width: '100%', aspectRatio: 1.6 }}>
        <View
          style={{
            position: 'absolute',
            left: 0,
            top: 0,
            width: TAB_W,
            height: TAB_H,
            backgroundColor: tokens['accent-subtle'],
            borderTopLeftRadius: 8,
            borderTopRightRadius: 8,
            overflow: 'hidden',
          }}
        >
          {/* The body's own colour a step darker, behind it. In light that's `hairline-bottom`,
              a translucent black. In dark, black took it almost down to the ground and the
              folder lost its tab, so it's a step toward the ground instead. */}
          <View
            style={{
              flex: 1,
              backgroundColor: isDark ? withAlpha(tokens.background, 0.35) : tokens['hairline-bottom'],
            }}
          />
        </View>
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
          }}
        >
          {unfiled ? (
            // The literal in-tray. Not `tray-outline`, which this Ionicons version does not
            // have: the icon's type turns that into a typecheck error.
            <Ionicons name="file-tray-outline" size={22} color={tokens['secondary-foreground']} />
          ) : (
            <Text variant="heading" className="text-accent-text">
              {initial}
            </Text>
          )}
          {origin ? (
            // Decorative to a screen reader: the tile's own label already says it.
            <View
              style={{ position: 'absolute', top: 8, right: 8 }}
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
            >
              <Ionicons name={origin.icon} size={14} color={tokens['accent-text']} />
            </View>
          ) : null}
        </View>
      </View>

      <Text variant="bodyStrong" numberOfLines={2} className="mt-2">
        {collection.name}
      </Text>

      <Text variant="caption" className="mt-1" numberOfLines={1}>
        {coverSummary(collection.typeCounts)}
      </Text>
    </PressableSurface>
  );
}
