import { Switch } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { View, Text, Pressable, ScrollView } from '@/tw';
import { useIconMuted } from '@/components/ui/primitives';
import { useModels, type ModelStatus } from '@/hooks/useModels';

function formatBytes(bytes: number): string {
  if (bytes <= 0) return '0 MB';
  return `${(bytes / 1e6).toFixed(0)} MB`;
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
        <Text className="text-foreground font-semibold mt-4 mb-1">Voice memo models</Text>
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
      </View>
    </ScrollView>
  );
}
