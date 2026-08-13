import { useEffect, useState, useSyncExternalStore } from 'react';
import { Switch } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Constants from 'expo-constants';

import { View, Text, Pressable, ScrollView } from '@/tw';
import { useIconMuted } from '@/components/ui/primitives';
import { useTokens } from '@/hooks/use-tokens';
import { useModels, type ModelStatus } from '@/hooks/useModels';
import { formatMs, formatTimingLine, memoTotalMs } from '@/ai/pipelineTimings';
import { clearTimings, getTimings, hydrateTimings, subscribeTimings } from '@/ai/timingLog';
import { useThemePreference, type ThemePreference } from '@/lib/theme-preference';
import { checkForUpdatesManual } from '@/lib/updates';

function formatBytes(bytes: number): string {
  if (bytes <= 0) return '0 MB';
  return `${(bytes / 1e6).toFixed(0)} MB`;
}

// v0.15.1: desktop parity — Settings.tsx's AppearanceSection (light/dark/system
// ToggleGroup). No ToggleGroup primitive exists on mobile and one isn't worth
// vendoring for a single use, so this is the same Pressable+Text pill idiom as
// ModelRow's buttons above (bg-primary selected / bg-muted idle). Wired
// straight to useThemePreference() — persistence, Appearance.setColorScheme,
// and OS-follow are all already handled inside that hook.
const APPEARANCE_OPTIONS: { value: ThemePreference; label: string; icon: 'phone-portrait-outline' | 'sunny-outline' | 'moon-outline' }[] = [
  { value: 'system', label: 'System', icon: 'phone-portrait-outline' },
  { value: 'light', label: 'Light', icon: 'sunny-outline' },
  { value: 'dark', label: 'Dark', icon: 'moon-outline' },
];

function AppearanceSection() {
  const { preference, setPreference } = useThemePreference();
  const tokens = useTokens();
  const iconMuted = useIconMuted();

  return (
    <>
      <Text className="text-foreground font-semibold mt-4 mb-1">Appearance</Text>
      <Text className="text-muted-foreground text-xs mb-2">
        Theme for the whole app. System follows the phone&apos;s light/dark setting.
      </Text>
      <View className="flex-row gap-3 mb-4">
        {APPEARANCE_OPTIONS.map((opt) => {
          const selected = preference === opt.value;
          return (
            <Pressable
              key={opt.value}
              onPress={() => setPreference(opt.value)}
              accessibilityRole="button"
              accessibilityState={{ selected }}
              className={`flex-row items-center gap-1.5 rounded-full px-3 py-1.5 ${selected ? 'bg-primary' : 'bg-muted'}`}
            >
              <Ionicons name={opt.icon} size={14} color={selected ? tokens['primary-foreground'] : iconMuted} />
              <Text className={`text-sm ${selected ? 'text-primary-foreground' : 'text-foreground'}`}>{opt.label}</Text>
            </Pressable>
          );
        })}
      </View>
    </>
  );
}

// v0.12 D1/D2/§5.1: mirrors desktop's v0.5 model-management Settings section (one
// download button per slot) with the mobile-specific Wi-Fi-only-by-default toggle
// (IMPLEMENTATION_PLAN §v0.5 note). Reached from the Capture Stream's voice-memo
// bubble ("Tap to set up transcription", D8) or directly via /settings.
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
  return (
    <View className="border-b border-border py-4">
      <Text className="text-foreground font-medium">{label}</Text>
      <Text className="text-muted-foreground text-xs mt-0.5">
        {status.downloaded
          ? `Installed — ${formatBytes(status.sizeBytes)}`
          : status.downloading
            ? `Downloading… ${Math.round(status.fraction * 100)}%`
            : `Not installed — ~${formatBytes(status.descriptor.approxBytes)}`}
      </Text>
      {status.error && <Text className="text-destructive text-xs mt-1">{status.error}</Text>}
      <View className="flex-row gap-3 mt-2">
        {!status.downloaded && !status.downloading && (
          <Pressable onPress={() => onInstall()} className="bg-primary rounded-full px-3 py-1.5">
            <Text className="text-primary-foreground text-sm">Download</Text>
          </Pressable>
        )}
        {!status.downloaded && !status.downloading && status.error?.includes('Wi-Fi') && (
          <Pressable onPress={() => onInstall(true)} className="bg-muted rounded-full px-3 py-1.5">
            <Text className="text-foreground text-sm">Download anyway</Text>
          </Pressable>
        )}
        {status.downloading && (
          <Pressable onPress={onAbort} className="bg-muted rounded-full px-3 py-1.5">
            <Text className="text-foreground text-sm">Abort</Text>
          </Pressable>
        )}
        {status.downloaded && (
          <Pressable onPress={onRemove} className="bg-muted rounded-full px-3 py-1.5">
            <Text className="text-foreground text-sm">Delete</Text>
          </Pressable>
        )}
      </View>
    </View>
  );
}

export default function SettingsScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const iconMuted = useIconMuted();
  const { models, install, abort, remove, wifiOnly, setWifiOnly } = useModels();

  return (
    <ScrollView className="flex-1 bg-background">
      <View
        className="flex-row items-center px-4 pb-3 border-b border-border"
        style={{ paddingTop: insets.top + 12 }}
      >
        <Pressable onPress={() => router.back()} className="mr-3" accessibilityLabel="Back" hitSlop={10}>
          <Ionicons name="arrow-back" size={22} color={iconMuted} />
        </Pressable>
        <Text className="text-foreground text-lg font-semibold">Settings</Text>
      </View>

      <View className="px-4">
        <AppearanceSection />

        <Text className="text-foreground font-semibold mt-6 mb-1">Voice memo models</Text>
        <Text className="text-muted-foreground text-xs mb-2">
          On-device transcription and drafting (v0.12) — both run locally, nothing leaves the phone.
        </Text>
        {models.map((status) => (
          <ModelRow
            key={status.descriptor.key}
            status={status}
            onInstall={(allowCellular) => install(status.descriptor.key as 'whisperTurbo' | 'qwen3', allowCellular)}
            onAbort={() => abort(status.descriptor.key as 'whisperTurbo' | 'qwen3')}
            onRemove={() => remove(status.descriptor.key as 'whisperTurbo' | 'qwen3')}
          />
        ))}

        <View className="flex-row items-center justify-between py-4">
          <View className="flex-1 pr-3">
            <Text className="text-foreground font-medium">Wi-Fi-only downloads</Text>
            <Text className="text-muted-foreground text-xs mt-0.5">
              These models are 500MB-2GB — off allows cellular by default.
            </Text>
          </View>
          <Switch value={wifiOnly} onValueChange={(v) => void setWifiOnly(v)} />
        </View>

        <PipelineTimingsSection />

        <Text className="text-foreground font-semibold mt-6 mb-1">About</Text>
        <UpdatesRow />
      </View>
    </ScrollView>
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
    <View>
      <Text className="text-foreground font-semibold mt-6 mb-1">Pipeline timings</Text>
      <Text className="text-muted-foreground text-xs mb-2">
        How long each step of the last few voice memos took. Load is the model file
        becoming a usable context; compute is the inference itself.
      </Text>

      {timings.length === 0 ? (
        <Text className="text-muted-foreground text-xs py-3">
          Nothing recorded yet — transcribe a voice memo.
        </Text>
      ) : (
        <>
          <Text className="text-foreground text-sm mb-2">
            Last memo, both steps: {formatMs(latestTotal)}
          </Text>
          {timings.map((t) => (
            <View key={`${t.memoId}-${t.step}-${t.finishedAt}`} className="py-1.5 border-b border-border">
              <Text className="text-muted-foreground text-xs">{formatTimingLine(t)}</Text>
            </View>
          ))}
          <Pressable onPress={clearTimings} className="self-start bg-muted rounded-full px-3 py-1.5 mt-3">
            <Text className="text-foreground text-sm">Clear timings</Text>
          </Pressable>
        </>
      )}
    </View>
  );
}

// ADR-0018: manual update check — GitHub release (new APK) first, then OTA patch.
function UpdatesRow() {
  const [checking, setChecking] = useState(false);
  const version = Constants.expoConfig?.version ?? '0.0.0';
  return (
    <View className="flex-row items-center justify-between py-4">
      <View className="flex-1 pr-3">
        <Text className="text-foreground font-medium">Tesseract v{version}</Text>
        <Text className="text-muted-foreground text-xs mt-0.5">
          Updates install over the current app — no need to reinstall for most releases.
        </Text>
      </View>
      <Pressable
        disabled={checking}
        onPress={async () => {
          setChecking(true);
          try {
            await checkForUpdatesManual();
          } finally {
            setChecking(false);
          }
        }}
        className="bg-muted rounded-full px-3 py-1.5"
      >
        <Text className="text-foreground text-sm">{checking ? 'Checking…' : 'Check for updates'}</Text>
      </Pressable>
    </View>
  );
}
