import React, { useState } from 'react';
import { SectionList, StyleSheet } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import { FadeInDown } from 'react-native-reanimated';
import { formatDuration, TYPE_TINTS_HEX, type ObjectType, type TesseractObject } from '@tesseract/shared';

import { View, Text, Pressable } from '@/tw';
import { Animated } from '@/tw/animated';
import { TabHeader, EmptyState } from '@/components/ui/primitives';
import {
  RenameTitleDialog,
  renameTargetFor,
  type RenameTarget,
} from '@/components/ui/rename-title-dialog';
import { useTokens } from '@/hooks/use-tokens';
import { getDb } from '@/db';
import { listTimeline } from '@/db/queries';
import { bucketTimeline } from '@/lib/timeline-buckets';
import { isOpenable, isRenamable } from '@/lib/object-display';
import { flattenTiptap } from '@/db/flatten';

const PAGE_SIZE = 100;

type IoniconName = React.ComponentProps<typeof Ionicons>['name'];

// Per-type node: icon + human label. The tint comes from the shared palette
// (`TYPE_TINTS_HEX`, packages/shared/src/tokens.ts) rather than a hex literal here,
// so editing the palette restyles Timeline with everything else. Tints are mid-dark
// so the near-white glyph reads in both themes.
const TYPE_META: Record<ObjectType, { icon: IoniconName; label: string }> = {
  note: { icon: 'document-text', label: 'Note' },
  voice_memo: { icon: 'mic', label: 'Voice memo' },
  pdf: { icon: 'document', label: 'PDF' },
  image: { icon: 'image', label: 'Image' },
  video: { icon: 'videocam', label: 'Video' },
  bookmark: { icon: 'bookmark', label: 'Bookmark' },
  website: { icon: 'globe', label: 'Website' },
  canvas_drawing: { icon: 'brush', label: 'Drawing' },
  task: { icon: 'checkbox', label: 'Task' },
  project: { icon: 'briefcase', label: 'Project' },
  contact: { icon: 'person', label: 'Contact' },
  idea: { icon: 'bulb', label: 'Idea' },
  code_snippet: { icon: 'code-slash', label: 'Code' },
  research_paper: { icon: 'library', label: 'Paper' },
  // v0.17: the 15th type. `TYPE_META` is a Record<ObjectType, …>, so this entry is a
  // hard typecheck requirement, not a nicety. "Canvas" is CONTEXT.md's user-facing
  // word for the surface; the type id stays `custom_canvas`.
  custom_canvas: { icon: 'grid', label: 'Canvas' },
};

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

const styles = StyleSheet.create({
  // Continuous spine: full-height so consecutive rows' segments meet through the
  // inter-card gap; the node renders after it (RN paint order) so it sits on top.
  rail: { position: 'absolute', top: 0, bottom: 0, left: 21, width: 2, borderRadius: 1 },
  card: {
    shadowColor: '#000',
    shadowOpacity: 0.04,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 2 },
    elevation: 1,
  },
});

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

  return (
    <Animated.View
      entering={FadeInDown.delay(Math.min(index, 8) * 35).duration(260)}
      className="flex-row px-4"
    >
      <View style={{ width: 44 }}>
        <View style={styles.rail} className="bg-border" />
        <View
          className="items-center justify-center rounded-full"
          style={{ width: 34, height: 34, marginLeft: 5, marginTop: 2, backgroundColor: tintOf(object.type) }}
        >
          <Ionicons name={meta.icon} size={17} color={tokens['tint-foreground']} />
        </View>
      </View>

      {/* Long-press renames (v0.16.1) — the only per-row action here, so a press-and-hold
          beats adding a menu affordance to every card. */}
      <Pressable
        onPress={onPress}
        onLongPress={onLongPress}
        delayLongPress={350}
        accessibilityHint="Press and hold to rename"
        className="flex-1 pb-3 pl-1"
      >
        <View className="bg-card rounded-xl border border-border px-3.5 py-3" style={styles.card}>
          <View className="flex-row items-center gap-2 mb-1">
            <Text className="text-muted-foreground text-[11px] uppercase tracking-wide">{meta.label}</Text>
            <View className="w-1 h-1 rounded-full bg-muted-foreground/50" />
            <Text className="text-muted-foreground text-[11px]">{timeOf(object.createdAt)}</Text>
            {/* v0.16.1: voice memos only — `formatDuration` returns null for every
                other type (durationMs is null there), so nothing renders. */}
            {duration && (
              <>
                <View className="w-1 h-1 rounded-full bg-muted-foreground/50" />
                <Text className="text-muted-foreground text-[11px]">{duration}</Text>
              </>
            )}
          </View>
          <Text className="text-foreground text-[15px] font-serif" numberOfLines={2}>
            {title}
          </Text>
          {snippet && (
            <Text className="text-muted-foreground text-xs mt-1 leading-5" numberOfLines={2}>
              {snippet}
            </Text>
          )}
        </View>
      </Pressable>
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
      <TabHeader title="Timeline" />
      <SectionList
        sections={sections}
        keyExtractor={(item) => item.id}
        stickySectionHeadersEnabled
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingBottom: 32 }}
        renderSectionHeader={({ section }) => (
          <View className="bg-background px-4 pt-4 pb-2 flex-row items-center gap-2">
            <Text className="text-foreground text-lg font-serif">{section.title}</Text>
            <View className="rounded-full bg-muted px-1.5 py-0.5">
              <Text className="text-muted-foreground text-[10px] font-semibold">{section.data.length}</Text>
            </View>
          </View>
        )}
        renderItem={({ item, index }) => (
          <TimelineRow
            object={item}
            index={index}
            onPress={() => isOpenable(item.type) && router.push(`/note/${item.id}`)}
            onLongPress={() => isRenamable(item.type) && setRenameTarget(renameTargetFor(item))}
          />
        )}
        ListEmptyComponent={
          <EmptyState icon="time-outline" message="Nothing captured yet." className="py-24" />
        }
      />
      <RenameTitleDialog target={renameTarget} onClose={() => setRenameTarget(null)} />
    </View>
  );
}
