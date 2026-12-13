import { useEffect, useSyncExternalStore } from 'react';
import { useRouter } from 'expo-router';

import { View, ScrollView } from '@/tw';
import { Bloom } from '@/components/ui/bloom';
import { Button } from '@/components/ui/button';
import { Group, GroupRow } from '@/components/ui/group';
import { EmptyState } from '@/components/ui/primitives';
import { ScreenHeader } from '@/components/ui/screen-header';
import { Text } from '@/components/ui/text';
import { formatMs, formatTimingLine, isTimedStep, memoTotalMs } from '@/ai/pipelineTimings';
import { clearTimings, getTimings, hydrateTimings, subscribeTimings } from '@/ai/timingLog';

/**
 * v0.30.4 — Settings → About → Diagnostics.
 *
 * v0.21.2's pipeline timings: what the last transcribe/mold runs actually cost, on
 * this phone. They live in the app rather than logcat because the app is
 * daily-driven as a release APK on a device that is not tethered to anything; a
 * `console.log` you can only read over USB measures the debug build, which is not
 * the build that feels slow.
 *
 * They used to be a section of Settings itself, between the queue and About. The
 * settings declutter moved them here: tokens per second and "<think> LEAKED" are a
 * developer's readout, and nobody configuring the app needs to scroll past them.
 */
export default function DiagnosticsScreen() {
  const router = useRouter();
  const timings = useSyncExternalStore(subscribeTimings, getTimings);

  useEffect(() => {
    void hydrateTimings();
  }, []);

  // Newest first, so the first timed record's memo is the most recent run. v0.31.10:
  // timed, because a "desktop transcript" line can land for an older memo later.
  const latestMemoId = timings.find(isTimedStep)?.memoId;
  const latestTotal = latestMemoId ? memoTotalMs(timings, latestMemoId) : 0;

  return (
    <View className="flex-1 bg-background">
      <Bloom />
      <ScreenHeader title="Diagnostics" onBack={() => router.back()} />

      <ScrollView
        className="flex-1"
        contentContainerClassName="px-4 pb-16 pt-1"
        showsVerticalScrollIndicator={false}
      >
        {timings.length === 0 ? (
          <EmptyState
            icon="speedometer-outline"
            message="No timings yet"
            hint="Transcribe a voice memo to see how long each step took."
            className="pt-[72px]"
          />
        ) : (
          <Group
            label="Pipeline timings"
            footnote="Load: reading the model into memory. Compute: running it."
            className="mb-6"
          >
            <GroupRow>
              {/* The headline number, at display weight. This readout exists to
                  answer one question — how long did the last memo take — and an
                  earlier layout buried that answer above forty log lines. */}
              <Text variant="overline">Last memo, both steps</Text>
              <Text variant="title" className="mb-3 mt-0.5">
                {formatMs(latestTotal)}
              </Text>

              {timings.map((t) => (
                <View
                  key={`${t.memoId}-${t.step}-${t.finishedAt}`}
                  className="border-t border-hairline-bottom py-1.5"
                >
                  <Text variant="mono">{formatTimingLine(t)}</Text>
                </View>
              ))}

              <Button
                label="Clear timings"
                size="sm"
                variant="ghost"
                onPress={clearTimings}
                className="mt-3"
              />
            </GroupRow>
          </Group>
        )}
      </ScrollView>
    </View>
  );
}
