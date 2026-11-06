import { Ionicons } from '@expo/vector-icons';

import { View } from '@/tw';
import { coverSummary } from '@/db/collectionCounts';
import type { CollectionWithCount } from '@/db/queries';
import { useTokens } from '@/hooks/use-tokens';
import { withAlpha } from '@/lib/color';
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
 * 2. **The tab is `border` and the body is `accent-subtle`** because `border` is darker in
 *    BOTH palettes, so the tab reads as *behind* the body either way.
 * 3. **The body carries the lit top edge** (ADR-0036) rather than being a `Surface`:
 *    `Surface`'s gradient ring is a padded container and would fight the absolutely
 *    positioned tab. This is the idiom `object-row.tsx`'s tint disc already uses.
 *
 * There is deliberately no total-object count on the face of it. The desktop parks the
 * total in a `title` tooltip; a phone has no hover, so here it lives in the accessibility
 * label and nowhere else.
 */

/** Where the tab ends and the body begins, as a fraction of the art's height. Same
 *  proportions as `folders.css`'s `.collection-card-tab` / `.collection-card-body`. */
const TAB_W = '46%';
const TAB_H = '20%';
const BODY_TOP = '13%';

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

  // An initial tells folders apart; the same icon on each said nothing, and none at all
  // looked unfinished. Unfiled isn't a folder anyone named, so it keeps its tray. Sparkles
  // still mark a Collection Sync proposed rather than one you made (ADR-0024).
  const initial = Array.from(collection.name.trim())[0]?.toUpperCase() ?? '';
  const proposedBySync = !unfiled && collection.createdBy !== 'user';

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
          {unfiled ? (
            // The literal in-tray. Not `tray-outline`, which this Ionicons version does not
            // have: the icon's type turns that into a typecheck error.
            <Ionicons name="file-tray-outline" size={22} color={tokens['secondary-foreground']} />
          ) : (
            <Text variant="heading" className="text-accent-text">
              {initial}
            </Text>
          )}
          {proposedBySync ? (
            <View style={{ position: 'absolute', top: 8, right: 8 }}>
              <Ionicons name="sparkles-outline" size={13} color={tokens['accent-text']} />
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
