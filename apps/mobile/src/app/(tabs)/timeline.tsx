import { SectionList } from 'react-native';
import { useRouter } from 'expo-router';
import { useQuery } from '@tanstack/react-query';

import { View, Text, Pressable } from '@/tw';
import { getDb } from '@/db';
import { listTimeline } from '@/db/queries';
import { bucketTimeline } from '@/lib/timeline-buckets';

const PAGE_SIZE = 100;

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
      <View className="px-4 py-3 border-b border-border">
        <Text className="text-foreground text-lg font-semibold">Timeline</Text>
      </View>
      <SectionList
        sections={sections}
        keyExtractor={(item) => item.id}
        renderSectionHeader={({ section }) => (
          <View className="bg-background px-4 py-1.5">
            <Text className="text-muted-foreground text-xs font-semibold uppercase">{section.title}</Text>
          </View>
        )}
        renderItem={({ item }) => (
          <Pressable
            onPress={() => item.type === 'note' && router.push(`/note/${item.id}`)}
            className="px-4 py-3 border-b border-border"
          >
            <Text className="text-foreground" numberOfLines={1}>
              {item.title || item.aiTitle || `(${item.type})`}
            </Text>
          </Pressable>
        )}
        ListEmptyComponent={
          <View className="items-center justify-center py-20">
            <Text className="text-muted-foreground">Nothing captured yet.</Text>
          </View>
        }
      />
    </View>
  );
}
