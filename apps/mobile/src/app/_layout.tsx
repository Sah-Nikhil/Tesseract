import '@/global.css';

import { useCallback, useEffect, useState } from 'react';
import { AppState, StatusBar } from 'react-native';
import { DarkTheme, DefaultTheme, ThemeProvider } from 'expo-router';
import { useColorScheme } from 'react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Stack } from 'expo-router';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider, initialWindowMetrics } from 'react-native-safe-area-context';
import { BottomSheetModalProvider } from '@gorhom/bottom-sheet';

import { useFonts } from 'expo-font';
import * as SplashScreen from 'expo-splash-screen';

import { ThemePreferenceProvider, useThemeHydrated } from '@/lib/theme-preference';
import { Entering } from '@/components/onboarding/entering';
import { PairingGate } from '@/components/pairing-gate';
import { AppShell } from '@/components/shell/app-shell';
import { Splash } from '@/components/splash';
import { sweepMemoPieces } from '@/ai/memoPieceFiles';
import { runPipelineQueue } from '@/ai/pipeline';
import { runOrphanAudioSweep } from '@/lib/orphan-audio-sweep';
import { startAiSetup } from '@/ai/setup/setup';
import { useCommandChannel } from '@/api/use-command-channel';
import { useSyncTrigger } from '@/api/use-sync-trigger';
import { markLaunched } from '@/lib/onboarding-store';
import { useHindiScriptRederive } from '@/hooks/use-hindi-script-rederive';

// v0.11: no auth (CONTEXT.md — single-user, one Vault; device pairing is the gate,
// not identity, ADR-0011/v0.10 D2). `PairingGate` redirects to /pairing until the
// phone has a stored `{tsAddr, lanAddr, port, token, vaultId}` (v0.10 D3 payload).
const queryClient = new QueryClient();

// v0.24 (ADR-0036): hold the native splash until Switzer is registered, rather
// than letting the first frame paint in Roboto and reflow. Called at module scope
// because the splash is already up by the time any component renders.
//
// `.catch(() => {})` is not laziness: `preventAutoHideAsync` rejects if the splash
// has already auto-hidden (a fast reload, or a dev-client relaunch), and an
// unhandled rejection there would take down the app over a cosmetic concern.
void SplashScreen.preventAutoHideAsync().catch(() => {});

// v0.24.4: the native splash and `components/splash.tsx` draw the same frame, so
// what the native exit animation cross-dissolves is one image into a copy of
// itself — invisible either way. It is kept short rather than zero because
// `onLayout` fires a beat before the pixels land, and a brief dissolve covers that
// gap where an instant removal could show one frame of the app underneath.
SplashScreen.setOptions({ duration: 180 });

// The KEYS are the family names `global.css` refers to. If the two ever disagree,
// React Native falls back to the system face silently — no error, no warning, just
// Roboto — which is the same class of invisible failure as a `className` on a raw
// RN component (v0.19.4). Change one, change the other.
const FONTS = {
  'Switzer-Regular': require('../../assets/fonts/Switzer-Regular.ttf') as number,
  'Switzer-Medium': require('../../assets/fonts/Switzer-Medium.ttf') as number,
  'Switzer-Semibold': require('../../assets/fonts/Switzer-Semibold.ttf') as number,
  'Switzer-Bold': require('../../assets/fonts/Switzer-Bold.ttf') as number,
};

// v0.12 D3: app-foreground is one of the pipeline queue's two trigger points (the
// other is right after a recording, wired in the Capture Stream screen itself) —
// this is what resumes an interrupted transcribe/mold after a relaunch.
//
// `enabled` (v0.24.4) holds it off the launch path. This queue can load a Whisper or
// Qwen GGUF and run inference on it; it used to start the instant the root mounted,
// which put on-device model work in contention with font loading, the first screen's
// queries and the splash's own entrance. It has no deadline — the memo is already
// saved, and D3 makes the whole thing resumable by construction — so it waits for the
// launch to finish. Same argument for `useSyncTrigger` and `useCommandChannel` below.
function usePipelineForegroundTrigger(enabled: boolean) {
  useEffect(() => {
    if (!enabled) return;
    void runPipelineQueue();
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') void runPipelineQueue();
    });
    return () => sub.remove();
  }, [enabled]);
}

// One-tap AI setup: resume the model install queue (and a setup interrupted before it was
// recorded) after the launch, never during it — the same gate as the queue and sync above.
function useAiSetupStart(enabled: boolean) {
  useEffect(() => {
    if (enabled) startAiSetup();
  }, [enabled]);
}

// v0.37.2: the one clean-up of deleted memos' left-over audio, after the launch like the rest.
// v0.40: and a piece of a long memo left in the cache folder by a killed transcription.
function useOrphanAudioSweep(enabled: boolean) {
  useEffect(() => {
    if (!enabled) return;
    sweepMemoPieces();
    void runOrphanAudioSweep();
  }, [enabled]);
}

// v0.35: a test build for UI review screenshots, holding only invented data
// (`mock/ui-fixture.ts`). Set by the test build script and nothing else; a test
// (`scripts/lib/mobile-ui-fixture.test.ts`) checks that.
const UI_FIXTURE = process.env.EXPO_PUBLIC_UI_FIXTURE === '1';

export default function RootLayout() {
  const colorScheme = useColorScheme();
  const [fontsLoaded, fontError] = useFonts(FONTS);
  // v0.24.4: the stored Light/Dark/System preference is read asynchronously, so
  // without this a phone forced against its OS scheme launches in the wrong theme
  // and flips a few frames later. Waiting on it puts the flip behind the splash.
  const themeHydrated = useThemeHydrated();

  const [fixtureInstalled, setFixtureInstalled] = useState(!UI_FIXTURE);
  useEffect(() => {
    if (UI_FIXTURE) {
      // eslint-disable-next-line @typescript-eslint/no-require-imports -- an `import` would load it in every build
      const { installUiFixture } = require('@/mock/ui-fixture') as typeof import('@/mock/ui-fixture');
      // A failed seed still opens the app, so the shot shows what went wrong.
      void installUiFixture().finally(() => setFixtureInstalled(true));
    }
  }, []);

  // `fontError` is treated as ready ON PURPOSE. A missing or corrupt font file
  // must not be able to hold the splash forever and brick the app — the whole
  // point of this phone is capture, and rendering in Roboto beats not rendering.
  // The font failing is a cosmetic bug; a permanent splash is a dead app.
  //
  // `themeHydrated` is safe to gate on for the same reason: it has its own watchdog
  // in `lib/theme-preference.tsx` and cannot stay false.
  const ready = (fontsLoaded || fontError !== null) && themeHydrated && fixtureInstalled;

  const [splashDone, setSplashDone] = useState(false);
  const handleSplashFinished = useCallback(() => {
    setSplashDone(true);
    // v0.46: the first run's logo starts moving from the frame the splash leaves.
    markLaunched();
  }, []);

  // v0.24.4 — nothing heavy starts until the launch is over.
  //
  // On-device transcription/molding and a full sync round-trip used to fire on
  // mount. Neither has a deadline, and both competed with font loading, the theme read, the first
  // screen's queries, and the splash's own entrance, whose `setLit` and hold timer
  // are JS-thread work and so are exactly what a busy launch starves. Reanimated runs
  // the animation itself on the UI thread, so a stalled JS thread would not have
  // stuttered the fade; it would have *delayed the splash's departure*, which is
  // worse and much harder to attribute.
  //
  // `splashDone` cannot hang: `components/splash.tsx` carries an unconditional 6s
  // backstop, so this is a deferral with a ceiling, not a dependency.
  usePipelineForegroundTrigger(splashDone && !UI_FIXTURE);
  useAiSetupStart(splashDone && !UI_FIXTURE);
  useOrphanAudioSweep(splashDone && !UI_FIXTURE);
  // Sync fix (post-v0.12): before this hook, on-capture was the ONLY sync
  // trigger — a capture made while the desktop was unreachable sat unpushed
  // until the next capture happened to retry it.
  useSyncTrigger(splashDone && !UI_FIXTURE);
  // v0.27 (ADR-0042): the channel the desktop reaches this phone through. Gated on
  // `splashDone` for the same reason as the two triggers above — it is a held socket,
  // not a deadline, and nothing about it can matter before the app is on screen.
  useCommandChannel(splashDone && !UI_FIXTURE);
  // v0.37.1 (ADR-0060, 2026-12-10): a change of the Hindi script reaches the memos on screen.
  useHindiScriptRederive(queryClient, splashDone && !UI_FIXTURE);

  // v0.24.4: this used to `return null` until ready, which kept the bare native
  // splash on screen and — now that readiness includes the theme — would have
  // deadlocked, since `ThemePreferenceProvider` is what performs the read. The
  // providers mount immediately and only the navigator waits; `components/splash.tsx`
  // covers everything until it arrives, and hides the native splash itself once it
  // has laid out.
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
              {/* The status bar's clock and icons follow the app's theme, not the phone's.
                  Nothing set them before, so they kept the system's (white on a dark phone)
                  and were unreadable on the light theme's near-white header (2026-12-12 phone
                  check). Edge-to-edge draws the app under the bar, so only the icon colour
                  matters; the bar itself stays transparent (styles.xml). */}
              <StatusBar
                barStyle={colorScheme === 'dark' ? 'light-content' : 'dark-content'}
                translucent
                backgroundColor="transparent"
              />
              {/* v0.24 (ADR-0036): every `components/ui/sheet.tsx` Sheet portals
                  here. It must sit INSIDE GestureHandlerRootView (the sheet's
                  pan-to-dismiss is an RNGH gesture) and above the navigator, so a
                  sheet raised from a screen header or a list row still covers the
                  whole screen instead of being clipped to its parent's box. */}
              <BottomSheetModalProvider>
                {/* The gate and the navigator still mount together — `PairingGate`
                    renders a `<Redirect>`, which needs a navigator to redirect
                    within. */}
                {ready ? (
                  <PairingGate>
                    <AppShell>
                      <Stack screenOptions={{ headerShown: false }} />
                    </AppShell>
                  </PairingGate>
                ) : null}
              </BottomSheetModalProvider>
            </ThemeProvider>
          </QueryClientProvider>
        </ThemePreferenceProvider>
      </SafeAreaProvider>

      {/* v0.46: the way from the first run into the app. Over the navigator, because the page it
          starts from is replaced underneath it. */}
      <Entering />

      {/* Outside every provider and last in the tree, so it covers the tab bar and
          `PairingGate`'s spinner as well as the screens. */}
      {splashDone ? null : (
        <Splash ready={ready} fontsLoaded={fontsLoaded} onFinished={handleSplashFinished} />
      )}
    </GestureHandlerRootView>
  );
}
