// v0.35 (ADR-0055): a Note's version history, read from the paired desktop.
//
// The phone stores no versions. This screen asks the desktop each time it opens (and
// on "Try again" or the refresh button), and when no desktop answers it says so in the
// plan's own words rather than showing an empty list that would read as "no history".
// A version opens read-only; restoring it is on the version screen (v0.35 amendment).

import { ActivityIndicator, FlatList } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { ObjectVersionSummary } from '@tesseract/shared';
import { noteDrafts } from '@/lib/note-drafts';
import { noteWriteGate } from '@/lib/note-session';
import { phoneCopiesQueryKey } from '@/lib/phone-copy';
import { pushRefusalQueryKey } from '@/lib/push-refusal';
import { takeDesktopMessage, takeDesktopRow, takeEndsConflict } from '@/lib/take-desktop-row';
import { showToast } from '@/lib/toast';

import { View } from '@/tw';
import { fetchNoteVersions, historyRouteGate } from '@/api/client';
import { pairingForRun, pushOneNoteNow } from '@/api/sync';
import { getCredentialGeneration, isCredentialCurrent } from '@/lib/pairing-store';
import { getDb } from '@/db';
import { applyDesktopRowOverPending, getNoteSyncState, getObject } from '@/db/queries';
import { Bloom } from '@/components/ui/bloom';
import { Button } from '@/components/ui/button';
import { EmptyState, IconButton } from '@/components/ui/primitives';
import { PressableSurface } from '@/components/ui/pressable-surface';
import { ScreenHeader } from '@/components/ui/screen-header';
import { Surface } from '@/components/ui/surface';
import { Text } from '@/components/ui/text';
import { useTokens } from '@/hooks/use-tokens';
import {
  historyFailureCopy,
  historyScreenState,
  loadHistoryAfterPush,
  relativeTime,
  sourceBadge,
  versionTitle,
  type HistoryFailure,
} from '@/lib/note-history';

const FAILURE_ICON: Record<
  HistoryFailure,
  | 'cloud-offline-outline'
  | 'time-outline'
  | 'alert-circle-outline'
  | 'lock-open-outline'
  | 'trash-outline'
  | 'cloud-upload-outline'
  | 'git-compare-outline'
> = {
  offline: 'cloud-offline-outline',
  cleartext: 'lock-open-outline',
  'flush-failed': 'alert-circle-outline',
  conflict: 'git-compare-outline',
  'not-synced': 'cloud-upload-outline',
  trashed: 'trash-outline',
  'not-found': 'time-outline',
  failed: 'alert-circle-outline',
};

/** Kept small on purpose: a size hint, not a measurement. */
function sizeLabel(bytes: number): string | null {
  if (bytes <= 0) return null;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * One version. Not `ObjectRow`: that row draws a `TesseractObject` (type disc, AI
 * summary, snippet), and a version is none of those — it has a title, a time and
 * where the edit came from, and no body until it is opened.
 */
function VersionRow({
  version,
  now,
  divider,
  onPress,
}: {
  version: ObjectVersionSummary;
  now: number;
  divider: boolean;
  onPress: () => void;
}) {
  const tokens = useTokens();
  const badge = sourceBadge(version.source);
  const when = relativeTime(version.createdAt, now);
  const size = sizeLabel(version.byteLen);
  const title = versionTitle(version.title);
  return (
    <View>
      {divider ? <View className="ml-4 h-px bg-hairline-bottom" /> : null}
      <PressableSurface
        onPress={onPress}
        accessibilityRole="button"
        accessibilityLabel={`${title}, ${when}, from ${badge.label}. Open this version`}
        className="flex-row items-center gap-3 px-4 py-3"
      >
        <View className="flex-1">
          <Text variant="bodyStrong" numberOfLines={1}>
            {title}
          </Text>
          <View className="mt-1 flex-row items-center gap-2">
            <View className="flex-row items-center gap-1 rounded-full bg-surface-raised px-2 py-[2px]">
              <Ionicons name={badge.icon} size={11} color={tokens['muted-foreground']} />
              <Text variant="caption">{badge.label}</Text>
            </View>
            {size ? <Text variant="caption">{size}</Text> : null}
          </View>
        </View>
        <Text variant="caption" className="ml-2 tabular-nums">
          {when}
        </Text>
        <Ionicons name="chevron-forward" size={16} color={tokens['muted-foreground']} />
      </PressableSurface>
    </View>
  );
}

export default function NoteHistoryScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const tokens = useTokens();
  const qc = useQueryClient();

  // The note's own title, from the phone's database, for the header. Same key as the
  // note screen, so a rename there shows here.
  const { data: note } = useQuery({
    queryKey: ['note', id],
    queryFn: async () => getObject(await getDb(), id),
  });

  // Never throws (`fetchNoteVersions`), so `data` is the outcome. The clock is read
  // here, when the answer arrived, never during render (React Compiler rule).
  const history = useQuery({
    queryKey: ['noteHistory', id],
    // ADR-0055 amendment 3: a note with changes the desktop hasn't got is sent first,
    // so the phone's own edits show up as versions (`loadHistoryAfterPush`). Round 10: the
    // open note (still mounted under this screen) saves its latest body and title first,
    // and only this note is pushed; a 409 comes back as `conflict`, nothing overwritten.
    queryFn: async () => {
      const generation = getCredentialGeneration();
      const isCurrent = () => isCredentialCurrent(generation);
      const outcome = await loadHistoryAfterPush({
        isCurrent,
        flush: () => noteDrafts.flushOpen(id),
        gate: () => historyRouteGate(generation),
        localState: async () => {
          const db = await getDb();
          return isCurrent() ? getNoteSyncState(db, id) : null;
        },
        push: () => pushOneNoteNow(id, generation),
        fetch: () => fetchNoteVersions(id, generation),
      });
      // Round 12: the push may have recorded or ended a refusal; the note screen under
      // this one reads it again.
      if (isCurrent()) void qc.invalidateQueries({ queryKey: [...pushRefusalQueryKey(id)] });
      return { outcome, generation, fetchedAt: Date.now() };
    },
    retry: false,
    staleTime: 0,
  });
  const state = historyScreenState(history.data?.outcome);
  const now = history.data?.fetchedAt ?? 0;
  const noteTitle = note?.title?.trim() || note?.aiTitle?.trim() || 'Untitled';

  const refresh = () => void history.refetch();

  // Round 10: History found the phone's pending edit refused by a newer desktop row.
  const outcome = history.data?.outcome;
  const inConflict = !!outcome && !outcome.ok && outcome.reason === 'conflict';
  const [taking, setTaking] = useState(false);
  /** "Take the desktop's version": the desktop's newest row replaces the phone's (fetched
   *  again inside the hold, round 11), the phone's title and body are kept in the database
   *  for the note screen to offer, then History loads. */
  const takeDesktop = async () => {
    const generation = history.data?.generation;
    if (generation === undefined || !isCredentialCurrent(generation)) return;
    setTaking(true);
    try {
      const run = await pairingForRun(generation);
      const result = await takeDesktopRow(noteWriteGate, id, {
        flushOpen: () => noteDrafts.flushOpen(id),
        whenClosed: () => noteDrafts.whenClosed(id),
        fetchLatest: () => pushOneNoteNow(id, generation),
        applyOverPending: async (row) => applyDesktopRowOverPending(run.db, row),
        seed: (local) => { if (isCredentialCurrent(generation)) qc.setQueryData(['note', id], local); },
        forget: () => { if (isCredentialCurrent(generation)) void qc.resetQueries({ queryKey: ['note', id], exact: true }); },
      });
      if (!isCredentialCurrent(generation)) return;
      void qc.invalidateQueries({ queryKey: [...phoneCopiesQueryKey(id)] });
      void qc.invalidateQueries({ queryKey: [...pushRefusalQueryKey(id)] });
      showToast(takeDesktopMessage(result));
      if (takeEndsConflict(result)) void history.refetch();
    } catch (e) {
      if (isCredentialCurrent(generation)) showToast(`Couldn't take the desktop's version: ${String(e)}. Nothing was changed.`);
    } finally {
      setTaking(false);
    }
  };

  return (
    <View className="flex-1 bg-background">
      <Bloom height={0.3} />
      <ScreenHeader
        title={noteTitle}
        titleLines={2}
        eyebrow="History"
        onBack={() => router.back()}
        right={
          state.kind === 'ready' ? (
            <IconButton icon="refresh" onPress={refresh} accessibilityLabel="Refresh history" size={20} />
          ) : undefined
        }
      />

      {state.kind === 'loading' || (history.isFetching && state.kind !== 'ready') ? (
        <View className="flex-1 items-center justify-center gap-3 px-8">
          <ActivityIndicator color={tokens.primary} />
          <Text variant="caption">Asking the desktop…</Text>
        </View>
      ) : state.kind === 'error' ? (
        <View className="flex-1 justify-center">
          <EmptyState
            icon={FAILURE_ICON[state.reason]}
            message={historyFailureCopy(state.reason).message}
            hint={historyFailureCopy(state.reason).hint}
          />
          {inConflict ? (
            <View className="mt-5 items-center gap-2">
              <Button
                label="Take the desktop's version"
                size="sm"
                disabled={taking}
                onPress={() => void takeDesktop()}
              />
              <Button label="Back to the note" variant="ghost" size="sm" onPress={() => router.back()} />
            </View>
          ) : historyFailureCopy(state.reason).retry ? (
            <View className="mt-5 items-center">
              <Button label="Try again" icon="refresh" variant="ghost" size="sm" onPress={refresh} />
            </View>
          ) : null}
        </View>
      ) : state.value.length === 0 ? (
        <View className="flex-1 justify-center">
          <EmptyState
            icon="time-outline"
            message="No earlier versions yet"
            hint="The desktop keeps a version after every 5 minutes of editing and when you leave the note."
          />
        </View>
      ) : (
        <Surface fill className="mx-4 mb-4 mt-1">
          <FlatList
            data={state.value}
            keyExtractor={(v) => v.id}
            renderItem={({ item, index }) => (
              <VersionRow
                version={item}
                now={now}
                divider={index > 0}
                onPress={() => {
                  const generation = history.data?.generation;
                  if (generation !== undefined && isCredentialCurrent(generation)) router.push(`/history/${id}/${item.id}`);
                }}
              />
            )}
          />
        </Surface>
      )}
    </View>
  );
}
