import { Ionicons } from '@expo/vector-icons';
import type React from 'react';
import { ActivityIndicator } from 'react-native';

import type { SyncState } from '@/lib/sync-state';
import { Pressable, Text, View } from '@/tw';
import { Image } from '@/tw/image';
import { useTokens } from '@/hooks/use-tokens';
import { useIconMuted, type IoniconName } from './primitives';

// RN port of shadcn/ui's chat Attachment — image thumbnail or icon+metadata
// file card, with the upload state rendered as an overlay veil. The state comes
// from the sync engine's `needs_push` flags (lib/sync-state.ts), which is what
// makes this the one place a photo's mobile→desktop progress is visible.

const THUMB_W = 200;
const THUMB_H = 150;

function stateLabel(state: SyncState): string | null {
  switch (state) {
    case 'pending':
      return 'Waiting for desktop…';
    case 'uploading':
      return 'Uploading…';
    case 'synced':
      return null;
  }
}

/** Translucent veil over a thumbnail while its binary hasn't reached the
 * desktop. `overlay` token (same one desktop's modals use) keeps the photo
 * legible underneath. */
function UploadVeil({ state }: { state: SyncState }) {
  const label = stateLabel(state);
  const tokens = useTokens();
  if (!label) return null;
  return (
    <View className="absolute inset-0 items-center justify-center gap-1.5 rounded-lg bg-overlay">
      {/* v0.24: was a literal `#ffffff` and a `text-white` class — the last two
          off-palette colors in the app. `--tint-foreground` is the right token:
          it is near-white in BOTH themes on purpose, for exactly this case of a
          glyph sitting on a mid-dark ground that does not flip with the theme. */}
      <ActivityIndicator size="small" color={tokens['tint-foreground']} />
      <Text className="text-xs" style={{ color: tokens['tint-foreground'] }}>
        {label}
      </Text>
    </View>
  );
}

export function Attachment({
  imageUri,
  icon = 'document-outline',
  title,
  subtitle,
  syncState = 'synced',
  onPress,
  accessibilityLabel,
}: {
  /** Image mode when set; icon+metadata file-card mode otherwise. */
  imageUri?: string | null;
  icon?: IoniconName;
  title?: string;
  subtitle?: string;
  syncState?: SyncState;
  onPress?: () => void;
  accessibilityLabel?: string;
}) {
  const iconMuted = useIconMuted();

  let body: React.JSX.Element;
  if (imageUri) {
    body = (
      <View style={{ width: THUMB_W, height: THUMB_H }}>
        <Image
          source={{ uri: imageUri }}
          style={{ width: THUMB_W, height: THUMB_H, borderRadius: 8 }}
          contentFit="cover"
        />
        <UploadVeil state={syncState} />
      </View>
    );
  } else if (imageUri === null) {
    // Image object whose file isn't on this device's disk (yet): captured here
    // and stuck pre-upload, or desktop-side and still downloading.
    const label = stateLabel(syncState) ?? 'Photo (downloading…)';
    body = (
      <View
        className="rounded-lg bg-muted items-center justify-center gap-1.5"
        style={{ width: THUMB_W, height: THUMB_H }}
      >
        <Ionicons name="image-outline" size={24} color={iconMuted} />
        <Text className="text-muted-foreground text-xs">{label}</Text>
      </View>
    );
  } else {
    // File card: icon + metadata (voice memos, future file types).
    body = (
      <View className="flex-row items-center gap-2.5 rounded-lg bg-muted px-3 py-2.5" style={{ minWidth: 160 }}>
        <Ionicons name={icon} size={20} color={iconMuted} />
        <View className="flex-1">
          {title ? <Text className="text-foreground text-sm font-medium" numberOfLines={1}>{title}</Text> : null}
          {(subtitle ?? stateLabel(syncState)) ? (
            <Text className="text-muted-foreground text-xs" numberOfLines={1}>
              {subtitle ?? stateLabel(syncState)}
            </Text>
          ) : null}
        </View>
      </View>
    );
  }

  if (onPress) {
    return (
      <Pressable onPress={onPress} accessibilityLabel={accessibilityLabel}>
        {body}
      </Pressable>
    );
  }
  return body;
}
