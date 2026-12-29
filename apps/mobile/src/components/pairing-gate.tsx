import { useEffect, useState, useSyncExternalStore } from 'react';
import { usePathname, useRootNavigationState, useRouter } from 'expo-router';
import { ActivityIndicator } from 'react-native';

// The `@/tw` View, not react-native's: `className` is only honoured by the
// components wrapped in react-native-css's `useCssElement` (see `src/tw`).
import { View } from '@/tw';

import { syncTrace } from '@/api/sync-trace';
import { getDataVaultId } from '@/db/vault-switch';
import { withDeadline } from '@/lib/deadline';
import { gateKnows, pairingRedirect } from '@/lib/pairing-route';
import {
  getPairingSnapshot,
  loadPairing,
  markPairingUnreadable,
  subscribePairing,
} from '@/lib/pairing-store';

/**
 * How long the first screen may wait for the database. Long on purpose: the very first launch builds it, and
 * giving up early gains nothing, because the scanner asks the same database before it reads a code. The limit
 * is only there so that a database that never answers ends on a screen and not on a spinner.
 */
const NEW_PHONE_WAIT_MS = 20_000;

/**
 * Gate on device pairing instead of auth (v0.11 has no accounts — CONTEXT.md:
 * single-user, one Vault; pairing IS the gate). Sends the app to /pairing until
 * secure-store has a stored PairingInfo; the pairing screen itself is exempt so
 * it can render while ungated.
 *
 * v0.21 D13 (ADR-0032): it follows the stored pairing for the whole session, not just
 * once on mount. Being un-paired can happen mid-session — the desktop revokes this
 * device — and `api/client.ts` responds to a 401 by clearing the store.
 *
 * **v0.30.2: it never unmounts the navigator.** It used to return a `<Redirect>` *in
 * place of* its children whenever it believed the device was unpaired. Mid-session that
 * tore down the root `<Stack>`, and two bugs came out of the remount:
 *
 *   - **After every successful scan the phone showed a blank gray screen** (Android's
 *     `#303030` window, i.e. React drawing nothing) until the app was restarted. The
 *     gate learned about `savePairing` by re-reading SecureStore asynchronously, so for
 *     a moment after `pairing.tsx` navigated to the tabs it still believed "unpaired"
 *     and swapped the navigator out. The store is synchronous now (`pairing-route.ts`).
 *   - **A revoked phone lost its explanation.** The redirect to
 *     `/pairing?reason=revoked` reached a freshly remounted navigator without its
 *     `reason`, so the screen showed a bare camera.
 *
 * Now the children stay mounted and the gate navigates with `router.replace`, only once
 * the root navigator reports ready (`useRootNavigationState().key`), which is the
 * pattern expo-router documents for redirecting from a root layout. The one screen that
 * replaces the children is the spinner before the first read, when nothing is mounted
 * yet to lose.
 *
 * **v0.46: a new phone goes to `/welcome` instead**, the first run, which opens `/pairing` itself.
 * Whether it is new (no Vault ever recorded on it) is read from its database once, before the
 * navigator mounts.
 */
export function PairingGate({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const navigatorReady = Boolean(useRootNavigationState()?.key);
  const snapshot = useSyncExternalStore(subscribePairing, getPairingSnapshot, getPairingSnapshot);
  const [newPhone, setNewPhone] = useState<boolean | null>(null);
  const target = pairingRedirect(snapshot, pathname, newPhone);
  const askIfNew = snapshot.paired === false && !snapshot.wasPaired && newPhone === null;

  // The first read of the session. Every later change is published by the store itself.
  // `loadPairing` reads SecureStore, which throws on Android when the keystore is
  // unreadable; unhandled, that left this gate on its spinner forever with no way out
  // but a reinstall. "Couldn't tell" resolves as NOT paired, which routes to /pairing,
  // a screen that can actually fix the situation.
  useEffect(() => {
    if (getPairingSnapshot().paired !== null) return;
    loadPairing().catch(() => markPairingUnreadable());
  }, []);

  // v0.46. A database that can't be read, or doesn't answer, counts as not new: the pairing screen is
  // the one that can fix a broken phone, and this must not become another endless spinner.
  useEffect(() => {
    if (!askIfNew) return;
    let live = true;
    const asked = Date.now();
    void withDeadline(getDataVaultId(), NEW_PHONE_WAIT_MS)
      .then((r) => r.done && r.value === null)
      .catch(() => false)
      .then((answer) => {
        if (live) setNewPhone(answer);
        // In logcat, because which screen a phone starts on can't be told afterwards.
        syncTrace(`gate: ${answer ? 'new phone' : 'not a new phone'}, known after ${Date.now() - asked} ms`);
      });
    return () => {
      live = false;
    };
  }, [askIfNew]);

  // v0.45.1: screens pushed over the sections go first, then the sections themselves are replaced, so
  // the pairing screen is alone. Left underneath, they came back on Back after pairing with another
  // Vault. Two steps, a render apart: `pathname` changes when the pushed ones are gone. A note open
  // over the sections still saves first (its `beforeRemove` holds the first step).
  useEffect(() => {
    if (!navigatorReady || !target) return;
    if (router.canDismiss()) router.dismissAll();
    else router.replace(target);
  }, [navigatorReady, target, pathname, router]);

  if (!gateKnows(snapshot, newPhone)) {
    return (
      <View className="flex-1 items-center justify-center bg-background">
        <ActivityIndicator />
      </View>
    );
  }

  return <>{children}</>;
}
