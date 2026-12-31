import { Ionicons } from '@expo/vector-icons';
import { Image } from 'expo-image';

import { View } from '@/tw';
import { SyncSymbol } from '@/components/shell/sync-symbol';
import { Text } from '@/components/ui/text';
import { useTokens } from '@/hooks/use-tokens';
import { initialOf, profilePictureUri, useProfile } from '@/lib/profile';
import type { SyncHealth } from '@/lib/sync-state';

/** The user's picture, else the first letter of their name, else a person. */
export function ProfileFace({ size, plain = false }: {
  size: number;
  /** On the floating bar the empty face takes the bar's own colour, like the search circle beside it. */
  plain?: boolean;
}) {
  const tokens = useTokens();
  const profile = useProfile();
  const uri = profilePictureUri(profile);
  const initial = initialOf(profile.name);
  const empty = !uri && !initial;
  return (
    <View
      className="items-center justify-center overflow-hidden"
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        backgroundColor: empty && plain ? tokens['surface-floating'] : tokens['accent-soft'],
      }}
    >
      {uri ? (
        <Image source={{ uri }} style={{ width: size, height: size }} contentFit="cover" />
      ) : initial ? (
        <Text
          allowFontScaling={false}
          className="font-semibold text-accent-text"
          style={{ fontSize: Math.round(size * 0.38), lineHeight: Math.round(size * 0.52) }}
        >
          {initial}
        </Text>
      ) : (
        <Ionicons name="person-outline" size={Math.round(size * 0.46)} color={plain ? tokens.foreground : tokens['accent-text']} />
      )}
    </View>
  );
}

/** How the sync stands, on the corner of the face, cut out of the ground behind it. */
export function SyncBadge({ health }: { health: SyncHealth }) {
  const ground = useTokens().background;
  const calm = health === 'ok' || health === 'pending';
  return (
    <View
      pointerEvents="none"
      className="absolute items-center justify-center rounded-full"
      style={{ right: calm ? -2 : -5, bottom: calm ? -2 : -5, padding: 2, backgroundColor: ground }}
    >
      <SyncSymbol health={health} ground={ground} />
    </View>
  );
}
