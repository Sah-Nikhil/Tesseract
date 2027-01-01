import { useQueryClient } from '@tanstack/react-query';
import { TopTabs } from 'expo-router/js-top-tabs';

import { SectionBar, type SectionBarProps } from '@/components/shell/section-bar';
import { refreshLocalLists, useRefreshAfterSync } from '@/hooks/use-refresh-local-lists';
import { SECTIONS } from '@/lib/sections';

// v0.45.1: three sections side by side, Vault · Home · Chat, changed by the pill at the top or by a
// swipe. They replace the five bottom tabs of v0.10 D9; Notes, Browse, Timeline and the Stream are
// the Vault's views now, and Search is a screen of its own.
//
// - `tabBarPosition="bottom"` only decides the drawing order: the bar is placed at the top by its own
//   style, and has to come after the pager to be over it (`section-bar.tsx` says why it floats).
// - `animationEnabled: false` is for taps and Back. Expo's #46621 is a crash in this pager after a
//   quick double Back, in the slide it runs for a change made by code. A finger still slides.
// - Back from Vault or Chat goes Home, then leaves the app.
// - The + button and the recorder are over the whole app, not in here (`components/shell/app-shell.tsx`).
export default function SectionsLayout() {
  const qc = useQueryClient();
  // v0.31.17: the sections stay mounted and read the database once, so a sync run ending and a
  // section coming into focus are what read it again (`lib/local-refresh.ts`). Here, not per
  // screen, because the navigator outlives every screen pushed over it.
  useRefreshAfterSync();
  return (
    <TopTabs
      initialRouteName="index"
      backBehavior="initialRoute"
      tabBarPosition="bottom"
      screenOptions={{ lazy: true, animationEnabled: false }}
      // The Vault's own navigator refreshes when the Vault comes into focus, so not twice from here.
      screenListeners={({ route }: { route: { name: string } }) => ({
        focus: () => {
          if (route.name !== 'vault') refreshLocalLists(qc);
        },
      })}
      tabBar={(props: SectionBarProps) => <SectionBar {...props} />}
    >
      {SECTIONS.map((s) => (
        <TopTabs.Screen key={s.route} name={s.route} options={{ title: s.label }} />
      ))}
    </TopTabs>
  );
}
