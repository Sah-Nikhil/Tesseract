import { useQueryClient } from '@tanstack/react-query';
import { usePathname } from 'expo-router';
import { TopTabs } from 'expo-router/js-top-tabs';
import { useState } from 'react';

import { View } from '@/tw';
import { CaptureHost } from '@/components/capture/capture-host';
import { SectionBar, type SectionBarProps } from '@/components/shell/section-bar';
import { refreshLocalLists, useRefreshAfterSync } from '@/hooks/use-refresh-local-lists';
import { sectionForPath, SECTIONS } from '@/lib/sections';

/** What is behind a recording. A dimming view covers it too; where the system can't blur (Android
 *  before 12, iOS) the dimming is all there is. */
const LOCKED = [{ blur: 5 }];

// v0.45.1: three sections side by side, Chat · Home · Vault, changed by the pill at the top or by a
// swipe. They replace the five bottom tabs of v0.10 D9; Notes, Browse, Timeline and the Stream are
// the Vault's views now, and Search is a screen of its own.
//
// - `tabBarPosition="bottom"` only decides the drawing order: the bar is placed at the top by its own
//   style, and has to come after the pager to be over it (`section-bar.tsx` says why it floats).
// - `animationEnabled: false` is for taps and Back. Expo's #46621 is a crash in this pager after a
//   quick double Back, in the slide it runs for a change made by code. A finger still slides.
// - Back from Vault or Chat goes Home, then leaves the app.
// - `CaptureHost` is a sibling of the pager, so the recorder in it outlives every section.
export default function SectionsLayout() {
  const qc = useQueryClient();
  const [locked, setLocked] = useState(false);
  const capture = sectionForPath(usePathname())?.capture ?? false;
  // v0.31.17: the sections stay mounted and read the database once, so a sync run ending and a
  // section coming into focus are what read it again (`lib/local-refresh.ts`). Here, not per
  // screen, because the navigator outlives every screen pushed over it.
  useRefreshAfterSync();
  return (
    <View className="flex-1 bg-background">
      <View
        // Never flattened away: Android would rebuild the pager under it when the blur comes and goes.
        collapsable={false}
        style={{ flex: 1, filter: locked ? LOCKED : undefined }}
        importantForAccessibility={locked ? 'no-hide-descendants' : 'auto'}
      >
        <TopTabs
          initialRouteName="index"
          backBehavior="initialRoute"
          tabBarPosition="bottom"
          screenOptions={{ lazy: true, animationEnabled: false }}
          screenListeners={{ focus: () => refreshLocalLists(qc) }}
          tabBar={(props: SectionBarProps) => <SectionBar {...props} />}
        >
          {SECTIONS.map((s) => (
            <TopTabs.Screen key={s.route} name={s.route} options={{ title: s.label }} />
          ))}
        </TopTabs>
      </View>
      <CaptureHost visible={capture} onLockChange={setLocked} />
    </View>
  );
}
