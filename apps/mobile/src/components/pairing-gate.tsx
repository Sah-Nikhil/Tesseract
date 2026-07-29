import { useEffect, useState } from 'react';
import { Redirect, usePathname } from 'expo-router';
import { ActivityIndicator } from 'react-native';

// The `@/tw` View, not react-native's: `className` is only honoured by the
// components wrapped in react-native-css's `useCssElement` (see `src/tw`).
import { View } from '@/tw';

import { loadPairing } from '@/lib/pairing-store';

/**
 * Gate on device pairing instead of auth (v0.11 has no accounts — CONTEXT.md:
 * single-user, one Vault; pairing IS the gate). Redirects to /pairing until
 * secure-store has a stored PairingInfo; the pairing screen itself is exempt so
 * it can render while ungated.
 */
export function PairingGate({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const [checked, setChecked] = useState(false);
  const [paired, setPaired] = useState(false);

  useEffect(() => {
    let cancelled = false;
    loadPairing().then((info) => {
      if (cancelled) return;
      setPaired(!!info);
      setChecked(true);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  if (!checked) {
    return (
      <View className="flex-1 items-center justify-center bg-background">
        <ActivityIndicator />
      </View>
    );
  }

  if (!paired && pathname !== '/pairing') {
    return <Redirect href="/pairing" />;
  }

  return <>{children}</>;
}
