import { useEffect, useState } from 'react';
import { ActivityIndicator, FlatList, KeyboardAvoidingView } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useQuery } from '@tanstack/react-query';

import { View, TextInput, useCSSVariable } from '@/tw';
import { EmptyState } from '@/components/ui/primitives';
import { Bloom } from '@/components/ui/bloom';
import { ObjectRow } from '@/components/ui/object-row';
import { ScreenHeader } from '@/components/ui/screen-header';
import { Segmented } from '@/components/ui/segmented';
import { RADIUS, Surface } from '@/components/ui/surface';
import { Text } from '@/components/ui/text';
import { useKeyboardBar } from '@/hooks/use-keyboard-open';
import { useTokens } from '@/hooks/use-tokens';
import { glow, withAlpha } from '@/lib/color';
import { getDb } from '@/db';
import { objectsByIds, searchObjects } from '@/db/queries';
import { searchEmptyState } from '@/db/searchQuery';
import { remoteSearch } from '@/api/client';
import { openRouteFor } from '@/lib/object-display';
import { textSelectionColors } from '@/lib/text-selection';
import type { TesseractObject } from '@tesseract/shared';

// v0.11 D10: local FTS5, keyword-only (no vector half — no embeddings on mobile,
// IMPLEMENTATION_PLAN). Plain list results, no results-canvas (ADR-0006's canvas
// is a desktop surface, deliberately not ported).
//
// v0.25 (ADR-0037): and now a second mode. Semantic search executes on the DESKTOP —
// the phone sends the query string, receives ranked Object ids, and renders them from
// its own local rows. Nothing about an Object crosses the wire. Three rules that are
// easy to break by accident:
//
//   * Keyword is the default (D8). It is instant and offline; semantic is the
//     deliberate act, and the desktop is asleep most of the time a phone is in a hand.
//   * The notice below a fallback is a **sentence that stays on screen**, not a toast.
//     A downgrade the user did not notice is a downgrade that looks like bad results.
//   * `mode` is what RAN, not what was asked for (D3). A desktop with no embedding slot
//     answers `keyword`, and this screen says so rather than claiming otherwise.
type SearchMode = 'keyword' | 'semantic';

const MODES = [
  { value: 'keyword' as const, label: 'Keyword' },
  { value: 'semantic' as const, label: 'Semantic' },
];

/** Long enough that a fast typist issues one search rather than eight, short enough
 *  that keyword mode still feels live. Semantic mode needs it far more — every
 *  keystroke there would be a request to another machine — but both modes use it, so
 *  the field does not change its behaviour when the toggle moves. */
const DEBOUNCE_MS = 400;

type SearchOutcome = {
  rows: TesseractObject[];
  /** Null when nothing needs saying: a keyword search the user asked for, or a
   *  semantic search that actually ran semantically. */
  notice: string | null;
};

const FALLBACK_NOTICE: Record<'cleartext' | 'unreachable' | 'failed', string> = {
  // D6 is a refusal, not a warning, and the sentence has to say why — otherwise it
  // reads as a bug rather than a deliberate gate. There is no "search anyway": a
  // proceed-anyway button on a privacy gate is a gate that is always open.
  cleartext:
    'Semantic search is off while your desktop still accepts local-network connections, because that link isn’t encrypted yet. These are keyword matches from this device.',
  unreachable:
    'Your desktop isn’t reachable, so these are keyword matches from this device.',
  failed:
    'Your desktop couldn’t finish that search, so these are keyword matches from this device.',
};

async function runSearch(query: string, mode: SearchMode): Promise<SearchOutcome> {
  const db = await getDb();
  if (mode === 'keyword') {
    return { rows: await searchObjects(db, query), notice: null };
  }

  const remote = await remoteSearch(query);
  if (!remote.ok) {
    // D5: every failure lands on local FTS. Never a hang, never an empty screen that
    // means "the laptop is shut" — the phone has an answer and gives it.
    return { rows: await searchObjects(db, query), notice: FALLBACK_NOTICE[remote.reason] };
  }
  // D4: ids the phone hasn't synced yet drop out inside `objectsByIds`. The pull cursor
  // lags by design (ADR-0028); that is normal, not an error, and never a blank row.
  const rows = await objectsByIds(db, remote.ids);
  return {
    rows,
    notice:
      remote.mode === 'hybrid'
        ? null
        : 'Your desktop has no embedding model installed, so this was a keyword search on the desktop.',
  };
}

const EMPTY_STATE_TOP = 72;

export default function SearchScreen() {
  const router = useRouter();
  const { avoid, bottom } = useKeyboardBar();
  const [query, setQuery] = useState('');
  const [debounced, setDebounced] = useState('');
  const [mode, setMode] = useState<SearchMode>('keyword');
  const [focused, setFocused] = useState(false);
  const mutedForeground = useCSSVariable('--muted-foreground');
  const tokens = useTokens();

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebounced(query);
    }, DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [query]);

  const { data, isFetching } = useQuery({
    queryKey: ['search', mode, debounced],
    queryFn: () => runSearch(debounced, mode),
    enabled: debounced.trim().length > 0,
  });

  const results = data?.rows ?? [];
  const notice = data?.notice ?? null;
  const typed = query.trim().length > 0;
  // The cold-embedder wait is seconds, not milliseconds: `ensure_embedder` spawns
  // `llama-server` on demand and `kill_if_idle` reaps it, so the first semantic search
  // after an idle desktop pays a model load. A screen that shows the previous results
  // and no spinner through that is a screen that looks broken.
  // v0.31.7: and "No matches" only once the current text has been searched
  // (`searchEmptyState`); it used to flash for the 400 ms debounce after every keystroke.
  const emptyState = searchEmptyState({ query, debounced, mode, isFetching });

  return (
    // v0.24: Search had NO keyboard handling at all and was documented as
    // "presumed broken the same way the Stream was before v0.18.2"
    // (apps/mobile/CLAUDE.md). Under Expo SDK 54+'s enforced edge-to-edge on
    // Android the window no longer resizes for the keyboard, so the results list
    // simply ran underneath it.
    //
    // `keyboardVerticalOffset={0}` and `enabled`: `hooks/use-keyboard-open.ts`.
    //
    // `style`, not `className` — KeyboardAvoidingView is imported raw from
    // react-native, so a className on it is silently dropped (v0.19.4).
    <KeyboardAvoidingView
      behavior="padding"
      keyboardVerticalOffset={0}
      enabled={avoid}
      style={{ flex: 1, backgroundColor: tokens.background }}
    >
      {/* The space for Android's own bar is on a child: a disabled KeyboardAvoidingView still sets its own
          `paddingBottom` to 0. */}
      <View className="flex-1" style={{ paddingBottom: bottom }}>
      <Bloom />
      <ScreenHeader title="Search" variant="hero" onBack={() => router.back()} />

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
            // `boxShadow`, never `elevation` (v0.31.32, see `glow`): the field is a
            // pill, and elevation would cast from a rectangular outline.
            boxShadow: focused ? glow(tokens['glow-primary'], 0.14, 12) : undefined,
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
            placeholder={mode === 'keyword' ? 'Search your Vault…' : 'Describe what you’re looking for…'}
            placeholderTextColor={mutedForeground}
            returnKeyType="search"
            autoCorrect={false}
            // Android's default caret and selection are a stock teal that is off
            // this palette entirely — the same correction v0.19.2 applied to the
            // Stream's composer.
            {...textSelectionColors(tokens.primary)}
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

        {/* v0.25: the `Segmented` primitive, not a hand-rolled pill row (ADR-0036) —
            the sliding indicator is what says these are two positions of one control
            rather than two buttons where one happens to be on. */}
        <View className="mt-3">
          <Segmented options={MODES} value={mode} onChange={setMode} />
        </View>
      </View>

      {typed && results.length > 0 ? (
        <Text variant="caption" className="mx-4 mb-1.5">
          {results.length} {results.length === 1 ? 'match' : 'matches'}
        </Text>
      ) : null}

      {/* v0.30.4: the card appears once there are rows to hold. With nothing in it,
          a raised card the full height of the screen framed a small empty state in
          a large empty box; `sunken` draws the same layout on the ground itself. */}
      <Surface
        fill={results.length === 0}
        shrink={results.length > 0}
        elevation={results.length === 0 ? 'sunken' : 'raised'}
        className="mx-4 mb-3"
      >
        <FlatList
          data={results}
          keyExtractor={(o) => o.id}
          // Without `handled`, the first tap on a result only dismisses the
          // keyboard and the row never opens — the classic search-list bug.
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          contentContainerStyle={
            // Near the field it explains, at the same height as the queue's empty state.
            results.length === 0 ? { flexGrow: 1, paddingTop: EMPTY_STATE_TOP } : undefined
          }
          renderItem={({ item, index }) => (
            // v0.20.8: was a bare title line for every type, and only notes opened.
            <ObjectRow
              object={item}
              divider={index > 0}
              // Keyword only: a semantic match is about meaning, so its words may not appear.
              highlight={mode === 'keyword' ? debounced : undefined}
              onPress={() => router.push(openRouteFor(item.type, item.id))}
            />
          )}
          ListEmptyComponent={
            emptyState === 'waiting-on-desktop' ? (
              <View className="items-center gap-3 px-6">
                <ActivityIndicator color={tokens.primary} />
                <Text variant="caption" className="text-center">
                  Searching on your desktop. The first search after it has been idle waits
                  for the model to load.
                </Text>
              </View>
            ) : emptyState === 'pending' ? null : emptyState === 'no-matches' ? (
              <EmptyState
                icon="search-outline"
                message="No matches"
                hint={`Nothing in your Vault matches “${query.trim()}”.`}
              />
            ) : (
              <EmptyState
                icon="search-outline"
                // Not "Search your Vault": the field right above already says that.
                message={mode === 'keyword' ? 'Search by word' : 'Search by meaning'}
                hint={
                  mode === 'keyword'
                    ? 'Matches titles, note bodies, summaries and transcripts. Everything stays on this device.'
                    : 'Describe what you are looking for. Your desktop ranks it and sends back matches — the words don’t have to appear in the note.'
                }
              />
            )
          }
        />
      </Surface>

      {/* The fallback notice is a sentence that stays put, not a toast that vanishes
          before it is read. It sits under the results because that is where the
          question "why are these the results?" gets asked. */}
      {notice !== null ? (
        <Text variant="caption" className="mb-2 px-6 text-center">
          {notice}
        </Text>
      ) : null}
      </View>
    </KeyboardAvoidingView>
  );
}
