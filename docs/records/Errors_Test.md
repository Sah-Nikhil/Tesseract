# docs/records/Errors_Test.md

Append-only log of automated test failures, written by `bun run test`
(scripts/run-tests.ts). Newest run at the bottom. Tick a box once the failure
is triaged (fixed, or filed in docs/records/KNOWN_ISSUES.md). Never rewrite past entries;
add notes under "Triage:" instead. The line below is the only part this
script overwrites — it always reflects the most recent run, pass or fail.

**Last run:** 2026-12-13T23:16:35.386Z — 2275/2275 passed, 0 failed

---
## Run 2026-07-13T17:21:46.215Z — 1 failed / 51 passed (cargo 0/0, bun 0/12, jest 0/39)

- [x] **[unphased]** `[build]` (cargo)
  - Error:
    ```text
       Compiling desktop v0.1.0 (C:\Programming\SELF\01MonoRepos\tesseract\apps\desktop\src-tauri)
    error[E0063]: missing field `theme` in initializer of `vault::VaultConfig`
       --> src\vault.rs:252:15
        |
    252 |     let cfg = VaultConfig {
        |               ^^^^^^^^^^^ missing `theme`
    
    For more information about this error, try `rustc --explain E0063`.
    error: could not compile `desktop` (lib test) due to 1 previous error
    
    ```
  - Triage: fixed same session (UI overhaul) — `choose_vault`'s struct literal gained `theme: default_theme()`.

## Run 2026-07-13T17:22:43.977Z — 1 failed / 135 passed (cargo 1/85, bun 0/12, jest 0/39)

- [x] **[unphased]** `vault::tests::ui_theme_defaults_to_system_on_old_config` (cargo)
  - Error:
    ```text
    thread 'vault::tests::ui_theme_defaults_to_system_on_old_config' (7828) panicked at src\vault.rs:275:58:
    called `Result::unwrap()` on an `Err` value: Error("invalid escape", line: 1, column: 18)
    note: run with `RUST_BACKTRACE=1` environment variable to display a backtrace
    ```
  - Triage: fixed same session — the test fixture's JSON path had a bad `\v` escape; switched to `C:/vault`.

## Run 2026-07-26T15:14:31.631Z — 1 failed / 357 passed (cargo 1/201, bun 0/85, jest 0/72)

- [x] **[v0.1]** `commands::objects::tests::v0_1_unknown_object_type_rejected` (cargo)
  - Error:
    ```text
    thread 'commands::objects::tests::v0_1_unknown_object_type_rejected' (14820) panicked at src\commands\objects.rs:536:9:
    ADR-0004's fixed type CHECK should reject unknown types
    note: run with `RUST_BACKTRACE=1` environment variable to display a backtrace
    ```
  - Triage: **Resolved by v0.17, triaged 2026-09-24 by the docs sync.** Migration 0007 removed
    `objects.type`'s CHECK (ADR-0004's v0.17 Revision) and moved enforcement into
    `validate_object_type`, called by both write funnels. The test still exists
    (`commands/objects.rs`) and passed in the 957/957 run of 2026-09-24.

## Run 2026-07-27T12:42:38.111Z — 1 failed / 407 passed (cargo 0/231, bun 0/98, jest 1/79)

- [x] **[v0.17]** `v0_17 MIGRATION_7 (objects rebuild without the type CHECK) v0_17 is registered at key 7 and is the highest migration` (jest)
  - Error:
    ```text
    Error: expect(received).toBe(expected) // Object.is equality
    Expected: 7
    Received: 8
        at Object.toBe (C:\Programming\SELF\01MonoRepos\tesseract\apps\mobile\src\db\migrations.test.ts:69:55)
        at Promise.then.completed (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\utils.js:298:28)
        at new Promise (<anonymous>)
        at callAsyncCircusFn (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\utils.js:231:10)
        at _callCircusTest (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:316:40)
        at processTicksAndRejections (node:internal/process/task_queues:104:5)
        at _runTest (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:252:3)
        at _runTestsForDescribeBlock (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:126:9)
        at _runTestsForDescribeBlock (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:121:9)
        at run (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:71:3)
        at runAndTransformResultsToJestFormat (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\legacy-code-todo-rewrite\jestAdapterInit.js:122:21)
    ```
  - Triage: **Resolved, triaged 2026-09-24 by the docs sync.** A later migration (8) made the
    "is the highest" half false, as it should. The test was renamed to
    `v0_17 is registered at key 7, exactly once, in ascending order`, and the "is now the
    highest" claim moved to one describe at a time; it is v0_26's (key 10) today.

## Run 2026-07-28T22:28:16.375Z — 1 failed / 462 passed (cargo 1/258, bun 0/114, jest 0/91)

- [x] **[v0.19]** `sync::tests::v0_19_4_sync_respects_user_filing_without_freezing_everything_else` (cargo)
  - Error:
    ```text
    thread 'sync::tests::v0_19_4_sync_respects_user_filing_without_freezing_everything_else' (37372) panicked at src\sync\mod.rs:1449:9:
    assertion `left == right` failed: an untouched card is still filed by Sync — the feature must keep working
      left: Some("c1")
     right: Some("c2")
    note: run with `RUST_BACKTRACE=1` environment variable to display a backtrace
    ```
  - Triage: **Resolved — bad test fixture, not a product bug.** Both Collections were seeded on the same embedding axis, so their centroids were identical and the winner came down to HashMap iteration order. Fixed by giving c1 ballast on a different axis so c2 is unambiguously the better match. Passes 3/3 full-suite runs since.

## Run 2026-07-28T22:29:16.509Z — 1 failed / 462 passed (cargo 1/258, bun 0/114, jest 0/91)

- [x] **[v0.19]** `sync::tests::v0_19_4_dragging_a_card_out_of_a_box_returns_it_to_sync` (cargo)
  - Error:
    ```text
    thread 'sync::tests::v0_19_4_dragging_a_card_out_of_a_box_returns_it_to_sync' (11076) panicked at src\sync\mod.rs:1527:9:
    assertion `left == right` failed: leaving a box hands the card back to Sync — it must not be stranded unfiled forever
      left: Some("c1")
     right: Some("c2")
    note: run with `RUST_BACKTRACE=1` environment variable to display a backtrace
    ```
  - Triage: **Resolved — same bad-fixture cause as the run above** (identical centroids on one axis); the second test needed the same ballast, because the first pass was otherwise free to re-file the c2 anchor into c1. Passes 3/3 full-suite runs since.
## Run 2026-08-10T18:14:18.310Z — 1 failed / 655 passed (cargo 1/367, bun 0/130, jest 0/159)

- [ ] **[v0.19]** `sync::tests::v0_19_4_dragging_a_card_out_of_a_box_returns_it_to_sync` (cargo)
  - Error:
    ```text
    thread 'sync::tests::v0_19_4_dragging_a_card_out_of_a_box_returns_it_to_sync' (41152) panicked at src\sync\mod.rs:2073:9:
    assertion `left == right` failed: leaving a box hands the card back to Sync — it must not be stranded unfiled forever
      left: Some("c1")
     right: Some("c2")
    ```
  - Triage: **Not reproduced, 2026-09-28.** Passed in two full `bun run test` runs that day
    (1047 and 1055 tests) and 30/30 times run alone (`cargo test --lib` with the test's name,
    one compiled binary). The 07-28 failures of this test came from tied centroids (the
    ballast fix above); this one's `c1` instead of `c2` fits the same shape, so a remaining
    tie that only breaks badly under full-suite timing is the likely cause. Left open, and
    still listed as the known flaky test in `CLAUDE.md`.

## Run 2026-09-29T20:13:48.914Z — 1 failed / 1161 passed (cargo 1/519, bun 0/270, jest 0/373)

- [ ] **[v0.31]** `commands::objects::tests::v0_31_3_a_comment_and_a_page_description_share_the_row` (cargo)
  - Error:
    ```text
    thread 'commands::objects::tests::v0_31_3_a_comment_and_a_page_description_share_the_row' (30628) panicked at src\commands\objects.rs:1582:9:
    assertion `left == right` failed: saving a comment re-embeds the bookmark
      left: 0
     right: 1
    note: run with `RUST_BACKTRACE=1` environment variable to display a backtrace
    ```
  - Triage:

## Run 2026-11-05T07:47:07.624Z — 1 failed / 1615 passed (cargo 0/625, bun 1/400, jest 0/591)

- [ ] **[v0.35]** `v0_35 only the root layout reaches the fixture, and only behind the flag [17.65ms]` (bun)
  - Error:
    ```text
    bun test v1.4.4 (38afee6c8)
    scripts\lib\mobile-ui-fixture.test.ts:
    38 | 
    39 |     const layout = read("apps/mobile/src/app/_layout.tsx");
    40 |     expect(layout).toContain(`const UI_FIXTURE = process.env.${FLAG} === '1';`);
    41 |     // A plain `import` would run the module in every build.
    42 |     expect(layout).not.toMatch(/^import .*mock\/ui-fixture/m);
    43 |     expect(layout).toMatch(/if \(UI_FIXTURE\) \{\s+const \{ installUiFixture \} = require\('@\/mock\/ui-fixture'\)/);
                            ^
    error: expect(received).toMatch(expected)
    Expected substring or pattern: /if \(UI_FIXTURE\) \{\s+const \{ installUiFixture \} = require\('@\/mock\/ui-fixture'\)/
    Received: "import '@/global.css';\r\n\r\nimport { useCallback, useEffect, useState } from 'react';\r\nimport { AppState } from 'react-native';\r\nimport { DarkTheme, DefaultTheme, ThemeProvider } from 'expo-router';\r\nimport { useColorScheme } from 'react-native';\r\nimport { QueryClient, QueryClientProvider } from '@tanstack/react-query';\r\nimport { Stack } from 'expo-router';\r\nimport { GestureHandlerRootView } from 'react-native-gesture-handler';\r\nimport { SafeAreaProvider, initialWindowMetrics } from 'react-native-safe-area-context';\r\nimport { BottomSheetModalProvider } from '@gorhom/bottom-sheet';\r\n\r\nimport { useFonts } from 'expo-font';\r\nimport * as SplashScreen from 'expo-splash-screen';\r\n\r\nimport { ThemePreferenceProvider, useThemeHydrated } from '@/lib/theme-preference';\r\nimport { PairingGate } from '@/components/pairing-gate';\r\nimport { Splash } from '@/components/splash';\r\nimport { runPipelineQueue } from '@/ai/pipeline';\r\nimport { useCommandChannel } from '@/api/use-command-channel';\r\nimport { useSyncTrigger } from '@/api/use-sync-trigger';\r\n\r\n// v0.11: no auth (CONTEXT.md — single-user, one Vault; device pairing is the gate,\r\n// not identity, ADR-0011/v0.10 D2). `PairingGate` redirects to /pairing until the\r\n// phone has a stored `{tsAddr, lanAddr, port, token, vaultId}` (v0.10 D3 payload).\r\nconst queryClient = new QueryClient();\r\n\r\n// v0.24 (ADR-0036): hold the native splash until Switzer is registered, rather\r\n// than letting the first frame paint in Roboto and reflow. Called at module scope\r\n// because the splash is already up by the time any component renders.\r\n//\r\n// `.catch(() => {})` is not laziness: `preventAutoHideAsync` rejects if the splash\r\n// has already auto-hidden (a fast reload, or a dev-client relaunch), and an\r\n// unhandled rejection there would take down the app over a cosmetic concern.\r\nvoid SplashScreen.preventAutoHideAsync().catch(() => {});\r\n\r\n// v0.24.4: the native splash and `components/splash.tsx` draw the same frame, so\r\n// what the native exit animation cross-dissolves is one image into a copy of\r\n// itself — invisible either way. It is kept short rather than zero because\r\n// `onLayout` fires a beat before the pixels land, and a brief dissolve covers that\r\n// gap where an instant removal could show one frame of the app underneath.\r\nSplashScreen.setOptions({ duration: 180 });\r\n\r\n// The KEYS are the family names `global.css` refers to. If the two ever disagree,\r\n// React Native falls back to the system face silently — no error, no warning, just\r\n// Roboto — which is the same class of invisible failure as a `className` on a raw\r\n// RN component (v0.19.4). Change one, change the other.\r\nconst FONTS = {\r\n  'Switzer-Regular': require('../../assets/fonts/Switzer-Regular.ttf') as number,\r\n  'Switzer-Medium': require('../../assets/fonts/Switzer-Medium.ttf') as number,\r\n  'Switzer-Semibold': require('../../assets/fonts/Switzer-Semibold.ttf') as number,\r\n  'Switzer-Bold': require('../../assets/fonts/Switzer-Bold.ttf') as number,\r\n};\r\n\r\n// v0.12 D3: app-foreground is one of the pipeline queue's two trigger points (the\r\n// other is right after a recording, wired in the Capture Stream screen itself) —\r\n// this is what resumes an interrupted transcribe/mold after a relaunch.\r\n//\r\n// `enabled` (v0.24.4) holds it off the launch path. This queue can load a Whisper or\r\n// Qwen GGUF and run inference on it; it used to start the instant the root mounted,\r\n// which put on-device model work in contention with font loading, the first screen's\r\n// queries and the splash's own entrance. It has no deadline — the memo is already\r\n// saved, and D3 makes the whole thing resumable by construction — so it waits for the\r\n// launch to finish. Same argument for `useSyncTrigger` and `useCommandChannel` below.\r\nfunction usePipelineForegroundTrigger(enabled: boolean) {\r\n  useEffect(() => {\r\n    if (!enabled) return;\r\n    void runPipelineQueue();\r\n    const sub = AppState.addEventListener('change', (state) => {\r\n      if (state === 'active') void runPipelineQueue();\r\n    });\r\n    return () => sub.remove();\r\n  }, [enabled]);\r\n}\r\n\r\n// v0.35: a test build for UI review screenshots, holding only invented data\r\n// (`mock/ui-fixture.ts`). Set by the test build script and nothing else; a test\r\n// (`scripts/lib/mobile-ui-fixture.test.ts`) checks that.\r\nconst UI_FIXTURE = process.env.EXPO_PUBLIC_UI_FIXTURE === '1';\r\n\r\nexport default function RootLayout() {\r\n  const colorScheme = useColorScheme();\r\n  const [fontsLoaded, fontError] = useFonts(FONTS);\r\n  // v0.24.4: the stored Light/Dark/System preference is read asynchronously, so\r\n  // without this a phone forced against its OS scheme launches in the wrong theme\r\n  // and flips a few frames later. Waiting on it puts the flip behind the splash.\r\n  const themeHydrated = useThemeHydrated();\r\n\r\n  const [fixtureInstalled, setFixtureInstalled] = useState(!UI_FIXTURE);\r\n  useEffect(() => {\r\n    if (UI_FIXTURE) {\r\n      // eslint-disable-next-line @typescript-eslint/no-require-imports -- an `import` would load it in every build\r\n      const { installUiFixture } = require('@/mock/ui-fixture') as typeof import('@/mock/ui-fixture');\r\n      // A failed seed still opens the app, so the shot shows what went wrong.\r\n      void installUiFixture().finally(() => setFixtureInstalled(true));\r\n    }\r\n  }, []);\r\n\r\n  // `fontError` is treated as ready ON PURPOSE. A missing or corrupt font file\r\n  // must not be able to hold the splash forever and brick the app — the whole\r\n  // point of this phone is capture, and rendering in Roboto beats not rendering.\r\n  // The font failing is a cosmetic bug; a permanent splash is a dead app.\r\n  //\r\n  // `themeHydrated` is safe to gate on for the same reason: it has its own watchdog\r\n  // in `lib/theme-preference.tsx` and cannot stay false.\r\n  const ready = (fontsLoaded || fontError !== null) && themeHydrated && fixtureInstalled;\r\n\r\n  const [splashDone, setSplashDone] = useState(false);\r\n  const handleSplashFinished = useCallback(() => setSplashDone(true), []);\r\n\r\n  // v0.24.4 — nothing heavy starts until the launch is over.\r\n  //\r\n  // On-device transcription/molding and a full sync round-trip used to fire on\r\n  // mount. Neither has a deadline, and both competed with font loading, the theme read, the first\r\n  // screen's queries, and the splash's own entrance, whose `setLit` and hold timer\r\n  // are JS-thread work and so are exactly what a busy launch starves. Reanimated runs\r\n  // the animation itself on the UI thread, so a stalled JS thread would not have\r\n  // stuttered the fade; it would have *delayed the splash's departure*, which is\r\n  // worse and much harder to attribute.\r\n  //\r\n  // `splashDone` cannot hang: `components/splash.tsx` carries an unconditional 6s\r\n  // backstop, so this is a deferral with a ceiling, not a dependency.\r\n  usePipelineForegroundTrigger(splashDone && !UI_FIXTURE);\r\n  // Sync fix (post-v0.12): before this hook, on-capture was the ONLY sync\r\n  // trigger — a capture made while the desktop was unreachable sat unpushed\r\n  // until the next capture happened to retry it.\r\n  useSyncTrigger(splashDone && !UI_FIXTURE);\r\n  // v0.27 (ADR-0042): the channel the desktop reaches this phone through. Gated on\r\n  // `splashDone` for the same reason as the two triggers above — it is a held socket,\r\n  // not a deadline, and nothing about it can matter before the app is on screen.\r\n  useCommandChannel(splashDone && !UI_FIXTURE);\r\n\r\n  // v0.24.4: this used to `return null` until ready, which kept the bare native\r\n  // splash on screen and — now that readiness includes the theme — would have\r\n  // deadlocked, since `ThemePreferenceProvider` is what performs the read. The\r\n  // providers mount immediately and only the navigator waits; `components/splash.tsx`\r\n  // covers everything until it arrives, and hides the native splash itself once it\r\n  // has laid out.\r\n  return (\r\n    // v0.20.7: react-native-gesture-handler was a dependency but had no root view\r\n    // anywhere — RNGH's own gestures (`GestureDetector`) are inert on Android without\r\n    // one, which is what the image viewer's pinch/pan/tap run on. It wraps everything\r\n    // rather than just that screen so a second gesture surface doesn't have to\r\n    // rediscover this.\r\n    <GestureHandlerRootView style={{ flex: 1 }}>\r\n      <SafeAreaProvider initialMetrics={initialWindowMetrics}>\r\n        <ThemePreferenceProvider>\r\n          <QueryClientProvider client={queryClient}>\r\n            <ThemeProvider value={colorScheme === 'dark' ? DarkTheme : DefaultTheme}>\r\n              {/* v0.24 (ADR-0036): every `components/ui/sheet.tsx` Sheet portals\r\n                  here. It must sit INSIDE GestureHandlerRootView (the sheet's\r\n                  pan-to-dismiss is an RNGH gesture) and above the navigator, so a\r\n                  sheet raised from a screen header or a list row still covers the\r\n                  whole screen instead of being clipped to its parent's box. */}\r\n              <BottomSheetModalProvider>\r\n                {/* The gate and the navigator still mount together — `PairingGate`\r\n                    renders a `<Redirect>`, which needs a navigator to redirect\r\n                    within. */}\r\n                {ready ? (\r\n                  <PairingGate>\r\n                    <Stack screenOptions={{ headerShown: false }} />\r\n                  </PairingGate>\r\n                ) : null}\r\n              </BottomSheetModalProvider>\r\n            </ThemeProvider>\r\n          </QueryClientProvider>\r\n        </ThemePreferenceProvider>\r\n      </SafeAreaProvider>\r\n\r\n      {/* Outside every provider and last in the tree, so it covers the tab bar and\r\n          `PairingGate`'s spinner as well as the screens. */}\r\n      {splashDone ? null : (\r\n        <Splash ready={ready} fontsLoaded={fontsLoaded} onFinished={handleSplashFinished} />\r\n      )}\r\n    </GestureHandlerRootView>\r\n  );\r\n}\r\n"
          at <anonymous> (C:\Users\sahni\.t3\worktrees\tesseract\t3-642df385\scripts\lib\mobile-ui-fixture.test.ts:43:20)
    ```
  - Triage:

## Run 2026-11-17T10:59:27.292Z — 16 failed / 1742 passed (cargo 0/664, bun 0/429, jest 16/665)

- [ ] **[v0.35]** `v0_35 note content epoch bumps per note and tells subscribers, so an open editor is rebuilt` (jest)
  - Error:
    ```text
    TypeError: (0 , _noteContentEpoch.subscribeNoteContentEpoch) is not a function
        at Object.<anonymous> (C:\Users\sahni\.t3\worktrees\tesseract\t3-19271edc-ca87e79262371a97\apps\mobile\src\lib\note-restore.test.ts:192:50)
        at Promise.then.completed (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\utils.js:298:28)
        at new Promise (<anonymous>)
        at callAsyncCircusFn (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\utils.js:231:10)
        at _callCircusTest (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:316:40)
        at processTicksAndRejections (node:internal/process/task_queues:104:5)
        at _runTest (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:252:3)
        at _runTestsForDescribeBlock (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:126:9)
        at _runTestsForDescribeBlock (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:121:9)
        at run (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:71:3)
        at runAndTransformResultsToJestFormat (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\legacy-code-todo-rewrite\jestAdapterInit.js:122:21)
    ```
  - Triage:

- [ ] **[v0.35]** `v0_35 restore flushes the open editor first (final review F2) saves a pending debounce before the restore asks anything of the desktop` (jest)
  - Error:
    ```text
    TypeError: (0 , _noteSession.createNoteSessions) is not a function
        at Object.<anonymous> (C:\Users\sahni\.t3\worktrees\tesseract\t3-19271edc-ca87e79262371a97\apps\mobile\src\lib\phone-restore.test.ts:102:40)
        at Generator.next (<anonymous>)
        at asyncGeneratorStep (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:3:17)
        at asyncGeneratorStep (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:17:9)
        at _next (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:22:7)
        at new Promise (<anonymous>)
        at Object.<anonymous> (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:14:12)
        at Promise.then.completed (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\utils.js:298:28)
        at new Promise (<anonymous>)
        at callAsyncCircusFn (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\utils.js:231:10)
        at _callCircusTest (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:316:40)
        at processTicksAndRejections (node:internal/process/task_queues:104:5)
        at _runTest (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:252:3)
        at _runTestsForDescribeBlock (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:126:9)
    ```
  - Triage:

- [ ] **[v0.35]** `v0_35 restore flushes the open editor first (final review F2) waits for a suspended getJSON before checking needs_push or sending` (jest)
  - Error:
    ```text
    TypeError: (0 , _noteSession.createNoteSessions) is not a function
        at Object.<anonymous> (C:\Users\sahni\.t3\worktrees\tesseract\t3-19271edc-ca87e79262371a97\apps\mobile\src\lib\phone-restore.test.ts:122:40)
        at Generator.next (<anonymous>)
        at asyncGeneratorStep (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:3:17)
        at asyncGeneratorStep (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:17:9)
        at _next (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:22:7)
        at new Promise (<anonymous>)
        at Object.<anonymous> (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:14:12)
        at Promise.then.completed (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\utils.js:298:28)
        at new Promise (<anonymous>)
        at callAsyncCircusFn (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\utils.js:231:10)
        at _callCircusTest (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:316:40)
        at processTicksAndRejections (node:internal/process/task_queues:104:5)
        at _runTest (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:252:3)
        at _runTestsForDescribeBlock (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:126:9)
    ```
  - Triage:

- [ ] **[v0.35]** `v0_35 restore flushes the open editor first (final review F2) waits for a suspended SQLite write the same way` (jest)
  - Error:
    ```text
    TypeError: (0 , _noteSession.createNoteSessions) is not a function
        at Object.<anonymous> (C:\Users\sahni\.t3\worktrees\tesseract\t3-19271edc-ca87e79262371a97\apps\mobile\src\lib\phone-restore.test.ts:137:40)
        at Generator.next (<anonymous>)
        at asyncGeneratorStep (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:3:17)
        at asyncGeneratorStep (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:17:9)
        at _next (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:22:7)
        at new Promise (<anonymous>)
        at Object.<anonymous> (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:14:12)
        at Promise.then.completed (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\utils.js:298:28)
        at new Promise (<anonymous>)
        at callAsyncCircusFn (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\utils.js:231:10)
        at _callCircusTest (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:316:40)
        at processTicksAndRejections (node:internal/process/task_queues:104:5)
        at _runTest (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:252:3)
        at _runTestsForDescribeBlock (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:126:9)
    ```
  - Triage:

- [ ] **[v0.35]** `v0_35 restore flushes the open editor first (final review F2) abandons the restore, draft kept, when a save never finishes` (jest)
  - Error:
    ```text
    TypeError: (0 , _noteSession.createNoteSessions) is not a function
        at Object.<anonymous> (C:\Users\sahni\.t3\worktrees\tesseract\t3-19271edc-ca87e79262371a97\apps\mobile\src\lib\phone-restore.test.ts:157:40)
        at Generator.next (<anonymous>)
        at asyncGeneratorStep (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:3:17)
        at asyncGeneratorStep (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:17:9)
        at _next (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:22:7)
        at new Promise (<anonymous>)
        at Object.<anonymous> (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:14:12)
        at Promise.then.completed (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\utils.js:298:28)
        at new Promise (<anonymous>)
        at callAsyncCircusFn (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\utils.js:231:10)
        at _callCircusTest (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:316:40)
        at processTicksAndRejections (node:internal/process/task_queues:104:5)
        at _runTest (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:252:3)
        at _runTestsForDescribeBlock (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:126:9)
    ```
  - Triage:

- [ ] **[v0.35]** `v0_35 restore flushes the open editor first (final review F2) abandons the restore when the save is rejected, keeps the draft and saves it again after` (jest)
  - Error:
    ```text
    TypeError: (0 , _noteSession.createNoteSessions) is not a function
        at Object.<anonymous> (C:\Users\sahni\.t3\worktrees\tesseract\t3-19271edc-ca87e79262371a97\apps\mobile\src\lib\phone-restore.test.ts:171:40)
        at Generator.next (<anonymous>)
        at asyncGeneratorStep (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:3:17)
        at asyncGeneratorStep (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:17:9)
        at _next (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:22:7)
        at new Promise (<anonymous>)
        at Object.<anonymous> (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:14:12)
        at Promise.then.completed (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\utils.js:298:28)
        at new Promise (<anonymous>)
        at callAsyncCircusFn (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\utils.js:231:10)
        at _callCircusTest (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:316:40)
        at processTicksAndRejections (node:internal/process/task_queues:104:5)
        at _runTest (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:252:3)
        at _runTestsForDescribeBlock (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:126:9)
    ```
  - Triage:

- [ ] **[v0.35]** `v0_35 restore owns the note while it runs (final review F2) blocks typing-saves, joins a reopened screen, refuses another version, and frees the note after` (jest)
  - Error:
    ```text
    TypeError: (0 , _noteSession.createNoteSessions) is not a function
        at Object.<anonymous> (C:\Users\sahni\.t3\worktrees\tesseract\t3-19271edc-ca87e79262371a97\apps\mobile\src\lib\phone-restore.test.ts:201:40)
        at Generator.next (<anonymous>)
        at asyncGeneratorStep (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:3:17)
        at asyncGeneratorStep (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:17:9)
        at _next (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:22:7)
        at new Promise (<anonymous>)
        at Object.<anonymous> (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:14:12)
        at Promise.then.completed (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\utils.js:298:28)
        at new Promise (<anonymous>)
        at callAsyncCircusFn (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\utils.js:231:10)
        at _callCircusTest (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:316:40)
        at processTicksAndRejections (node:internal/process/task_queues:104:5)
        at _runTest (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:252:3)
        at _runTestsForDescribeBlock (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:126:9)
    ```
  - Triage:

- [ ] **[v0.35]** `v0_35 restore owns the note while it runs (final review F2) drops every later save from the replaced editor (the fence)` (jest)
  - Error:
    ```text
    TypeError: (0 , _noteSession.createNoteSessions) is not a function
        at Object.<anonymous> (C:\Users\sahni\.t3\worktrees\tesseract\t3-19271edc-ca87e79262371a97\apps\mobile\src\lib\phone-restore.test.ts:233:40)
        at Generator.next (<anonymous>)
        at asyncGeneratorStep (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:3:17)
        at asyncGeneratorStep (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:17:9)
        at _next (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:22:7)
        at new Promise (<anonymous>)
        at Object.<anonymous> (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:14:12)
        at Promise.then.completed (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\utils.js:298:28)
        at new Promise (<anonymous>)
        at callAsyncCircusFn (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\utils.js:231:10)
        at _callCircusTest (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:316:40)
        at processTicksAndRejections (node:internal/process/task_queues:104:5)
        at _runTest (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:252:3)
        at _runTestsForDescribeBlock (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:126:9)
    ```
  - Triage:

- [ ] **[v0.35]** `v0_35 restore owns the note while it runs (final review F2) drops a save whose WebView read was still out when the note advanced` (jest)
  - Error:
    ```text
    TypeError: (0 , _noteSession.createNoteSessions) is not a function
        at Object.<anonymous> (C:\Users\sahni\.t3\worktrees\tesseract\t3-19271edc-ca87e79262371a97\apps\mobile\src\lib\phone-restore.test.ts:246:40)
        at Generator.next (<anonymous>)
        at asyncGeneratorStep (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:3:17)
        at asyncGeneratorStep (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:17:9)
        at _next (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:22:7)
        at new Promise (<anonymous>)
        at Object.<anonymous> (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:14:12)
        at Promise.then.completed (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\utils.js:298:28)
        at new Promise (<anonymous>)
        at callAsyncCircusFn (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\utils.js:231:10)
        at _callCircusTest (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:316:40)
        at processTicksAndRejections (node:internal/process/task_queues:104:5)
        at _runTest (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:252:3)
        at _runTestsForDescribeBlock (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:126:9)
    ```
  - Triage:

- [ ] **[v0.35]** `v0_35 restore owns the note while it runs (final review F2) never runs a save that was queued before the note advanced but had not started` (jest)
  - Error:
    ```text
    TypeError: (0 , _noteSession.createNoteSessions) is not a function
        at Object.<anonymous> (C:\Users\sahni\.t3\worktrees\tesseract\t3-19271edc-ca87e79262371a97\apps\mobile\src\lib\phone-restore.test.ts:262:40)
        at Generator.next (<anonymous>)
        at asyncGeneratorStep (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:3:17)
        at asyncGeneratorStep (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:17:9)
        at _next (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:22:7)
        at new Promise (<anonymous>)
        at Object.<anonymous> (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:14:12)
        at Promise.then.completed (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\utils.js:298:28)
        at new Promise (<anonymous>)
        at callAsyncCircusFn (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\utils.js:231:10)
        at _callCircusTest (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:316:40)
        at processTicksAndRejections (node:internal/process/task_queues:104:5)
        at _runTest (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:252:3)
        at _runTestsForDescribeBlock (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:126:9)
    ```
  - Triage:

- [ ] **[v0.35]** `v0_35 restore owns the note while it runs (final review F2) unlocks on every ending that is not a replacement` (jest)
  - Error:
    ```text
    TypeError: (0 , _noteSession.createNoteSessions) is not a function
        at Object.<anonymous> (C:\Users\sahni\.t3\worktrees\tesseract\t3-19271edc-ca87e79262371a97\apps\mobile\src\lib\phone-restore.test.ts:284:40)
        at Generator.next (<anonymous>)
        at asyncGeneratorStep (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:3:17)
        at asyncGeneratorStep (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:17:9)
        at _next (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:22:7)
        at new Promise (<anonymous>)
        at Object.<anonymous> (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:14:12)
        at Promise.then.completed (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\utils.js:298:28)
        at new Promise (<anonymous>)
        at callAsyncCircusFn (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\utils.js:231:10)
        at _callCircusTest (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:316:40)
        at processTicksAndRejections (node:internal/process/task_queues:104:5)
        at _runTest (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:252:3)
        at _runTestsForDescribeBlock (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:126:9)
    ```
  - Triage:

- [ ] **[v0.35]** `v0_35 rebuild only from a verified row (final review F3) a rejected refetch leaves the old body in a real QueryClient, so it is never trusted` (jest)
  - Error:
    ```text
    TypeError: (0 , _noteSession.createNoteSessions) is not a function
        at Object.<anonymous> (C:\Users\sahni\.t3\worktrees\tesseract\t3-19271edc-ca87e79262371a97\apps\mobile\src\lib\phone-restore.test.ts:307:40)
        at Generator.next (<anonymous>)
        at asyncGeneratorStep (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:3:17)
        at asyncGeneratorStep (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:17:9)
        at processTicksAndRejections (node:internal/process/task_queues:104:5)
    ```
  - Triage:

- [ ] **[v0.35]** `v0_35 rebuild only from a verified row (final review F3) seeds the verified row into the cache before the editor rebuilds` (jest)
  - Error:
    ```text
    TypeError: (0 , _noteSession.createNoteSessions) is not a function
        at Object.<anonymous> (C:\Users\sahni\.t3\worktrees\tesseract\t3-19271edc-ca87e79262371a97\apps\mobile\src\lib\phone-restore.test.ts:323:40)
        at Generator.next (<anonymous>)
        at asyncGeneratorStep (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:3:17)
        at asyncGeneratorStep (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:17:9)
        at _next (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:22:7)
        at new Promise (<anonymous>)
        at Object.<anonymous> (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:14:12)
        at Promise.then.completed (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\utils.js:298:28)
        at new Promise (<anonymous>)
        at callAsyncCircusFn (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\utils.js:231:10)
        at _callCircusTest (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:316:40)
        at processTicksAndRejections (node:internal/process/task_queues:104:5)
        at _runTest (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:252:3)
        at _runTestsForDescribeBlock (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:126:9)
    ```
  - Triage:

- [ ] **[v0.35]** `v0_35 rebuild only from a verified row (final review F3) after a 409 pull, rebuilds from the read row, or asks to reload when the read fails` (jest)
  - Error:
    ```text
    TypeError: (0 , _noteSession.createNoteSessions) is not a function
        at Object.<anonymous> (C:\Users\sahni\.t3\worktrees\tesseract\t3-19271edc-ca87e79262371a97\apps\mobile\src\lib\phone-restore.test.ts:336:40)
        at Generator.next (<anonymous>)
        at asyncGeneratorStep (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:3:17)
        at asyncGeneratorStep (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:17:9)
        at _next (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:22:7)
        at new Promise (<anonymous>)
        at Object.<anonymous> (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:14:12)
        at Promise.then.completed (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\utils.js:298:28)
        at new Promise (<anonymous>)
        at callAsyncCircusFn (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\utils.js:231:10)
        at _callCircusTest (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:316:40)
        at processTicksAndRejections (node:internal/process/task_queues:104:5)
        at _runTest (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:252:3)
        at _runTestsForDescribeBlock (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:126:9)
    ```
  - Triage:

- [ ] **[v0.35]** `v0_35 title draft across a restore (final review F5) rename, restore, then focus and blur without typing writes nothing and shows the restored title` (jest)
  - Error:
    ```text
    TypeError: (0 , _noteSession.createNoteSessions) is not a function
        at Object.<anonymous> (C:\Users\sahni\.t3\worktrees\tesseract\t3-19271edc-ca87e79262371a97\apps\mobile\src\lib\phone-restore.test.ts:352:40)
        at Generator.next (<anonymous>)
        at asyncGeneratorStep (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:3:17)
        at asyncGeneratorStep (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:17:9)
        at _next (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:22:7)
        at new Promise (<anonymous>)
        at Object.<anonymous> (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:14:12)
        at Promise.then.completed (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\utils.js:298:28)
        at new Promise (<anonymous>)
        at callAsyncCircusFn (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\utils.js:231:10)
        at _callCircusTest (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:316:40)
        at processTicksAndRejections (node:internal/process/task_queues:104:5)
        at _runTest (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:252:3)
        at _runTestsForDescribeBlock (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:126:9)
    ```
  - Triage:

- [ ] **[v0.35]** `v0_35 title draft across a restore (final review F5) still saves a title typed after the restore` (jest)
  - Error:
    ```text
    Error: expect(received).toEqual(expected) // deep equality
    - Expected  - 1
    + Received  + 4
      Object {
    -   "title": "C",
    +   "title": Object {
    +     "generation": 1,
    +     "value": "C",
    +   },
        "write": true,
      }
        at Object.toEqual (C:\Users\sahni\.t3\worktrees\tesseract\t3-19271edc-ca87e79262371a97\apps\mobile\src\lib\phone-restore.test.ts:367:65)
        at Promise.then.completed (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\utils.js:298:28)
        at new Promise (<anonymous>)
        at callAsyncCircusFn (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\utils.js:231:10)
    ```
  - Triage:

## Run 2026-11-22T06:24:24.581Z — 3 failed / 1883 passed (cargo 0/704, bun 3/492, jest 0/690)

- [ ] **[v0.36]** `v0_36 a slow save that lands quits once it has, without asking [5001.43ms]` (bun)
  - Error:
    ```text
    bun test v1.4.5 (a7733435c)
    apps\desktop\src\lib\quitFlow.test.ts:
    ```
  - Triage:

- [ ] **[v0.36]** `v0_36 a failing save asks; Try again saves and quits [5003.53ms]` (bun)
  - Error:
    ```text
      ^ this test timed out after 5000ms.
    ```
  - Triage:

- [ ] **[v0.36]** `v0_36 a quit also waits for writes no open editor owns (a left note's save or its draft) [5001.43ms]` (bun)
  - Error:
    ```text
      ^ this test timed out after 5000ms.
    ```
  - Triage:

## Run 2026-11-22T20:53:38.111Z — 1 failed / 1931 passed (cargo 0/720, bun 0/518, jest 1/694)

- [ ] **[v0.35]** `v0_35 round 10: History saves the open note first and pushes only it waits for the open body and title to be saved before it looks at what to send (P2)` (jest)
  - Error:
    ```text
    ReferenceError: deferred is not defined
        at Object.deferred (C:\Users\sahni\.t3\worktrees\tesseract\t3-19271edc-ca87e79262371a97\apps\mobile\src\lib\note-history.test.ts:556:19)
        at Generator.next (<anonymous>)
        at asyncGeneratorStep (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:3:17)
        at asyncGeneratorStep (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:17:9)
        at _next (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:22:7)
        at new Promise (<anonymous>)
        at Object.<anonymous> (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:14:12)
        at Promise.then.completed (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\utils.js:298:28)
        at new Promise (<anonymous>)
        at callAsyncCircusFn (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\utils.js:231:10)
        at _callCircusTest (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:316:40)
        at processTicksAndRejections (node:internal/process/task_queues:104:5)
        at _runTest (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:252:3)
        at _runTestsForDescribeBlock (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:126:9)
    ```
  - Triage:

## Run 2026-12-04T22:37:57.564Z — 1 failed / 2069 passed (cargo 0/740, bun 1/572, jest 0/758)

- [ ] **[v0.36]** `v0_36 every query that can draw an Object is refreshed by a phone edit [31.93ms]` (bun)
  - Error:
    ```text
    bun test v1.4.5 (a7733435c)
    apps\desktop\src\lib\objectsChanged.test.ts:
    72 |     // The scan found the screens' queries at all (a regex that matched nothing would pass).
    73 |     expect(roots.has("objects")).toBe(true);
    74 |     expect(roots.has("noteVersions")).toBe(true);
    75 |     const covered = new Set<string>([...OBJECT_QUERY_ROOTS, ...PER_ID_QUERY_ROOTS]);
    76 |     const missing = [...roots.keys()].filter((r) => !covered.has(r) && !(r in NOT_OBJECT_QUERY_KEYS));
    77 |     expect(missing).toEqual([]);
                             ^
    error: expect(received).toEqual(expected)
    - []
    + [
    +   "third-party-licences",
    + ]
    - Expected  - 1
    ```
  - Triage: 2026-12-05, merging v0.36.1 onto main's v0.36. The licences view's query key `third-party-licences` was neither refreshed nor listed; added to `NOT_OBJECT_QUERY_KEYS` (the bundled list is fixed for the build). Fixed; 572/572 after.

