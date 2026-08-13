import { useState } from 'react';
import { FlatList, KeyboardAvoidingView } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useQuery } from '@tanstack/react-query';

import { View, TextInput, useCSSVariable } from '@/tw';
import { EmptyState } from '@/components/ui/primitives';
import { Bloom } from '@/components/ui/bloom';
import { ObjectRow } from '@/components/ui/object-row';
import { ScreenHeader } from '@/components/ui/screen-header';
import { RADIUS, Surface } from '@/components/ui/surface';
import { Text } from '@/components/ui/text';
import { useTokens } from '@/hooks/use-tokens';
import { withAlpha } from '@/lib/color';
import { getDb } from '@/db';
import { searchObjects } from '@/db/queries';
import { openRouteFor } from '@/lib/object-display';

// v0.11 D10: local FTS5, keyword-only (no vector half — no embeddings on mobile,
// IMPLEMENTATION_PLAN). Plain list results, no results-canvas (ADR-0006's canvas
// is a desktop surface, deliberately not ported).
export default function SearchScreen() {
  const router = useRouter();
  const [query, setQuery] = useState('');
  const [focused, setFocused] = useState(false);
  const mutedForeground = useCSSVariable('--muted-foreground');
  const tokens = useTokens();

  const { data: results = [] } = useQuery({
    queryKey: ['search', query],
    queryFn: async () => {
      const db = await getDb();
      return searchObjects(db, query);
    },
    enabled: query.trim().length > 0,
  });

  const typed = query.trim().length > 0;

  return (
    // v0.24: Search had NO keyboard handling at all and was documented as
    // "presumed broken the same way the Stream was before v0.18.2"
    // (apps/mobile/CLAUDE.md). Under Expo SDK 54+'s enforced edge-to-edge on
    // Android the window no longer resizes for the keyboard, so the results list
    // simply ran underneath it.
    //
    // `keyboardVerticalOffset={0}` for exactly the reason derived at length in
    // `(tabs)/index.tsx`: this view's onLayout frame is already relative to the
    // tab navigator's screen container, so KAV's arithmetic reduces to
    // `keyboardHeight - tabBar`, which is the padding wanted. Any non-zero offset
    // is surplus gap. Do not "fix" this by passing TAB_BAR_HEIGHT.
    //
    // `style`, not `className` — KeyboardAvoidingView is imported raw from
    // react-native, so a className on it is silently dropped (v0.19.4).
    <KeyboardAvoidingView
      behavior="padding"
      keyboardVerticalOffset={0}
      style={{ flex: 1, backgroundColor: tokens.background }}
    >
      <Bloom />
      <ScreenHeader eyebrow="Your Vault" title="Search" variant="hero" />

      <View className="px-4 pb-3 pt-1">
        <View
          className="flex-row items-center gap-2.5 bg-surface-raised px-4"
          style={{
            borderRadius: RADIUS.pill,
            paddingVertical: 11,
            borderWidth: 1,
            // Focus is a warm glow, not a blue system ring. This is the app's
            // focus treatment and the only place the field changes state.
            borderColor: focused ? withAlpha(tokens.primary, 0.45) : tokens['hairline-top'],
            shadowColor: tokens['glow-primary'],
            shadowOffset: { width: 0, height: 0 },
            shadowOpacity: focused ? 0.28 : 0,
            shadowRadius: 12,
            elevation: focused ? 6 : 0,
          }}
        >
          <Ionicons
            name="search"
            size={17}
            color={focused ? tokens.primary : mutedForeground}
          />
          <TextInput
            value={query}
            onChangeText={setQuery}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            placeholder="Search your Vault…"
            placeholderTextColor={mutedForeground}
            returnKeyType="search"
            autoCorrect={false}
            // Android's default caret and selection are a stock teal that is off
            // this palette entirely — the same correction v0.19.2 applied to the
            // Stream's composer.
            cursorColor={tokens.primary}
            selectionColor={tokens.primary}
            className="flex-1 p-0 text-[15px] text-foreground"
          />
          {typed ? (
            <Ionicons
              name="close-circle"
              size={18}
              color={mutedForeground}
              onPress={() => setQuery('')}
            />
          ) : null}
        </View>
      </View>

      <Surface fill className="mx-4 mb-3">
        <FlatList
          data={results}
          keyExtractor={(o) => o.id}
          // Without `handled`, the first tap on a result only dismisses the
          // keyboard and the row never opens — the classic search-list bug.
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          contentContainerStyle={
            results.length === 0 ? { flexGrow: 1, justifyContent: 'center' } : undefined
          }
          renderItem={({ item, index }) => (
            // v0.20.8: was a bare title line for every type, and only notes opened.
            <ObjectRow
              object={item}
              divider={index > 0}
              onPress={() => router.push(openRouteFor(item.type, item.id))}
            />
          )}
          ListEmptyComponent={
            typed ? (
              <EmptyState
                icon="search-outline"
                message="No matches"
                hint={`Nothing in your Vault matches “${query.trim()}”.`}
              />
            ) : (
              <EmptyState
                icon="search-outline"
                message="Search your Vault"
                hint="Matches titles, note bodies, summaries and transcripts. Everything stays on this device."
              />
            )
          }
        />
      </Surface>

      {typed && results.length > 0 ? (
        <Text variant="caption" className="mb-2 text-center">
          {results.length} {results.length === 1 ? 'match' : 'matches'}
        </Text>
      ) : null}
    </KeyboardAvoidingView>
  );
}
