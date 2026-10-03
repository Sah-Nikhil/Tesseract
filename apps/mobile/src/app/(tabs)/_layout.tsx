import { Tabs } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';

import { TabPlate, TAB_BAR_HEIGHT } from '@/components/ui/tab-plate';
import { refreshLocalLists, useRefreshAfterSync } from '@/hooks/use-refresh-local-lists';

// The bar itself is `components/ui/tab-plate.tsx` (v0.24, ADR-0036) — a
// full-width opaque plate carrying an inset pill with a spring indicator. Read
// that file's header before changing anything here: the plate's opacity and its
// unchanged 58px height are what keep every screen's bottom padding and the
// Stream's `keyboardVerticalOffset={0}` algebra valid.

// Re-exported (v0.18.2) rather than inlined so a screen reasoning about the chrome
// beneath it doesn't have to reach for `useBottomTabBarHeight()` — that would mean
// importing @react-navigation/bottom-tabs directly (not a declared dependency here;
// it arrives transitively through expo-router, and bun's flattened layout makes
// that a fragile thing to reach for).
//
// v0.19.2: the Stream no longer reads it. It was being passed as that screen's
// `keyboardVerticalOffset`, which is exactly the surplus that showed up as a black
// band under the composer — see the algebra in `(tabs)/index.tsx`.
export { TAB_BAR_HEIGHT };

// v0.10 D9: Stream is the capture-first default; Search/Timeline stay separate,
// non-chat surfaces on mobile (ADR-0007/CONTEXT.md verbatim). No Canvas tab — no
// roadmap phase puts the spatial canvas on the phone.
//
// `tabBarHideOnKeyboard` is deliberately NOT set — see tab-plate.tsx's header.
export default function TabLayout() {
  const qc = useQueryClient();
  // v0.31.17: the tab screens stay mounted and read the database once, so a sync run
  // ending and a tab coming into focus are what read it again (`lib/local-refresh.ts`).
  // Here, not per screen, because the navigator outlives every screen pushed over it.
  useRefreshAfterSync();
  return (
    <Tabs
      screenOptions={{ headerShown: false }}
      screenListeners={{ focus: () => refreshLocalLists(qc) }}
      tabBar={(props) => <TabPlate {...props} />}
    >
      <Tabs.Screen name="index" options={{ title: 'Stream' }} />
      <Tabs.Screen name="notes" options={{ title: 'Notes' }} />
      <Tabs.Screen name="browse" options={{ title: 'Browse' }} />
      <Tabs.Screen name="timeline" options={{ title: 'Timeline' }} />
      <Tabs.Screen name="search" options={{ title: 'Search' }} />
    </Tabs>
  );
}
