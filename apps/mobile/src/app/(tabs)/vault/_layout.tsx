import { useQueryClient } from '@tanstack/react-query';
import { Tabs, useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { View } from '@/tw';
import { BottomFade } from '@/components/shell/frame';
import { ViewsButton, ViewsMenu } from '@/components/shell/views-menu';
import { refreshLocalLists } from '@/hooks/use-refresh-local-lists';

// v0.45.1: the Vault's views are real routes in a navigator with no bar of its own, so each keeps
// what a tab gave it: it stays mounted, refreshes on focus (v0.31.17), and the Timeline clears its
// filter on leaving. `backBehavior="none"`: Back leaves the Vault for Home, whatever view is open.
export default function VaultLayout() {
  const qc = useQueryClient();
  const insets = useSafeAreaInsets();
  const [open, setOpen] = useState(false);
  const show = useCallback(() => setOpen(true), []);
  const close = useCallback(() => setOpen(false), []);
  // The section bar is over this menu, so another section can be opened with it still up. Left open, it
  // would take Back there.
  useFocusEffect(useCallback(() => close, [close]));

  return (
    <View className="flex-1 bg-background">
      <Tabs
        backBehavior="none"
        screenOptions={{ headerShown: false }}
        screenListeners={{ focus: () => refreshLocalLists(qc) }}
        tabBar={() => null}
      />
      <BottomFade />
      {open ? (
        <ViewsMenu onClose={close} />
      ) : (
        <View className="absolute" style={{ left: 16, bottom: insets.bottom + 16 }}>
          <ViewsButton open={false} onPress={show} />
        </View>
      )}
    </View>
  );
}
