import { useState } from 'react';
import { Platform, Switch } from 'react-native';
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
import { useAiSetup } from '@/hooks/useModels';
import { artifactRole, PHONE_ARTIFACTS, phoneArtifact } from '@/ai/setup/artifacts';
import { queueManualDownload } from '@/ai/setup/installer';
import { artifactLabel } from '@/ai/setup/resolver';
import { formatBytes } from '@/ai/setup/statusView';
import { useThemePreference, type ThemePreference } from '@/lib/theme-preference';
import {
  PENDING_MODE_NOTE,
  TRANSCRIPTION_MODE_OPTIONS,
  transcriptionModeHint,
} from '@/lib/transcription-mode';
import { transcriptionModeStore, useTranscriptionMode } from '@/lib/transcription-mode-store';
import { pushHindiScript, pushPartialAcceptAfter, pushTranscriptionMode } from '@/api/client';
import { hindiScriptStore, useHindiScript } from '@/lib/hindi-script-store';
import { partialAcceptStore, usePartialAcceptAfter } from '@/lib/partial-accept-store';
import {
  FORGET_SPELLING_ACTION,
  HINDI_SCRIPT_OPTIONS,
  hindiScriptHint,
  LEARNED_SPELLINGS_EMPTY,
  LEARNED_SPELLINGS_HINT,
  LEARNED_SPELLINGS_LABEL,
  PARTIAL_ACCEPT_AFTER_OPTIONS,
  type PartialAcceptAfter,
} from '@tesseract/shared';
import { checkForUpdatesManual } from '@/lib/updates';
import { getDb } from '@/db';
import { countPipelineQueue, forgetSpelling, listLearnedSpellings } from '@/db/queries';
import { runSync } from '@/api/sync';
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
  notificationAccess,
  openAppNotificationSettings,
  requestNotificationAccess,
} from '@/lib/notifications';

// v0.30.4 (settings declutter): every footnote on this screen is gone except the one
// that reports a problem (a build that cannot transcribe in the background), and the
// developer telemetry that used to sit between the queue and About moved to its own
// screen behind a Diagnostics row.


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

/** An iPhone runs no speech model (`modeForPlatform`): the desktop transcribes its memos, so
 *  the choice, the models and the downloads are not shown there. */
const DESKTOP_ONLY = Platform.OS === 'ios';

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

  if (DESKTOP_ONLY) {
    return (
      <GroupRow>
        <Text variant="body" className="font-medium">Transcribed by the desktop</Text>
        <Text variant="caption" className="mt-0.5">
          Memos recorded on this iPhone are transcribed once the desktop is reached.
        </Text>
      </GroupRow>
    );
  }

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
          void transcriptionModeStore.choose(next).then(pushTranscriptionMode);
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

// v0.37 (ADR-0058, 2026-12-08): when an incomplete transcript (the engine stopped early) is
// kept as it is if nobody chooses "Transcribe again" or "Keep this text". One Vault-level value,
// the desktop's, mirrored here like the mode: a change on either side reaches the other.
function KeepIncompleteRow() {
  const { value, pending } = usePartialAcceptAfter();
  return (
    <GroupRow>
      <Text variant="body" className="font-medium">Keep incomplete transcripts after</Text>
      <Text variant="caption" className="mb-2.5 mt-0.5">
        If nobody transcribes it again or keeps it, it is titled as it is.
      </Text>
      <Segmented
        options={PARTIAL_ACCEPT_AFTER_SHORT_OPTIONS}
        value={value}
        onChange={(next) => {
          void partialAcceptStore.choose(next).then(pushPartialAcceptAfter);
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

// v0.37.1 (ADR-0060, 2026-12-10): the script Hindi transcripts are shown in — Latin by default,
// Devanagari on request. One Vault-level value, the desktop's, mirrored here like the mode. A
// change rewrites every Hindi memo nobody edited, on this phone at once
// (`useHindiScriptRederive`) and on the desktop when it hears of it.
function HindiScriptRow() {
  const { value, pending } = useHindiScript();
  return (
    <GroupRow>
      <Text variant="body" className="font-medium">Hindi transcripts in</Text>
      <Text variant="caption" className="mb-2.5 mt-0.5">
        {hindiScriptHint(value)}
      </Text>
      <Segmented
        options={HINDI_SCRIPT_OPTIONS}
        value={value}
        onChange={(next) => {
          void hindiScriptStore.choose(next).then(pushHindiScript);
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

// v0.37.1 round 6 (ADR-0060, 2026-12-13): the spellings the user said yes to, each deletable.
// A delete syncs (a tombstone, newest wins per word) and changes no memo already written.
function LearnedSpellingsRow() {
  const spellings = useQuery({ queryKey: ['learned-spellings'], queryFn: async () => listLearnedSpellings(await getDb()) });
  const forget = async (word: string) => {
    await forgetSpelling(await getDb(), word);
    void spellings.refetch();
    void runSync().catch(() => {});
  };
  const rows = spellings.data ?? [];
  return (
    <GroupRow>
      <Text variant="body" className="font-medium">{LEARNED_SPELLINGS_LABEL}</Text>
      <Text variant="caption" className="mb-2.5 mt-0.5">
        {LEARNED_SPELLINGS_HINT}
      </Text>
      {rows.length === 0 ? <Text variant="caption">{LEARNED_SPELLINGS_EMPTY}</Text> : null}
      {rows.map((s) => (
        <View key={s.word} className="flex-row items-center justify-between py-1">
          <Text variant="body" selectable>{`${s.word} → ${s.latin}`}</Text>
          <Button label={FORGET_SPELLING_ACTION} variant="ghost" size="sm" onPress={() => void forget(s.word)} />
        </View>
      ))}
    </GroupRow>
  );
}

/** The five values with labels short enough for one segmented row on a phone. */
const PARTIAL_ACCEPT_AFTER_SHORT_OPTIONS: { value: PartialAcceptAfter; label: string }[] = PARTIAL_ACCEPT_AFTER_OPTIONS.map(
  (o) => ({ value: o.value, label: o.value === 'never' ? 'Never' : o.value }),
);

/**
 * One-tap AI setup: a model file on this phone, or the title model to download by hand.
 *
 * The transcription model is chosen by setup (the row above); these rows only report what is
 * on disk and let the user reclaim space. The model in use, a model on trial and the fallback
 * cannot be deleted here (`removeInstalledModel` refuses them), so a queued memo is never
 * stranded. The title model keeps its manual Download: setup queues it only when a recorded
 * run shows it fits the phone.
 */
function ModelFileRow({
  id,
  role,
  installed,
  inUse,
  queued,
  onDownload,
  onRemove,
}: {
  id: string;
  role: 'speech' | 'titles';
  installed: boolean;
  inUse: 'active' | 'trial' | 'fallback' | null;
  queued: boolean;
  onDownload: () => void;
  onRemove: () => void;
}) {
  const tokens = useTokens();
  const artifact = phoneArtifact(id);
  const label = role === 'speech' ? 'Transcription' : 'Titles & summaries';
  const size = artifact ? formatBytes(artifact.bytes) : '';
  const state =
    inUse === 'active'
      ? 'In use'
      : inUse === 'trial'
        ? 'Next memo'
        : inUse === 'fallback'
          ? 'Fallback'
          : installed
            ? role === 'titles'
              ? 'Installed'
              : 'Not in use'
            : queued
              ? 'Queued'
              : null;
  return (
    <GroupRow>
      <View className="flex-row items-center gap-3">
        <View className="flex-1">
          <Text variant="body" className="font-medium">{label}</Text>
          <Text variant="caption" className="mt-0.5">
            {state ? (
              <Text variant="caption" style={{ color: inUse ? tokens.success : undefined }}>
                {state} ·{' '}
              </Text>
            ) : null}
            {[artifactLabel(id), size].filter(Boolean).join(' · ')}
          </Text>
        </View>
        {installed && !inUse ? (
          <Button
            label="Delete"
            size="sm"
            variant="ghost"
            onPress={onRemove}
            accessibilityLabel={`Delete the ${artifactLabel(id)} model`}
          />
        ) : !installed && role === 'titles' && !queued ? (
          <Button label="Download" icon="cloud-download-outline" size="sm" onPress={onDownload} />
        ) : null}
      </View>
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
  const setup = useAiSetup();
  const { wifiOnly, setWifiOnly } = setup;
  const slots = setup.state.speech;
  const modelRows = PHONE_ARTIFACTS.flatMap((a) => {
    const role = artifactRole(a.id);
    if (!role) return [];
    const installed = setup.readiness.installed.includes(a.id);
    const inUse: 'active' | 'trial' | 'fallback' | null =
      role !== 'speech'
        ? null
        : a.id === setup.readiness.speechId
          ? setup.readiness.speechTrial
            ? 'trial'
            : 'active'
          : a.id === slots.previousId || a.id === slots.activeId
            ? 'fallback'
            : null;
    const queued = setup.state.jobs.some((j) => j.artifactId === a.id);
    // Speech files appear only when present; the title model always has a row.
    if (role === 'speech' && !installed) return [];
    return [{ id: a.id, role, installed, inUse, queued }];
  });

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
            {/* v0.37: when an incomplete transcript is kept as it is (Vault-level). */}
            <KeepIncompleteRow />
            {/* v0.37.1: the script Hindi transcripts are shown in (Vault-level). */}
            <HindiScriptRow />
            {/* v0.37.1 round 6: the spellings learned from corrections, deletable. */}
            <LearnedSpellingsRow />
            {/* One-tap AI setup: the slider, the device check and the install queue. */}
            {DESKTOP_ONLY ? null : <LinkRow
              label="Offline transcription"
              value={setup.status.headline.length > 28 ? undefined : setup.status.headline}
              onPress={() => router.push('/ai-setup')}
            />}
            {DESKTOP_ONLY ? null : modelRows.map((row) => (
              <ModelFileRow
                key={row.id}
                {...row}
                onDownload={() => queueManualDownload(row.id)}
                onRemove={() => void setup.remove(row.id)}
              />
            ))}

            {DESKTOP_ONLY ? null : <GroupRow>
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
            </GroupRow>}
          </Group>

          {DESKTOP_ONLY ? null : <TranscriptionQueueSection />}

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
          {/* Updates are APKs; an iPhone build comes from Xcode. */}
          {Platform.OS === 'ios' ? null : <Button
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
          />}
        </View>
      </GroupRow>
      {/* v0.21.2's pipeline timings, which used to be a whole section of this
          screen: a developer readout (tokens per second, load vs compute) that
          nobody configuring the app needs to scroll past. */}
      <LinkRow label="Diagnostics" onPress={() => router.push('/diagnostics')} />
      {/* v0.37: licences, credits and citations of the downloadable models and shipped word lists
          (MODEL_NOTICES); "Licences" since v0.37.1, as most entries are not models. */}
      <LinkRow label="Licences" onPress={() => router.push('/model-notices')} />
    </Group>
  );
}
