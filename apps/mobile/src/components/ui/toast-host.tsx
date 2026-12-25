import { useSyncExternalStore } from 'react';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { View } from '@/tw';
import { useTokens } from '@/hooks/use-tokens';
import { currentToast, subscribeToast } from '@/lib/toast';
import { RADIUS } from './surface';
import { Text } from './text';

/** Draws `showToast`'s message on iOS, which has no toast of its own. Under the Dynamic Island,
 *  not at the bottom, so neither the keyboard nor the composer covers it. Never takes a touch.
 *  On Android `currentToast` is always null and this renders nothing. */
export function ToastHost() {
  const message = useSyncExternalStore(subscribeToast, currentToast, currentToast);
  const insets = useSafeAreaInsets();
  const tokens = useTokens();
  if (message === null) return null;
  return (
    <View pointerEvents="none" className="absolute left-0 right-0 items-center px-5" style={{ top: insets.top + 8 }}>
      <View
        className="bg-surface-floating px-4 py-3"
        style={{ borderRadius: RADIUS.md, borderWidth: 1, borderColor: tokens.border }}
      >
        <Text variant="body" className="text-center" accessibilityLiveRegion="polite">
          {message}
        </Text>
      </View>
    </View>
  );
}
