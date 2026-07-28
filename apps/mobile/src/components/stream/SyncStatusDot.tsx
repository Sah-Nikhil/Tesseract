import { useEffect, useState } from 'react';
import { Animated, Easing, Modal } from 'react-native';
import { useQuery, useQueryClient } from '@tanstack/react-query';

import { View, Text, Pressable } from '@/tw';
import { getDb } from '@/db';
import { countPendingBreakdown } from '@/db/queries';
import { getLastSyncInfo, runSync } from '@/api/sync';
import { useSyncActivity } from '@/hooks/use-sync-activity';
import {
  deriveSyncHealth,
  formatAgo,
  syncHealthLabel,
  type SyncHealth,
} from '@/lib/sync-state';

export const SYNC_STATUS_QUERY_KEY = ['syncStatus'];

/** Token name per health. The palette gained `--info` (blue) for `syncing` in
 *  v0.19.3 — the warm palette had nothing that reads as "working, wait". */
const DOT_CLASS: Record<SyncHealth, string> = {
  syncing: 'bg-info',
  failed: 'bg-destructive',
  pending: 'bg-warn',
  ok: 'bg-success',
  never: 'bg-muted-foreground',
};

const DOT_SIZE = 10;

function useSyncStatus() {
  const syncing = useSyncActivity();
  const { data } = useQuery({
    queryKey: SYNC_STATUS_QUERY_KEY,
    queryFn: async () => {
      const db = await getDb();
      const [pending, last] = await Promise.all([countPendingBreakdown(db), getLastSyncInfo()]);
      return { pending, last };
    },
    refetchInterval: 4000, // cheap local reads, same cadence as the stream query
  });

  const pending = data?.pending ?? { objects: 0, attachments: 0 };
  const pendingCount = pending.objects + pending.attachments;
  const health = deriveSyncHealth({
    syncing,
    pendingCount,
    lastSyncAt: data?.last.at ?? null,
    lastSyncStatus: data?.last.status ?? null,
  });
  return { health, pending, pendingCount, last: data?.last ?? { at: null, status: null } };
}

/**
 * v0.19.3: the sync status, as a dot beside the screen title instead of a
 * permanently-parked red banner under it. The banner cost a full row of the Stream
 * to carry one word, and a persistent error strip stops being read after a day.
 *
 * The dot is the summary (blue working / red failed / amber queued / green clear);
 * everything the banner used to say, plus what it couldn't fit, is one tap away.
 */
export function SyncStatusDot() {
  const [open, setOpen] = useState(false);
  const { health, pending, pendingCount, last } = useSyncStatus();

  return (
    <>
      <Pressable
        onPress={() => setOpen(true)}
        hitSlop={12}
        accessibilityRole="button"
        accessibilityLabel={`Sync status: ${syncHealthLabel(health)}`}
      >
        <PulsingDot health={health} />
      </Pressable>
      {/* Mounted only while open (the RenameTitleDialog pattern), so `useNow`'s
          lazy initialiser reads the clock at open time. Keeping it mounted behind
          `visible` would have meant seeding `now` at app launch and then correcting
          it with a setState inside an effect — a cascading render the compiler's
          lint rejects, and a stale "ago" until the first tick. */}
      {open ? (
        <SyncDetailSheet
          onClose={() => setOpen(false)}
          health={health}
          pending={pending}
          pendingCount={pendingCount}
          last={last}
        />
      ) : null}
    </>
  );
}

/** Breathes only while syncing — a moving dot is how "working" reads at 10px, and
 *  a *static* blue dot is indistinguishable from a static green one at a glance.
 *  Every other state is deliberately still. */
function PulsingDot({ health }: { health: SyncHealth }) {
  // Lazy `useState`, not `useRef(new Animated.Value(1)).current` — reading a ref
  // during render is an error under the React Compiler (`reactCompiler: true` in
  // app.json), and the initialiser form gives the same create-once semantics.
  const [pulse] = useState(() => new Animated.Value(1));
  const syncing = health === 'syncing';

  useEffect(() => {
    if (!syncing) {
      pulse.setValue(1);
      return;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, {
          toValue: 0.3,
          duration: 600,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
        Animated.timing(pulse, {
          toValue: 1,
          duration: 600,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
      ]),
    );
    loop.start();
    return () => {
      loop.stop();
    };
  }, [syncing, pulse]);

  return (
    <Animated.View style={{ opacity: pulse }}>
      <View
        className={`rounded-full ${DOT_CLASS[health]}`}
        style={{ width: DOT_SIZE, height: DOT_SIZE }}
      />
    </Animated.View>
  );
}

/** A ticking `Date.now()`. `formatAgo` needs the current time, and calling
 *  `Date.now()` in render is an impure call the React Compiler rejects — so the
 *  clock lives in state and refreshes on an interval while the sheet is open. The
 *  side benefit is that "2m ago" keeps counting instead of freezing at open. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => {
      clearInterval(t);
    };
  }, []);
  return now;
}

function SyncDetailSheet({
  onClose,
  health,
  pending,
  pendingCount,
  last,
}: {
  onClose: () => void;
  health: SyncHealth;
  pending: { objects: number; attachments: number };
  pendingCount: number;
  last: { at: number | null; status: string | null };
}) {
  const qc = useQueryClient();
  const now = useNow();
  const failed = last.status !== null && last.status !== 'ok';

  const syncNow = () => {
    // Fire-and-forget, same contract as everywhere else: `runSync` records the
    // outcome in sync_meta and the dot picks it up. Closing immediately would hide
    // the blue state the button exists to produce, so the sheet stays open.
    void runSync()
      .catch(() => {})
      .finally(() => {
        void qc.invalidateQueries({ queryKey: SYNC_STATUS_QUERY_KEY });
        void qc.invalidateQueries({ queryKey: ['captureStream'] });
      });
  };

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      {/* Tapping the scrim closes; the card swallows the press so a tap inside
          doesn't fall through to it. */}
      <Pressable className="flex-1 items-center justify-center px-6 bg-overlay" onPress={onClose}>
        <Pressable
          className="w-full rounded-2xl bg-card border border-border p-4"
          onPress={() => {
            /* absorb */
          }}
        >
          <View className="flex-row items-center gap-2 mb-3">
            <PulsingDot health={health} />
            <Text className="text-foreground text-base font-semibold">
              {syncHealthLabel(health)}
            </Text>
          </View>

          <DetailRow
            label="Last attempt"
            value={last.at === null ? 'Never' : formatAgo(last.at, now)}
          />
          <DetailRow
            label="Waiting to upload"
            value={pendingCount === 0 ? 'Nothing' : `${pendingCount} item${pendingCount === 1 ? '' : 's'}`}
          />
          {pendingCount > 0 ? (
            <DetailRow
              label=""
              value={`${pending.objects} note${pending.objects === 1 ? '' : 's'} · ${pending.attachments} file${pending.attachments === 1 ? '' : 's'}`}
              muted
            />
          ) : null}

          {failed ? (
            <View className="mt-3 rounded-lg bg-danger-subtle p-3">
              <Text className="text-destructive text-xs font-semibold mb-1">Last error</Text>
              {/* Verbatim and selectable: the error is usually a transport string
                  worth copying into a bug report, and paraphrasing it loses the
                  only diagnostic the phone has. */}
              <Text className="text-destructive text-xs" selectable>
                {last.status}
              </Text>
            </View>
          ) : null}

          {health === 'never' ? (
            <Text className="text-muted-foreground text-xs mt-3">
              Nothing has reached the desktop yet. Check that it is running and paired
              (Settings → Pairing).
            </Text>
          ) : null}

          <View className="flex-row justify-end gap-2 mt-4">
            <Pressable onPress={onClose} className="px-4 py-2 rounded-lg bg-muted">
              <Text className="text-foreground">Close</Text>
            </Pressable>
            <Pressable
              onPress={syncNow}
              disabled={health === 'syncing'}
              className={`px-4 py-2 rounded-lg ${health === 'syncing' ? 'bg-muted' : 'bg-primary'}`}
            >
              <Text className={health === 'syncing' ? 'text-muted-foreground' : 'text-primary-foreground'}>
                {health === 'syncing' ? 'Syncing…' : 'Sync now'}
              </Text>
            </Pressable>
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

function DetailRow({ label, value, muted }: { label: string; value: string; muted?: boolean }) {
  return (
    <View className="flex-row items-baseline justify-between py-1">
      <Text className="text-muted-foreground text-xs">{label}</Text>
      <Text className={muted ? 'text-muted-foreground text-xs' : 'text-foreground text-sm'}>
        {value}
      </Text>
    </View>
  );
}
