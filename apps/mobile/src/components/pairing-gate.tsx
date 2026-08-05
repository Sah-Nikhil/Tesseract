import { useEffect, useState, useSyncExternalStore } from 'react';
import { Redirect, usePathname } from 'expo-router';
import { ActivityIndicator } from 'react-native';

// The `@/tw` View, not react-native's: `className` is only honoured by the
// components wrapped in react-native-css's `useCssElement` (see `src/tw`).
import { View } from '@/tw';

import { getPairingRevision, loadPairing, subscribePairing } from '@/lib/pairing-store';

/**
 * Gate on device pairing instead of auth (v0.11 has no accounts — CONTEXT.md:
 * single-user, one Vault; pairing IS the gate). Redirects to /pairing until
 * secure-store has a stored PairingInfo; the pairing screen itself is exempt so
 * it can render while ungated.
 *
 * v0.21 D13 (ADR-0032): it now **re-reads when the stored pairing changes**, not just
 * once on mount. Being un-paired became something that can happen mid-session — the
 * desktop revokes this device, or its token predates v0.21 — and `api/client.ts`
 * responds to a 401 by clearing the store. Without the subscription the app sat on a
 * working-looking UI in which every screen silently failed, which is precisely the
 * state this release exists to make impossible.
 *
 * The redirect carries `reason` so the pairing screen can say what happened rather
 * than presenting a bare camera to someone who didn't ask for one.
 */
export function PairingGate({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const revision = useSyncExternalStore(subscribePairing, getPairingRevision, getPairingRevision);
  const [checked, setChecked] = useState(false);
  const [paired, setPaired] = useState(false);
  // Distinguishes "never paired" (fresh install → plain camera) from "was paired and
  // isn't any more" (→ an explanation). Sticky for the session: once true it stays
  // true, so re-rendering the gate can't downgrade the message.
  const [wasPaired, setWasPaired] = useState(false);

  useEffect(() => {
    let cancelled = false;
    loadPairing().then((info) => {
      if (cancelled) return;
      setPaired(!!info);
      if (info) setWasPaired(true);
      setChecked(true);
    });
    return () => {
      cancelled = true;
    };
    // Re-runs whenever `savePairing`/`clearPairing` fires (v0.21).
  }, [revision]);

  if (!checked) {
    return (
      <View className="flex-1 items-center justify-center bg-background">
        <ActivityIndicator />
      </View>
    );
  }

  if (!paired && pathname !== '/pairing') {
    return <Redirect href={wasPaired ? '/pairing?reason=revoked' : '/pairing'} />;
  }

  return <>{children}</>;
}
