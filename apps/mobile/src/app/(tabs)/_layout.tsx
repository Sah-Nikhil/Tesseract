import { Ionicons } from '@expo/vector-icons';
import { Tabs } from 'expo-router';
import type { ColorValue } from 'react-native';
import { Pressable } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useCSSVariable } from '@/tw';

// The tab bar's own height, excluding the bottom safe-area inset added below.
// Exported (v0.18.2) rather than inlined so a screen that needs to reason about the
// chrome beneath it doesn't have to reach for `useBottomTabBarHeight()` — that would
// mean importing @react-navigation/bottom-tabs directly (not a declared dependency
// here; it arrives transitively through expo-router, and bun's flattened layout
// makes that a fragile thing to reach for).
//
// v0.19.2: the Stream no longer reads it. It was being passed as that screen's
// `keyboardVerticalOffset`, which is exactly the surplus that showed up as a black
// band under the composer — see the algebra in `(tabs)/index.tsx`.
export const TAB_BAR_HEIGHT = 58;
const TAB_ICON_SIZE = 24;

type IoniconName = React.ComponentProps<typeof Ionicons>['name'];

/** Filled icon when focused, outline when not — same idiom as Diktafone's tab bar. */
function tabIcon(base: string) {
  // Named function expression (not an arrow) so it has a display name —
  // eslint's react/display-name otherwise flags the anonymous component
  // returned here.
  return function TabIcon({ focused, color }: { focused: boolean; color: ColorValue }) {
    return (
      <Ionicons
        name={(focused ? base : `${base}-outline`) as IoniconName}
        size={TAB_ICON_SIZE}
        color={color}
      />
    );
  };
}

// v0.10 D9: Stream is the capture-first default; Search/Timeline stay separate,
// non-chat surfaces on mobile (ADR-0007/CONTEXT.md verbatim). No Canvas tab — no
// roadmap phase puts the spatial canvas on the phone.
export default function TabLayout() {
  const insets = useSafeAreaInsets();
  const bg = useCSSVariable('--background');
  const active = useCSSVariable('--foreground');
  const inactive = useCSSVariable('--muted-foreground');

  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: active,
        tabBarInactiveTintColor: inactive,
        tabBarStyle: {
          backgroundColor: bg,
          borderTopWidth: 0,
          height: TAB_BAR_HEIGHT + insets.bottom,
          paddingTop: 8,
          paddingBottom: insets.bottom,
          shadowColor: '#000',
          shadowOffset: { width: 0, height: -3 },
          shadowOpacity: 0.08,
          shadowRadius: 6,
          elevation: 8,
        },
        tabBarLabelStyle: { fontSize: 11, fontWeight: '500', marginTop: 2 },
        tabBarItemStyle: { paddingVertical: 4 },
        tabBarButton: (props) => (
          <Pressable {...(props as React.ComponentProps<typeof Pressable>)} android_ripple={null} />
        ),
      }}
    >
      <Tabs.Screen name="index" options={{ title: 'Stream', tabBarIcon: tabIcon('chatbubble-ellipses') }} />
      <Tabs.Screen name="notes" options={{ title: 'Notes', tabBarIcon: tabIcon('document-text') }} />
      <Tabs.Screen name="browse" options={{ title: 'Browse', tabBarIcon: tabIcon('folder') }} />
      <Tabs.Screen name="timeline" options={{ title: 'Timeline', tabBarIcon: tabIcon('time') }} />
      <Tabs.Screen name="search" options={{ title: 'Search', tabBarIcon: tabIcon('search') }} />
    </Tabs>
  );
}
