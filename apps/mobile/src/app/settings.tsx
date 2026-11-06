import { useState } from 'react';
import { Switch } from 'react-native';
import { useRouter } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import { Ionicons } from '@expo/vector-icons';
import Constants from 'expo-constants';

import { View, ScrollView } from '@/tw';
import { Bloom } from '@/components/ui/bloom';
import { DesktopSection } from '@/components/disconnect-desktop';
import { Button } from '@/components/ui/button';
import { Group, GroupRow } from '@/components/ui/group';
import { PressableSurface } from '@/components/ui/pressable-surface';
import { EdgeFade } from '@/components/ui/edge-fade';
import { ScreenHeader } from '@/components/ui/screen-header';
import { Segmented } from '@/components/ui/segmented';
import { Text } from '@/components/ui/text';
import { useTokens } from '@/hooks/use-tokens';
import { withAlpha } from '@/lib/color';
import { useModels, type ModelStatus } from '@/hooks/useModels';
import { useThemePreference, type ThemePreference } from '@/lib/theme-preference';
import {
  PENDING_MODE_NOTE,
  TRANSCRIPTION_MODE_OPTIONS,
  transcriptionModeHint,
} from '@/lib/transcription-mode';
import { transcriptionModeStore, useTranscriptionMode } from '@/lib/transcription-mode-store';
import { pushTranscriptionMode } from '@/api/client';
import { checkForUpdatesManual } from '@/lib/updates';
import { getDb } from '@/db';
import { countPipelineQueue } from '@/db/queries';
import { TRANSCRIPTION_QUEUE_KEY } from '@/components/stream/TranscriptionQueueDot';
import { isPipelineServiceAvailable } from '@modules/pipeline-service';
import {
  getShareSyncMode,
  isShareIntentAvailable,
  setShareSyncMode,
  type ShareSyncMode,
} from '@modules/share-intent';
import {
  NOTIFICATION_ACCESS_KEY,
  askForNotificationsIfNeeded,
  notificationAccess,
  openAppNotificationSettings,
  requestNotificationAccess,
} from '@/lib/notifications';

// v0.30.4 (settings declutter): every footnote on this screen is gone except the one
// that reports a problem (a build that cannot transcribe in the background), and the
// developer telemetry that used to sit between the queue and About moved to its own
// screen behind a Diagnostics row.

/** "574 MB" / "1.8 GB". The Qwen row used to read "1834 MB". */
function formatBytes(bytes: number): string {
  if (bytes <= 0) return '0 MB';
  return bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.round(bytes / 1e6)} MB`;
}

// v0.15.1: desktop parity — Settings.tsx's theme toggle. Wired straight to
// useThemePreference() — persistence, Appearance.setColorScheme, and OS-follow are
// all handled inside that hook. v0.24: the shared `Segmented`, the same control
// Browse uses.
const APPEARANCE_OPTIONS: { value: ThemePreference; label: string }[] = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
];

function AppearanceSection() {
  const { preference, setPreference } = useThemePreference();

  return (
    <Group label="Appearance" className="mb-5">
      <GroupRow>
        <Segmented options={APPEARANCE_OPTIONS} value={preference} onChange={setPreference} />
      </GroupRow>
    </Group>
  );
}

// v0.31 (ADR-0048, D3): when something shared from another app leaves the phone.
// "Right away" starts React Native in the background after each share to send it;
// "Next open" starts nothing and sends it the next time the app runs.
const SHARE_MODE_OPTIONS: { value: ShareSyncMode; label: string }[] = [
  { value: 'background', label: 'Right away' },
  { value: 'wait', label: 'Next open' },
];

function SharingSection() {
  const [mode, setMode] = useState<ShareSyncMode>(getShareSyncMode);
  // The setting lives in the share module (ShareActivity reads it without React
  // Native), so there is nothing to show on a build or platform without it.
  if (!isShareIntentAvailable()) return null;

  return (
    <Group label="Shared from other apps" className="mb-5">
      <GroupRow>
        <Text variant="body" className="font-medium">Send to the desktop</Text>
        <Text variant="caption" className="mb-2.5 mt-0.5">
          {mode === 'background'
            ? 'As soon as you tap Save.'
            : 'The next time you open Tesseract.'}
        </Text>
        <Segmented
          options={SHARE_MODE_OPTIONS}
          value={mode}
          onChange={(next) => {
            if (setShareSyncMode(next)) setMode(next);
          }}
        />
      </GroupRow>
    </Group>
  );
}

// v0.31.11 (ADR-0050): who transcribes a memo recorded on this phone. The desktop's
// setting, mirrored here: a change made on either side reaches the other. It sits at
// the top of the models group because it decides whether the phone's models are used
// at all (`desktop` needs neither).
function TranscribedByRow() {
  const { mode, pending } = useTranscriptionMode();

  return (
    <GroupRow>
      <Text variant="body" className="font-medium">Transcribed by</Text>
      <Text variant="caption" className="mb-2.5 mt-0.5">
        {transcriptionModeHint(mode)}
      </Text>
      <Segmented
        options={TRANSCRIPTION_MODE_OPTIONS}
        value={mode}
        onChange={(next) => {
          // Applies on this phone at once, and is kept as pending until the desktop
          // has taken it. The send is attempted now; offline, the next contact does it.
          transcriptionModeStore.choose(next);
          void pushTranscriptionMode();
        }}
      />
      {pending ? (
        <Text variant="caption" className="mt-2.5">
          {PENDING_MODE_NOTE}
        </Text>
      ) : null}
    </GroupRow>
  );
}

/** What each on-device model is FOR, with the model's own name as the detail. The
 *  rows used to lead with "Whisper (transcription)" and "Qwen3-1.7B (drafting)". */
const MODEL_NAMES: Record<string, { label: string; model: string }> = {
  whisperTurbo: { label: 'Transcription', model: 'Whisper' },
  qwen3: { label: 'Titles & summaries', model: 'Qwen3 1.7B' },
};

// v0.12 D1/D2/§5.1: one download per on-device model, with the Wi-Fi-only-by-default
// toggle below them. Reached from the Capture Stream's voice-memo bubble ("Tap to set
// up transcription", D8) or directly.
//
// NOTE for v0.23: this row's Delete action is load-bearing beyond tidiness — the
// planned Qwen3-1.7B → Qwen3-0.6B swap keeps the old descriptor as a removable
// legacy entry so the 1.8GB can actually be reclaimed. Do not simplify Delete away.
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
  const names = MODEL_NAMES[status.descriptor.key] ?? { label: status.descriptor.key, model: '' };
  const tokens = useTokens();
  const detail = [names.model, status.downloaded ? formatBytes(status.sizeBytes) : `~${formatBytes(status.descriptor.approxBytes)}`]
    .filter(Boolean)
    .join(' · ');

  return (
    <GroupRow>
      <View className="flex-row items-center gap-3">
        <View className="flex-1">
          <Text variant="body" className="font-medium">{names.label}</Text>
          <Text variant="caption" className="mt-0.5">
            {status.downloaded ? (
              <Text variant="caption" style={{ color: tokens.success }}>
                Installed ·{' '}
              </Text>
            ) : null}
            {status.downloading ? `Downloading ${Math.round(status.fraction * 100)}% · ${detail}` : detail}
          </Text>
        </View>
        {/* One control, on the right, the same place every row on this screen puts
            its action. Delete is ghost rather than a red pill: two filled red
            buttons were the loudest thing in Settings, for the least-used action. */}
        {status.downloaded ? (
          <Button
            label="Delete"
            size="sm"
            variant="ghost"
            onPress={onRemove}
            accessibilityLabel={`Delete the ${names.label.toLowerCase()} model`}
          />
        ) : status.downloading ? (
          <Button label="Stop" size="sm" variant="ghost" onPress={onAbort} />
        ) : (
          <Button label="Download" icon="cloud-download-outline" size="sm" onPress={() => onInstall()} />
        )}
      </View>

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
          {!status.downloaded && !status.downloading && status.error.includes('Wi-Fi') ? (
            <Button
              label="Download anyway"
              size="sm"
              variant="ghost"
              className="mt-1.5"
              onPress={() => onInstall(true)}
            />
          ) : null}
        </View>
      ) : null}
    </GroupRow>
  );
}

/** A tappable row that opens another screen: label, current value, chevron. */
function LinkRow({
  label,
  value,
  onPress,
  accessibilityLabel,
}: {
  label: string;
  value?: string;
  onPress: () => void;
  accessibilityLabel?: string;
}) {
  const tokens = useTokens();
  return (
    <PressableSurface onPress={onPress} accessibilityLabel={accessibilityLabel ?? label} scaleTo={0.98}>
      <GroupRow>
        <View className="flex-row items-center gap-3">
          <Text variant="body" className="flex-1 font-medium">
            {label}
          </Text>
          {value ? <Text variant="caption">{value}</Text> : null}
          <Ionicons name="chevron-forward" size={16} color={tokens['muted-foreground']} />
        </View>
      </GroupRow>
    </PressableSurface>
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

      <View className="flex-1">
        <ScrollView
          className="flex-1"
          contentContainerClassName="px-4 pb-16 pt-6"
          showsVerticalScrollIndicator={false}
        >
          <AppearanceSection />

          {/* v0.30.3: this phone's Disconnect. */}
          <DesktopSection />

          <SharingSection />

          <Group label="Voice memo models" className="mb-5">
            <TranscribedByRow />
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
                <Text variant="body" className="flex-1 pr-3 font-medium">
                  Download on Wi-Fi only
                </Text>
                {/* Switch is imported raw from react-native, so it takes `style` and
                    explicit colour props — a className here would be silently
                    dropped, and its stock Android green is off-palette. */}
                <Switch
                  value={wifiOnly}
                  onValueChange={(v) => void setWifiOnly(v)}
                  trackColor={{ false: tokens.input, true: withAlpha(tokens.primary, 0.45) }}
                  thumbColor={wifiOnly ? tokens.primary : tokens['muted-foreground']}
                  ios_backgroundColor={tokens.muted}
                  accessibilityLabel="Download on Wi-Fi only"
                />
              </View>
            </GroupRow>
          </Group>

          <TranscriptionQueueSection />

          <AboutSection />
        </ScrollView>
        <EdgeFade height={20} />
      </View>
    </View>
  );
}

/**
 * v0.26 (ADR-0041) — the queue's other entry point.
 *
 * Sits directly under the Voice memo models block because it is about the same
 * subject: those two downloads are what does the work, and this is the work waiting
 * for them. The count is here rather than only on the Stream's dot so that a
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
  // quietly not finishing, which is the exact bug this phase fixed. v0.30.4: it is
  // now the ONLY footnote on the screen, because it is the only one reporting a
  // problem rather than describing normal behaviour.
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
      label="Transcription"
      footnote={background ? undefined : "This build can't transcribe in the background. Keep the app open while memos transcribe."}
      className="mb-6"
    >
      {access === 'granted' ? null : (
        <GroupRow>
          <View className="flex-row items-center justify-between">
            <View className="flex-1 pr-3">
              <Text variant="body" className="font-medium">Notifications are off</Text>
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
      <LinkRow
        label="Queue"
        value={
          counts.pending + counts.failed === 0
            ? 'Nothing waiting'
            : `${counts.pending} waiting${counts.failed > 0 ? `, ${counts.failed} failed` : ''}`
        }
        onPress={() => router.push('/transcription-queue')}
        accessibilityLabel="Open the transcription queue"
      />
    </Group>
  );
}

// ADR-0018: manual update check against the latest GitHub release (a new APK).
function AboutSection() {
  const router = useRouter();
  const [checking, setChecking] = useState(false);
  const version = Constants.expoConfig?.version ?? '0.0.0';

  return (
    <Group label="About" className="mb-5">
      <GroupRow>
        <View className="flex-row items-center justify-between">
          <Text variant="body" className="flex-1 pr-3 font-medium">
            Tesseract {version}
          </Text>
          <Button
            label={checking ? 'Checking…' : 'Check for updates'}
            size="sm"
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
      {/* v0.21.2's pipeline timings, which used to be a whole section of this
          screen: a developer readout (tokens per second, load vs compute) that
          nobody configuring the app needs to scroll past. */}
      <LinkRow label="Diagnostics" onPress={() => router.push('/diagnostics')} />
    </Group>
  );
}
