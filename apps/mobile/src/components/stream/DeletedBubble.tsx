import { Ionicons } from '@expo/vector-icons';

import { View, Text } from '@/tw';
import { Bubble, BubbleContent, BubbleGroup } from '@/components/ui/bubble';
import { useIconMuted } from '@/components/ui/primitives';
import { TYPE_META } from '@/lib/object-display';
import type { DeletedCapture } from '@/lib/stream-entries';

/**
 * v0.20.1, ADR-0027: a **Deletion Marker** — the trace a deleted capture leaves in
 * the Capture Stream. It answers one question ("something was here, and it was a
 * voice memo") and deliberately answers no others: no title, no transcript, no
 * thumbnail, no tap target. The marker is not a preview and not a recovery
 * affordance — retrieval happens on the desktop or not at all.
 *
 * Same right-aligned lane as `CaptureBubble` (this was your capture, and it stays
 * yours), but `muted` rather than `secondary`, so a scroll past reads it as inert
 * rather than as a live bubble. Not `destructive`: red already means "this failed,
 * tap to retry" in the stream (`CaptureBubble`'s pipeline-failure state), and a
 * completed deletion is not an error.
 */
export function DeletedBubble({ deleted }: { deleted: DeletedCapture }) {
  const iconMuted = useIconMuted();
  const meta = TYPE_META[deleted.type];

  return (
    <BubbleGroup>
      <View className="flex-row items-end justify-end">
        <Bubble align="end" variant="muted">
          <BubbleContent>
            <View className="flex-row items-center gap-1.5">
              {/* The same glyph the type carries everywhere else on the phone
                  (Timeline rows, and now here) — one map, `object-display.ts`. */}
              <Ionicons name={meta.icon} size={16} color={iconMuted} />
              <Text className="text-muted-foreground text-sm">Deleted on desktop</Text>
            </View>
            {/* ADR-0014's 15-day window, stated only while it is actually open.
                Once the desktop purges for good the row is gone and this line goes
                with it — leaving a claim about restoring something that no longer
                exists would be worse than saying nothing. */}
            {deleted.state === 'trashed' && (
              <Text className="text-muted-foreground/70 text-xs mt-0.5">In Trash — restore on desktop</Text>
            )}
          </BubbleContent>
        </Bubble>
      </View>
    </BubbleGroup>
  );
}
