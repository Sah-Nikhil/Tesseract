import { useState } from 'react';
import { SectionList } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import { FadeInDown } from 'react-native-reanimated';
import Svg, { Defs, LinearGradient as SvgLinearGradient, Rect, Stop } from 'react-native-svg';
import { formatDuration, TYPE_TINTS_HEX, type ObjectType, type TesseractObject } from '@tesseract/shared';

import { View } from '@/tw';
import { Animated } from '@/tw/animated';
import { EmptyState } from '@/components/ui/primitives';
import { Bloom } from '@/components/ui/bloom';
import { PressableSurface } from '@/components/ui/pressable-surface';
import { ScreenHeader } from '@/components/ui/screen-header';
import { RADIUS, Surface } from '@/components/ui/surface';
import { Text } from '@/components/ui/text';
import {
  RenameTitleDialog,
  renameTargetFor,
  type RenameTarget,
} from '@/components/ui/rename-title-dialog';
import { useTokens } from '@/hooks/use-tokens';
import { withAlpha } from '@/lib/color';
import { getDb } from '@/db';
import { listTimeline } from '@/db/queries';
import { bucketTimeline } from '@/lib/timeline-buckets';
// v0.20.1: `TYPE_META` moved to object-display.ts — the Capture Stream's Deletion
// Markers need the same glyphs, and mobile now has one map like desktop's TypeIcon.
import { isRenamable, openRouteFor, TYPE_META } from '@/lib/object-display';
import { flattenTiptap } from '@/db/flatten';

const PAGE_SIZE = 100;

/** Gutter width, and the spine's centre within it. Both are referenced by the
 *  node's own offset, so the thread and the nodes cannot drift apart. */
const GUTTER = 44;
const SPINE_X = 21;
const NODE = 34;

// `TYPE_TINTS_HEX` is a Record<string, string> keyed by type id; a type with no tint
// of its own (v0.17's `custom_canvas`) falls back to the `note` tint rather than
// rendering a transparent circle.
function tintOf(type: ObjectType): string {
  return TYPE_TINTS_HEX[type] ?? TYPE_TINTS_HEX.note;
}

function timeOf(ms: number): string {
  return new Date(ms).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

// Preview line under the title: prefer the AI summary, fall back to the note body.
// Non-text types (image/pdf) usually have neither — the type/time meta carries them.
function snippetOf(o: TesseractObject): string | null {
  const summary = o.aiSummary?.trim();
  if (summary) return summary;
  const flat = flattenTiptap(o.content).trim();
  return flat || null;
}

/**
 * The spine (v0.24, ADR-0036).
 *
 * Was a flat 2px `bg-border` rule. It is now a vertical gradient that is brightest
 * beside the node and falls away above and below it, so a column of rows reads as
 * a thread with beads on it rather than a table rule someone drew down the page.
 *
 * SVG rather than `expo-linear-gradient` because it must be 2px wide: a native
 * gradient view at that width renders its dithering as visible speckle on an OLED,
 * and at these alphas that is the only thing you'd see.
 */
function Spine({ tint }: { tint: string }) {
  return (
    <View
      pointerEvents="none"
      style={{ position: 'absolute', top: 0, bottom: 0, left: SPINE_X, width: 2 }}
    >
      <Svg width="100%" height="100%">
        <Defs>
          <SvgLinearGradient id="spine" x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0%" stopColor={tint} stopOpacity={0.12} />
            <Stop offset="22%" stopColor={tint} stopOpacity={0.55} />
            <Stop offset="60%" stopColor={tint} stopOpacity={0.18} />
            <Stop offset="100%" stopColor={tint} stopOpacity={0.06} />
          </SvgLinearGradient>
        </Defs>
        <Rect x="0" y="0" width="2" height="100%" rx="1" fill="url(#spine)" />
      </Svg>
    </View>
  );
}

function TimelineRow({
  object,
  index,
  onPress,
  onLongPress,
}: {
  object: TesseractObject;
  index: number;
  onPress: () => void;
  onLongPress: () => void;
}) {
  const meta = TYPE_META[object.type];
  const tokens = useTokens();
  const title = object.title || object.aiTitle || meta.label;
  const snippet = snippetOf(object);
  const duration = formatDuration(object.durationMs);
  const tint = tintOf(object.type);

  return (
    <Animated.View
      entering={FadeInDown.delay(Math.min(index, 8) * 35).duration(260)}
      className="flex-row px-4"
    >
      <View style={{ width: GUTTER }}>
        {/* Spine first, node second: RN paints in order, so the node sits on top
            and the thread appears to pass behind it. */}
        <Spine tint={tint} />
        <View
          className="items-center justify-center"
          style={{
            width: NODE,
            height: NODE,
            borderRadius: NODE / 2,
            marginLeft: SPINE_X + 1 - NODE / 2,
            marginTop: 2,
            backgroundColor: tint,
            // The node glows in its own tint. This is the Timeline's one piece of
            // colour-as-light, and it is what makes the thread read as lit from
            // the beads rather than uniformly tinted.
            shadowColor: tint,
            shadowOffset: { width: 0, height: 0 },
            shadowOpacity: 0.55,
            shadowRadius: 8,
            elevation: 6,
            borderTopWidth: 1,
            borderColor: withAlpha(tokens['tint-foreground'], 0.22),
          }}
        >
          <Ionicons name={meta.icon} size={17} color={tokens['tint-foreground']} />
        </View>
      </View>

      {/* Long-press renames (v0.16.1) — the only per-row action here, so a press-and-hold
          beats adding a menu affordance to every card. */}
      <PressableSurface
        onPress={onPress}
        onLongPress={onLongPress}
        delayLongPress={350}
        accessibilityLabel={title}
        className="flex-1 pb-3 pl-1"
      >
        <Surface radius={RADIUS.lg}>
          <View className="px-3.5 py-3">
            {/* v0.24.1: the TITLE leads, and the meta line moved below it.
                Previously the type sat on top in `overline` — uppercase, tracked,
                semibold — which made "NOTE" the loudest thing in every card while
                the actual content sat underneath in a lighter weight. On a screen
                whose whole job is "what did I capture", the type is the least
                interesting fact on the row. */}
            <Text variant="heading" numberOfLines={2}>
              {title}
            </Text>
            {snippet && (
              <Text variant="caption" className="mt-1" numberOfLines={2}>
                {snippet}
              </Text>
            )}
            <View className="mt-2 flex-row items-center gap-2">
              <Text variant="caption" className="uppercase tracking-[0.6px]">
                {meta.label}
              </Text>
              <View className="h-1 w-1 rounded-full bg-muted-foreground/50" />
              <Text variant="caption">{timeOf(object.createdAt)}</Text>
              {/* v0.16.1: voice memos only — `formatDuration` returns null for every
                  other type (durationMs is null there), so nothing renders. */}
              {duration && (
                <>
                  <View className="h-1 w-1 rounded-full bg-muted-foreground/50" />
                  <Text variant="caption">{duration}</Text>
                </>
              )}
            </View>
          </View>
        </Surface>
      </PressableSurface>
    </Animated.View>
  );
}

export default function TimelineScreen() {
  const router = useRouter();
  const [renameTarget, setRenameTarget] = useState<RenameTarget | null>(null);
  const { data: objects = [] } = useQuery({
    queryKey: ['timeline'],
    queryFn: async () => {
      const db = await getDb();
      return listTimeline(db, null, PAGE_SIZE);
    },
  });

  const sections = bucketTimeline(objects);

  return (
    <View className="flex-1 bg-background">
      <Bloom />
      <ScreenHeader title="Timeline" variant="hero" />
      <SectionList
        sections={sections}
        keyExtractor={(item) => item.id}
        stickySectionHeadersEnabled
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingBottom: 32 }}
        renderSectionHeader={({ section }) => (
          // Opaque background is required, not cosmetic: the header is sticky, so
          // rows scroll underneath it and would otherwise show through.
          <View className="flex-row items-center gap-2 bg-background px-4 pb-2 pt-5">
            <Text variant="overline">{section.title}</Text>
            <View className="rounded-full bg-surface-raised px-1.5 py-0.5">
              <Text variant="caption" className="text-[10px] font-semibold">
                {section.data.length}
              </Text>
            </View>
            <View className="ml-1 h-px flex-1 bg-hairline-bottom" />
          </View>
        )}
        renderItem={({ item, index }) => (
          <TimelineRow
            object={item}
            index={index}
            // v0.20.8: every type opens now (mobile_test.md's v0.11 note that "other
            // types are non-navigable for now" no longer holds).
            onPress={() => router.push(openRouteFor(item.type, item.id))}
            onLongPress={() => isRenamable(item.type) && setRenameTarget(renameTargetFor(item))}
          />
        )}
        ListEmptyComponent={
          <EmptyState
            icon="time-outline"
            message="Nothing captured yet"
            hint="Everything you capture lands here, newest first, grouped by day."
            className="py-24"
          />
        }
      />
      <RenameTitleDialog target={renameTarget} onClose={() => setRenameTarget(null)} />
    </View>
  );
}
