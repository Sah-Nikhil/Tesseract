import '@/global.css';

import { useEffect } from 'react';
import { AppState } from 'react-native';
import { DarkTheme, DefaultTheme, ThemeProvider } from 'expo-router';
import { useColorScheme } from 'react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Stack } from 'expo-router';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider, initialWindowMetrics } from 'react-native-safe-area-context';
import { BottomSheetModalProvider } from '@gorhom/bottom-sheet';

import { ThemePreferenceProvider } from '@/lib/theme-preference';
import { PairingGate } from '@/components/pairing-gate';
import { runPipelineQueue } from '@/ai/pipeline';
import { useSyncTrigger } from '@/api/use-sync-trigger';
import { checkOtaSilently } from '@/lib/updates';

// v0.11: no auth (CONTEXT.md — single-user, one Vault; device pairing is the gate,
// not identity, ADR-0011/v0.10 D2). `PairingGate` redirects to /pairing until the
// phone has a stored `{tsAddr, lanAddr, port, token, vaultId}` (v0.10 D3 payload).
const queryClient = new QueryClient();

// v0.12 D3: app-foreground is one of the pipeline queue's two trigger points (the
// other is right after a recording, wired in the Capture Stream screen itself) —
// this is what resumes an interrupted transcribe/mold after a relaunch.
function usePipelineForegroundTrigger() {
  useEffect(() => {
    void runPipelineQueue();
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') void runPipelineQueue();
    });
    return () => sub.remove();
  }, []);
}

export default function RootLayout() {
  const colorScheme = useColorScheme();
  usePipelineForegroundTrigger();
  // Sync fix (post-v0.12): before this hook, on-capture was the ONLY sync
  // trigger — a capture made while the desktop was unreachable sat unpushed
  // until the next capture happened to retry it.
  useSyncTrigger();
  // ADR-0018: silent OTA fetch on launch — applies on next cold start, no prompt.
  useEffect(() => {
    void checkOtaSilently();
  }, []);
  return (
    // v0.20.7: react-native-gesture-handler was a dependency but had no root view
    // anywhere — RNGH's own gestures (`GestureDetector`) are inert on Android without
    // one, which is what the image viewer's pinch/pan/tap run on. It wraps everything
    // rather than just that screen so a second gesture surface doesn't have to
    // rediscover this.
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider initialMetrics={initialWindowMetrics}>
        <ThemePreferenceProvider>
          <QueryClientProvider client={queryClient}>
            <ThemeProvider value={colorScheme === 'dark' ? DarkTheme : DefaultTheme}>
              {/* v0.24 (ADR-0036): every `components/ui/sheet.tsx` Sheet portals
                  here. It must sit INSIDE GestureHandlerRootView (the sheet's
                  pan-to-dismiss is an RNGH gesture) and above the navigator, so a
                  sheet raised from a screen header or a list row still covers the
                  whole screen instead of being clipped to its parent's box. */}
              <BottomSheetModalProvider>
                <PairingGate>
                  <Stack screenOptions={{ headerShown: false }} />
                </PairingGate>
              </BottomSheetModalProvider>
            </ThemeProvider>
          </QueryClientProvider>
        </ThemePreferenceProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}
