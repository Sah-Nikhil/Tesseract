// v0.45.1: the root navigator with the capture host over it. The host sits here, above every screen,
// because a recording has to survive whatever the navigator does underneath: a share arriving, a
// pushed screen, or the pairing screen taking over when the desktop revokes this phone.

import { usePathname } from 'expo-router';
import { StyleSheet } from 'react-native';
import { createContext, use, useState, useSyncExternalStore, type ReactNode } from 'react';

import { View } from '@/tw';
import { CaptureHost } from '@/components/capture/capture-host';
import { ProfileMenu } from '@/components/shell/profile-menu';
import { UndoBar } from '@/components/shell/undo-bar';
import { profileMenuOpen, subscribeProfileMenu } from '@/lib/profile-menu';
import { sectionForPath } from '@/lib/sections';

/** What is behind a recording. A dimming view covers it too; where the system can't blur (Android
 *  before 12, iOS) the dimming is all there is. */
const LOCKED = [{ blur: 5 }];

const CaptureLock = createContext(false);

/** True while a recording is starting, running, paused or being saved. Touches can't reach a screen
 *  then, so only something that acts without one has to ask (the pairing camera). */
export function useCaptureLocked(): boolean {
  return use(CaptureLock);
}

export function AppShell({ children }: { children: ReactNode }) {
  const [locked, setLocked] = useState(false);
  const path = usePathname();
  const section = sectionForPath(path);
  const menu = useSyncExternalStore(subscribeProfileMenu, profileMenuOpen, profileMenuOpen) && section !== null && !locked;
  return (
    <CaptureLock value={locked}>
      <View className="flex-1 bg-background">
        <View
          // Never flattened away: Android would rebuild the screens under it when the blur comes and goes.
          collapsable={false}
          style={{ flex: 1, filter: locked ? LOCKED : undefined }}
          importantForAccessibility={locked || menu ? 'no-hide-descendants' : 'auto'}
          accessibilityElementsHidden={locked || menu}
        >
          {children}
        </View>
        <View
          collapsable={false}
          pointerEvents="box-none"
          style={StyleSheet.absoluteFill}
          importantForAccessibility={menu ? 'no-hide-descendants' : 'auto'}
          accessibilityElementsHidden={menu}
        >
          <CaptureHost visible={section?.capture ?? false} pairing={path === '/pairing'} onLockChange={setLocked} />
          {locked ? null : <UndoBar />}
        </View>
        {menu ? <ProfileMenu /> : null}
      </View>
    </CaptureLock>
  );
}
