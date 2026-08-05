import { useState } from 'react';
import { FlatList } from 'react-native';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useQuery } from '@tanstack/react-query';

import { View, Text, TextInput, useCSSVariable } from '@/tw';
import { ObjectRow } from '@/components/ui/object-row';
import { getDb } from '@/db';
import { searchObjects } from '@/db/queries';
import { openRouteFor } from '@/lib/object-display';

// v0.11 D10: local FTS5, keyword-only (no vector half — no embeddings on mobile,
// IMPLEMENTATION_PLAN). Plain list results, no results-canvas (ADR-0006's canvas
// is a desktop surface, deliberately not ported).
export default function SearchScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const [query, setQuery] = useState('');
  const mutedForeground = useCSSVariable('--muted-foreground');

  const { data: results = [] } = useQuery({
    queryKey: ['search', query],
    queryFn: async () => {
      const db = await getDb();
      return searchObjects(db, query);
    },
    enabled: query.trim().length > 0,
  });

  return (
    <View className="flex-1 bg-background">
      <View className="px-4 pb-3 border-b border-border" style={{ paddingTop: insets.top + 12 }}>
        <TextInput
          value={query}
          onChangeText={setQuery}
          placeholder="Search your Vault…"
          placeholderTextColor={mutedForeground}
          className="bg-muted rounded-full px-4 py-2 text-foreground"
        />
      </View>
      <FlatList
        data={results}
        keyExtractor={(o) => o.id}
        renderItem={({ item }) => (
          // v0.20.8: was a bare title line for every type, and only notes opened.
          <ObjectRow object={item} onPress={() => router.push(openRouteFor(item.type, item.id))} />
        )}
        ListEmptyComponent={
          query.trim() ? (
            <View className="items-center justify-center py-20">
              <Text className="text-muted-foreground">No matches.</Text>
            </View>
          ) : null
        }
      />
    </View>
  );
}
