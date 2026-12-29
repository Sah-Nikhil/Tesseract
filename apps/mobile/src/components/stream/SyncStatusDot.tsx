import { useEffect, useState } from 'react';
// `Easing` MUST come from reanimated, never from react-native (v0.24 hotfix).
// The two have the same shape, so importing the wrong one typechecks, lints and
// bundles cleanly — then throws at runtime the first time a worklet evaluates it,
// because RN's Easing is plain JS and cannot be called on the UI thread.
//
// That crash took the whole app down to a gray screen, and only when the phone
// had animations ENABLED: the `reduceMotion` branch below returns before ever
// touching Easing, so with animations off the bug is invisible. It also needed a
// sync to be in flight, which is why the app "worked for a bit" first.
import {
  Easing,
  useAnimatedStyle,
  useDerivedValue,
  useReducedMotion,
  withRepeat,
  withSequence,
  withTiming,
} from 'react-native-reanimated';
import { useRouter } from 'expo-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';

import { View, Pressable } from '@/tw';
import { Animated } from '@/tw/animated';
import { Button } from '@/components/ui/button';
import { Sheet } from '@/components/ui/sheet';
import { Text } from '@/components/ui/text';
import { useTokens } from '@/hooks/use-tokens';
import { glow } from '@/lib/color';
import type { Palette } from '@tesseract/shared';
import { getDb } from '@/db';
import { LOCAL_VAULT_MISMATCH_MESSAGE } from '@/db/pairingBound';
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
  paused: 'bg-warn',
  pending: 'bg-warn',
  ok: 'bg-success',
  never: 'bg-muted-foreground',
};

/** The same five colours as `DOT_CLASS`, as palette KEYS rather than Tailwind
 *  classes. `boxShadow` is a JS-side prop and cannot read a CSS variable, so the
 *  glow has to come through `useTokens()` — this map exists purely so the class and
 *  the glow can never name different colours (ADR-0017: no hex in a component). */
const DOT_TOKEN: Record<SyncHealth, keyof Palette> = {
  syncing: 'info',
  failed: 'destructive',
  paused: 'warn',
  pending: 'warn',
  ok: 'success',
  never: 'muted-foreground',
};

const DOT_SIZE = 10;

/** v0.31.1: the touch slop the sync dot and the transcription-queue dot give toward
 *  each other. They sit one `gap-2` (7dp) apart in `ScreenHeader`'s accessory slot;
 *  with 12 on every side the queue dot's slop covered this dot's centre and won the
 *  tap. Twice this must stay under that gap. */
export const SLOP_TOWARD_QUEUE = 3;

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

  const pending = data?.pending ?? { objects: 0, attachments: 0, deletes: 0 };
  const pendingCount = pending.objects + pending.attachments + pending.deletes;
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
        // v0.31.1: not 12 on the right. The queue dot sits one `gap-2` (7dp) to the
        // right with its own slop, and a tap on this dot's centre opened the queue
        // sheet. 3 + 3 on the facing sides fits inside the gap; `SLOP_TOWARD_QUEUE`.
        hitSlop={{ top: 12, bottom: 12, left: 12, right: SLOP_TOWARD_QUEUE }}
        className="p-1"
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
 *  Every other state is deliberately still.
 *
 *  v0.24 (ADR-0036): ported from RN's legacy `Animated` to reanimated, and the dot
 *  now GLOWS in its own health colour rather than only changing opacity. At 10px a
 *  flat disc on a near-black ground is barely a status indicator; the halo is what
 *  makes it legible at a glance, which is the entire job of this component.
 *
 *  `useDerivedValue` rather than assigning `progress.value` inside an effect:
 *  mutating a shared value that was passed to a hook as a dependency is a React
 *  Compiler **error** here (`react-hooks/immutability`). Deriving avoids the
 *  mutation. The legacy `Animated.Value` version got away with it only because
 *  `setValue()` is a method call rather than a property assignment. */
function PulsingDot({ health }: { health: SyncHealth }) {
  const tokens = useTokens();
  const reduceMotion = useReducedMotion();
  const syncing = health === 'syncing';
  const glowColor = tokens[DOT_TOKEN[health]];

  const progress = useDerivedValue(() => {
    if (!syncing || reduceMotion) return withTiming(1, { duration: 180 });
    return withRepeat(
      withSequence(
        withTiming(0.3, { duration: 600, easing: Easing.inOut(Easing.ease) }),
        withTiming(1, { duration: 600, easing: Easing.inOut(Easing.ease) }),
      ),
      -1,
      false,
    );
  }, [syncing, reduceMotion]);

  const style = useAnimatedStyle(() => ({
    opacity: progress.value,
    // A touch of scale with the fade: at 10px, opacity alone is a subtle change,
    // and the pair reads unmistakably as a pulse.
    transform: [{ scale: 0.86 + progress.value * 0.14 }],
  }));

  return (
    <Animated.View
      style={[
        style,
        {
          width: DOT_SIZE,
          height: DOT_SIZE,
          borderRadius: DOT_SIZE / 2,
          // `boxShadow`, never `elevation`: see `glow` (v0.30.10).
          boxShadow: glow(glowColor, 0.5, 8),
        },
      ]}
      className={`rounded-full ${DOT_CLASS[health]}`}
    />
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
  pending: { objects: number; attachments: number; deletes: number };
  pendingCount: number;
  last: { at: number | null; status: string | null };
}) {
  const qc = useQueryClient();
  const router = useRouter();
  const now = useNow();
  const failed = last.status !== null && last.status !== 'ok';
  const localVaultMismatch = last.status === LOCAL_VAULT_MISMATCH_MESSAGE;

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
    <Sheet open onClose={onClose}>
      <View className="mb-4 flex-row items-center gap-2.5">
        <PulsingDot health={health} />
        <Text variant="heading">{syncHealthLabel(health)}</Text>
      </View>

      <DetailRow label="Last attempt" value={last.at === null ? 'Never' : formatAgo(last.at, now)} />
      <DetailRow
        label="Waiting to upload"
        value={pendingCount === 0 ? 'Nothing' : `${pendingCount} item${pendingCount === 1 ? '' : 's'}`}
      />
      {pendingCount > 0 ? (
        <DetailRow
          label=""
          value={`${pending.objects} note${pending.objects === 1 ? '' : 's'} · ${pending.attachments} file${pending.attachments === 1 ? '' : 's'}${pending.deletes > 0 ? ` · ${pending.deletes} to delete` : ''}`}
          muted
        />
      ) : null}

      {failed ? (
        <View className="mt-3 rounded-xl bg-danger-subtle p-3">
          <Text variant="overline" className="mb-1 text-danger-text">
            {/* v0.37.1 round 10 (ADR-0059): a paused sync is not an error; it names the device
                to update, and nothing waiting here is lost. */}
            {health === 'paused' ? 'Sync paused' : 'Last error'}
          </Text>
          {/* Verbatim and selectable: the error is usually a transport string
              worth copying into a bug report, and paraphrasing it loses the only
              diagnostic the phone has. The sync status string is this device's
              ONLY diagnostic — anything that reduces it is a regression. */}
          <Text variant="caption" className="text-danger-text" selectable>
            {last.status}
          </Text>
        </View>
      ) : null}

      {health === 'never' ? (
        <Text variant="caption" className="mt-3">
          Nothing has reached the desktop yet. Check that it is running and paired
          (Settings → Pairing).
        </Text>
      ) : null}

      <View className="mt-5 flex-row justify-end gap-2">
        <Button label="Close" variant="ghost" onPress={onClose} />
        {localVaultMismatch ? (
          <Button label="Open Settings" onPress={() => {
            onClose();
            router.push('/settings');
          }} />
        ) : (
          <Button
            label={health === 'syncing' ? 'Syncing…' : 'Sync now'}
            icon="sync-outline"
            onPress={syncNow}
            disabled={health === 'syncing'}
          />
        )}
      </View>
    </Sheet>
  );
}

function DetailRow({ label, value, muted }: { label: string; value: string; muted?: boolean }) {
  return (
    <View className="flex-row items-baseline justify-between border-b border-hairline-bottom py-2">
      <Text variant="caption">{label}</Text>
      <Text variant={muted ? 'caption' : 'label'}>{value}</Text>
    </View>
  );
}
