import { useEffect, useState, useSyncExternalStore } from 'react';
import { Switch } from 'react-native';
import { useRouter } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import Constants from 'expo-constants';

import { View, ScrollView } from '@/tw';
import { Bloom } from '@/components/ui/bloom';
import { DesktopSection } from '@/components/disconnect-desktop';
import { Button } from '@/components/ui/button';
import { Group, GroupRow } from '@/components/ui/group';
import { ScreenHeader } from '@/components/ui/screen-header';
import { Segmented } from '@/components/ui/segmented';
import { Text } from '@/components/ui/text';
import { useTokens } from '@/hooks/use-tokens';
import { withAlpha } from '@/lib/color';
import { useModels, type ModelStatus } from '@/hooks/useModels';
import { formatMs, formatTimingLine, memoTotalMs } from '@/ai/pipelineTimings';
import { clearTimings, getTimings, hydrateTimings, subscribeTimings } from '@/ai/timingLog';
import { useThemePreference, type ThemePreference } from '@/lib/theme-preference';
import { checkForUpdatesManual } from '@/lib/updates';
import { getDb } from '@/db';
import { countPipelineQueue } from '@/db/queries';
import { TRANSCRIPTION_QUEUE_KEY } from '@/components/stream/TranscriptionQueueDot';
import { isPipelineServiceAvailable } from '@modules/pipeline-service';
import {
  NOTIFICATION_ACCESS_KEY,
  askForNotificationsIfNeeded,
  notificationAccess,
  openAppNotificationSettings,
  requestNotificationAccess,
} from '@/lib/notifications';

function formatBytes(bytes: number): string {
  if (bytes <= 0) return '0 MB';
  return `${(bytes / 1e6).toFixed(0)} MB`;
}

// v0.15.1: desktop parity — Settings.tsx's AppearanceSection (light/dark/system
// ToggleGroup). Wired straight to useThemePreference() — persistence,
// Appearance.setColorScheme, and OS-follow are all handled inside that hook.
//
// v0.24: was three hand-rolled pills swapping bg-primary for bg-muted. It is the
// shared `Segmented` now, which is the same control Browse uses — a hard fill swap
// gave no sense that the three options were positions of one thing.
const APPEARANCE_OPTIONS: { value: ThemePreference; label: string }[] = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
];

function AppearanceSection() {
  const { preference, setPreference } = useThemePreference();

  return (
    <Group
      label="Appearance"
      footnote="System follows the phone's light/dark setting."
      className="mb-6"
    >
      <GroupRow>
        <Segmented options={APPEARANCE_OPTIONS} value={preference} onChange={setPreference} />
      </GroupRow>
    </Group>
  );
}

// v0.12 D1/D2/§5.1: mirrors desktop's v0.5 model-management Settings section (one
// download button per slot) with the mobile-specific Wi-Fi-only-by-default toggle
// (IMPLEMENTATION_PLAN §v0.5 note). Reached from the Capture Stream's voice-memo
// bubble ("Tap to set up transcription", D8) or directly via /settings.
//
// NOTE for v0.23: this row's Remove action is load-bearing beyond tidiness — the
// planned Qwen3-1.7B → Qwen3-0.6B swap keeps the old descriptor as a removable
// legacy entry so the 1.8GB can actually be reclaimed. Do not simplify Remove away.
function ModelRow({
  status,
  onInstall,
  onAbort,
  onRemove,
}: {
  status: ModelStatus;
  onInstall: (allowCellular?: boolean) => void;
  onAbort: () => void;
  onRemove: () => void;
}) {
  const label = status.descriptor.key === 'whisperTurbo' ? 'Whisper (transcription)' : 'Qwen3-1.7B (drafting)';
  const tokens = useTokens();

  return (
    <GroupRow>
      <View className="flex-row items-center justify-between">
        <Text variant="bodyStrong" className="flex-1">
          {label}
        </Text>
        {status.downloaded ? (
          <View
            className="rounded-full px-2 py-0.5"
            style={{ backgroundColor: withAlpha(tokens.success, 0.16) }}
          >
            <Text variant="caption" className="font-semibold" style={{ color: tokens.success }}>
              Installed
            </Text>
          </View>
        ) : null}
      </View>

      <Text variant="caption" className="mt-0.5">
        {status.downloaded
          ? formatBytes(status.sizeBytes)
          : status.downloading
            ? `Downloading… ${Math.round(status.fraction * 100)}%`
            : `Not installed — ~${formatBytes(status.descriptor.approxBytes)}`}
      </Text>

      {/* A real progress bar rather than a percentage buried in a sentence: this
          is a 500MB-2GB download over a phone connection, and the one question
          while it runs is whether it is still moving. */}
      {status.downloading ? (
        <View className="mt-2 h-1 overflow-hidden rounded-full bg-muted">
          <View
            className="h-full rounded-full bg-primary"
            style={{ width: `${Math.max(2, Math.round(status.fraction * 100))}%` }}
          />
        </View>
      ) : null}

      {status.error ? (
        <View
          className="mt-2 rounded-xl p-2.5"
          style={{ backgroundColor: tokens['danger-subtle'] }}
        >
          <Text variant="caption" style={{ color: tokens.destructive }}>
            {status.error}
          </Text>
        </View>
      ) : null}

      <View className="mt-2.5 flex-row gap-2">
        {!status.downloaded && !status.downloading && (
          <Button label="Download" icon="cloud-download-outline" size="sm" onPress={() => onInstall()} />
        )}
        {!status.downloaded && !status.downloading && status.error?.includes('Wi-Fi') && (
          <Button label="Download anyway" size="sm" variant="ghost" onPress={() => onInstall(true)} />
        )}
        {status.downloading && <Button label="Abort" size="sm" variant="ghost" onPress={onAbort} />}
        {status.downloaded && (
          <Button label="Delete" icon="trash-outline" size="sm" variant="destructive" onPress={onRemove} />
        )}
      </View>
    </GroupRow>
  );
}

export default function SettingsScreen() {
  const router = useRouter();
  const tokens = useTokens();
  const { models, install, abort, remove, wifiOnly, setWifiOnly } = useModels();

  return (
    <View className="flex-1 bg-background">
      <Bloom />
      <ScreenHeader title="Settings" onBack={() => router.back()} />

      <ScrollView
        className="flex-1"
        contentContainerClassName="px-4 pb-16 pt-1"
        showsVerticalScrollIndicator={false}
      >
        <AppearanceSection />

        {/* v0.30.3: this phone's Disconnect. */}
        <DesktopSection />

        <Group
          label="Voice memo models"
          footnote="Transcription and drafting both run on this phone — nothing leaves the device."
          className="mb-6"
        >
          {models.map((status) => (
            <ModelRow
              key={status.descriptor.key}
              status={status}
              onInstall={(allowCellular) => {
                // v0.30.3: downloading Whisper is setting up the one thing that posts
                // the queue's notification, so it is one of the two moments to ask.
                if (status.descriptor.key === 'whisperTurbo') {
                  void askForNotificationsIfNeeded().catch(() => undefined);
                }
                void install(status.descriptor.key as 'whisperTurbo' | 'qwen3', allowCellular);
              }}
              onAbort={() => abort(status.descriptor.key as 'whisperTurbo' | 'qwen3')}
              onRemove={() => remove(status.descriptor.key as 'whisperTurbo' | 'qwen3')}
            />
          ))}

          <GroupRow>
            <View className="flex-row items-center justify-between">
              <View className="flex-1 pr-3">
                <Text variant="bodyStrong">Wi-Fi-only downloads</Text>
                <Text variant="caption" className="mt-0.5">
                  These models are 500MB-2GB — off allows cellular.
                </Text>
              </View>
              {/* Switch is imported raw from react-native, so it takes `style` and
                  explicit colour props — a className here would be silently
                  dropped, and its stock Android green is off-palette. */}
              <Switch
                value={wifiOnly}
                onValueChange={(v) => void setWifiOnly(v)}
                trackColor={{ false: tokens.muted, true: withAlpha(tokens.primary, 0.45) }}
                thumbColor={wifiOnly ? tokens.primary : tokens['muted-foreground']}
                ios_backgroundColor={tokens.muted}
              />
            </View>
          </GroupRow>
        </Group>

        <TranscriptionQueueSection />

        <PipelineTimingsSection />

        <UpdatesSection />
      </ScrollView>
    </View>
  );
}

/**
 * v0.26 (ADR-0041) — the queue's other entry point.
 *
 * Sits directly under the Voice memo models block because it is about the same
 * subject: those two downloads are what does the work, and this is the work waiting
 * for them. The counts are here rather than only on the Stream's dot so that a
 * person who came to Settings wondering why a memo never got a title finds the
 * answer on the way, without having to know the queue exists.
 */
function TranscriptionQueueSection() {
  const router = useRouter();

  const { data: counts = { pending: 0, failed: 0 } } = useQuery({
    queryKey: TRANSCRIPTION_QUEUE_KEY,
    queryFn: async () => {
      const db = await getDb();
      return countPipelineQueue(db);
    },
    refetchInterval: 4000,
  });

  // v0.26: the footnote must not promise background work on a build that cannot do
  // it. `modules/pipeline-service/` is the repo's first hand-written native module
  // and a linking mistake is invisible — `requireOptionalNativeModule` returns null
  // and every call no-ops — so the one visible symptom would otherwise be memos
  // quietly not finishing, which is the exact bug this phase fixed. Saying so here
  // turns a silent regression into a sentence.
  const background = isPipelineServiceAvailable();

  // v0.30.3: polled like the counts, so coming back from Android's settings page
  // updates the row without a remount.
  const { data: access = 'granted', refetch: recheckAccess } = useQuery({
    queryKey: NOTIFICATION_ACCESS_KEY,
    queryFn: notificationAccess,
    refetchInterval: 4000,
  });

  const allowNotifications = async () => {
    // Once Android has stopped showing the popup, `request` answers at once with
    // `never_ask_again`, so the same tap goes straight to the settings page.
    const result = await requestNotificationAccess().catch(() => 'ask' as const);
    if (result === 'blocked') openAppNotificationSettings();
    void recheckAccess();
  };

  return (
    <Group
      label="Transcription queue"
      footnote={
        background
          ? access === 'granted'
            ? 'Memos keep transcribing with the screen off — a notification shows while it runs.'
            : 'Memos keep transcribing with the screen off, but with notifications off nothing shows that it is running.'
          : 'Transcription only runs while this screen is open on this build — leaving the app pauses it.'
      }
      className="mb-6"
    >
      {access === 'granted' ? null : (
        <GroupRow>
          <View className="flex-row items-center justify-between">
            <View className="flex-1 pr-3">
              <Text variant="bodyStrong">Notifications are off</Text>
              <Text variant="caption" className="mt-0.5">
                They show while a memo records or transcribes.
              </Text>
            </View>
            <Button
              label="Allow"
              size="sm"
              onPress={() => void allowNotifications()}
              accessibilityLabel="Allow notifications"
            />
          </View>
        </GroupRow>
      )}
      <GroupRow>
        <View className="flex-row items-center justify-between">
          <View className="flex-1 pr-3">
            <Text variant="bodyStrong">
              {counts.pending + counts.failed === 0
                ? 'Nothing waiting'
                : `${counts.pending} waiting${counts.failed > 0 ? `, ${counts.failed} failed` : ''}`}
            </Text>
            <Text variant="caption" className="mt-0.5">
              Reorder what runs first, and see why anything failed.
            </Text>
          </View>
          <Button
            label="Open"
            size="sm"
            onPress={() => router.push('/transcription-queue')}
            accessibilityLabel="Open the transcription queue"
          />
        </View>
      </GroupRow>
    </Group>
  );
}

/**
 * v0.21.2 — what the last transcribe/mold runs actually cost, on this phone.
 *
 * Lives in Settings rather than logcat because the app is daily-driven as a release
 * APK on a device that is not tethered to anything; a `console.log` you can only read
 * over USB measures the debug build, which is not the build that feels slow.
 */
function PipelineTimingsSection() {
  const timings = useSyncExternalStore(subscribeTimings, getTimings);

  useEffect(() => {
    void hydrateTimings();
  }, []);

  // Newest first, so the first record's memo is the most recent run.
  const latestMemoId = timings[0]?.memoId;
  const latestTotal = latestMemoId ? memoTotalMs(timings, latestMemoId) : 0;

  return (
    <Group
      label="Pipeline timings"
      footnote="Load is the model file becoming a usable context; compute is the inference itself."
      className="mb-6"
    >
      {timings.length === 0 ? (
        <GroupRow>
          <Text variant="caption">Nothing recorded yet — transcribe a voice memo.</Text>
        </GroupRow>
      ) : (
        <GroupRow>
          {/* The headline number, at display weight. This section exists to answer
              one question — how long did the last memo take — and the previous
              layout buried that answer in a sentence above forty log lines. */}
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
      )}
    </Group>
  );
}

// ADR-0018: manual update check — GitHub release (new APK) first, then OTA patch.
function UpdatesSection() {
  const [checking, setChecking] = useState(false);
  const version = Constants.expoConfig?.version ?? '0.0.0';

  return (
    <Group label="About" className="mb-6">
      <GroupRow>
        <View className="flex-row items-center justify-between">
          <View className="flex-1 pr-3">
            <Text variant="bodyStrong">Tesseract v{version}</Text>
            <Text variant="caption" className="mt-0.5">
              Updates install over the current app — no need to reinstall for most releases.
            </Text>
          </View>
          <Button
            label={checking ? 'Checking…' : 'Check'}
            size="sm"
            variant="ghost"
            disabled={checking}
            onPress={async () => {
              setChecking(true);
              try {
                await checkForUpdatesManual();
              } finally {
                setChecking(false);
              }
            }}
          />
        </View>
      </GroupRow>
    </Group>
  );
}
