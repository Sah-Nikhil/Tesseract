import { useQueryClient } from '@tanstack/react-query';
import { Tabs, usePathname } from 'expo-router';
import { useCallback, useState } from 'react';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { View } from '@/tw';
import { ViewsButton, ViewsMenu } from '@/components/shell/views-menu';
import { VaultViewsContext } from '@/components/shell/vault-views';
import { refreshLocalLists } from '@/hooks/use-refresh-local-lists';
import { viewForPath } from '@/lib/sections';

// v0.45.1: the Vault's views are real routes in a navigator with no bar of its own, so each keeps
// what a tab gave it: it stays mounted, refreshes on focus (v0.31.17), and the Timeline clears its
// filter on leaving. `backBehavior="none"`: Back leaves the Vault for Home, whatever view is open.
export default function VaultLayout() {
  const qc = useQueryClient();
  const insets = useSafeAreaInsets();
  const [open, setOpen] = useState(false);
  const show = useCallback(() => setOpen(true), []);
  const close = useCallback(() => setOpen(false), []);
  const onStream = viewForPath(usePathname()).segment === 'stream';

  return (
    <VaultViewsContext.Provider value={show}>
      <View className="flex-1 bg-background">
        <Tabs
          backBehavior="none"
          screenOptions={{ headerShown: false }}
          screenListeners={{ focus: () => refreshLocalLists(qc) }}
          tabBar={() => null}
        />
        {onStream || open ? null : (
          <View className="absolute" style={{ left: 16, bottom: insets.bottom + 16 }}>
            <ViewsButton open={false} onPress={show} />
          </View>
        )}
        {open ? <ViewsMenu onClose={close} /> : null}
      </View>
    </VaultViewsContext.Provider>
  );
}
