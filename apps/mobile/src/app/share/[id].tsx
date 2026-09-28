import { useEffect } from 'react';
import { useRouter } from 'expo-router';

import { View } from '@/tw';
import { drainShareInbox } from '@/lib/share-drain';

/**
 * v0.31 (ADR-0048): where the share sheet's "Open in Tesseract" lands
 * (`tesseract://share/<id>`). The sheet has already written the spool, so this drains it
 * and goes to the Stream, where the share is now the newest capture: the place a
 * capture made in the app would have appeared.
 *
 * Draining here rather than waiting for the sync trigger is what makes the landing right
 * in both timing modes. With "Right away" off, nothing else would drain before the
 * Stream first renders. The sync itself is left to `useSyncTrigger`, which waits for the
 * launch to finish.
 */
export default function ShareLanding() {
  const router = useRouter();

  useEffect(() => {
    let live = true;
    void drainShareInbox()
      .catch(() => undefined)
      .finally(() => {
        if (live) router.replace('/');
      });
    return () => {
      live = false;
    };
  }, [router]);

  return <View className="flex-1 bg-background" />;
}
