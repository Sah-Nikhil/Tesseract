import type React from 'react';
import { SectionList, StyleSheet } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import { FadeInDown } from 'react-native-reanimated';
import type { ObjectType, TesseractObject } from '@tesseract/shared';

import { View, Text, Pressable } from '@/tw';
import { Animated } from '@/tw/animated';
import { TabHeader, EmptyState } from '@/components/ui/primitives';
import { getDb } from '@/db';
import { listTimeline } from '@/db/queries';
import { bucketTimeline } from '@/lib/timeline-buckets';
import { flattenTiptap } from '@/db/flatten';

const PAGE_SIZE = 100;

type IoniconName = React.ComponentProps<typeof Ionicons>['name'];

// Per-type node: icon + human label + an earthy tint. Tints are mid-dark so the
// near-white glyph reads in both themes — same rationale (and hardcoded-hex house
// style) as primitives.tsx's AVATAR_TINTS. Timeline is the first surface to give
// every Object Type its own face; keep the set harmonious with the sage palette.
const TYPE_META: Record<ObjectType, { icon: IoniconName; label: string; tint: string }> = {
  note: { icon: 'document-text', label: 'Note', tint: '#7c9082' },
  voice_memo: { icon: 'mic', label: 'Voice memo', tint: '#b08968' },
  pdf: { icon: 'document', label: 'PDF', tint: '#b0796a' },
  image: { icon: 'image', label: 'Image', tint: '#6b7f8c' },
  video: { icon: 'videocam', label: 'Video', tint: '#9a6b7a' },
  bookmark: { icon: 'bookmark', label: 'Bookmark', tint: '#8a9a5b' },
  website: { icon: 'globe', label: 'Website', tint: '#5f7470' },
  canvas_drawing: { icon: 'brush', label: 'Drawing', tint: '#9a8c98' },
  task: { icon: 'checkbox', label: 'Task', tint: '#6f8f6a' },
  project: { icon: 'briefcase', label: 'Project', tint: '#8a7c5b' },
  contact: { icon: 'person', label: 'Contact', tint: '#6b7f8c' },
  idea: { icon: 'bulb', label: 'Idea', tint: '#b0954f' },
  code_snippet: { icon: 'code-slash', label: 'Code', tint: '#5f7470' },
  research_paper: { icon: 'library', label: 'Paper', tint: '#7a6b8c' },
};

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
}: {
  object: TesseractObject;
  index: number;
  onPress: () => void;
}) {
  const meta = TYPE_META[object.type];
  const title = object.title || object.aiTitle || meta.label;
  const snippet = snippetOf(object);

  return (
    <Animated.View
      entering={FadeInDown.delay(Math.min(index, 8) * 35).duration(260)}
      className="flex-row px-4"
    >
      <View style={{ width: 44 }}>
        <View style={styles.rail} className="bg-border" />
        <View
          className="items-center justify-center rounded-full"
          style={{ width: 34, height: 34, marginLeft: 5, marginTop: 2, backgroundColor: meta.tint }}
        >
          <Ionicons name={meta.icon} size={17} color="#f5f5f5" />
        </View>
      </View>

      <Pressable onPress={onPress} className="flex-1 pb-3 pl-1">
        <View className="bg-card rounded-xl border border-border px-3.5 py-3" style={styles.card}>
          <View className="flex-row items-center gap-2 mb-1">
            <Text className="text-muted-foreground text-[11px] uppercase tracking-wide">{meta.label}</Text>
            <View className="w-1 h-1 rounded-full bg-muted-foreground/50" />
            <Text className="text-muted-foreground text-[11px]">{timeOf(object.createdAt)}</Text>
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
            onPress={() => item.type === 'note' && router.push(`/note/${item.id}`)}
          />
        )}
        ListEmptyComponent={
          <EmptyState icon="time-outline" message="Nothing captured yet." className="py-24" />
        }
      />
    </View>
  );
}
