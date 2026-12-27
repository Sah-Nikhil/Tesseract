# docs/records/Errors_Test.md

Append-only log of automated test failures, written by `bun run test`
(scripts/run-tests.ts). Newest run at the bottom. Tick a box once the failure
is triaged (fixed, or filed in docs/records/KNOWN_ISSUES.md). Never rewrite past entries;
add notes under "Triage:" instead. The line below is the only part this
script overwrites — it always reflects the most recent run, pass or fail.

**Last run:** 2026-12-27T18:57:05.376Z — 4015/4015 passed, 0 failed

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

## Run 2026-12-08T04:39:28.023Z — 1 failed / 1968 passed (cargo 0/643, bun 1/498, jest 0/828)

- [ ] **[v0.31]** `v0_31_20 the transcribe step reads the memo's mode, not the current setting [0.45ms]` (bun)
  - Error:
    ```text
    bun test v1.4.5 (a7733435c)
    scripts\lib\mode-at-capture.test.ts:
    24 | 
    25 | const has = (source: string, snippet: string) => source.includes(snippet);
    26 | 
    27 | describe("v0_31_20 a memo's transcription mode is fixed when it is captured", () => {
    28 |   test("v0_31_20 the transcribe step reads the memo's mode, not the current setting", () => {
    29 |     expect(has(pipeline, "transcriptByAfterPhone(row.modeAtCapture, audioCtx)")).toBe(true);
                                                                                          ^
    error: expect(received).toBe(expected)
    Expected: true
    Received: false
          at <anonymous> (C:\Users\sahni\.t3\worktrees\tesseract\t3-c5162682-b274d5cdac0cad6e\scripts\lib\mode-at-capture.test.ts:29:82)
    ```
  - Triage:

## Run 2026-12-10T15:04:52.989Z — 2 failed / 2680 passed (cargo 1/772, bun 1/804, jest 0/1106)

- [x] **[v0.36]** `server::announce::tests::v0_36_every_phone_write_route_announces_or_is_listed` (cargo)
  - Error:
    ```text
    thread 'server::announce::tests::v0_36_every_phone_write_route_announces_or_is_listed' (34552) panicked at src\server\announce.rs:530:13:
    the write route `set_partial_accept_after` must announce through server::announce (or be listed with a reason)
    ```
  - Triage: merge of `main` into v0.37 (2026-12-10). Main's v0.36 scan met v0.37's `PUT /settings/partial-accept-after` (`set_partial_accept_after`), which writes config.json and emits settings-changed; listed in `NOT_OBJECT_WRITES` like `set_transcription_mode`. Fixed.

- [x] **[v0.36]** `v0_36 every query that can draw an Object is refreshed by a phone edit [18.80ms]` (bun)
  - Error:
    ```text
    bun test v1.4.5 (a7733435c)
    apps\desktop\src\lib\objectsChanged.test.ts:
    73 |     // The scan found the screens' queries at all (a regex that matched nothing would pass).
    74 |     expect(roots.has("objects")).toBe(true);
    75 |     expect(roots.has("noteVersions")).toBe(true);
    76 |     const covered = new Set<string>([...OBJECT_QUERY_ROOTS, ...PER_ID_QUERY_ROOTS]);
    77 |     const missing = [...roots.keys()].filter((r) => !covered.has(r) && !(r in NOT_OBJECT_QUERY_KEYS));
    78 |     expect(missing).toEqual([]);
                             ^
    error: expect(received).toEqual(expected)
    - []
    + [
    +   "SETUP_KEY",
    + ]
    - Expected  - 1
    ```
  - Triage: merge of `main` into v0.37 (2026-12-10). Main's v0.36 key-coverage scan met v0.37's `SETUP_KEY` (`components/AiSetup.tsx`, the one-tap AI setup status), not an Object list; listed in `NOT_OBJECT_QUERY_KEYS`. Fixed.

## Run 2026-12-10T16:01:15.915Z — 4 failed / 2714 passed (cargo 0/782, bun 4/822, jest 0/1114)

- [ ] **[v0.37]** `v0_37 only a reported write proves the model (B1) [2.45ms]` (bun)
  - Error:
    ```text
    bun test v1.4.5 (a7733435c)
    scripts\lib\retire-previous-model.test.ts:
    76 |   const installer = src("ai/setup/installer.ts");
    77 | 
    78 |   test("v0_37 only a reported write proves the model (B1)", () => {
    79 |     expect(pipeline).toMatch(/const applied = await applyTranscript\(/);
    80 |     expect(pipeline).toMatch(/if \(!incomplete && applied\) savedTranscriptBy = modelId/);
    81 |     expect(queries).toMatch(/return Number\(r\.rows\[0\]\?\.applied \?\? 0\) === 1;/);
                             ^
    error: expect(received).toMatch(expected)
    Expected substring or pattern: /return Number\(r\.rows\[0\]\?\.applied \?\? 0\) === 1;/
    Received: "import type {\n  Attachment,\n  Collection,\n  ObjectSource,\n  ObjectType,\n  Tag,\n  TagCount,\n  TesseractObject,\n  TranscriptBy,\n  TranscriptionMode,\n  TranscriptSegment,\n  TypeCount,\n} from '@tesseract/shared';\nimport { paragraphsDoc, parseOriginalColumn, type HindiScript } from '@tesseract/shared';\nimport type { DB, Scalar, Transaction } from '@op-engineering/op-sqlite';\nimport { File } from 'expo-file-system';\n\nimport { groupTypeCounts } from './collectionCounts';\nimport {\n  APPLY_MOLD_SQL,\n  APPLY_INCOMPLETE_TRANSCRIPT_SQL,\n  APPLY_TRANSCRIPT_SQL,\n  ACCEPTED_ELSEWHERE_WAVS_SQL,\n  DESKTOP_TRANSCRIBED,\n  DESKTOP_TRANSCRIBED_WAVS_SQL,\n  DRAFT_SUPERSEDED,\n  EDIT_TRANSCRIPT_SQL,\n  HAND_TO_DESKTOP_SQL,\n  KEEP_PARTIAL_TRANSCRIPT_SQL,\n  PULL_TRANSCRIPT_EDITED_AT_SQL,\n  pullTranscriptBySql,\n  RECORD_PIPELINE_FAILURE_SQL,\n  SUPERSEDE_ACCEPTED_ELSEWHERE_SQL,\n  QUEUE_SHARED_CAPTURE_SQL,\n  SUPERSEDE_DESKTOP_TRANSCRIBED_SQL,\n  SUPERSEDE_DRAFTS_SQL,\n  SYNCED_TAG_NAMES_COL,\n  parseSyncedTagNames,\n} from './pipelineSql';\nimport { releaseWavUnlessAudio } from './wavRelease';\nimport { speechQueueLock } from './speechQueueLock';\nimport { PENDING_ATTACHMENTS_SQL, PENDING_BREAKDOWN_SQL, PENDING_OBJECTS_SQL } from './pendingSql';\nimport { CLEAR_COMMENT_SQL, COMMENT_CLEARED_COL, DROP_SENT_CLEAR_SQL, SET_COMMENT_SQL } from './bookmarkCommentSql';\nimport { CLEAR_ATTACHMENT_PUSH_SQL, CLEAR_OBJECT_PUSH_SQL } from './pushSql';\nimport {\n  DELETE_PHONE_COPY_SQL,\n  GET_PHONE_COPY_SQL,\n  LIST_PHONE_COPIES_SQL,\n  LIST_PHONE_COPY_RESCUES_SQL,\n  PHONE_COPY_RESCUE_KEY_PREFIX,\n  PUT_PHONE_COPY_SQL,\n  REACHABLE_NOTE_SQL,\n  phoneCopyKey,\n  phoneCopyKeyPrefix,\n  phoneCopyRescueKey,\n} from './phoneCopySql';\nimport {\n  DELETE_PUSH_REFUSAL_SQL,\n  GET_PUSH_REFUSAL_SQL,\n  PUT_PUSH_REFUSAL_SQL,\n  REFUSED_ROW_UNCHANGED_SQL,\n  pushRefusalKey,\n} from './pushRefusalSql';\nimport { noteWriteGate } from '../lib/note-session';\nimport {\n  encodePhoneCopy,\n  parsePhoneCopy,\n  phoneCopyFor,\n  withoutPart,\n  type PhoneCopyPart,\n  type StoredPhoneCopy,\n} from '../lib/phone-copy';\nimport { encodePushRefusal, parsePushRefusal, type PushRefusal } from '../lib/push-refusal';\nimport {\n  deleteObjectKeepingCopies,\n  parsePhoneCopyRescue,\n  rescuePhoneCopies,\n  type PhoneCopyRescue,\n  type SqlExec,\n} from '../lib/phone-copy-rescue';\nimport { uuidv7 } from '../lib/uuid';\nimport { parseTranscriptionMode } from '../lib/transcription-mode';\nimport { flattenTiptap } from './flatten';\nimport { nowMs } from './index';\nimport { ftsMatchQuery, keywordSearchSql, orderByIds } from './searchQuery';\nimport { staleIds, supersededTags } from './syncDiff';\nimport { TAGS_WITH_COUNTS_SQL, tagMembersSql } from './tagSql';\nimport type { DeletedCapture } from '../lib/stream-entries';\nimport { desktopFinalisesDraft, wordsChanged } from '../lib/transcript-diff';\nimport { desktopTranscriptTiming } from '../ai/pipelineTimings';\nimport { recordTiming } from '../ai/timingLog';\nimport { parseSegmentsColumn, segmentsColumn } from '../lib/transcript-segments';\nimport { setupStore } from '../ai/setup/setupStore';\nimport { memoSpeechLanguages, speechLanguagesColumn } from './speechLanguages';\nimport { APPLY_TRANSCRIPT_ORIGINAL_SQL, REDERIVE_CANDIDATES_SQL, REDERIVE_TRANSCRIPT_SQL } from './hindiScriptSql';\nimport { planRederive, pulledOriginalColumn, type RederiveRow } from '../lib/hindi-transcript';\nimport type { SpeechQueueRow } from '../ai/setup/changeGate';\n\nconst OBJECT_COLS =\n  'id, type, title, ai_title, ai_summary, content, source, created_at, modified_at, ' +\n  'primary_collection_id, pinned, list_pinned, canvas_id, canvas_x, canvas_y, deleted_at, ' +\n  'ai_enriched_by, needs_push, pending_pipeline, draft_tags, content_format, duration_ms, ' +\n  // v0.26 (ADR-0041): why the last attempt failed, in words. Local-only like\n  // `pending_pipeline` beside it, and carried on every object read for the same\n  // reason that one is — the Stream bubble has to say what went wrong, and a bubble\n  // that knows a memo failed but not why is the state this phase exists to end.\n  'pipeline_error, ' +\n  // v0.31.10 (ADR-0049): who wrote the transcript. Synced, unlike the column above.\n  'transcript_by, ' +\n  // v0.31.31 (ADR-0054): the transcript's Whisper segments (JSON), synced with it.\n  'transcript_segments, ' +\n  // v0.37.1 (ADR-0057, 2026-12-10): the recognizer's own text (JSON), synced with it.\n  'transcript_original';\n\n// v0.18.2: a link's comment lives in its own table, so it rides along as a\n// correlated subselect on the queries that render or push one. Deliberately NOT\n// part of OBJECT_COLS: that constant is comma-split to build OBJECT_COLS_QUALIFIED,\n// which a subselect containing commas would shred.\nconst BOOKMARK_COMMENT_COL =\n  '(SELECT b.comment FROM object_ext_bookmark b WHERE b.object_id = objects.id) AS bookmark_comment';\n\n// Same list, `o.`-qualified — needed when joining against `fts_objects`, which\n// shares column names (title/ai_title/ai_summary/content_text) with `objects`.\nconst OBJECT_COLS_QUALIFIED = OBJECT_COLS.split(', ')\n  .map((c) => `o.${c}`)\n  .join(', ');\n\nfunction rowToObject(row: Record<string, Scalar>): TesseractObject & {\n  needsPush: boolean;\n  pendingPipeline: string | null;\n  pipelineError: string | null;\n  draftTags: string[] | null;\n} {\n  return {\n    id: row.id as string,\n    type: row.type as ObjectType,\n    title: (row.title as string) ?? null,\n    aiTitle: (row.ai_title as string) ?? null,\n    aiSummary: (row.ai_summary as string) ?? null,\n    content: (row.content as string) ?? null,\n    source: row.source as ObjectSource,\n    createdAt: row.created_at as number,\n    modifiedAt: row.modified_at as number,\n    primaryCollectionId: (row.primary_collection_id as string) ?? null,\n    pinned: !!row.pinned,\n    listPinned: !!row.list_pinned,\n    canvasId: (row.canvas_id as string) ?? null,\n    canvasX: (row.canvas_x as number) ?? null,\n    canvasY: (row.canvas_y as number) ?? null,\n    deletedAt: (row.deleted_at as number) ?? null,\n    aiEnrichedBy: (row.ai_enriched_by as 'mobile_draft' | 'desktop' | null) ?? null,\n    // v0.13, ADR-0016: defaults 'tiptap' at the column level, so pre-migration rows\n    // (and any row written before a server pull ever set it) still resolve sanely.\n    contentFormat: (row.content_format as 'tiptap' | 'markdown' | null) ?? 'tiptap',\n    // v0.16.1: voice memos only; null everywhere else and on pre-migration rows.\n    durationMs: (row.duration_ms as number) ?? null,\n    // v0.31.10 (ADR-0049): NULL on every row from before migration 12, which is final.\n    transcriptBy: (row.transcript_by as TranscriptBy | null) ?? null,\n    // v0.31.31 (ADR-0054): null when none, or when the column doesn't parse.\n    transcriptSegments: parseSegmentsColumn(row.transcript_segments),\n    // v0.37.1: null when none, or when the column doesn't parse.\n    transcriptOriginal: parseOriginalColumn(row.transcript_original),\n    // v0.18.2: present only on the queries that select BOOKMARK_COMMENT_COL. Left\n    // `undefined` (not null) elsewhere, matching the desktop's `skip_serializing_if`\n    // semantics — \"this payload says nothing about the comment\", never \"there is none\".\n    extBookmark:\n      row.bookmark_comment === undefined\n        ? undefined\n        : { comment: (row.bookmark_comment as string) ?? null },\n    needsPush: !!row.needs_push,\n    // v0.12: local-only pipeline/draft state (§migrations.ts's Migration 3 note) —\n    // never part of the cross-platform TesseractObject shape, same bolt-on pattern\n    // as `needsPush` above.\n    pendingPipeline: (row.pending_pipeline as string) ?? null,\n    // v0.26 (ADR-0041): ADR-0030's rule, applied to the phone — a job that gives up\n    // records the reason, and the app volunteers it. NULL on every row written\n    // before migration 10, which the UI renders as \"reason not recorded\" rather\n    // than as \"no failure\".\n    pipelineError: (row.pipeline_error as string) ?? null,\n    draftTags: row.draft_tags ? (JSON.parse(row.draft_tags as string) as string[]) : null,\n  };\n}\n\n/** D6: Capture Stream — everything captured through this surface, newest first.\n * Return type includes v0.12's `pendingPipeline`/`draftTags` bolt-ons — CaptureBubble\n * reads both to render the transcribe→mold→filed lifecycle (D7) — plus the two\n * sync-stage flags (`needsPush` from the row itself, `attachmentPending` via the\n * EXISTS subquery) the per-bubble sync indicator derives its state from. */\nexport async function listCaptureStream(\n  db: DB,\n  limit = 200,\n): Promise<\n  Array<\n    TesseractObject & {\n      needsPush: boolean;\n      pendingPipeline: string | null;\n      pipelineError: string | null;\n      draftTags: string[] | null;\n      attachmentPending: boolean;\n      syncedTags: string[];\n      speechLanguages: string[];\n    }\n  >\n> {\n  const r = await db.execute(\n    // v0.30.6: `SYNCED_TAG_NAMES_COL` — a desktop-enriched memo's bubble shows the\n    // Vault's tags, not the phone's draft (`lib/memo-bubble.ts`).\n    `SELECT ${OBJECT_COLS}, ${BOOKMARK_COMMENT_COL}, ${SYNCED_TAG_NAMES_COL}, speech_languages, ` +\n      'EXISTS(SELECT 1 FROM attachments a WHERE a.object_id = objects.id AND a.needs_push = 1) AS attachment_pending ' +\n      `FROM objects WHERE source = 'capture_stream' AND deleted_at IS NULL ` +\n      'ORDER BY created_at DESC LIMIT ?',\n    [limit],\n  );\n  return r.rows.map((row) => ({\n    ...rowToObject(row),\n    attachmentPending: !!row.attachment_pending,\n    syncedTags: parseSyncedTagNames(row.synced_tag_names),\n    // v0.37: the bubble checks a memo's languages against the installed models.\n    speechLanguages: memoSpeechLanguages(row.speech_languages),\n  }));\n}\n\n/** v0.20.1 (ADR-0027): the Stream's Deletion Markers for captures currently in the\n * desktop's Trash — soft-deleted, so the row is still here (`deleted_at` rides the\n * `?since=` pull as a plain field update, ADR-0014) and a restore on the desktop\n * simply makes it a live bubble again on the next pull.\n *\n * Three columns and no more, on purpose. `listCaptureStream` above deliberately\n * keeps its `deleted_at IS NULL` filter rather than widening to carry both states,\n * so a deleted capture's title, content, transcript and draft tags are never even\n * SELECTed — the renderer cannot leak what it was never handed. That is the\n * ADR-0027 rule (\"a marker is not a preview\") enforced at the query, not by\n * remembering to branch in the component. */\nexport async function listTrashedStreamCaptures(db: DB, limit = 200): Promise<DeletedCapture[]> {\n  const r = await db.execute(\n    `SELECT id, type, created_at FROM objects ` +\n      `WHERE source = 'capture_stream' AND deleted_at IS NOT NULL ` +\n      'ORDER BY created_at DESC LIMIT ?',\n    [limit],\n  );\n  return r.rows.map((row) => ({\n    id: row.id as string,\n    type: row.type as ObjectType,\n    createdAt: row.created_at as number,\n    state: 'trashed' as const,\n  }));\n}\n\n/** The Markers for captures the desktop has since purged for good — the `objects`\n * row is gone, so this is the only surviving trace of them on the phone. */\nexport async function listPurgedStreamCaptures(db: DB, limit = 200): Promise<DeletedCapture[]> {\n  const r = await db.execute(\n    'SELECT object_id, type, created_at FROM stream_tombstones ORDER BY created_at DESC LIMIT ?',\n    [limit],\n  );\n  return r.rows.map((row) => ({\n    id: row.object_id as string,\n    type: row.type as ObjectType,\n    createdAt: row.created_at as number,\n    state: 'purged' as const,\n  }));\n}\n\n/** Everything still waiting to reach the desktop (the Disconnect warning's count).\n * v0.31.1: a photo or memo waiting with its file counts once (`db/pendingSql.ts`). */\nexport async function countPendingPush(db: DB): Promise<number> {\n  const r = await db.execute(`SELECT (${PENDING_OBJECTS_SQL}) + (${PENDING_ATTACHMENTS_SQL}) AS n`);\n  return (r.rows[0]?.n as number) ?? 0;\n}\n\n/** The same backlog `countPendingPush` sums, split by what is actually stuck\n *  (v0.19.3). A queued row and a queued binary fail for different reasons — a\n *  large attachment on a slow link looks identical to a broken connection unless\n *  the two are reported apart. v0.31.1: an Object whose file is still waiting is\n *  counted as the file only (`db/pendingSql.ts`). */\nexport async function countPendingBreakdown(\n  db: DB,\n): Promise<{ objects: number; attachments: number }> {\n  const r = await db.execute(PENDING_BREAKDOWN_SQL);\n  return {\n    objects: (r.rows[0]?.objects as number) ?? 0,\n    attachments: (r.rows[0]?.attachments as number) ?? 0,\n  };\n}\n\nexport async function getObject(db: DB, id: string): Promise<TesseractObject | null> {\n  const r = await db.execute(\n    `SELECT ${OBJECT_COLS}, ${BOOKMARK_COMMENT_COL} FROM objects WHERE id = ?`,\n    [id],\n  );\n  return r.rows[0] ? rowToObject(r.rows[0]) : null;\n}\n\n/** v0.35: the two facts a phone restore needs about a note (`lib/note-restore.ts`):\n *  the `modifiedAt` the desktop's LWW check compares, and whether a local edit is\n *  still waiting to be pushed. Null when the note is not on the phone. */\nexport async function getNoteSyncState(\n  db: DB,\n  id: string,\n): Promise<{ modifiedAt: number; needsPush: boolean } | null> {\n  const r = await db.execute('SELECT modified_at, needs_push FROM objects WHERE id = ?', [id]);\n  const row = r.rows[0];\n  return row ? { modifiedAt: row.modified_at as number, needsPush: row.needs_push === 1 } : null;\n}\n\nexport async function listObjectsByType(db: DB, type: ObjectType, limit = 500): Promise<TesseractObject[]> {\n  const r = await db.execute(\n    `SELECT ${OBJECT_COLS} FROM objects WHERE type = ? AND deleted_at IS NULL ` +\n      'ORDER BY list_pinned DESC, modified_at DESC LIMIT ?',\n    [type, limit],\n  );\n  return r.rows.map(rowToObject);\n}\n\n/** Rows with local edits not yet pushed (D4's push half reads this). Return type\n * includes `draftTags` — the push loop (api/sync.ts) reads it for a mobile_draft row. */\nexport async function listPendingPush(\n  db: DB,\n): Promise<\n  Array<\n    TesseractObject & {\n      draftTags: string[] | null;\n      commentCleared: boolean;\n      speechLanguagesColumn: string | null;\n      transcriptEditedAt: number | null;\n    }\n  >\n> {\n  // v0.31.17: `comment_cleared` is the marker `setBookmarkComment` leaves when the user\n  // empties a link's comment, so the push can send an explicit clear.\n  // v0.37 (ADR-0057): `speech_languages`, the memo's languages fixed at capture, which the\n  // push sends (`pushedSpeechLanguages`) so the desktop decodes the memo in them. Read only\n  // here: it is not part of `TesseractObject`, which the pull also builds.\n  const r = await db.execute(\n    // v0.37 (review N-a): and `transcript_edited_at`, pushed as `transcriptVersion` (`pushedTranscriptVersion`).\n    `SELECT ${OBJECT_COLS}, ${BOOKMARK_COMMENT_COL}, ${COMMENT_CLEARED_COL}, speech_languages, transcript_edited_at FROM objects WHERE needs_push = 1`,\n  );\n  return r.rows.map((row) => ({\n    ...rowToObject(row),\n    commentCleared: row.comment_cleared === 1,\n    speechLanguagesColumn: (row.speech_languages as string | null) ?? null,\n    transcriptEditedAt: typeof row.transcript_edited_at === 'number' ? row.transcript_edited_at : null,\n  }));\n}\n\n/**\n * v0.37 (ADR-0057): the languages the user has chosen, as a capture records them. Waits for\n * the stored setup record with `ready()`'s timeout (a capture must never hang on storage), so\n * the share drain, which runs with no screen mounted, still reads the stored choice; a record\n * that never answers reads as English.\n */\nasync function currentSpeechLanguages(): Promise<string[]> {\n  await setupStore.ready();\n  return setupStore.get().languages;\n}\n\n/**\n * A capture made on the phone (D6/D7) — text note, photo, or voice memo. Client\n * generates the UUIDv7 id (crypto.randomUUID via expo-crypto's polyfill isn't\n * UUIDv7, so the caller passes one in — see lib/uuid.ts). Sets `needs_push=1`;\n * the sync engine's push half does the actual `POST /objects`.\n */\nexport async function createCapture(\n  db: DB,\n  input: {\n    id: string;\n    type: ObjectType;\n    title: string | null;\n    content: string | null;\n    // v0.12 §5.2: a voice memo's raw WAV (transcription input, transient) plus the\n    // stage that immediately queues it for the pipeline runner. Both optional —\n    // note/image captures never set them.\n    wavPath?: string;\n    pendingPipeline?: string;\n    // v0.18.2: a link capture's comment — the words typed around the URL. Written\n    // to `object_ext_bookmark` after the row, and pushed as `IncomingObject.comment`.\n    comment?: string | null;\n    // v0.16.1: recorded length, voice memos only. Unlike wavPath/pendingPipeline\n    // above this one IS pushed (it's a real cross-platform field, not local state).\n    durationMs?: number;\n    // v0.31: when the capture was made, if not now. A share spooled while the app was\n    // closed drains later, and the Stream orders by `created_at`, so it takes the\n    // moment it was shared. `modified_at` stays now: it is the sync's clock.\n    createdAt?: number;\n    // v0.31.11 (ADR-0050): a voice memo captured in `desktop` mode. The phone queues no\n    // pipeline stage for it and the push tells the desktop to transcribe it\n    // (`captureTranscription` in `lib/transcription-mode.ts` decides).\n    transcriptBy?: 'desktop_pending';\n    // v0.31.20 (ADR-0050): the transcription mode in force when this memo was captured, so\n    // the transcribe step decides from it and not from the setting as it stands by then.\n    // Mobile-local: never pushed.\n    transcriptionModeAtCapture?: TranscriptionMode;\n    // v0.37 (ADR-0057): the languages to record on a voice memo. Omitted, the capture reads\n    // the setting as it is now (`currentSpeechLanguages`); a test or a caller that already\n    // knows them passes them. Ignored for anything that is not a voice memo.\n    speechLanguages?: readonly string[];\n  },\n): Promise<void> {\n  const now = nowMs();\n  const contentText = flattenTiptap(input.content);\n  // v0.37 (ADR-0057): a voice memo's speech languages are fixed here, at capture, like its\n  // transcription mode: the transcribe step reads them from the row, never from the setting,\n  // so a language change does not alter memos already queued. Pushed to the desktop.\n  const speechLanguages =\n    input.type === 'voice_memo'\n      ? speechLanguagesColumn(input.speechLanguages ?? (await currentSpeechLanguages()))\n      : null;\n  await db.execute(\n    `INSERT INTO objects (id, type, title, content, source, created_at, modified_at, needs_push, content_text, wav_path, pending_pipeline, duration_ms, transcript_by, transcription_mode_at_capture, speech_languages) ` +\n      'VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?)',\n    [\n      input.id,\n      input.type,\n      input.title,\n      input.content,\n      'capture_stream',\n      input.createdAt ?? now,\n      now,\n      contentText,\n      input.wavPath ?? null,\n      input.pendingPipeline ?? null,\n      input.durationMs ?? null,\n      input.transcriptBy ?? null,\n      input.transcriptionModeAtCapture ?? null,\n      speechLanguages,\n    ],\n  );\n  if (input.comment) {\n    await setBookmarkComment(db, input.id, input.comment);\n  }\n}\n\n/**\n * v0.18.2: write (or clear, with `null`) a link's comment, and flag the row for\n * push. Mirrors desktop's `set_bookmark_comment_core`: blank deletes the row rather\n * than storing `''`, so \"has a comment\" is one condition on both sides.\n *\n * `needs_push=1` on the parent `objects` row is what actually carries it — the sync\n * push sends the comment as a field of the object payload, so the ext table has no\n * dirty flag of its own (same as `object_tags`).\n */\nexport async function setBookmarkComment(\n  db: DB,\n  id: string,\n  comment: string | null,\n): Promise<void> {\n  // v0.35 (ADR-0055 amendment 2): every local writer of a row goes through the note\n  // write gate; refused with `NoteRestoringError` while a phone restore holds it.\n  return noteWriteGate.localWrite(id, () => setBookmarkCommentNow(db, id, comment));\n}\n\nasync function setBookmarkCommentNow(db: DB, id: string, comment: string | null): Promise<void> {\n  const trimmed = comment?.trim();\n  if (trimmed) {\n    await db.execute(SET_COMMENT_SQL, [id, trimmed]);\n  } else {\n    // v0.31.17: a NULL row, not no row, until the clear is pushed: it is how the push\n    // tells \"the user emptied this\" (send `comment: ''`) from \"never had one\" (send\n    // nothing). `clearNeedsPush` drops it once sent; reads see NULL either way.\n    await db.execute(CLEAR_COMMENT_SQL, [id]);\n  }\n  await db.execute('UPDATE objects SET modified_at = ?, needs_push = 1 WHERE id = ?', [nowMs(), id]);\n}\n\n/** D11: title/content edits from the Notes tab. Always sets `needs_push=1`. */\nexport async function patchLocalObject(\n  db: DB,\n  id: string,\n  patch: { title?: string | null; content?: string | null },\n): Promise<void> {\n  // v0.35 (ADR-0055 amendment 2): the note screen's body and title saves and the list\n  // rename all land here, so this is where the note write gate stands. Refused with\n  // `NoteRestoringError` while a phone restore holds the note; a write already running\n  // when the restore starts finishes first (`hold` waits for it).\n  return noteWriteGate.localWrite(id, () => patchLocalObjectNow(db, id, patch));\n}\n\nasync function patchLocalObjectNow(\n  db: DB,\n  id: string,\n  patch: { title?: string | null; content?: string | null },\n): Promise<void> {\n  const now = nowMs();\n  if (patch.title !== undefined) {\n    await db.execute('UPDATE objects SET title = ? WHERE id = ?', [patch.title, id]);\n  }\n  if (patch.content !== undefined) {\n    const contentText = flattenTiptap(patch.content);\n    await db.execute('UPDATE objects SET content = ?, content_text = ? WHERE id = ?', [\n      patch.content,\n      contentText,\n      id,\n    ]);\n  }\n  await db.execute('UPDATE objects SET modified_at = ?, needs_push = 1 WHERE id = ?', [now, id]);\n}\n\n/**\n * D4 pull half: upsert a row pulled from `GET /objects`. Rows with local unpushed\n * edits (`needs_push=1`) are skipped — the local edit wins until it's pushed\n * (push-first ordering in the sync engine makes this rare, D4).\n *\n * v0.15 Part A2: also reconciles per-object `object_tags`/`object_ext_task`/\n * `object_ext_contact` rows when the pulled payload carries them (`GET /objects`'s\n * enriched pull payload — see `list_since_core` on the desktop side). A response\n * that never carries these fields (the PATCH-409/POST-409 `current` row — those\n * come from `fetch_one`, not the enriched pull) leaves them `undefined`, which is\n * a plain \"nothing to reconcile\" no-op here, not an error — never treat `undefined`\n * as \"the object now has zero tags.\"\n *\n * v0.31.1: returns true when the row's Collection wasn't on the phone, so its\n * membership was dropped (see below). The pull uses that to fetch the row again once\n * the Collection is here (`api/sync.ts`, `REPULL_KEY`).\n */\nexport async function upsertFromServer(\n  db: DB,\n  obj: TesseractObject,\n  knownTagIds?: ReadonlySet<string>,\n  desktopKnowsMark = false,\n): Promise<boolean> {\n  const existing = await db.execute('SELECT needs_push, transcript_by, content_text FROM objects WHERE id = ?', [\n    obj.id,\n  ]);\n  const local = existing.rows[0];\n  if (local && local.needs_push === 1) {\n    return false;\n  }\n  const contentText = flattenTiptap(obj.content);\n\n  // Everything below is ONE transaction. Un-transacted, this function was ~10\n  // separate auto-commits per object — the row, its tag delete, two statements per\n  // tag, the ext rows — against a page carrying up to 500 objects. The write set is\n  // unchanged; only the number of commits is.\n  //\n  // Deliberately per-OBJECT, not per-page. The pull tolerates partial failure by\n  // design so the cursor can always advance (see the tag note below); a page-wide\n  // transaction would roll back 499 good rows for one bad one and hand back the\n  // wedge this granularity exists to prevent.\n  let dropped = false;\n  await db.transaction(async (tx) => {\n    dropped = await upsertFromServerInTx(tx, obj, contentText, knownTagIds, desktopKnowsMark);\n  });\n\n  // v0.31.10 (ADR-0049): the desktop's full-window transcript has just replaced this\n  // phone's short-window draft. Quietly, but Diagnostics says how many words it\n  // changed, so how often a draft was wrong stays measurable. After the commit, so a\n  // rolled-back write records nothing; best-effort, like every timing record.\n  if (local && desktopFinalisesDraft(local.transcript_by as TranscriptBy | null, obj.transcriptBy)) {\n    recordTiming(\n      desktopTranscriptTiming(obj.id, wordsChanged((local.content_text as string) ?? null, contentText), nowMs()),\n    );\n  }\n  return dropped;\n}\n\n/**\n * v0.35 (final review F2/F3): write a phone restore's answer through the pull's own\n * write (`upsertFromServerInTx`), and say truthfully whether it was written.\n *\n * `upsertFromServer` checks `needs_push` with one statement and writes in a later\n * transaction, and returns a Collection-repair flag, not \"written\". Here the check and\n * the write share one transaction, and the row is read back afterwards with the same\n * columns `getObject` reads (mobile-only fields included), so the caller can seed the\n * note's query cache from what the database really holds. `written` is true only when\n * that read-back matches the answer's `modifiedAt` and content and has nothing to push.\n * A failed read-back after a committed write reports `local: null`.\n */\nexport async function applyRestoredNote(\n  db: DB,\n  obj: TesseractObject,\n): Promise<{ written: boolean; local: TesseractObject | null }> {\n  let skipped = false;\n  await db.transaction(async (tx) => {\n    const r = await tx.execute('SELECT needs_push FROM objects WHERE id = ?', [obj.id]);\n    if (r.rows[0]?.needs_push === 1) {\n      skipped = true;\n      return;\n    }\n    await upsertFromServerInTx(tx, obj, flattenTiptap(obj.content));\n  });\n  let local: (TesseractObject & { needsPush: boolean }) | null;\n  try {\n    const r = await db.execute(`SELECT ${OBJECT_COLS}, ${BOOKMARK_COMMENT_COL} FROM objects WHERE id = ?`, [obj.id]);\n    local = r.rows[0] ? rowToObject(r.rows[0]) : null;\n  } catch {\n    return { written: !skipped, local: null };\n  }\n  const matches =\n    !!local && !local.needsPush && local.modifiedAt === obj.modifiedAt && local.content === obj.content;\n  return { written: !skipped && matches, local };\n}\n\n/**\n * v0.35 round 10: take the desktop's row over a phone row whose push the desktop refused\n * (the user chose \"Take the desktop's version\" in History). Unlike every other server\n * write, this one replaces a row with `needs_push = 1`.\n *\n * Round 11: the phone's title and body, where they differ from the desktop's, are kept as\n * a phone copy (`lib/phone-copy.ts`, a `sync_meta` row) **in the same transaction** as the\n * write that replaces them, so no process death can leave the phone's text overwritten\n * with no copy, and the note screen offers it whether or not the phone can edit the\n * desktop's version. Throws (nothing committed, nothing copied) when the transaction\n * fails. Runs inside a restore-style hold, with the note's editor closed\n * (`lib/take-desktop-row.ts`). `local` is the row read back afterwards, or null when that\n * read failed.\n */\nexport async function applyDesktopRowOverPending(\n  db: DB,\n  obj: TesseractObject,\n  setAsideAt: number = nowMs(),\n): Promise<{ local: TesseractObject | null; copied: boolean }> {\n  let copied = false;\n  await db.transaction(async (tx) => {\n    const r = await tx.execute('SELECT title, content, content_format FROM objects WHERE id = ?', [obj.id]);\n    const row = r.rows[0];\n    if (row) {\n      const copy = phoneCopyFor(\n        {\n          title: (row.title as string | null | undefined) ?? null,\n          content: (row.content as string | null | undefined) ?? null,\n          contentFormat: (row.content_format as string | null | undefined) ?? null,\n        },\n        obj,\n        setAsideAt,\n      );\n      if (copy) {\n        await tx.execute(PUT_PHONE_COPY_SQL, [phoneCopyKey(obj.id, setAsideAt), encodePhoneCopy(copy)]);\n        copied = true;\n      }\n    }\n    await upsertFromServerInTx(tx, obj, flattenTiptap(obj.content));\n    // Round 12: the conflict this resolves is over; the note screen stops pointing to History.\n    await tx.execute(DELETE_PUSH_REFUSAL_SQL, [pushRefusalKey(obj.id)]);\n  });\n  try {\n    const r = await db.execute(`SELECT ${OBJECT_COLS}, ${BOOKMARK_COMMENT_COL} FROM objects WHERE id = ?`, [obj.id]);\n    return { local: r.rows[0] ? rowToObject(r.rows[0]) : null, copied };\n  } catch {\n    return { local: null, copied };\n  }\n}\n\n/** v0.35 round 11: a note's phone copies, newest first (`lib/phone-copy.ts`). A value that\n *  no longer parses is left in place and skipped, never deleted unseen. */\nexport async function listPhoneCopies(db: DB, noteId: string): Promise<StoredPhoneCopy[]> {\n  const prefix = phoneCopyKeyPrefix(noteId);\n  const r = await db.execute(LIST_PHONE_COPIES_SQL, [prefix.length, prefix]);\n  const out: StoredPhoneCopy[] = [];\n  for (const row of r.rows) {\n    const copy = parsePhoneCopy(row.value);\n    if (copy) out.push({ key: row.key as string, copy });\n  }\n  return out;\n}\n\n/**\n * v0.35 round 11: one part of a phone copy was used (its save succeeded) or the whole copy\n * was discarded (`part` null). Read and written in one transaction, so two parts used one\n * after the other can't bring back the first.\n *\n * Round 13: false (nothing removed) when a part was \"used\" on a note that is no longer on\n * the phone: a save into a row that is gone writes nothing (`patchLocalObject` updates no\n * row), so the copy is all that holds that text. True when the copy is already gone (it\n * became a note of its own, `lib/phone-copy-rescue.ts`): nothing is left to remove.\n */\nexport async function removePhoneCopyPart(\n  db: DB,\n  noteId: string,\n  key: string,\n  part: PhoneCopyPart | null,\n): Promise<boolean> {\n  let removed = true;\n  await db.transaction(async (tx) => {\n    if (part === null) {\n      await tx.execute(DELETE_PHONE_COPY_SQL, [key]);\n      return;\n    }\n    const r = await tx.execute(GET_PHONE_COPY_SQL, [key]);\n    const copy = parsePhoneCopy(r.rows[0]?.value);\n    if (!copy) return;\n    const owner = await tx.execute('SELECT 1 FROM objects WHERE id = ?', [noteId]);\n    if (owner.rows.length === 0) {\n      removed = false;\n      return;\n    }\n    const next = withoutPart(copy, part);\n    if (next) await tx.execute(PUT_PHONE_COPY_SQL, [key, encodePhoneCopy(next)]);\n    else await tx.execute(DELETE_PHONE_COPY_SQL, [key]);\n  });\n  return removed;\n}\n\nfunction execIn(tx: { execute: DB['execute'] }): SqlExec {\n  return (sql, params) => tx.execute(sql, params);\n}\n\n/**\n * v0.35 round 13: phone copies whose note is no longer on the phone become notes of their\n * own (`lib/phone-copy-rescue.ts`): every such copy, or only `noteId`'s. One transaction;\n * the note's absence is read inside it. Run at the end of each sync's tombstone step (for\n * a copy a build before round 13 orphaned) and from a missing note's screen. Returns the\n * new notes' ids.\n */\nexport async function rescueOrphanPhoneCopies(db: DB, noteId?: string): Promise<string[]> {\n  let made: string[] = [];\n  await db.transaction(async (tx) => {\n    const exec = execIn(tx);\n    const opts = { reason: 'deleted' as const, now: nowMs(), newId: uuidv7 };\n    if (noteId === undefined) {\n      made = await rescuePhoneCopies(exec, { kind: 'orphans' }, opts);\n      return;\n    }\n    // v0.36 review: a note in the desktop's Trash counts as gone here too.\n    const owner = await tx.execute(REACHABLE_NOTE_SQL, [noteId]);\n    if (owner.rows.length > 0) return;\n    made = await rescuePhoneCopies(exec, { kind: 'note', noteId }, opts);\n  });\n  return made;\n}\n\n/** v0.35 round 13: the marker of a note a phone copy became, or null. */\nexport async function getPhoneCopyRescue(db: DB, noteId: string): Promise<PhoneCopyRescue | null> {\n  const r = await db.execute(GET_PHONE_COPY_SQL, [phoneCopyRescueKey(noteId)]);\n  return parsePhoneCopyRescue(r.rows[0]?.value);\n}\n\n/** v0.35 round 13: the user read the rescued note's strip and dismissed it. */\nexport async function dismissPhoneCopyRescue(db: DB, noteId: string): Promise<void> {\n  await db.execute(DELETE_PHONE_COPY_SQL, [phoneCopyRescueKey(noteId)]);\n}\n\n/**\n * v0.35 round 13: what a note that is no longer on the phone left behind: the notes its\n * phone copies became (while they are still on the phone), and copies not yet turned\n * into notes.\n */\nexport async function missingNoteLeftovers(\n  db: DB,\n  noteId: string,\n): Promise<{ rescued: { id: string; title: string | null }[]; leftover: number }> {\n  const markers = await db.execute(LIST_PHONE_COPY_RESCUES_SQL, [\n    PHONE_COPY_RESCUE_KEY_PREFIX.length,\n    PHONE_COPY_RESCUE_KEY_PREFIX,\n  ]);\n  const rescued: { id: string; title: string | null }[] = [];\n  for (const row of markers.rows) {\n    const marker = parsePhoneCopyRescue(row.value);\n    if (!marker || marker.fromNoteId !== noteId) continue;\n    const id = String(row.key).slice(PHONE_COPY_RESCUE_KEY_PREFIX.length);\n    const r = await db.execute('SELECT title FROM objects WHERE id = ?', [id]);\n    const note = r.rows[0];\n    if (note) rescued.push({ id, title: (note.title as string | null | undefined) ?? null });\n  }\n  return { rescued, leftover: (await listPhoneCopies(db, noteId)).length };\n}\n\nasync function upsertFromServerInTx(\n  tx: Transaction,\n  obj: TesseractObject,\n  contentText: string | null,\n  knownTagIds?: ReadonlySet<string>,\n  desktopKnowsMark = false,\n): Promise<boolean> {\n  // v0.15 Part A: defensive against a same-pull-page race — Part A's reorder runs\n  // `replaceCollections` before any object pull, so the referenced collection\n  // should already exist locally; if it's still somehow absent, null the FK\n  // column instead of letting op-sqlite's FK constraint abort the whole sync. See\n  // docs/records/KNOWN_ISSUES.md §v0.15 — this was the mobile FK crash's root cause.\n  //\n  // v0.31.1: \"the next cycle repairs it\" was not true. The next cycle only re-sends\n  // rows past the cursor, so an Object that isn't edited again stayed Unfiled for\n  // good: a freshly paired phone's folders held only what the desktop had touched\n  // since the pairing. The caller now re-pulls from here (`api/sync.ts`).\n  let primaryCollectionId = obj.primaryCollectionId;\n  let dropped = false;\n  if (primaryCollectionId != null) {\n    const coll = await tx.execute('SELECT 1 FROM collections WHERE id = ?', [primaryCollectionId]);\n    if (coll.rows.length === 0) {\n      primaryCollectionId = null;\n      dropped = true;\n    }\n  }\n\n  // Explicit column list rather than interpolating OBJECT_COLS (which also carries\n  // v0.12's local-only pending_pipeline/draft_tags, and v0.26's pipeline_error) — a\n  // server pull must never touch mobile-local pipeline state, so those columns are\n  // deliberately absent from both the INSERT and the ON CONFLICT UPDATE below (left\n  // as whatever they already are locally; default NULL on a genuinely first-seen\n  // row).\n  //\n  // **This is why OBJECT_COLS must never be interpolated into a write.** It is a\n  // read list and it grows: v0.26 added `pipeline_error` to it, and had that string\n  // been spliced in here the pull would have blanked the reason a memo failed on\n  // every cycle — silently, and only on rows the desktop happened to send back.\n  await tx.execute(\n    `INSERT INTO objects (\n        id, type, title, ai_title, ai_summary, content, source, created_at, modified_at,\n        primary_collection_id, pinned, list_pinned, canvas_id, canvas_x, canvas_y, deleted_at,\n        ai_enriched_by, needs_push, content_text, content_format, duration_ms, transcript_by,\n        transcript_segments, transcript_edited_at, transcript_original\n      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ` +\n      'ON CONFLICT(id) DO UPDATE SET ' +\n      'type=excluded.type, title=excluded.title, ai_title=excluded.ai_title, ai_summary=excluded.ai_summary, ' +\n      'content=excluded.content, source=excluded.source, created_at=excluded.created_at, ' +\n      'modified_at=excluded.modified_at, primary_collection_id=excluded.primary_collection_id, ' +\n      'pinned=excluded.pinned, list_pinned=excluded.list_pinned, canvas_id=excluded.canvas_id, ' +\n      'canvas_x=excluded.canvas_x, canvas_y=excluded.canvas_y, deleted_at=excluded.deleted_at, ' +\n      'ai_enriched_by=excluded.ai_enriched_by, needs_push=0, content_text=excluded.content_text, ' +\n      // COALESCE, not a plain overwrite: a pull that predates the desktop having\n      // `duration_ms` (or any row the desktop hasn't been told about) must not blank\n      // the local value. v0.31.12: the phone is no longer its only writer. A shared\n      // voice note captured in `desktop` mode has none here (no `decode` step), the\n      // desktop fills it from its own decode (`fill_missing_duration`), and this is\n      // where it arrives. The desktop never replaces a length the phone pushed.\n      'content_format=excluded.content_format, duration_ms=COALESCE(excluded.duration_ms, objects.duration_ms), ' +\n      // v0.31.10 (ADR-0049): COALESCE for the same reason. An older desktop never\n      // sends `transcriptBy`, and by the contract no desktop replaces a draft with\n      // NULL, so a missing value keeps the local one (a draft stays labelled).\n      // v0.37 (ADR-0058, 2026-12-08): except the Incomplete mark, which the desktop clears\n      // (auto-accept, or a phone that kept it) by sending none (`pullTranscriptBySql`), but only\n      // a desktop that knows the mark (review of 2026-12-09, F1; `desktopKnowsMark`).\n      `transcript_by=${pullTranscriptBySql(desktopKnowsMark)}, ` +\n      // v0.31.31 (ADR-0054): taken when the desktop sent the field (null clears: an edit,\n      // or other words); an older desktop sends none, and the phone's own stay.\n      'transcript_segments=CASE WHEN ? THEN excluded.transcript_segments ELSE objects.transcript_segments END, ' +\n      // v0.37 (review of 2026-12-09, N-a): the words' version, when the desktop served one.\n      `transcript_edited_at=${PULL_TRANSCRIPT_EDITED_AT_SQL}, ` +\n      // v0.37.1 (ADR-0057, 2026-12-10): the original of the words just taken, or none\n      // (`pulledOriginalColumn`); `rederiveTranscripts` then shows them in this phone's script.\n      'transcript_original=excluded.transcript_original',\n    [\n      obj.id,\n      obj.type,\n      obj.title,\n      obj.aiTitle,\n      obj.aiSummary,\n      obj.content,\n      obj.source,\n      obj.createdAt,\n      obj.modifiedAt,\n      primaryCollectionId,\n      obj.pinned ? 1 : 0,\n      obj.listPinned ? 1 : 0,\n      obj.canvasId,\n      obj.canvasX,\n      obj.canvasY,\n      obj.deletedAt,\n      obj.aiEnrichedBy,\n      0,\n      contentText,\n      obj.contentFormat,\n      obj.durationMs ?? null,\n      obj.transcriptBy ?? null,\n      segmentsColumn(obj.transcriptSegments),\n      typeof obj.transcriptVersion === 'number' ? obj.transcriptVersion : null,\n      pulledOriginalColumn(obj.type, obj.transcriptOriginal),\n      obj.transcriptSegments !== undefined ? 1 : 0,\n    ],\n  );\n\n  // v0.15 Part A2: tag membership — targeted per-object delete+reinsert, NOT the\n  // wholesale `replaceTags` cascade risk (that only touches the `tags` vocabulary\n  // table). The tag ids themselves should already exist locally by this point —\n  // Part A's reorder runs `replaceTags` before any object pull in the same cycle.\n  //\n  // v0.20: \"should\", not \"must\". If `replaceTags` failed this cycle its error is\n  // caught into the run's `errors[]` and the pull continues regardless, so an\n  // unknown tag id can still arrive here — and `INSERT OR IGNORE` does **not**\n  // suppress a foreign-key violation (SQLite: IGNORE behaves as ABORT for FK\n  // constraints), so it threw out of `runSyncInner` before the cursor commit and\n  // wedged every later sync. Skipping the link is the same defensive shape as the\n  // `primary_collection_id` guard above: the next cycle repairs it once the\n  // vocabulary genuinely lands. A pull must always be able to advance the cursor.\n  //\n  // `knownTagIds`, when the caller supplies it, is that same existence check read\n  // once for a whole pull instead of once per tag — `loadKnownTagIds` below. It is\n  // optional because the 409-conflict callers (`pushObject`/`patchObject` handing\n  // back `e.current`) run before the vocabulary is pulled and have no set to give;\n  // they keep the per-tag SELECT, which is the identical predicate.\n  if (obj.tags !== undefined) {\n    await tx.execute('DELETE FROM object_tags WHERE object_id = ?', [obj.id]);\n    for (const tag of obj.tags) {\n      // v0.31.1: a skipped link is a dropped one too — re-pulled like a membership.\n      if (knownTagIds !== undefined) {\n        if (!knownTagIds.has(tag.id)) {\n          dropped = true;\n          continue;\n        }\n      } else {\n        const known = await tx.execute('SELECT 1 FROM tags WHERE id = ?', [tag.id]);\n        if (known.rows.length === 0) {\n          dropped = true;\n          continue;\n        }\n      }\n      await tx.execute('INSERT OR IGNORE INTO object_tags (object_id, tag_id) VALUES (?, ?)', [obj.id, tag.id]);\n    }\n  }\n  if (obj.extTask) {\n    await tx.execute(\n      'INSERT INTO object_ext_task (object_id, status, due_date) VALUES (?, ?, ?) ' +\n        'ON CONFLICT(object_id) DO UPDATE SET status = excluded.status, due_date = excluded.due_date',\n      [obj.id, obj.extTask.status, obj.extTask.dueDate],\n    );\n  }\n  // v0.18.2: `undefined` means the payload said nothing (the PATCH/POST-409\n  // `current` row comes from `fetch_one`, which does carry it — but a pre-v0.18.2\n  // desktop never will). `null` inside the object DOES mean \"cleared\", so the two\n  // cases are deliberately distinguished rather than collapsed to a falsy check.\n  if (obj.extBookmark !== undefined && obj.extBookmark !== null) {\n    if (obj.extBookmark.comment) {\n      await tx.execute(\n        'INSERT INTO object_ext_bookmark (object_id, comment) VALUES (?, ?) ' +\n          'ON CONFLICT(object_id) DO UPDATE SET comment = excluded.comment',\n        [obj.id, obj.extBookmark.comment],\n      );\n    } else {\n      await tx.execute('DELETE FROM object_ext_bookmark WHERE object_id = ?', [obj.id]);\n    }\n  }\n  if (obj.extContact) {\n    await tx.execute(\n      'INSERT INTO object_ext_contact (object_id, email, phone, handle) VALUES (?, ?, ?, ?) ' +\n        'ON CONFLICT(object_id) DO UPDATE SET email = excluded.email, phone = excluded.phone, handle = excluded.handle',\n      [obj.id, obj.extContact.email, obj.extContact.phone, obj.extContact.handle],\n    );\n  }\n  return dropped;\n}\n\n/**\n * The local tag vocabulary as an id set, for `upsertFromServer`'s `knownTagIds`.\n * Read once per pull, immediately after `replaceTags` has landed this cycle's\n * vocabulary — nothing between that point and the end of the pull creates a tag,\n * so a snapshot is as accurate as the per-tag SELECT it replaces.\n *\n * The predicate it stands in for is load-bearing, not an optimisation: `INSERT OR\n * IGNORE` does **not** suppress a foreign-key violation, so linking an object to a\n * tag id this phone hasn't got throws out of the pull before the cursor commits and\n * wedges every later sync (docs/records/KNOWN_ISSUES.md § \"Mobile sync wedged permanently on a\n * re-created tag id\"). Skipping the link is what lets the next cycle repair it.\n */\nexport async function loadKnownTagIds(db: DB): Promise<Set<string>> {\n  const r = await db.execute('SELECT id FROM tags');\n  const ids = new Set<string>();\n  for (const row of r.rows) {\n    ids.add(row.id as string);\n  }\n  return ids;\n}\n\n// v0.26 (ADR-0041) D3: the one ordering expression for the transcription queue, and\n// `lib/queue-reorder.ts`'s `sortQueue` must stay equal to it — the screen sorts in\n// JS what this sorts in SQL, and a disagreement shows up as a row that jumps when\n// the list refetches.\n//\n// `pipeline_priority` is NULL for every row until something is dragged, so\n// COALESCE collapses to `created_at ASC`: exactly the order this query has always\n// used, and exactly the order the Capture Stream shows. A pinned priority is in the\n// same units (epoch ms), so a dragged row can land anywhere in that sequence\n// including below rows that were never touched.\nconst PIPELINE_ORDER = 'ORDER BY COALESCE(pipeline_priority, created_at) ASC, created_at ASC';\n\n/** v0.12 §5.2: rows with a pipeline stage still pending (transcribe/mold) — the\n * queue processes one memo at a time (D3's serial discipline). Excludes the\n * terminal `:failed` marker (D8) — those wait for an explicit manual retry\n * (`retryPipelineStage`, or v0.26's `retryAllStuckPipeline`) rather than being\n * picked up by the automatic scan.\n *\n * v0.26: two changes, and both are about not spinning. The order is now D3's\n * (above), and a row inside its backoff window is skipped rather than retried —\n * without that predicate the `for(;;)` in `pipeline.ts` would simply re-select the\n * row it just failed and burn the whole auto-retry budget in under a second, which\n * is fault 2 of the three this phase fixes. */\nexport async function listPendingPipeline(\n  db: DB,\n  now: number = nowMs(),\n): Promise<\n  {\n    id: string;\n    stage: string;\n    wavPath: string | null;\n    durationMs: number | null;\n    modeAtCapture: TranscriptionMode;\n    speechLanguages: string[];\n  }[]\n> {\n  const r = await db.execute(\n    `SELECT id, pending_pipeline, wav_path, duration_ms, transcription_mode_at_capture, speech_languages FROM objects WHERE pending_pipeline IS NOT NULL ` +\n      `AND pending_pipeline NOT LIKE '%:failed' AND deleted_at IS NULL ` +\n      // v0.30.6: a draft the desktop has already titled is not work.\n      `AND NOT ${DRAFT_SUPERSEDED} ` +\n      // v0.37: nor is a speech step on a memo the desktop has already transcribed.\n      `AND NOT ${DESKTOP_TRANSCRIBED} ` +\n      `AND (pipeline_next_at IS NULL OR pipeline_next_at <= ?) ${PIPELINE_ORDER}`,\n    [now],\n  );\n  return r.rows.map((row) => ({\n    id: row.id as string,\n    stage: row.pending_pipeline as string,\n    wavPath: (row.wav_path as string) ?? null,\n    // v0.31.1: sizes the step's deadline (`stepDeadlineMs`).\n    durationMs: (row.duration_ms as number) ?? null,\n    // v0.31.20 (ADR-0050): the mode when the memo was captured, not the mode now. NULL\n    // (a row from before the column) reads as `both`, the safe direction.\n    modeAtCapture: parseTranscriptionMode(row.transcription_mode_at_capture),\n    // v0.37 (ADR-0057): the languages chosen when the memo was captured, not the setting\n    // now. NULL (a memo from before the column) reads as English, as it was transcribed then.\n    speechLanguages: memoSpeechLanguages(row.speech_languages),\n  }));\n}\n\n/** v0.26: the earliest time a backed-off row becomes workable again, or null if\n * nothing is waiting. The drain uses it to sleep rather than return: it is holding a\n * foreground service and the whole point of that service is that waiting 30 seconds\n * is now something the phone can do. Without this, a backoff would mean \"nothing\n * happens until the user next opens the app\", which is the foreground-only\n * behaviour this phase exists to remove. */\nexport async function nextPipelineWakeAt(db: DB, now: number = nowMs()): Promise<number | null> {\n  const r = await db.execute(\n    'SELECT MIN(pipeline_next_at) AS at FROM objects WHERE pending_pipeline IS NOT NULL ' +\n      `AND pending_pipeline NOT LIKE '%:failed' AND deleted_at IS NULL AND pipeline_next_at > ? ` +\n      `AND NOT ${DRAFT_SUPERSEDED} AND NOT ${DESKTOP_TRANSCRIBED}`,\n    [now],\n  );\n  return (r.rows[0]?.at as number) ?? null;\n}\n\n/** v0.26 (ADR-0041): a row of `/transcription-queue`. Everything still carrying a\n * pipeline stage, failed ones included — the screen's whole point is that the queue\n * stops being a thing nobody can see, so it shows the rows the automatic scan is\n * deliberately ignoring too. */\nexport interface PipelineQueueRow {\n  id: string;\n  stage: string;\n  title: string | null;\n  createdAt: number;\n  durationMs: number | null;\n  error: string | null;\n  nextAt: number | null;\n  startedAt: number | null;\n  priority: number | null;\n  /** The WAV is the only possible input to `transcribe`; without it the row is\n   *  terminal no matter how many times it is retried. */\n  hasWav: boolean;\n}\n\nexport async function listPipelineQueue(db: DB, limit = 200): Promise<PipelineQueueRow[]> {\n  const r = await db.execute(\n    'SELECT id, pending_pipeline, title, ai_title, created_at, duration_ms, wav_path, ' +\n      'pipeline_error, pipeline_next_at, pipeline_started_at, pipeline_priority ' +\n      `FROM objects WHERE pending_pipeline IS NOT NULL AND deleted_at IS NULL ` +\n      `AND NOT ${DRAFT_SUPERSEDED} ${PIPELINE_ORDER} LIMIT ?`,\n    [limit],\n  );\n  return r.rows.map((row) => ({\n    id: row.id as string,\n    stage: row.pending_pipeline as string,\n    // A memo in the queue has no transcript yet, so `ai_title` is normally null\n    // too — the screen falls back to \"Voice memo\" and the capture time, which is\n    // the same thing the desktop card now says (v0.26 step 9).\n    title: ((row.title as string) ?? (row.ai_title as string)) ?? null,\n    createdAt: row.created_at as number,\n    durationMs: (row.duration_ms as number) ?? null,\n    error: (row.pipeline_error as string) ?? null,\n    nextAt: (row.pipeline_next_at as number) ?? null,\n    startedAt: (row.pipeline_started_at as number) ?? null,\n    priority: (row.pipeline_priority as number) ?? null,\n    hasWav: !!row.wav_path,\n  }));\n}\n\n/** v0.37 (ADR-0058, 2026-12-10): every memo with a pipeline step, as the model-change gate\n * needs it. The rules of what counts are the pure `countsTowardSpeechQueue`\n * (`ai/setup/changeGate.ts`), so each state is tested there rather than in SQL here; this\n * read only skips deleted memos and the drafting rows no queue read ever shows. */\nexport async function listSpeechQueueRows(db: DB): Promise<SpeechQueueRow[]> {\n  const r = await db.execute(\n    'SELECT pending_pipeline, transcript_by, transcription_mode_at_capture, speech_languages FROM objects ' +\n      `WHERE pending_pipeline IS NOT NULL AND deleted_at IS NULL AND NOT ${DRAFT_SUPERSEDED}`,\n  );\n  return r.rows.map((row) => ({\n    stage: (row.pending_pipeline as string) ?? null,\n    transcriptBy: (row.transcript_by as string) ?? null,\n    modeAtCapture: parseTranscriptionMode(row.transcription_mode_at_capture),\n    speechLanguages: memoSpeechLanguages(row.speech_languages),\n  }));\n}\n\n/** The two counts the Stream's queue sheet and the Settings row show. Kept as one\n * statement rather than reading `listPipelineQueue` and counting in JS: both\n * surfaces refetch on a timer and neither needs the rows. */\nexport async function countPipelineQueue(db: DB): Promise<{ pending: number; failed: number }> {\n  const r = await db.execute(\n    'SELECT ' +\n      `SUM(CASE WHEN pending_pipeline LIKE '%:failed' THEN 0 ELSE 1 END) AS pending, ` +\n      `SUM(CASE WHEN pending_pipeline LIKE '%:failed' THEN 1 ELSE 0 END) AS failed ` +\n      'FROM objects WHERE pending_pipeline IS NOT NULL AND deleted_at IS NULL ' +\n      `AND NOT ${DRAFT_SUPERSEDED}`,\n  );\n  return {\n    // SUM over zero rows is NULL, not 0.\n    pending: (r.rows[0]?.pending as number) ?? 0,\n    failed: (r.rows[0]?.failed as number) ?? 0,\n  };\n}\n\n/** \"Retry all failed\" — the button that has to clear the four memos already stuck\n * in the live Vault (exit criterion 6). Resets every terminal row to its bare step\n * name and drops the backoff, so the next drain picks them all up.\n *\n * **`pipeline_error` is deliberately NOT cleared.** ADR-0030 Part 2: the reason is\n * cleared by success and only by success. Wiping it here would blank the screen at\n * the exact moment the user is trying to find out what went wrong, and if the retry\n * fails the same way they would have learnt nothing. */\nexport async function retryAllStuckPipeline(db: DB): Promise<number> {\n  // v0.37: under the speech-queue lock, as `retryPipelineStage`.\n  const r = await speechQueueLock.run(() =>\n    db.execute(\n      'UPDATE objects SET pending_pipeline = substr(pending_pipeline, 1, instr(pending_pipeline, ' +\n        \"':') - 1), pipeline_next_at = NULL, pipeline_started_at = NULL \" +\n        `WHERE pending_pipeline LIKE '%:failed' AND deleted_at IS NULL`,\n    ),\n  );\n  return r.rowsAffected;\n}\n\n/** D3: pin a row's position in the worked order. `lib/queue-reorder.ts` computes\n * the number; this only stores it. */\nexport async function setPipelinePriority(db: DB, id: string, priority: number): Promise<void> {\n  await db.execute('UPDATE objects SET pipeline_priority = ? WHERE id = ?', [priority, id]);\n}\n\n/** Stamped at the top of a stage and cleared when it ends — what lets the queue\n * screen say \"working on this one\" without inventing a second source of truth. */\nexport async function markPipelineStarted(db: DB, id: string, at: number = nowMs()): Promise<void> {\n  await db.execute('UPDATE objects SET pipeline_started_at = ? WHERE id = ?', [at, id]);\n}\n\n/** ADR-0030 applied to mobile: a stage that fails records WHY, alongside the stage\n * string the old bare `catch {}` was the only thing to write.\n *\n * `nextAt` is the backoff (`nextRetryDelayMs`); pass `null` for a terminal failure,\n * where there is nothing left to wait for. */\nexport async function recordPipelineFailure(\n  db: DB,\n  id: string,\n  fromStage: string,\n  stage: string,\n  reason: string,\n  nextAt: number | null,\n): Promise<void> {\n  // v0.37 (review N-b): only over the stage the step started from (`RECORD_PIPELINE_FAILURE_SQL`).\n  await db.execute(RECORD_PIPELINE_FAILURE_SQL, [stage, reason, nextAt, id, fromStage]);\n}\n\n/** v0.26: the WAV this row points at is gone, so stop pointing at it.\n *\n * Without this, `wav_path` stays set on a row whose file no longer exists and\n * `listPipelineQueue`'s `hasWav` — which is what the row menu uses to decide whether\n * a retry is worth offering — reports a recording that is not there. The menu would\n * then offer a Retry that can only fast-fail again, which is the one thing the\n * terminal-on-first-attempt rule exists to avoid. Clearing the path makes `hasWav`\n * mean what its name says.\n *\n * Deliberately a separate statement from `recordPipelineFailure` rather than a fifth\n * parameter on it: every other failure must leave `wav_path` exactly alone, because\n * losing it is what makes a memo unrecoverable. */\nexport async function clearMissingWav(db: DB, id: string): Promise<void> {\n  await db.execute('UPDATE objects SET wav_path = NULL WHERE id = ?', [id]);\n}\n\n/** Set (or clear, with `null`) the local pipeline stage marker directly (D8's\n * failure-bookkeeping — see `nextStageOnFailure`/`retryPipelineStage` for the two\n * writers that actually compute the string that goes here). */\nexport async function setPipelineStage(db: DB, id: string, stage: string | null): Promise<void> {\n  await db.execute('UPDATE objects SET pending_pipeline = ? WHERE id = ?', [stage, id]);\n}\n\n/** D3 step 1 (transcribe): write the transcript (already Tiptap-wrapped by the\n * caller, matching v0.11's plain-text capture shim), clear the transient\n * `wav_path` (the file itself is deleted by the pipeline runner), advance to 'mold'.\n *\n * v0.31.10 (ADR-0049): and who wrote it — `'mobile_draft'` for a short-window\n * transcript the desktop will replace, NULL for a final one. v0.31.11: the caller\n * decides with `transcriptByAfterPhone`, which also asks the transcription mode.\n * v0.31.31: never over a transcript the user edited (`APPLY_TRANSCRIPT_SQL`). */\n/** v0.37: hand a Both-mode memo no phone model can transcribe to the desktop\n *  (`HAND_TO_DESKTOP_SQL`). Returns whether the row changed. */\nexport async function handMemoToDesktop(db: DB, id: string): Promise<boolean> {\n  const res = await db.execute(HAND_TO_DESKTOP_SQL, [nowMs(), id]);\n  return (res.rowsAffected ?? 0) > 0;\n}\n\nexport async function applyTranscript(\n  db: DB,\n  id: string,\n  contentJson: string,\n  transcriptBy: 'mobile_draft' | null,\n  segments: readonly TranscriptSegment[] = [],\n  original: string | null = null,\n): Promise<boolean> {\n  const contentText = flattenTiptap(contentJson);\n  let applied = false;\n  // v0.37.1 (ADR-0057, 2026-12-10): the words and their original commit together.\n  await db.transaction(async (tx) => {\n    const r = await tx.execute(APPLY_TRANSCRIPT_SQL, [contentJson, contentText, transcriptBy, segmentsColumn(segments), id]);\n    // v0.37 (review of 2026-12-10, B1): true only when these words were written (`RETURNING`).\n    applied = Number(r.rows[0]?.applied ?? 0) === 1;\n    if (applied) await tx.execute(APPLY_TRANSCRIPT_ORIGINAL_SQL, [original, id]);\n  });\n  return applied;\n}\n\n/** v0.37: a Phone-mode transcript the engine cut short — saved with a mark, WAV kept for a\n *  re-run (`APPLY_INCOMPLETE_TRANSCRIPT_SQL`). Returns whether the WAV is still needed: false\n *  when the memo already held the user's or the desktop's transcript, which ends the step like a\n *  complete run (the caller then deletes the WAV). */\nexport async function applyIncompleteTranscript(\n  db: DB,\n  id: string,\n  contentJson: string,\n  segments: readonly TranscriptSegment[],\n  reason: string,\n  original: string | null = null,\n): Promise<boolean> {\n  const contentText = flattenTiptap(contentJson);\n  // v0.37.1: with its original, in one transaction (never over a kept transcript).\n  await db.transaction(async (tx) => {\n    await tx.execute(APPLY_INCOMPLETE_TRANSCRIPT_SQL, [contentJson, contentText, segmentsColumn(segments), reason, id]);\n    await tx.execute(APPLY_TRANSCRIPT_ORIGINAL_SQL, [original, id]);\n  });\n  const r = await db.execute('SELECT wav_path FROM objects WHERE id = ?', [id]);\n  return typeof r.rows[0]?.wav_path === 'string';\n}\n\n/**\n * v0.37 (review of 2026-12-09, B1): the one place a step deletes a memo's WAV once it is done\n * with it — after a complete transcribe, after \"Keep this text\", in the supersede passes, after\n * a hand edit. Never when that WAV is also the memo's audio attachment (`releaseWavUnlessAudio`:\n * a rescued recording, an orphan with no AAC), which would delete the recording itself. Best\n * effort: a WAV left behind wastes space, never blocks anything. Returns whether it deleted.\n */\nexport async function releaseWav(db: DB, objectId: string, wavPath: string | null | undefined): Promise<boolean> {\n  return releaseWavUnlessAudio(\n    async (sql, params) => (await db.execute(sql, params as Scalar[])).rows,\n    (path) => new File(path).delete(),\n    objectId,\n    wavPath,\n  );\n}\n\n/** v0.37 (ADR-0058, 2026-12-08): \"Keep this text\" on an incomplete memo\n *  (`KEEP_PARTIAL_TRANSCRIPT_SQL`), then its kept WAV released (`releaseWav`: never the memo's\n *  only audio). Returns whether the memo was (still) Incomplete. */\nexport async function keepPartialTranscript(db: DB, id: string): Promise<boolean> {\n  const before = await db.execute('SELECT wav_path FROM objects WHERE id = ?', [id]);\n  const wavPath = (before.rows[0]?.wav_path as string | null | undefined) ?? null;\n  const r = await db.execute(KEEP_PARTIAL_TRANSCRIPT_SQL, [id]);\n  const kept = (r.rowsAffected ?? 0) > 0;\n  if (kept) await releaseWav(db, id, wavPath);\n  return kept;\n}\n\n/** The (id, WAV) pairs a supersede read returned. */\nfunction wavRows(rows: Record<string, unknown>[]): { id: string; wavPath: string }[] {\n  return rows\n    .map((row) => ({ id: row.id as string, wavPath: row.wav_path as string }))\n    .filter((r) => typeof r.wavPath === 'string' && r.wavPath !== '');\n}\n\n/** v0.37: ends the kept-for-a-re-run step of memos that are no longer Incomplete\n *  (`SUPERSEDE_ACCEPTED_ELSEWHERE_SQL`) and releases their WAVs. Returns what it released. */\nexport async function supersedeAcceptedElsewhere(db: DB): Promise<string[]> {\n  const r = await db.execute(ACCEPTED_ELSEWHERE_WAVS_SQL);\n  const rows = wavRows(r.rows);\n  await db.execute(SUPERSEDE_ACCEPTED_ELSEWHERE_SQL);\n  const released: string[] = [];\n  for (const row of rows) if (await releaseWav(db, row.id, row.wavPath)) released.push(row.wavPath);\n  return released;\n}\n\n/** v0.37 (review finding 2): ends the speech steps of memos the desktop has already\n *  transcribed (`SUPERSEDE_DESKTOP_TRANSCRIBED_SQL`) and releases their WAVs (`releaseWav`).\n *  Returns what it released. */\nexport async function supersedeDesktopTranscribed(db: DB): Promise<string[]> {\n  const r = await db.execute(DESKTOP_TRANSCRIBED_WAVS_SQL);\n  const rows = wavRows(r.rows);\n  await db.execute(SUPERSEDE_DESKTOP_TRANSCRIBED_SQL);\n  const released: string[] = [];\n  for (const row of rows) if (await releaseWav(db, row.id, row.wavPath)) released.push(row.wavPath);\n  return released;\n}\n\n/** v0.31.31 (1a): save the user's edit of a memo's transcript — one paragraph per\n *  non-empty line, never the title (`EDIT_TRANSCRIPT_SQL`). Returns whether a row was\n *  written (false for a memo with no transcript, trashed, or not a memo). */\nexport async function setMemoTranscript(db: DB, id: string, paragraphs: readonly string[]): Promise<boolean> {\n  if (paragraphs.length === 0) return false;\n  const contentJson = paragraphsDoc(paragraphs);\n  const before = await db.execute('SELECT wav_path FROM objects WHERE id = ?', [id]);\n  const wavBefore = (before.rows[0]?.wav_path as string | null | undefined) ?? null;\n  const now = nowMs();\n  const res = await db.execute(EDIT_TRANSCRIPT_SQL, [contentJson, flattenTiptap(contentJson), now, now, id]);\n  const written = (res.rowsAffected ?? 0) > 0;\n  // v0.37 (review of 2026-12-09, S2): an edit that ended a held transcribe step frees its WAV.\n  if (written && wavBefore) {\n    const after = await db.execute('SELECT wav_path FROM objects WHERE id = ?', [id]);\n    if (after.rows[0]?.wav_path == null) await releaseWav(db, id, wavBefore);\n  }\n  return written;\n}\n\n/** v0.31 step 0 (decode, shared audio only): the shared file is now a 16 kHz WAV at\n * `wavPath`, the input `transcribe` expects, so the row moves on to it. The length is\n * known only now, because the sending app never says it; like a recorded memo's it is\n * pushed. Success clears the reason, as every step's success does. */\nexport async function applyDecodedAudio(db: DB, id: string, wavPath: string, durationMs: number): Promise<void> {\n  await db.execute(\n    \"UPDATE objects SET wav_path = ?, duration_ms = ?, pending_pipeline = 'transcribe', needs_push = 1, \" +\n      'pipeline_error = NULL, pipeline_next_at = NULL, pipeline_started_at = NULL WHERE id = ?',\n    [wavPath, Math.round(durationMs), id],\n  );\n}\n\n/** v0.31: puts a shared voice note in the pipeline queue once its audio is attached\n * (`QUEUE_SHARED_CAPTURE_SQL` says why not before). */\nexport async function queueSharedCapture(db: DB, id: string, stage: string): Promise<void> {\n  await db.execute(QUEUE_SHARED_CAPTURE_SQL, [stage, id]);\n}\n\n/** D3 step 2 (mold, D4): draft title/summary/tags, `ai_enriched_by='mobile_draft'`,\n * clears the pipeline stage — the object is now a filed-pending-sync draft.\n *\n * v0.30.6: unless the desktop's title arrived while the draft was running, in which\n * case only the stage is cleared (`APPLY_MOLD_SQL`, tested against SQLite in\n * `scripts/lib/draft-superseded.test.ts`). */\nexport async function applyMoldResult(\n  db: DB,\n  id: string,\n  result: { title: string; summary: string; tags: string[] },\n): Promise<void> {\n  await db.execute(APPLY_MOLD_SQL, [result.title, result.summary, JSON.stringify(result.tags), id]);\n}\n\n/** v0.30.6: ends every drafting step whose title the desktop has already written\n * (`SUPERSEDE_DRAFTS_SQL`). The queue reads skip those rows already; this is what\n * takes them out of the database's queue state, so the Stream and the queue screen\n * stop carrying a step nothing is going to run. Returns how many it ended. */\nexport async function supersedeDesktopTitledDrafts(db: DB): Promise<number> {\n  const r = await db.execute(SUPERSEDE_DRAFTS_SQL);\n  return r.rowsAffected;\n}\n\n/** D8: the bubble's manual \"retry\" tap after the auto-retry cap — resets to the\n * bare step name (attempt 0), re-entering the automatic queue on the next run. */\nexport async function retryPipelineStage(db: DB, id: string): Promise<void> {\n  // v0.37 (review of 2026-12-10, B3): under the speech-queue lock, so a retried memo can never\n  // land between the previous model's last queue check and its file's deletion.\n  await speechQueueLock.run(async () => {\n    const r = await db.execute('SELECT pending_pipeline FROM objects WHERE id = ?', [id]);\n    const raw = r.rows[0]?.pending_pipeline as string | undefined;\n    if (!raw) return;\n    const step = raw.split(':')[0];\n    // v0.26: drop the backoff too, or a manual retry on a row that failed 20 seconds\n    // ago does nothing visible and looks like a dead button. The error string stays\n    // (ADR-0030 Part 2) until a run actually succeeds.\n    await db.execute(\n      'UPDATE objects SET pending_pipeline = ?, pipeline_next_at = NULL, pipeline_started_at = NULL WHERE id = ?',\n      [step, id],\n    );\n  });\n}\n\n/** The flattened transcript for the mold step to read (already written by\n * `applyTranscript` above — this just reads it back without re-parsing the Tiptap\n * JSON a second time). */\n/**\n * v0.37.1 (ADR-0057, 2026-12-10): show every Hindi memo that follows the setting in `script` —\n * after a pull, and when the setting changes. Rewrites this phone's copy only (no version, no\n * push); the desktop does the same to its own. Returns how many memos changed.\n */\nexport async function rederiveTranscripts(db: DB, script: HindiScript): Promise<number> {\n  const r = await db.execute(REDERIVE_CANDIDATES_SQL);\n  const updates = planRederive(r.rows as unknown as RederiveRow[], script);\n  let changed = 0;\n  for (const u of updates) {\n    const res = await db.execute(REDERIVE_TRANSCRIPT_SQL, [u.content, u.contentText, u.segments, u.id, u.original]);\n    changed += res.rowsAffected ?? 0;\n  }\n  return changed;\n}\n\nexport async function getContentText(db: DB, id: string): Promise<string> {\n  const r = await db.execute('SELECT content_text FROM objects WHERE id = ?', [id]);\n  return (r.rows[0]?.content_text as string) ?? '';\n}\n\n/** After a successful `POST`/`PATCH`, clear the push flag for that row. */\n/** v0.31.19: `modifiedAt` is the version that was pushed, not the row's version now. An\n *  edit made while the push was out leaves the flag set, so the next run sends it\n *  (`db/pushSql.ts`). */\nexport async function clearNeedsPush(db: DB, id: string, modifiedAt: number): Promise<void> {\n  await db.transaction(async (tx) => {\n    await tx.execute(CLEAR_OBJECT_PUSH_SQL, [id, modifiedAt]);\n    // v0.31.17: a sent comment clear needs no marker any more (`setBookmarkComment`).\n    // Unconditional: if an edit landed mid-push, it either set a comment (not NULL, kept)\n    // or cleared it again, which the desktop already has from this push.\n    await tx.execute(DROP_SENT_CLEAR_SQL, [id]);\n    // v0.35 round 12: the desktop took a revision of this note, so a refusal recorded\n    // earlier is over (its row was no newer). In the same transaction as the clear, so a\n    // process death can't leave a record behind for a later edit to show.\n    await tx.execute(DELETE_PUSH_REFUSAL_SQL, [pushRefusalKey(id)]);\n  });\n}\n\n/**\n * v0.35 round 12: the desktop refused this note's push (`lib/push-refusal.ts`). The edit\n * stays pending; this only records it for the note screen, and only while the row still\n * holds the revision that was sent (`PUT_PUSH_REFUSAL_SQL`).\n */\nexport async function recordPushRefusal(\n  db: DB,\n  sent: { id: string; modifiedAt: number },\n  desktop: { modifiedAt: number },\n): Promise<void> {\n  const value: PushRefusal = { sentModifiedAt: sent.modifiedAt, desktopModifiedAt: desktop.modifiedAt, at: nowMs() };\n  await db.execute(PUT_PUSH_REFUSAL_SQL, [pushRefusalKey(sent.id), encodePushRefusal(value), sent.id, sent.modifiedAt]);\n}\n\n/** v0.35 round 12: a note's recorded refusal and its row's `modified_at` now, or null when\n *  none is recorded or the note is no longer pending. */\nexport async function getPushRefusal(\n  db: DB,\n  noteId: string,\n): Promise<{ refusal: PushRefusal; rowModifiedAt: number } | null> {\n  const r = await db.execute(GET_PUSH_REFUSAL_SQL, [noteId, pushRefusalKey(noteId)]);\n  const row = r.rows[0];\n  const refusal = row ? parsePushRefusal(row.value) : null;\n  return refusal && row ? { refusal, rowModifiedAt: row.modified_at as number } : null;\n}\n\n/**\n * v0.35 round 12: a refused push of an Object that isn't a Note takes the desktop's row\n * (last-writer-wins, `lib/push-loop.ts`). One transaction, and only while the phone's row\n * is still the pending revision that was refused: an edit made since is pushed next run\n * instead. Until this commits the row stays pending, so a process death before it just\n * sends the row again. True when the desktop's row was written.\n */\nexport async function takeRefusedRow(\n  db: DB,\n  obj: TesseractObject,\n  sentModifiedAt: number,\n  desktopKnowsMark = false,\n): Promise<boolean> {\n  let taken = false;\n  await db.transaction(async (tx) => {\n    const r = await tx.execute(REFUSED_ROW_UNCHANGED_SQL, [obj.id, sentModifiedAt]);\n    if (r.rows.length === 0) return;\n    // v0.37: a refused voice memo push takes the desktop's row like a pull, so the Incomplete\n    // mark follows the pull's rule (`pullTranscriptBySql(desktopKnowsMark)`).\n    await upsertFromServerInTx(tx, obj, flattenTiptap(obj.content), undefined, desktopKnowsMark);\n    taken = true;\n  });\n  return taken;\n}\n\n/** v0.20.1 (ADR-0027): copy what a Deletion Marker needs out of the local `objects`\n * row **before** `hardDeleteObject` destroys it. Must be called first — after the\n * delete there is nothing left to read, and desktop's tombstone payload carries only\n * `(objectId, purgedAt)`.\n *\n * `INSERT ... SELECT` rather than a read-then-write so the guards live in SQL and\n * the whole thing is one statement:\n *  - no matching row (a tombstone for something this phone never pulled, or a\n *    tombstone replayed after the marker already exists) inserts nothing;\n *  - `source = 'capture_stream'` keeps desktop-authored Objects out — the Stream is\n *    origin-filtered (ADR-0007), so an Object that was never a bubble must not\n *    become a marker;\n *  - `OR IGNORE` makes a repeated tombstone a no-op instead of a PK violation, which\n *    matters because step 5 re-pulls from the *old* cursor and legitimately sees the\n *    same tombstone twice. */\nexport async function recordStreamTombstone(db: DB, id: string, purgedAt: number): Promise<void> {\n  await db.execute(\n    'INSERT OR IGNORE INTO stream_tombstones (object_id, type, created_at, purged_at) ' +\n      `SELECT id, type, created_at, ? FROM objects WHERE id = ? AND source = 'capture_stream'`,\n    [purgedAt, id],\n  );\n}\n\n/** D4 step 2: a tombstone pull hard-deletes the local row (idempotent — an\n * already-gone id is a no-op, `DELETE` affecting 0 rows is not an error).\n *\n * v0.35 round 13: one transaction (`deleteObjectKeepingCopies`): the note's phone copies,\n * text the desktop never got, first become notes of their own, then the row goes with its\n * refusal record. A process death leaves the row and its copies, or the new notes, never\n * copies with no note to reach them by. Returns the new notes' ids. */\nexport async function hardDeleteObject(db: DB, id: string): Promise<string[]> {\n  let made: string[] = [];\n  await db.transaction(async (tx) => {\n    made = await deleteObjectKeepingCopies(execIn(tx), id, { now: nowMs(), newId: uuidv7 });\n  });\n  return made;\n}\n\n// --- Collections (Browse tab) ---\n\nfunction rowToCollection(row: Record<string, Scalar>): Collection {\n  const x = row.canvas_box_x as number | null;\n  const y = row.canvas_box_y as number | null;\n  const w = row.canvas_box_w as number | null;\n  const h = row.canvas_box_h as number | null;\n  return {\n    id: row.id as string,\n    name: row.name as string,\n    createdBy: row.created_by as 'user' | 'sync',\n    createdAt: row.created_at as number,\n    canvasBox: x != null && y != null && w != null && h != null ? { x, y, w, h } : null,\n  };\n}\n\nexport async function listCollections(db: DB): Promise<Collection[]> {\n  const r = await db.execute('SELECT * FROM collections ORDER BY name');\n  return r.rows.map(rowToCollection);\n}\n\n/**\n * D4/v0.15 Part A: collections are pulled wholesale each sync cycle (small table,\n * no cursor) — upsert + targeted-stale-delete, NOT a wholesale `DELETE FROM\n * collections`. The old delete-all violated `objects.primary_collection_id`'s FK\n * (NO ACTION = restrict) the moment any local object was filed — caught into the\n * sync run's `errors[]` every cycle after the first (docs/records/KNOWN_ISSUES.md §v0.15).\n * Before deleting a stale (server no longer has it) collection row, any local\n * object still filed into it is un-filed first — mirrors desktop's own\n * pre-clear-before-delete discipline for the identical FK class\n * (docs/records/KNOWN_ISSUES.md §v0.8.5).\n */\nexport async function replaceCollections(db: DB, collections: Collection[]): Promise<void> {\n  await db.transaction(async (tx) => {\n    for (const c of collections) {\n      await tx.execute(\n        'INSERT INTO collections (id, name, created_by, created_at, canvas_box_x, canvas_box_y, canvas_box_w, canvas_box_h) ' +\n          'VALUES (?, ?, ?, ?, ?, ?, ?, ?) ' +\n          'ON CONFLICT(id) DO UPDATE SET name = excluded.name, created_by = excluded.created_by, ' +\n          'created_at = excluded.created_at, canvas_box_x = excluded.canvas_box_x, ' +\n          'canvas_box_y = excluded.canvas_box_y, canvas_box_w = excluded.canvas_box_w, ' +\n          'canvas_box_h = excluded.canvas_box_h',\n        [\n          c.id,\n          c.name,\n          c.createdBy,\n          c.createdAt,\n          c.canvasBox?.x ?? null,\n          c.canvasBox?.y ?? null,\n          c.canvasBox?.w ?? null,\n          c.canvasBox?.h ?? null,\n        ],\n      );\n    }\n\n    const existing = await tx.execute('SELECT id FROM collections');\n    const stale = staleIds(\n      existing.rows.map((r) => r.id as string),\n      collections.map((c) => c.id),\n    );\n    if (stale.length > 0) {\n      const placeholders = stale.map(() => '?').join(',');\n      await tx.execute(\n        `UPDATE objects SET primary_collection_id = NULL WHERE primary_collection_id IN (${placeholders})`,\n        stale,\n      );\n      await tx.execute(`DELETE FROM collections WHERE id IN (${placeholders})`, stale);\n    }\n  });\n}\n\n// --- Attachments (D7 upload path; D4/§5.7 covers the lazy-download half) ---\n\nfunction rowToAttachment(row: Record<string, Scalar>): Attachment & { localPath: string | null; downloaded: boolean } {\n  return {\n    id: row.id as string,\n    objectId: row.object_id as string,\n    filePath: row.file_path as string,\n    mimeType: (row.mime_type as string) ?? null,\n    extractedText: (row.extracted_text as string) ?? null,\n    createdAt: row.created_at as number,\n    localPath: (row.local_path as string) ?? null,\n    downloaded: !!row.downloaded,\n  };\n}\n\n/** D7: a phone-captured photo/voice-memo file, already on local disk — needs_push=1\n * so the sync engine's push loop uploads it via `PUT /attachments/:id`. */\nexport async function createLocalAttachment(\n  db: DB,\n  input: { id: string; objectId: string; localPath: string; mimeType: string },\n): Promise<void> {\n  await db.execute(\n    'INSERT INTO attachments (id, object_id, file_path, mime_type, created_at, needs_push, local_path, downloaded) ' +\n      'VALUES (?, ?, ?, ?, ?, 1, ?, 1)',\n    [input.id, input.objectId, input.localPath, input.mimeType, nowMs(), input.localPath],\n  );\n}\n\nexport async function listPendingAttachmentPush(db: DB) {\n  const r = await db.execute('SELECT * FROM attachments WHERE needs_push = 1');\n  return r.rows.map(rowToAttachment);\n}\n\n/** v0.31.19: `pathAsRead` is the `file_path` the run saw before it uploaded. A Vault\n *  switch in the meantime has sent it back to `local_path`, so this clear misses and the\n *  file goes to the new Vault instead (`db/pushSql.ts`). */\nexport async function clearAttachmentNeedsPush(\n  db: DB,\n  id: string,\n  serverPath: string,\n  pathAsRead: string,\n): Promise<void> {\n  await db.execute(CLEAR_ATTACHMENT_PUSH_SQL, [serverPath, id, pathAsRead]);\n}\n\nexport async function listAttachmentsForObject(db: DB, objectId: string) {\n  const r = await db.execute('SELECT * FROM attachments WHERE object_id = ? ORDER BY created_at', [objectId]);\n  return r.rows.map(rowToAttachment);\n}\n\n/** Batch lookup for bubble rendering — one query for a whole visible page rather\n * than one per bubble. Local-only (downloaded/just-captured) images resolve; a\n * server-only path (not yet downloaded) resolves to `null`, D4/§5.7's placeholder. */\nexport async function listPrimaryAttachmentPaths(db: DB, objectIds: string[]): Promise<Record<string, string | null>> {\n  if (objectIds.length === 0) return {};\n  const placeholders = objectIds.map(() => '?').join(',');\n  const r = await db.execute(\n    `SELECT object_id, local_path, downloaded, MIN(created_at) FROM attachments ` +\n      `WHERE object_id IN (${placeholders}) GROUP BY object_id`,\n    objectIds,\n  );\n  const out: Record<string, string | null> = {};\n  for (const row of r.rows) {\n    out[row.object_id as string] = row.downloaded ? (row.local_path as string) : null;\n  }\n  return out;\n}\n\n// --- Tags. D11: vocabulary (`listTagsWithCounts`/`replaceTags`) plus Browse's per-object\n// on-demand fetch (`GET /objects/:id/tags`) for the Tag detail view. v0.15 Part A2\n// closed the bulk-membership gap docs/records/KNOWN_ISSUES.md §v0.11 flagged — `GET /objects`'s\n// enriched pull payload now carries each object's tags, reconciled into\n// `object_tags` by `upsertFromServer` above, so a desktop-tagged note arrives\n// pre-tagged on the phone without a per-object round trip. ---\n\n/** v0.31.30: Browse's Tag list — every Tag with its count of live Objects, by name,\n *  the desktop's `list_tags_with_counts` (`db/tagSql.ts`). */\nexport async function listTagsWithCounts(db: DB): Promise<TagCount[]> {\n  const r = await db.execute(TAGS_WITH_COUNTS_SQL);\n  return r.rows.map((row) => ({\n    id: row.id as string,\n    name: row.name as string,\n    count: row.count as number,\n  }));\n}\n\n/** v0.31.30: one Tag's live Objects, newest edit first — what the desktop lists when a\n *  Tag is opened (`list_tag_members_core`). */\nexport async function listTagMembers(db: DB, tagId: string): Promise<TesseractObject[]> {\n  const r = await db.execute(tagMembersSql(OBJECT_COLS), [tagId]);\n  return r.rows.map(rowToObject);\n}\n\n/**\n * v0.15 Part A: upsert + targeted-stale-delete, same reasoning as\n * `replaceCollections` above — a wholesale `DELETE FROM tags` cascades (`ON\n * DELETE CASCADE`, `migrations.ts`) to `object_tags`, which would wipe every\n * per-object tag link Part A2's `upsertFromServer` just wrote for a page pulled\n * moments earlier, in the very same sync cycle. A tag id genuinely gone from the\n * server's vocabulary is still deleted — its cascade to local `object_tags` is\n * correct in that case (the server no longer considers that tag valid at all).\n *\n * v0.20: **a tag name can change id, and `tags.name` is UNIQUE.** The desktop\n * deletes and re-creates tag rows routinely — `sweep_orphaned_tags` drops a tag the\n * instant its last `object_tags` row goes and the next AI tag pass re-creates the\n * same name with a fresh UUIDv7; `merge_tags`/`delete_tag_core` do it too. Upserting\n * that new id **by id** while the phone still holds the old row under the same name\n * threw `UNIQUE constraint failed: tags.name`, which rolled the whole transaction\n * back — so the vocabulary froze, and the object pull immediately afterwards hit\n * `FOREIGN KEY constraint failed` inserting `object_tags` for the new id. That FK\n * error escapes `runSyncInner`, so the cursor never advanced and every sync failed\n * forever with a message that named the wrong table (docs/records/KNOWN_ISSUES.md §v0.20).\n *\n * So a superseded row is moved out of the way **before** the upserts (its name is\n * parked under a per-id sentinel), its `object_tags` memberships are re-pointed at\n * the new id, and only then is it deleted. Re-pointing rather than letting the\n * stale-delete cascade matters: the desktop does not bump `objects.modified_at`\n * when it re-tags, so a cascaded-away membership would never come back on the pull.\n * (v0.31.30, ADR-0053: a desktop tag change now moves `synced_at`, so the Object is\n * re-pulled; the re-pointing stays, since the phone may be paired to an older desktop.)\n */\nexport async function replaceTags(db: DB, tags: Tag[]): Promise<void> {\n  await db.transaction(async (tx) => {\n    const before = await tx.execute('SELECT id, name FROM tags');\n    const superseded = supersededTags(\n      before.rows.map((r) => ({ id: r.id as string, name: r.name as string })),\n      tags,\n    );\n\n    // 1. Free the colliding names. The sentinel carries the row's own id, so two\n    //    superseded rows can never collide with each other either.\n    for (const { oldId } of superseded) {\n      await tx.execute('UPDATE tags SET name = ? WHERE id = ?', [`~superseded:${oldId}`, oldId]);\n    }\n\n    // 2. Upsert the server's vocabulary — no name can collide now.\n    for (const t of tags) {\n      await tx.execute(\n        'INSERT INTO tags (id, name) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name',\n        [t.id, t.name],\n      );\n    }\n\n    // 3. Carry membership across the id change, then drop the old row.\n    for (const { oldId, newId } of superseded) {\n      await tx.execute(\n        'INSERT OR IGNORE INTO object_tags (object_id, tag_id) SELECT object_id, ? FROM object_tags WHERE tag_id = ?',\n        [newId, oldId],\n      );\n      await tx.execute('DELETE FROM tags WHERE id = ?', [oldId]);\n    }\n\n    // 4. Stale delete, recomputed after step 3 (those ids are already gone).\n    const existing = await tx.execute('SELECT id FROM tags');\n    const stale = staleIds(\n      existing.rows.map((r) => r.id as string),\n      tags.map((t) => t.id),\n    );\n    if (stale.length > 0) {\n      const placeholders = stale.map(() => '?').join(',');\n      await tx.execute(`DELETE FROM tags WHERE id IN (${placeholders})`, stale);\n    }\n  });\n}\n\n// --- Collections with member counts (Browse's Folder view, D1-of-v0.8 ported) ---\n\nexport interface CollectionWithCount extends Collection {\n  memberCount: number;\n  /** v0.24.8: what KINDS of thing are in here, for the folder tile's chips. Deliberately\n   *  not `@tesseract/shared`'s `CollectionSummary`, which also carries `tags:\n   *  TagCount[]` — the phone does not compute a per-Collection tag histogram, and a\n   *  type that promises one would be a lie the typecheck can't catch. */\n  typeCounts: TypeCount[];\n}\n\n/**\n * v0.24.8: the type histogram for EVERY Collection in one query, rather than one query\n * per folder. `COALESCE(…, '')` folds the unfiled Objects into a `''` bucket in the\n * same pass, so the Unfiled tile gets chips without a second round trip.\n *\n * Same `deleted_at IS NULL` guard as `member_count` above, which is what makes the\n * chips sum to the member count by construction — the reason neither app prints a\n * total beside them (v0.20 D16 on the desktop, v0.24.8 D6 here).\n */\nasync function typeCountsByCollection(db: DB): Promise<Record<string, TypeCount[]>> {\n  const r = await db.execute(\n    \"SELECT COALESCE(primary_collection_id, '') AS cid, type, COUNT(*) AS n \" +\n      'FROM objects WHERE deleted_at IS NULL GROUP BY cid, type',\n  );\n  return groupTypeCounts(\n    r.rows.map((row) => ({\n      cid: row.cid as string,\n      type: row.type as ObjectType,\n      n: row.n as number,\n    })),\n  );\n}\n\nexport async function listCollectionsWithCounts(db: DB): Promise<CollectionWithCount[]> {\n  const r = await db.execute(\n    `SELECT c.*, (SELECT COUNT(*) FROM objects o WHERE o.primary_collection_id = c.id AND o.deleted_at IS NULL) as member_count ` +\n      'FROM collections c ORDER BY (c.created_by != \\'user\\'), c.name',\n  );\n  const byId = await typeCountsByCollection(db);\n  return r.rows.map((row) => {\n    const collection = rowToCollection(row);\n    return {\n      ...collection,\n      memberCount: row.member_count as number,\n      // A Collection with nothing in it has no histogram rows at all, so this is the\n      // empty case, not a missing one — the tile renders its \"empty\" chip from it.\n      typeCounts: byId[collection.id] ?? [],\n    };\n  });\n}\n\n/** v0.24.8: the same histogram for the Unfiled pseudo-folder — every Object with a NULL\n *  `primary_collection_id`. Kept beside `unfiledCount`, which is unchanged and still\n *  used for the tile's accessibility label. */\nexport async function unfiledTypeCounts(db: DB): Promise<TypeCount[]> {\n  const byId = await typeCountsByCollection(db);\n  return byId[''] ?? [];\n}\n\nexport async function unfiledCount(db: DB): Promise<number> {\n  const r = await db.execute(\n    'SELECT COUNT(*) as n FROM objects WHERE primary_collection_id IS NULL AND deleted_at IS NULL',\n  );\n  return (r.rows[0]?.n as number) ?? 0;\n}\n\n// --- Settings preferences (v0.12 D2) — reuses sync_meta, the same small durable\n// KV table api/sync.ts already uses for the pull cursor; one boolean doesn't\n// warrant a dedicated settings table. ---\n\nconst WIFI_ONLY_KEY = 'tesseract.wifiOnlyDownloads';\n\n/** D2: Wi-Fi-only model downloads, ON by default (mobile data is more often\n * metered) — absent key means default-on, not default-off. */\nexport async function getWifiOnlyPref(db: DB): Promise<boolean> {\n  const r = await db.execute('SELECT value FROM sync_meta WHERE key = ?', [WIFI_ONLY_KEY]);\n  const raw = r.rows[0]?.value;\n  return raw === undefined ? true : raw === '1';\n}\n\nexport async function setWifiOnlyPref(db: DB, value: boolean): Promise<void> {\n  await db.execute(\n    'INSERT INTO sync_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',\n    [WIFI_ONLY_KEY, value ? '1' : '0'],\n  );\n}\n\n// --- Timeline (D5/§5.5, ported from desktop's v0.9 bucket logic) ---\n\n/**\n * v0.24.10: the date filter is a WHERE clause, and that is the whole reason it is\n * here rather than a `.filter()` on the screen.\n *\n * `limit` caps the read at the newest N rows. Filtering *after* that read asks\n * \"which of the newest 100 Objects are from March?\", not \"which Objects are from\n * March?\" — so a Vault with more than `limit` recent captures renders March as\n * empty while March rows sit in the table. The failure is silent, correct-looking,\n * and gets worse the more the Vault is used.\n *\n * `range` is half-open `[from, to)` — see `lib/timeline-filter.ts`'s rule 1, which\n * is what lets the last millisecond of the final day be included without an\n * `endOfDay` anywhere. `null` means no date restriction and must not be turned\n * into a range with sentinel bounds.\n */\nexport async function listTimeline(\n  db: DB,\n  before: number | null,\n  limit = 100,\n  range: { from: number; to: number } | null = null,\n): Promise<TesseractObject[]> {\n  const where = ['deleted_at IS NULL'];\n  const params: number[] = [];\n  if (before !== null) {\n    where.push('created_at < ?');\n    params.push(before);\n  }\n  if (range !== null) {\n    where.push('created_at >= ?');\n    params.push(range.from);\n    where.push('created_at < ?');\n    params.push(range.to);\n  }\n  params.push(limit);\n\n  const r = await db.execute(\n    `SELECT ${OBJECT_COLS} FROM objects WHERE ${where.join(' AND ')} ORDER BY created_at DESC LIMIT ?`,\n    params,\n  );\n  return r.rows.map(rowToObject);\n}\n\n// --- Search (v0.11 D10: local FTS5, keyword-only; v0.25: also the remote fallback) ---\n\nexport async function searchObjects(db: DB, query: string, limit = 100): Promise<TesseractObject[]> {\n  // v0.25 D7: prefix matching, so `meet` finds `meeting`. See `ftsMatchQuery` for why\n  // the `*` is safe to append and why this half deliberately diverges from the\n  // desktop's FTS, which refuses prefixes on body text.\n  const sanitized = ftsMatchQuery(query);\n  if (!sanitized) return [];\n  // v0.31.17: and a Bookmark's comment (`keywordSearchSql`, migration 13).\n  const r = await db.execute(keywordSearchSql(OBJECT_COLS_QUALIFIED), [sanitized, sanitized, limit]);\n  return r.rows.map(rowToObject);\n}\n\n/**\n * v0.25 (ADR-0037): resolve a ranked id list from `GET /search` against local rows.\n *\n * The desktop ranked these and sent nothing else — no titles, no content — so the whole\n * job here is \"fetch and keep the order\". `orderByIds` does the second half and is where\n * the two rules are documented: the desktop's order wins, and an id the phone has not\n * pulled yet drops out silently (the cursor lags by design, ADR-0028).\n *\n * Soft-deleted rows are excluded here as well as on the desktop. The desktop only ranks\n * live Objects, but a trash that arrived on the phone after the search was issued would\n * otherwise render as a result — and this is a read the user is staring at.\n */\nexport async function objectsByIds(db: DB, ids: string[]): Promise<TesseractObject[]> {\n  if (ids.length === 0) return [];\n  const placeholders = ids.map(() => '?').join(',');\n  const r = await db.execute(\n    `SELECT ${OBJECT_COLS} FROM objects WHERE id IN (${placeholders}) AND deleted_at IS NULL`,\n    ids,\n  );\n  return orderByIds(r.rows.map(rowToObject), ids);\n}\n\nexport async function listCollectionMembers(db: DB, collectionId: string | null): Promise<TesseractObject[]> {\n  const r = await db.execute(\n    `SELECT ${OBJECT_COLS} FROM objects WHERE deleted_at IS NULL AND ` +\n      (collectionId === null ? 'primary_collection_id IS NULL' : 'primary_collection_id = ?') +\n      ' ORDER BY modified_at DESC',\n    collectionId === null ? [] : [collectionId],\n  );\n  return r.rows.map(rowToObject);\n}\n"
          at <anonymous> (C:\Users\sahni\.t3\worktrees\tesseract\t3-cb778984-ebfd47c0df006947\scripts\lib\retire-previous-model.test.ts:81:21)
    ```
  - Triage:

- [ ] **[v0.37]** `v0_37 a Phone-mode transcript cut short is saved with its mark, the WAV kept, before the normal apply [0.44ms]` (bun)
  - Error:
    ```text
    scripts\lib\speech-engine-wiring.test.ts:
    80 |     const normalApply = pipeline.indexOf("await applyTranscript(");
    81 |     // The normal path's release; the mark branch releases only when the WAV is no longer needed.
    82 |     // Both through `releaseWav`, never a bare delete (review of 2026-12-09, B1).
    83 |     const wavDelete = pipeline.indexOf("await releaseWav(db, row.id, wavPath)", normalApply);
    84 |     const markBranch = pipeline.slice(markWrite, normalApply);
    85 |     expect(markBranch.includes("if (!wavStillNeeded) await releaseWav(db, row.id, wavPath)")).toBe(true);
                                                                                                       ^
    error: expect(received).toBe(expected)
    Expected: true
    Received: false
          at <anonymous> (C:\Users\sahni\.t3\worktrees\tesseract\t3-cb778984-ebfd47c0df006947\scripts\lib\speech-engine-wiring.test.ts:85:95)
    ```
  - Triage:

- [ ] **[v0.37]** `v0_37 the wiring: the push reads the column and sends it; the pull writes the served version [0.47ms]` (bun)
  - Error:
    ```text
    scripts\lib\transcript-version.test.ts:
    112 |     expect(
    113 |       sync.includes("desktopKeptItsTranscript(incoming.transcriptBy, stored?.transcriptBy, incoming.content, stored?.content)"),
    114 |     ).toBe(true);
    115 |     const queries = readFileSync(join(MOBILE, "db", "queries.ts"), "utf8").split("\r\n").join("\n");
    116 |     expect(queries.includes("speech_languages, transcript_edited_at FROM objects WHERE needs_push = 1")).toBe(true);
    117 |     expect(queries.includes("`transcript_edited_at=${PULL_TRANSCRIPT_EDITED_AT_SQL}`,")).toBe(true);
                                                                                                   ^
    error: expect(received).toBe(expected)
    Expected: true
    Received: false
          at <anonymous> (C:\Users\sahni\.t3\worktrees\tesseract\t3-cb778984-ebfd47c0df006947\scripts\lib\transcript-version.test.ts:117:90)
    ```
  - Triage:

- [ ] **[v0.37]** `v0_37 a pushed user edit takes its modified_at as the words' version; others stay NULL [6.25ms]` (bun)
  - Error:
    ```text
    scripts\lib\upsert-from-server.test.ts:
    29 | type Exec = { rows: Record<string, unknown>[]; rowsAffected: number };
    30 | 
    31 | /** bun:sqlite behind op-sqlite's `execute` / `transaction`. */
    32 | function adapter(db: Database) {
    33 |   const execute = async (sql: string, params: unknown[] = []): Promise<Exec> => {
    34 |     const st = db.prepare(sql);
                           ^
    SQLiteError: no such column: transcript_original
          errno: 1,
     byteOffset: 314,
           code: "SQLITE_ERROR"
          at prepare (bun:sqlite:366:37)
          at execute (C:\Users\sahni\.t3\worktrees\tesseract\t3-cb778984-ebfd47c0df006947\scripts\lib\upsert-from-server.test.ts:34:19)
          at listPendingPush (C:\Users\sahni\.t3\worktrees\tesseract\t3-cb778984-ebfd47c0df006947\apps\mobile\src\db\queries.ts:334:22)
    ```
  - Triage:

## Run 2026-12-12T15:25:41.041Z — 1 failed / 2692 passed (cargo 0/772, bun 1/815, jest 0/1106)

- [ ] **[unphased]** `apps/desktop/src never calls window.confirm/alert/prompt [5034.89ms]` (bun)
  - Error:
    ```text
    bun test v1.4.5 (a7733435c)
    scripts\lib\no-window-dialogs.test.ts:
    ```
  - Triage: timeout under load — a WSL Gradle APK build ran at the same time (interrupted-recording work, 2026-12-12). The file passed alone (4/4, 338 ms) and the full suite re-run right after was 2693/2693. Not a code failure.

## Run 2026-12-12T20:02:50.573Z — 1 failed / 2788 passed (cargo 0/804, bun 0/861, jest 1/1124)

- [x] **[v0.37]** `v0_37_1 round 3 on the phone v0_37_1 personal spellings shape the re-derive, and their fingerprint changes with them` (jest)
  - Error:
    ```text
    Error: expect(received).toBe(expected) // Object.is equality
    Expected: "Telivijan dekho"
    Received: "Television dekho"
        at Object.toBe (C:\Users\sahni\.t3\worktrees\tesseract\t3-cb778984-ebfd47c0df006947\apps\mobile\src\lib\hindi-transcript.test.ts:82:57)
        at Promise.then.completed (C:\Users\sahni\.t3\worktrees\tesseract\t3-c5162682-b274d5cdac0cad6e\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\utils.js:298:28)
        at new Promise (<anonymous>)
        at callAsyncCircusFn (C:\Users\sahni\.t3\worktrees\tesseract\t3-c5162682-b274d5cdac0cad6e\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\utils.js:231:10)
        at _callCircusTest (C:\Users\sahni\.t3\worktrees\tesseract\t3-c5162682-b274d5cdac0cad6e\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:316:40)
        at processTicksAndRejections (node:internal/process/task_queues:104:5)
        at _runTest (C:\Users\sahni\.t3\worktrees\tesseract\t3-c5162682-b274d5cdac0cad6e\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:252:3)
        at _runTestsForDescribeBlock (C:\Users\sahni\.t3\worktrees\tesseract\t3-c5162682-b274d5cdac0cad6e\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:126:9)
        at _runTestsForDescribeBlock (C:\Users\sahni\.t3\worktrees\tesseract\t3-c5162682-b274d5cdac0cad6e\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:121:9)
        at run (C:\Users\sahni\.t3\worktrees\tesseract\t3-c5162682-b274d5cdac0cad6e\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:71:3)
        at runAndTransformResultsToJestFormat (C:\Users\sahni\.t3\worktrees\tesseract\t3-c5162682-b274d5cdac0cad6e\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\legacy-code-todo-rewrite\jestAdapterInit.js:122:21)
    ```
  - Triage: fixed (v0.37.1 round 5). The test used टेलीविजन as a word the romanizer spells phonetically; round 5 reads it as "television", so the test now uses कूपन ("kupan"). Next full run: 2789/2789 passed.

## Run 2026-12-12T20:39:12.514Z — 1 failed / 2802 passed (cargo 0/807, bun 1/870, jest 0/1126)

- [x] **[v0.36]** `v0_36 every query that can draw an Object is refreshed by a phone edit [25.91ms]` (bun)
  - Error:
    ```text
    bun test v1.4.5 (a7733435c)
    apps\desktop\src\lib\objectsChanged.test.ts:
    74 |     // The scan found the screens' queries at all (a regex that matched nothing would pass).
    75 |     expect(roots.has("objects")).toBe(true);
    76 |     expect(roots.has("noteVersions")).toBe(true);
    77 |     const covered = new Set<string>([...OBJECT_QUERY_ROOTS, ...PER_ID_QUERY_ROOTS]);
    78 |     const missing = [...roots.keys()].filter((r) => !covered.has(r) && !(r in NOT_OBJECT_QUERY_KEYS));
    79 |     expect(missing).toEqual([]);
                             ^
    error: expect(received).toEqual(expected)
    - []
    + [
    +   "learned-spellings",
    + ]
    - Expected  - 1
    ```
  - Triage: fixed (v0.37.1 round 6). The new Settings query `learned-spellings` reads no Object; it is listed in the test's `NOT_OBJECT_QUERY_KEYS` (a phone change emits `settings-changed`, which re-reads every query). Next full run: 2803/2803 passed.

## Run 2026-12-13T01:46:09.133Z — 1 failed / 2830 passed (cargo 0/820, bun 0/884, jest 1/1127)

- [x] **[v0.37]** `v0_37_1 MIGRATION_21 (deleting a learned spelling, round 6) v0_37_1 is registered at key 21, exactly once, and is now the highest` (jest)
  - Error:
    ```text
    Error: expect(received).toBe(expected) // Object.is equality
    Expected: 21
    Received: 22
        at Object.toBe (C:\Users\sahni\.t3\worktrees\tesseract\t3-cb778984-ebfd47c0df006947\apps\mobile\src\db\migrations.test.ts:486:55)
        at Promise.then.completed (C:\Users\sahni\.t3\worktrees\tesseract\t3-c5162682-b274d5cdac0cad6e\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\utils.js:298:28)
        at new Promise (<anonymous>)
        at callAsyncCircusFn (C:\Users\sahni\.t3\worktrees\tesseract\t3-c5162682-b274d5cdac0cad6e\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\utils.js:231:10)
        at _callCircusTest (C:\Users\sahni\.t3\worktrees\tesseract\t3-c5162682-b274d5cdac0cad6e\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:316:40)
        at processTicksAndRejections (node:internal/process/task_queues:104:5)
        at _runTest (C:\Users\sahni\.t3\worktrees\tesseract\t3-c5162682-b274d5cdac0cad6e\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:252:3)
        at _runTestsForDescribeBlock (C:\Users\sahni\.t3\worktrees\tesseract\t3-c5162682-b274d5cdac0cad6e\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:126:9)
        at _runTestsForDescribeBlock (C:\Users\sahni\.t3\worktrees\tesseract\t3-c5162682-b274d5cdac0cad6e\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:121:9)
        at run (C:\Users\sahni\.t3\worktrees\tesseract\t3-c5162682-b274d5cdac0cad6e\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:71:3)
        at runAndTransformResultsToJestFormat (C:\Users\sahni\.t3\worktrees\tesseract\t3-c5162682-b274d5cdac0cad6e\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\legacy-code-todo-rewrite\jestAdapterInit.js:122:21)
    ```
  - Triage: fixed (v0.37.1 round 8). `MIGRATION_22` (the stale original) is now the newest phone migration; the "highest" check moved to its own MIGRATION_22 test. Next full run: 2833/2833 passed.
## Run 2026-12-14T08:15:44.706Z — 2 failed / 2882 passed (cargo 0/839, bun 2/907, jest 0/1138)

- [x] **[v0.37]** `v0_37 the push sends the mark only after this desktop's /health said it knows it [2.13ms]` (bun)
  - Error:
    ```text
    bun test v1.4.5 (a7733435c)
    scripts\lib\partial-mark-compat.test.ts:
    102 |     expect(queries.includes("  desktopKnowsMark = false,\n): Promise<boolean> {")).toBe(true);
    103 |   });
    104 | 
    105 |   test("v0_37 the push sends the mark only after this desktop's /health said it knows it", () => {
    106 |     const client = readFileSync(join(MOBILE, "api", "client.ts"), "utf8").split("\r\n").join("\n");
    107 |     expect(client.includes("if (body) partialMarkKnown = desktopTakesPartialMark(body);")).toBe(true);
                                                                                                     ^
    error: expect(received).toBe(expected)
    Expected: true
    Received: false
          at <anonymous> (C:\Users\sahni\.t3\worktrees\tesseract\t3-cb778984-ebfd47c0df006947\scripts\lib\partial-mark-compat.test.ts:107:92)
    ```
  - Triage: fixed (v0.37.1 round 10). The source scan looked for the probe adopting the answer itself; the review of round 10 (finding 1) moved that to `adoptProbe`, and the scan was updated to it. Full run after round 11 (2026-12-14T08:58): 2906/2906 passed.

- [x] **[v0.37]** `v0_37 the wiring: the push reads the column and sends it; the pull writes the served version [0.48ms]` (bun)
  - Error:
    ```text
    scripts\lib\transcript-version.test.ts:
    114 |     ).toBe(true);
    115 |     const queries = readFileSync(join(MOBILE, "db", "queries.ts"), "utf8").split("\r\n").join("\n");
    116 |     expect(queries.includes("speech_languages, transcript_edited_at FROM objects WHERE needs_push = 1")).toBe(true);
    117 |     expect(queries.includes("`transcript_edited_at=${PULL_TRANSCRIPT_EDITED_AT_SQL}, ` +")).toBe(true);
    118 |     expect(queries.includes("typeof obj.transcriptVersion === 'number' ? obj.transcriptVersion : null,")).toBe(true);
    119 |     expect(queries.includes("[contentJson, flattenTiptap(contentJson), now, now, id]")).toBe(true);
                                                                                                  ^
    error: expect(received).toBe(expected)
    Expected: true
    Received: false
          at <anonymous> (C:\Users\sahni\.t3\worktrees\tesseract\t3-cb778984-ebfd47c0df006947\scripts\lib\transcript-version.test.ts:119:89)
    ```
  - Triage: fixed (v0.37.1 round 10). The source scan looked for the two-statement hand edit that the review of round 10 (finding 2) made one statement; updated. Full run after round 11 (2026-12-14T08:58): 2906/2906 passed.

## Run 2026-12-14T08:56:16.914Z — 3 failed / 2903 passed (cargo 0/845, bun 3/920, jest 0/1141)

- [x] **[v0.37]** `v0_37 every pull write passes whether this desktop knows the mark [3.05ms]` (bun)
  - Error:
    ```text
    bun test v1.4.5 (a7733435c)
    scripts\lib\partial-mark-compat.test.ts:
    85 |   test("v0_37 every pull write passes whether this desktop knows the mark", () => {
    86 |     const sync = readFileSync(join(MOBILE, "api", "sync.ts"), "utf8").split("\r\n").join("\n");
    87 |     const calls = sync.match(/upsertFromServer\([^)]*\)\)?/g) ?? [];
    88 |     // Four since the 2026-12-10 merge of `main`: a refused push no longer takes the 409 row
    89 |     // through `upsertFromServer` but through `takeRefusedRow` (`lib/push-loop.ts`), checked below.
    90 |     expect(calls.length).toBe(4);
                                  ^
    error: expect(received).toBe(expected)
    Expected: 4
    Received: 3
          at <anonymous> (C:\Users\sahni\.t3\worktrees\tesseract\t3-cb778984-ebfd47c0df006947\scripts\lib\partial-mark-compat.test.ts:90:26)
    ```
  - Triage: fixed (v0.37.1 round 11). The scan counted four `upsertFromServer` calls in `api/sync.ts`; the desktop's kept transcript now goes through `applyKeptTranscript` (recheck finding 1), which the scan now checks like `takeRefusedRow`. Next full run: 2906/2906 passed.

- [x] **[v0.37]** `v0_37_1 only an answer about the route in use, and not older than what is known, moves the gate [0.74ms]` (bun)
  - Error:
    ```text
    scripts\lib\sync-protocol.test.ts:
     95 |       expect(probe).not.toContain(adopt);
     96 |     }
     97 |     expect(probe.indexOf('nextSendOrder()')).toBeLessThan(probe.indexOf('await fetch('));
     98 |     // The binding changes in two places only, each through `acceptCompat`.
     99 |     const writes = client.split('\n').filter((l) => /boundCompat\s*=[^=]/.test(l) && !/let boundCompat/.test(l));
    100 |     expect(writes.length).toBe(2);
                                    ^
    error: expect(received).toBe(expected)
    Expected: 2
    Received: 3
          at <anonymous> (C:\Users\sahni\.t3\worktrees\tesseract\t3-cb778984-ebfd47c0df006947\scripts\lib\sync-protocol.test.ts:100:27)
    ```
  - Triage: fixed (v0.37.1 round 11). Dropping a previous pairing's route resets `boundCompat` to null (recheck finding 2); the scan now allows exactly that one reset, in `resolveBaseUrl`, besides the two `acceptCompat` writes. Next full run: 2906/2906 passed.

- [x] **[v0.37]** `v0_37 the wiring: the push reads the column and sends it; the pull writes the served version [0.31ms]` (bun)
  - Error:
    ```text
    scripts\lib\transcript-version.test.ts:
    109 |   test("v0_37 the wiring: the push reads the column and sends it; the pull writes the served version", () => {
    110 |     const sync = readFileSync(join(MOBILE, "api", "sync.ts"), "utf8").split("\r\n").join("\n");
    111 |     expect(sync.includes("...pushedTranscriptVersion(obj.type, obj.transcriptBy, obj.transcriptEditedAt),")).toBe(true);
    112 |     expect(
    113 |       sync.includes("desktopKeptItsTranscript(incoming.transcriptBy, stored?.transcriptBy, incoming.content, stored?.content)"),
    114 |     ).toBe(true);
                ^
    error: expect(received).toBe(expected)
    Expected: true
    Received: false
          at <anonymous> (C:\Users\sahni\.t3\worktrees\tesseract\t3-cb778984-ebfd47c0df006947\scripts\lib\transcript-version.test.ts:114:7)
    ```
  - Triage: fixed (v0.37.1 round 11). The scan looked for the kept-transcript check and the hand edit's statement as round 10 wrote them; round 11 moved the check into `keptTranscriptAnswer` and the edit into its own transaction (recheck finding 1). Scan updated. Next full run: 2906/2906 passed.

## Run 2026-12-14T12:26:29.838Z — 3 failed / 2939 passed (cargo 0/849, bun 3/940, jest 0/1153)

- [x] **[v0.37]** `v0_37 the pull clears the mark when the desktop serves none, and keeps every other owner [1.68ms]` (bun)
  - Error:
    ```text
    bun test v1.4.5 (a7733435c)
    scripts\lib\incomplete-transcript-sql.test.ts:
    116 |     const db = new Database(":memory:");
    117 |     db.run("CREATE TABLE objects (id TEXT PRIMARY KEY, transcript_by TEXT)");
    118 |     const pull = (local: string | null, served: string | null) => {
    119 |       db.run("DELETE FROM objects");
    120 |       db.run("INSERT INTO objects (id, transcript_by) VALUES ('m', ?)", [local]);
    121 |       db.run(
                   ^
    SQLiteError: no such column: objects.type
          at run (bun:sqlite:318:19)
          at pull (C:\Users\sahni\.t3\worktrees\tesseract\t3-cb778984-ebfd47c0df006947\scripts\lib\incomplete-transcript-sql.test.ts:121:10)
          at <anonymous> (C:\Users\sahni\.t3\worktrees\tesseract\t3-cb778984-ebfd47c0df006947\scripts\lib\incomplete-transcript-sql.test.ts:127:12)
    ```
  - Triage: fixed (v0.37.1 round 12). The phone's pull now gives a memo arriving over a row that is a note the desktop's owner (review of round 11, finding 5, the phone's half: `pullTranscriptBySql` reads `objects.type`). This test's hand-made `objects` table had no `type` column; the column was added to the fixture (the real phone schema has it). The run overlapped that edit. Next full run (2026-12-14, round 12 final tree): 2942/2942 passed.

- [x] **[v0.37]** `v0_37 the pull never puts the Incomplete mark back on a memo completed or kept here [0.68ms]` (bun)
  - Error:
    ```text
    scripts\lib\partial-mark-compat.test.ts:
    28 | 
    29 | function pull(local: string | null, served: string | null, desktopKnowsMark = true): string | null {
    30 |   const db = new Database(":memory:");
    31 |   db.run("CREATE TABLE objects (id TEXT PRIMARY KEY, transcript_by TEXT)");
    32 |   db.run("INSERT INTO objects (id, transcript_by) VALUES ('m', ?)", [local]);
    33 |   db.run(
              ^
    SQLiteError: no such column: objects.type
          at run (bun:sqlite:318:19)
          at pull (C:\Users\sahni\.t3\worktrees\tesseract\t3-cb778984-ebfd47c0df006947\scripts\lib\partial-mark-compat.test.ts:33:6)
          at <anonymous> (C:\Users\sahni\.t3\worktrees\tesseract\t3-cb778984-ebfd47c0df006947\scripts\lib\partial-mark-compat.test.ts:42:12)
    ```
  - Triage: fixed (v0.37.1 round 12). The phone's pull now gives a memo arriving over a row that is a note the desktop's owner (review of round 11, finding 5, the phone's half: `pullTranscriptBySql` reads `objects.type`). This test's hand-made `objects` table had no `type` column; the column was added to the fixture (the real phone schema has it). The run overlapped that edit. Next full run (2026-12-14, round 12 final tree): 2942/2942 passed.

- [x] **[v0.37]** `v0_37 an older desktop's NULL is not an acceptance: the mark, the kept step and the WAV stay [0.56ms]` (bun)
  - Error:
    ```text
    28 | 
    29 | function pull(local: string | null, served: string | null, desktopKnowsMark = true): string | null {
    30 |   const db = new Database(":memory:");
    31 |   db.run("CREATE TABLE objects (id TEXT PRIMARY KEY, transcript_by TEXT)");
    32 |   db.run("INSERT INTO objects (id, transcript_by) VALUES ('m', ?)", [local]);
    33 |   db.run(
              ^
    SQLiteError: no such column: objects.type
          at run (bun:sqlite:318:19)
          at pull (C:\Users\sahni\.t3\worktrees\tesseract\t3-cb778984-ebfd47c0df006947\scripts\lib\partial-mark-compat.test.ts:33:6)
          at <anonymous> (C:\Users\sahni\.t3\worktrees\tesseract\t3-cb778984-ebfd47c0df006947\scripts\lib\partial-mark-compat.test.ts:54:12)
    ```
  - Triage: fixed (v0.37.1 round 12). The phone's pull now gives a memo arriving over a row that is a note the desktop's owner (review of round 11, finding 5, the phone's half: `pullTranscriptBySql` reads `objects.type`). This test's hand-made `objects` table had no `type` column; the column was added to the fixture (the real phone schema has it). The run overlapped that edit. Next full run (2026-12-14, round 12 final tree): 2942/2942 passed.

## Run 2026-12-14T16:17:39.806Z — 2 failed / 2008 passed (cargo 0/849, bun 0/4, jest 2/1157)

- [ ] **[v0.37]** `v0.37.1 round 11: a late answer about a previous pairing changes nothing (review finding 2) v0_37_1 a late Vault A health answer after re-pairing with B never sends with A or rewrites B` (jest)
  - Error:
    ```text
    Error: thrown: "Exceeded timeout of 5000 ms for a test.
    Add a timeout value to this test to increase the timeout, if this is a long-running test. See https://jestjs.io/docs/api#testname-fn-timeout."
        at test (C:\Users\sahni\.t3\worktrees\tesseract\t3-cb778984-ebfd47c0df006947\apps\mobile\src\api\client-pairing.test.ts:119:3)
        at _dispatchDescribe (C:\Users\sahni\.t3\worktrees\tesseract\t3-c5162682-b274d5cdac0cad6e\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\index.js:91:26)
        at describe (C:\Users\sahni\.t3\worktrees\tesseract\t3-c5162682-b274d5cdac0cad6e\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\index.js:55:5)
        at Object.describe (C:\Users\sahni\.t3\worktrees\tesseract\t3-cb778984-ebfd47c0df006947\apps\mobile\src\api\client-pairing.test.ts:118:1)
        at Runtime._execModule (C:\Users\sahni\.t3\worktrees\tesseract\t3-c5162682-b274d5cdac0cad6e\node_modules\.bun\jest-runtime@29.7.0\node_modules\jest-runtime\build\index.js:1439:24)
        at Runtime._loadModule (C:\Users\sahni\.t3\worktrees\tesseract\t3-c5162682-b274d5cdac0cad6e\node_modules\.bun\jest-runtime@29.7.0\node_modules\jest-runtime\build\index.js:1022:12)
        at Runtime.requireModule (C:\Users\sahni\.t3\worktrees\tesseract\t3-c5162682-b274d5cdac0cad6e\node_modules\.bun\jest-runtime@29.7.0\node_modules\jest-runtime\build\index.js:882:12)
        at C:\Users\sahni\.t3\worktrees\tesseract\t3-c5162682-b274d5cdac0cad6e\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\legacy-code-todo-rewrite\jestAdapter.js:64:15
        at Generator.next (<anonymous>)
        at asyncGeneratorStep (C:\Users\sahni\.t3\worktrees\tesseract\t3-c5162682-b274d5cdac0cad6e\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:3:17)
        at asyncGeneratorStep (C:\Users\sahni\.t3\worktrees\tesseract\t3-c5162682-b274d5cdac0cad6e\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:17:9)
        at processTicksAndRejections (node:internal/process/task_queues:104:5)
    ```
  - Triage:

- [ ] **[v0.37]** `v0.37.1 round 12: nothing of a previous pairing reaches the new one (review finding 2) v0_37_1 an object page that answers after a re-pair is refused, not handed to the pull` (jest)
  - Error:
    ```text
    Error: thrown: "Exceeded timeout of 5000 ms for a test.
    Add a timeout value to this test to increase the timeout, if this is a long-running test. See https://jestjs.io/docs/api#testname-fn-timeout."
        at test (C:\Users\sahni\.t3\worktrees\tesseract\t3-cb778984-ebfd47c0df006947\apps\mobile\src\api\client-bound.test.ts:136:3)
        at _dispatchDescribe (C:\Users\sahni\.t3\worktrees\tesseract\t3-c5162682-b274d5cdac0cad6e\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\index.js:91:26)
        at describe (C:\Users\sahni\.t3\worktrees\tesseract\t3-c5162682-b274d5cdac0cad6e\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\index.js:55:5)
        at Object.describe (C:\Users\sahni\.t3\worktrees\tesseract\t3-cb778984-ebfd47c0df006947\apps\mobile\src\api\client-bound.test.ts:135:1)
        at Runtime._execModule (C:\Users\sahni\.t3\worktrees\tesseract\t3-c5162682-b274d5cdac0cad6e\node_modules\.bun\jest-runtime@29.7.0\node_modules\jest-runtime\build\index.js:1439:24)
        at Runtime._loadModule (C:\Users\sahni\.t3\worktrees\tesseract\t3-c5162682-b274d5cdac0cad6e\node_modules\.bun\jest-runtime@29.7.0\node_modules\jest-runtime\build\index.js:1022:12)
        at Runtime.requireModule (C:\Users\sahni\.t3\worktrees\tesseract\t3-c5162682-b274d5cdac0cad6e\node_modules\.bun\jest-runtime@29.7.0\node_modules\jest-runtime\build\index.js:882:12)
        at C:\Users\sahni\.t3\worktrees\tesseract\t3-c5162682-b274d5cdac0cad6e\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\legacy-code-todo-rewrite\jestAdapter.js:64:15
        at Generator.next (<anonymous>)
        at asyncGeneratorStep (C:\Users\sahni\.t3\worktrees\tesseract\t3-c5162682-b274d5cdac0cad6e\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:3:17)
        at asyncGeneratorStep (C:\Users\sahni\.t3\worktrees\tesseract\t3-c5162682-b274d5cdac0cad6e\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:17:9)
        at processTicksAndRejections (node:internal/process/task_queues:104:5)
    ```
  - Triage:

## Run 2026-12-14T22:19:17.017Z — 2 failed / 2014 passed (cargo 0/849, bun 0/4, jest 2/1163)

- [ ] **[v0.37]** `v0.37.1 round 11: a late answer about a previous pairing changes nothing (review finding 2) v0_37_1 a late Vault A health answer after re-pairing with B never sends with A or rewrites B` (jest)
  - Error:
    ```text
    Error: thrown: "Exceeded timeout of 5000 ms for a test.
    Add a timeout value to this test to increase the timeout, if this is a long-running test. See https://jestjs.io/docs/api#testname-fn-timeout."
        at test (C:\Users\sahni\.t3\worktrees\tesseract\t3-cb778984-ebfd47c0df006947\apps\mobile\src\api\client-pairing.test.ts:122:3)
        at _dispatchDescribe (C:\Users\sahni\.t3\worktrees\tesseract\t3-c5162682-b274d5cdac0cad6e\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\index.js:91:26)
        at describe (C:\Users\sahni\.t3\worktrees\tesseract\t3-c5162682-b274d5cdac0cad6e\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\index.js:55:5)
        at Object.describe (C:\Users\sahni\.t3\worktrees\tesseract\t3-cb778984-ebfd47c0df006947\apps\mobile\src\api\client-pairing.test.ts:121:1)
        at Runtime._execModule (C:\Users\sahni\.t3\worktrees\tesseract\t3-c5162682-b274d5cdac0cad6e\node_modules\.bun\jest-runtime@29.7.0\node_modules\jest-runtime\build\index.js:1439:24)
        at Runtime._loadModule (C:\Users\sahni\.t3\worktrees\tesseract\t3-c5162682-b274d5cdac0cad6e\node_modules\.bun\jest-runtime@29.7.0\node_modules\jest-runtime\build\index.js:1022:12)
        at Runtime.requireModule (C:\Users\sahni\.t3\worktrees\tesseract\t3-c5162682-b274d5cdac0cad6e\node_modules\.bun\jest-runtime@29.7.0\node_modules\jest-runtime\build\index.js:882:12)
        at C:\Users\sahni\.t3\worktrees\tesseract\t3-c5162682-b274d5cdac0cad6e\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\legacy-code-todo-rewrite\jestAdapter.js:64:15
        at Generator.next (<anonymous>)
        at asyncGeneratorStep (C:\Users\sahni\.t3\worktrees\tesseract\t3-c5162682-b274d5cdac0cad6e\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:3:17)
        at asyncGeneratorStep (C:\Users\sahni\.t3\worktrees\tesseract\t3-c5162682-b274d5cdac0cad6e\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:17:9)
        at processTicksAndRejections (node:internal/process/task_queues:104:5)
    ```
  - Triage:

- [ ] **[v0.37]** `v0.37.1 round 12: nothing of a previous pairing reaches the new one (review finding 2) v0_37_1 an object page that answers after a re-pair is refused, not handed to the pull` (jest)
  - Error:
    ```text
    Error: thrown: "Exceeded timeout of 5000 ms for a test.
    Add a timeout value to this test to increase the timeout, if this is a long-running test. See https://jestjs.io/docs/api#testname-fn-timeout."
        at test (C:\Users\sahni\.t3\worktrees\tesseract\t3-cb778984-ebfd47c0df006947\apps\mobile\src\api\client-bound.test.ts:142:3)
        at _dispatchDescribe (C:\Users\sahni\.t3\worktrees\tesseract\t3-c5162682-b274d5cdac0cad6e\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\index.js:91:26)
        at describe (C:\Users\sahni\.t3\worktrees\tesseract\t3-c5162682-b274d5cdac0cad6e\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\index.js:55:5)
        at Object.describe (C:\Users\sahni\.t3\worktrees\tesseract\t3-cb778984-ebfd47c0df006947\apps\mobile\src\api\client-bound.test.ts:141:1)
        at Runtime._execModule (C:\Users\sahni\.t3\worktrees\tesseract\t3-c5162682-b274d5cdac0cad6e\node_modules\.bun\jest-runtime@29.7.0\node_modules\jest-runtime\build\index.js:1439:24)
        at Runtime._loadModule (C:\Users\sahni\.t3\worktrees\tesseract\t3-c5162682-b274d5cdac0cad6e\node_modules\.bun\jest-runtime@29.7.0\node_modules\jest-runtime\build\index.js:1022:12)
        at Runtime.requireModule (C:\Users\sahni\.t3\worktrees\tesseract\t3-c5162682-b274d5cdac0cad6e\node_modules\.bun\jest-runtime@29.7.0\node_modules\jest-runtime\build\index.js:882:12)
        at C:\Users\sahni\.t3\worktrees\tesseract\t3-c5162682-b274d5cdac0cad6e\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\legacy-code-todo-rewrite\jestAdapter.js:64:15
        at Generator.next (<anonymous>)
        at asyncGeneratorStep (C:\Users\sahni\.t3\worktrees\tesseract\t3-c5162682-b274d5cdac0cad6e\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:3:17)
        at asyncGeneratorStep (C:\Users\sahni\.t3\worktrees\tesseract\t3-c5162682-b274d5cdac0cad6e\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:17:9)
        at processTicksAndRejections (node:internal/process/task_queues:104:5)
    ```
  - Triage:

## Run 2026-12-14T22:28:59.916Z — 2 failed / 2027 passed (cargo 0/849, bun 1/5, jest 0/1174)

- [ ] **[v0.37]** `v0_37_1 only an answer about the route in use, and not older than what is known, moves the gate [2.61ms]` (bun)
  - Error:
    ```text
    bun test v1.4.5 (a7733435c)
    scripts\lib\android-theme-accent.test.ts:
    (pass) v0_31_17 the Android theme's accent > v0_31_17 AppTheme's colorAccent is the generated primary token [19.95ms]
    (pass) v0_31_17 the Android theme's accent > v0_31_17 that token is generated for light and night [23.78ms]
    scripts\lib\android-tokens.test.ts:
    (pass) v0_31 androidColor > passes an opaque colour through as #rrggbb [0.32ms]
    (pass) v0_31 androidColor > moves alpha to the front, where Android reads it [0.09ms]
    (pass) v0_31 androidColor > refuses a value that is not one colour [2.02ms]
    (pass) v0_31 androidColorsXml > names every sheet token as a legal resource name [0.55ms]
    (pass) v0_31 androidColorsXml > writes each token from the palette it was given [1.20ms]
    scripts\lib\bookmark-comment-sql.test.ts:
    (pass) bookmark comment SQL > v0_31_17 a cleared comment is marked for the push; one never written is not [46.38ms]
    (pass) bookmark comment SQL > v0_31_17 the marker goes once the clear is sent, and a comment is never dropped [16.77ms]
    (pass) bookmark comment SQL > v0_31_17 writing a comment again replaces the marker [14.68ms]
    scripts\lib\clear-object-push.test.ts:
    ```
  - Triage:

- [ ] **[v0.37]** `v0_37_1 only an answer about the route in use, and not older than what is known, moves the gate [2.61ms]` (bun)
  - Error:
    ```text
    scripts\lib\sync-reply-race.test.ts:
    (pass) v0_37_1 round 11: a sync reply never erases a concurrent hand edit (review finding 1) > v0_37_1 a pull whose row write meets a hand edit leaves the edit, its kept edit and its flag [10.17ms]
    (pass) v0_37_1 round 11: a sync reply never erases a concurrent hand edit (review finding 1) > v0_37_1 a pull with no edit in the way still writes the desktop's row [6.83ms]
    (pass) v0_37_1 round 11: a sync reply never erases a concurrent hand edit (review finding 1) > v0_37_1 the desktop's kept transcript and the acknowledgement are one write, for the revision sent [6.39ms]
    (pass) v0_37_1 round 11: a sync reply never erases a concurrent hand edit (review finding 1) > v0_37_1 a hand edit made before the kept transcript is applied stays, pending [6.02ms]
    (pass) v0_37_1 round 11: a sync reply never erases a concurrent hand edit (review finding 1) > v0_37_1 a hand edit landing inside the kept transcript's write stays, pending [6.00ms]
    (pass) v0_37_1 round 11: a sync reply never erases a concurrent hand edit (review finding 1) > v0_37_1 round 12 a memo returning from a note takes the desktop's owner, not the note's leftover [6.93ms]
    (pass) v0_37_1 round 11: a sync reply never erases a concurrent hand edit (review finding 1) > v0_37_1 a refused row taken from the desktop never replaces an edit that lands in its write [6.49ms]
    scripts\lib\sync-write-queue.test.ts:
    (pass) v0_37_1 round 12: local writes queue behind a sync transaction (review finding 1) > v0_37_1 the emulator reproduces the loss: a bare execute joins the sync and rolls back [14.44ms]
    (pass) v0_37_1 round 12: local writes queue behind a sync transaction (review finding 1) > v0_37_1 a rename, a note body and a learned spelling saved during a failing sync all stay [20.23ms]
    (pass) v0_37_1 round 12: local writes queue behind a sync transaction (review finding 1) > v0_37_1 a bookmark comment saved during a failing sync stays, with its push flag [18.78ms]
    (pass) v0_37_1 round 12: local writes queue behind a sync transaction (review finding 1) > v0_37_1 a pull that arrives mid-save never leaves the desktop's body marked as the phone's edit [6.72ms]
    (pass) v0_37_1 round 12: local writes queue behind a sync transaction (review finding 1) > v0_37_1 reads and transaction statements run direct; every other statement is queued [0.09ms]
    (pass) v0_37_1 round 12: a kept-transcript answer needs its pending row (review finding 3) > v0_37_1 the answer for a row Start fresh removed inserts nothing [6.72ms]
    ```
  - Triage:

## Run 2026-12-16T08:21:13.797Z — 3 failed / 2026 passed (cargo 0/849, bun 1/5, jest 1/1174)

- [ ] **[v0.37]** `v0_37_1 only an answer about the route in use, and not older than what is known, moves the gate [17.14ms]` (bun)
  - Error:
    ```text
    bun test v1.4.5 (a7733435c)
    scripts\lib\android-theme-accent.test.ts:
    (pass) v0_31_17 the Android theme's accent > v0_31_17 AppTheme's colorAccent is the generated primary token [15.17ms]
    (pass) v0_31_17 the Android theme's accent > v0_31_17 that token is generated for light and night [26.41ms]
    scripts\lib\android-tokens.test.ts:
    (pass) v0_31 androidColor > passes an opaque colour through as #rrggbb [0.92ms]
    (pass) v0_31 androidColor > moves alpha to the front, where Android reads it [0.07ms]
    (pass) v0_31 androidColor > refuses a value that is not one colour [0.10ms]
    (pass) v0_31 androidColorsXml > names every sheet token as a legal resource name [0.46ms]
    (pass) v0_31 androidColorsXml > writes each token from the palette it was given [0.32ms]
    scripts\lib\bookmark-comment-sql.test.ts:
    (pass) bookmark comment SQL > v0_31_17 a cleared comment is marked for the push; one never written is not [27.06ms]
    (pass) bookmark comment SQL > v0_31_17 the marker goes once the clear is sent, and a comment is never dropped [23.00ms]
    (pass) bookmark comment SQL > v0_31_17 writing a comment again replaces the marker [17.69ms]
    scripts\lib\clear-object-push.test.ts:
    ```
  - Triage:

- [ ] **[v0.37]** `v0_37_1 only an answer about the route in use, and not older than what is known, moves the gate [17.14ms]` (bun)
  - Error:
    ```text
    scripts\lib\sync-reply-race.test.ts:
    (pass) v0_37_1 round 11: a sync reply never erases a concurrent hand edit (review finding 1) > v0_37_1 a pull whose row write meets a hand edit leaves the edit, its kept edit and its flag [12.93ms]
    (pass) v0_37_1 round 11: a sync reply never erases a concurrent hand edit (review finding 1) > v0_37_1 a pull with no edit in the way still writes the desktop's row [10.29ms]
    (pass) v0_37_1 round 11: a sync reply never erases a concurrent hand edit (review finding 1) > v0_37_1 the desktop's kept transcript and the acknowledgement are one write, for the revision sent [7.55ms]
    (pass) v0_37_1 round 11: a sync reply never erases a concurrent hand edit (review finding 1) > v0_37_1 a hand edit made before the kept transcript is applied stays, pending [8.57ms]
    (pass) v0_37_1 round 11: a sync reply never erases a concurrent hand edit (review finding 1) > v0_37_1 a hand edit landing inside the kept transcript's write stays, pending [7.71ms]
    (pass) v0_37_1 round 11: a sync reply never erases a concurrent hand edit (review finding 1) > v0_37_1 round 12 a memo returning from a note takes the desktop's owner, not the note's leftover [13.58ms]
    (pass) v0_37_1 round 11: a sync reply never erases a concurrent hand edit (review finding 1) > v0_37_1 a refused row taken from the desktop never replaces an edit that lands in its write [8.42ms]
    scripts\lib\sync-write-queue.test.ts:
    (pass) v0_37_1 round 12: local writes queue behind a sync transaction (review finding 1) > v0_37_1 the emulator reproduces the loss: a bare execute joins the sync and rolls back [18.15ms]
    (pass) v0_37_1 round 12: local writes queue behind a sync transaction (review finding 1) > v0_37_1 a rename, a note body and a learned spelling saved during a failing sync all stay [21.54ms]
    (pass) v0_37_1 round 12: local writes queue behind a sync transaction (review finding 1) > v0_37_1 a bookmark comment saved during a failing sync stays, with its push flag [20.34ms]
    (pass) v0_37_1 round 12: local writes queue behind a sync transaction (review finding 1) > v0_37_1 a pull that arrives mid-save never leaves the desktop's body marked as the phone's edit [10.70ms]
    (pass) v0_37_1 round 12: local writes queue behind a sync transaction (review finding 1) > v0_37_1 reads and transaction statements run direct; every other statement is queued [0.14ms]
    (pass) v0_37_1 round 12: a kept-transcript answer needs its pending row (review finding 3) > v0_37_1 the answer for a row Start fresh removed inserts nothing [10.22ms]
    ```
  - Triage:

- [ ] **[v0.37]** `v0.37.1 round 11: a late answer about a previous pairing changes nothing (review finding 2) v0_37_1 a late Vault A health answer after re-pairing with B never sends with A or rewrites B` (jest)
  - Error:
    ```text
    Error: thrown: "Exceeded timeout of 5000 ms for a test.
    Add a timeout value to this test to increase the timeout, if this is a long-running test. See https://jestjs.io/docs/api#testname-fn-timeout."
        at test (C:\Users\sahni\.t3\worktrees\tesseract\t3-cb778984-ebfd47c0df006947\apps\mobile\src\api\client-pairing.test.ts:126:3)
        at _dispatchDescribe (C:\Users\sahni\.t3\worktrees\tesseract\t3-c5162682-b274d5cdac0cad6e\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\index.js:91:26)
        at describe (C:\Users\sahni\.t3\worktrees\tesseract\t3-c5162682-b274d5cdac0cad6e\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\index.js:55:5)
        at Object.describe (C:\Users\sahni\.t3\worktrees\tesseract\t3-cb778984-ebfd47c0df006947\apps\mobile\src\api\client-pairing.test.ts:125:1)
        at Runtime._execModule (C:\Users\sahni\.t3\worktrees\tesseract\t3-c5162682-b274d5cdac0cad6e\node_modules\.bun\jest-runtime@29.7.0\node_modules\jest-runtime\build\index.js:1439:24)
        at Runtime._loadModule (C:\Users\sahni\.t3\worktrees\tesseract\t3-c5162682-b274d5cdac0cad6e\node_modules\.bun\jest-runtime@29.7.0\node_modules\jest-runtime\build\index.js:1022:12)
        at Runtime.requireModule (C:\Users\sahni\.t3\worktrees\tesseract\t3-c5162682-b274d5cdac0cad6e\node_modules\.bun\jest-runtime@29.7.0\node_modules\jest-runtime\build\index.js:882:12)
        at C:\Users\sahni\.t3\worktrees\tesseract\t3-c5162682-b274d5cdac0cad6e\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\legacy-code-todo-rewrite\jestAdapter.js:64:15
        at Generator.next (<anonymous>)
        at asyncGeneratorStep (C:\Users\sahni\.t3\worktrees\tesseract\t3-c5162682-b274d5cdac0cad6e\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:3:17)
        at asyncGeneratorStep (C:\Users\sahni\.t3\worktrees\tesseract\t3-c5162682-b274d5cdac0cad6e\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:17:9)
        at processTicksAndRejections (node:internal/process/task_queues:104:5)
    ```
  - Triage:

## Run 2026-12-16T08:24:53.381Z — 1 failed / 2026 passed (cargo 0/849, bun 0/4, jest 1/1174)

- [ ] **[v0.37]** `v0.37.1 round 11: a late answer about a previous pairing changes nothing (review finding 2) v0_37_1 a late Vault A health answer after re-pairing with B never sends with A or rewrites B` (jest)
  - Error:
    ```text
    Error: thrown: "Exceeded timeout of 5000 ms for a test.
    Add a timeout value to this test to increase the timeout, if this is a long-running test. See https://jestjs.io/docs/api#testname-fn-timeout."
        at test (C:\Users\sahni\.t3\worktrees\tesseract\t3-cb778984-ebfd47c0df006947\apps\mobile\src\api\client-pairing.test.ts:126:3)
        at _dispatchDescribe (C:\Users\sahni\.t3\worktrees\tesseract\t3-c5162682-b274d5cdac0cad6e\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\index.js:91:26)
        at describe (C:\Users\sahni\.t3\worktrees\tesseract\t3-c5162682-b274d5cdac0cad6e\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\index.js:55:5)
        at Object.describe (C:\Users\sahni\.t3\worktrees\tesseract\t3-cb778984-ebfd47c0df006947\apps\mobile\src\api\client-pairing.test.ts:125:1)
        at Runtime._execModule (C:\Users\sahni\.t3\worktrees\tesseract\t3-c5162682-b274d5cdac0cad6e\node_modules\.bun\jest-runtime@29.7.0\node_modules\jest-runtime\build\index.js:1439:24)
        at Runtime._loadModule (C:\Users\sahni\.t3\worktrees\tesseract\t3-c5162682-b274d5cdac0cad6e\node_modules\.bun\jest-runtime@29.7.0\node_modules\jest-runtime\build\index.js:1022:12)
        at Runtime.requireModule (C:\Users\sahni\.t3\worktrees\tesseract\t3-c5162682-b274d5cdac0cad6e\node_modules\.bun\jest-runtime@29.7.0\node_modules\jest-runtime\build\index.js:882:12)
        at C:\Users\sahni\.t3\worktrees\tesseract\t3-c5162682-b274d5cdac0cad6e\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\legacy-code-todo-rewrite\jestAdapter.js:64:15
        at Generator.next (<anonymous>)
        at asyncGeneratorStep (C:\Users\sahni\.t3\worktrees\tesseract\t3-c5162682-b274d5cdac0cad6e\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:3:17)
        at asyncGeneratorStep (C:\Users\sahni\.t3\worktrees\tesseract\t3-c5162682-b274d5cdac0cad6e\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:17:9)
        at processTicksAndRejections (node:internal/process/task_queues:104:5)
    ```
  - Triage:

## Run 2026-12-16T12:45:28.271Z — 1 failed / 3012 passed (cargo 0/855, bun 1/969, jest 0/1189)

- [ ] **[v0.37]** `v0_37 About links to the notices screen, which renders every notice from MODEL_NOTICES [3.04ms]` (bun)
  - Error:
    ```text
    bun test v1.4.5 (a7733435c)
    scripts\lib\model-notices-screen.test.ts:
    13 | 
    14 | describe("v0_37 model notices reach the phone's Settings", () => {
    15 |   test("v0_37 About links to the notices screen, which renders every notice from MODEL_NOTICES", () => {
    16 |     const settings = read("settings.tsx");
    17 |     const about = settings.slice(settings.indexOf("function AboutSection()"));
    18 |     expect(about).toContain(`<LinkRow label="Model notices" onPress={() => router.push('/model-notices')} />`);
                           ^
    error: expect(received).toContain(expected)
    Expected to contain: "<LinkRow label=\"Model notices\" onPress={() => router.push('/model-notices')} />"
    Received: "function AboutSection() {\n  const router = useRouter();\n  const [checking, setChecking] = useState(false);\n  const version = Constants.expoConfig?.version ?? '0.0.0';\n\n  return (\n    <Group label=\"About\" className=\"mb-6\">\n      <GroupRow>\n        <View className=\"flex-row items-center justify-between\">\n          <Text variant=\"bodyStrong\" className=\"flex-1 pr-3\">\n            Tesseract {version}\n          </Text>\n          <Button\n            label={checking ? 'Checking…' : 'Check for updates'}\n            size=\"sm\"\n            disabled={checking}\n            onPress={async () => {\n              setChecking(true);\n              try {\n                await checkForUpdatesManual();\n              } finally {\n                setChecking(false);\n              }\n            }}\n          />\n        </View>\n      </GroupRow>\n      {/* v0.21.2's pipeline timings, which used to be a whole section of this\n          screen: a developer readout (tokens per second, load vs compute) that\n          nobody configuring the app needs to scroll past. */}\n      <LinkRow label=\"Diagnostics\" onPress={() => router.push('/diagnostics')} />\n      {/* v0.37: licences, credits and citations of the downloadable models and shipped word lists\n          (MODEL_NOTICES); \"Licences\" since v0.37.1, as most entries are not models. */}\n      <LinkRow label=\"Licences\" onPress={() => router.push('/model-notices')} />\n    </Group>\n  );\n}\n"
          at <anonymous> (C:\Users\sahni\.t3\worktrees\tesseract\t3-cb778984-ebfd47c0df006947\scripts\lib\model-notices-screen.test.ts:18:19)
    ```
  - Triage:

## Run 2026-12-16T13:32:37.760Z — 10 failed / 2053 passed (cargo 0/856, bun 5/9, jest 0/1193)

- [ ] **[v0.37]** `v0_37_1 every way of leaving is caught: the header arrow, Android's Back and gestures all remove the screen [0.28ms]` (bun)
  - Error:
    ```text
    bun test v1.4.5 (a7733435c)
    scripts\lib\android-theme-accent.test.ts:
    (pass) v0_31_17 the Android theme's accent > v0_31_17 AppTheme's colorAccent is the generated primary token [0.85ms]
    (pass) v0_31_17 the Android theme's accent > v0_31_17 that token is generated for light and night [1.33ms]
    scripts\lib\android-tokens.test.ts:
    (pass) v0_31 androidColor > passes an opaque colour through as #rrggbb [0.10ms]
    (pass) v0_31 androidColor > moves alpha to the front, where Android reads it [0.10ms]
    (pass) v0_31 androidColor > refuses a value that is not one colour [0.11ms]
    (pass) v0_31 androidColorsXml > names every sheet token as a legal resource name [0.12ms]
    (pass) v0_31 androidColorsXml > writes each token from the palette it was given [0.20ms]
    scripts\lib\api-smoke-protocol.test.ts:
    (pass) v0_37_1 the API smoke test speaks the current sync protocol > v0_37_1 its patterns read the protocol and the header from the shared source [0.20ms]
    (pass) v0_37_1 the API smoke test speaks the current sync protocol > v0_37_1 every authenticated request carries the header, and no second copy of the number exists [0.04ms]
    scripts\lib\bookmark-comment-leave.test.ts:
    13 | const has = (snippet: string) => screen.includes(snippet);
    ```
  - Triage:

- [ ] **[v0.37]** `v0_37_1 the question is the app's Sheet with Save, Discard and Keep editing [0.19ms]` (bun)
  - Error:
    ```text
    19 |     expect(bookmark.includes("commentLeaveAction(draftRef.current, saved) === 'leave'")).toBe(true);
    20 |     expect(bookmark.includes("e.preventDefault();")).toBe(true);
    21 |   });
    22 | 
    23 |   test("v0_37_1 the question is the app's Sheet with Save, Discard and Keep editing", () => {
    24 |     expect(has("<Sheet open onClose={keepEditing} title={COMMENT_LEAVE_TITLE}>")).toBe(true);
                                                                                           ^
    error: expect(received).toBe(expected)
    Expected: true
    Received: false
          at <anonymous> (C:\Users\sahni\.t3\worktrees\tesseract\t3-cb778984-ebfd47c0df006947\scripts\lib\bookmark-comment-leave.test.ts:24:83)
    ```
  - Triage:

- [ ] **[v0.37]** `v0_37_1 a blur while the question is up never saves behind the answer [0.15ms]` (bun)
  - Error:
    ```text
    29 |     expect(bookmark.includes("void saveComment(text)\n                  .then(() => leave(pendingLeave))")).toBe(true);
    30 |     expect(bookmark.includes("onPress={() => leave(pendingLeave)}")).toBe(true);
    31 |   });
    32 | 
    33 |   test("v0_37_1 a blur while the question is up never saves behind the answer", () => {
    34 |     expect(bookmark.includes("if (holdBlur.current || allowLeave.current) return;")).toBe(true);
                                                                                              ^
    error: expect(received).toBe(expected)
    Expected: true
    Received: false
          at <anonymous> (C:\Users\sahni\.t3\worktrees\tesseract\t3-cb778984-ebfd47c0df006947\scripts\lib\bookmark-comment-leave.test.ts:34:86)
    ```
  - Triage:

- [ ] **[v0.37]** `v0_37 About links to the notices screen, which renders every notice from MODEL_NOTICES [0.47ms]` (bun)
  - Error:
    ```text
    scripts\lib\bookmark-comment-sql.test.ts:
    (pass) bookmark comment SQL > v0_31_17 a cleared comment is marked for the push; one never written is not [11.18ms]
    (pass) bookmark comment SQL > v0_31_17 the marker goes once the clear is sent, and a comment is never dropped [10.49ms]
    (pass) bookmark comment SQL > v0_31_17 writing a comment again replaces the marker [9.74ms]
    scripts\lib\clear-object-push.test.ts:
    (pass) v0_31_19 clearing the push flag names the version that was pushed > v0_31_19 a row still holding the pushed version is cleared [0.27ms]
    (pass) v0_31_19 clearing the push flag names the version that was pushed > v0_31_19 an edit made while the push was out keeps its flag [0.16ms]
    (pass) v0_31_19 clearing the push flag names the version that was pushed > v0_31_19 a run the watchdog gave up on cannot clear what a newer run is sending [0.16ms]
    (pass) v0_31_19 clearing a file's push flag names the path it read > v0_31_19 an upload that finished stores the Vault's path and clears the flag [0.18ms]
    (pass) v0_31_19 clearing a file's push flag names the path it read > v0_31_19 a Vault switch during the upload keeps the file waiting [0.13ms]
    scripts\lib\crashed-recording.test.ts:
    (pass) v0_37 rescuing a recording the app was killed in > v0_37 the fixture is what audio-studio leaves: sizes 0, samples on disk [0.71ms]
    (pass) v0_37 rescuing a recording the app was killed in > v0_37 the plan rewrites both sizes from the file length, in whole frames [0.50ms]
    (pass) v0_37 rescuing a recording the app was killed in > v0_37 applied like the phone applies it, the file reads as 1.5 s of audio [15.34ms]
    (pass) v0_37 rescuing a recording the app was killed in > v0_37 only audio-studio's working files are rescued, at mount, when nothing is recording [0.36ms]
    ```
  - Triage:

- [ ] **[v0.37]** `v0_37_1 the phone decodes again when Whisper heard another language [0.20ms]` (bun)
  - Error:
    ```text
    scripts\lib\no-android-backup.test.ts:
    (pass) v0_32_1 the phone's data stays out of Android backups > v0_32_1 app.config.ts turns allowBackup off for the next prebuild [0.06ms]
    (pass) v0_32_1 the phone's data stays out of Android backups > v0_32_1 the committed manifest turns allowBackup off [0.02ms]
    (pass) v0_32_1 the phone's data stays out of Android backups > v0_32_1 no build-type manifest turns allowBackup back on [0.88ms]
    (pass) v0_32_1 the phone's data stays out of Android backups > v0_32_1 the manifest points at a rules file that exists [0.19ms]
    (pass) v0_32_1 the phone's data stays out of Android backups > v0_32_1 the rules exclude every app domain from cloud backup and device transfer [0.44ms]
    (pass) v0_32_1 the phone's data stays out of Android backups > v0_32_1 the committed rules file matches what the prebuild plugin writes [0.20ms]
    (pass) v0_32_1 the phone's data stays out of Android backups > v0_32_1 app.config.ts registers the plugin that writes the rules [0.02ms]
    (pass) v0_32_1 the prebuild plugin writes the same thing > v0_32_1 the manifest mod points the application at the rules file [2.45ms]
    (pass) v0_32_1 the prebuild plugin writes the same thing > v0_32_1 the dangerous mod writes the committed rules file [12.12ms]
    scripts\lib\no-ota-updates.test.ts:
    (pass) v0_32_2 the phone has no OTA updater > v0_32_2 apps/mobile/package.json does not depend on expo-updates [0.28ms]
    (pass) v0_32_2 the phone has no OTA updater > v0_32_2 no mobile source file imports expo-updates [35.03ms]
    (pass) v0_32_2 the phone has no OTA updater > v0_32_2 the committed manifest has no expo.modules.updates entry [0.20ms]
    (pass) v0_32_2 the phone has no OTA updater > v0_32_2 app.json has no updates block and no runtimeVersion [0.59ms]
    ```
  - Triage:

- [ ] **[v0.37]** `v0_37_1 every way of leaving is caught: the header arrow, Android's Back and gestures all remove the screen [0.28ms]` (bun)
  - Error:
    ```text
    scripts\lib\speech-measurements-extract.test.ts:
    (pass) v0_37 SPEECH_MEASUREMENTS match the checked-in lab extract > v0_37 one extract row per shipped row, hashes and device recorded [0.58ms]
    (pass) v0_37 SPEECH_MEASUREMENTS match the checked-in lab extract > v0_37 whisper-large-v3-turbo-q5_0 @ whisper.rn@0.7.4+patch.306ac0f8a838+whisper.cpp.96ec4d9+v8fp16_va: error, silence, peak, load and full-window speed recompute from the clips [0.75ms]
    (pass) v0_37 SPEECH_MEASUREMENTS match the checked-in lab extract > v0_37 whisper-small-q5_1 @ whisper.rn@0.7.4+patch.306ac0f8a838+whisper.cpp.96ec4d9+v8fp16_va: error, silence, peak, load and full-window speed recompute from the clips [0.12ms]
    (pass) v0_37 SPEECH_MEASUREMENTS match the checked-in lab extract > v0_37 whisper-base-q5_1 @ whisper.rn@0.7.4+patch.306ac0f8a838+whisper.cpp.96ec4d9+v8fp16_va: error, silence, peak, load and full-window speed recompute from the clips [0.04ms]
    (pass) v0_37 SPEECH_MEASUREMENTS match the checked-in lab extract > v0_37 wrn-parakeet-tdt-0.6b-v3-q8_0 @ whisper.rn@0.7.4+patch.306ac0f8a838+whisper.cpp.96ec4d9+v8fp16_va: error, silence, peak, load and full-window speed recompute from the clips [0.10ms]
    (pass) v0_37 SPEECH_MEASUREMENTS match the checked-in lab extract > v0_37 tc-nemotron-3.5-asr-streaming-0.6b-q8_0 @ transcribe.cpp@0.5.2+af4ea6d+ggml.2ca32666+armv8.2-a.fp16+dotprod0+i8mm0: error, silence, peak, load and full-window speed recompute from the clips [0.09ms]
    (pass) v0_37 SPEECH_MEASUREMENTS match the checked-in lab extract > v0_37 tc-nemotron-3.5-asr-streaming-0.6b-q8_0 @ transcribe.cpp@0.5.2+af4ea6d+ggml.2ca32666+aborthook.1+wrapper.0d8fbe94c46c+armv8.2-a.fp16.dotprod # hint=none: error, silence, peak, load and full-window speed recompute from the clips [0.24ms]
    (pass) v0_37 SPEECH_MEASUREMENTS match the checked-in lab extract > v0_37 tc-nemotron-3.5-asr-streaming-0.6b-q8_0 @ transcribe.cpp@0.5.2+af4ea6d+ggml.2ca32666+aborthook.1+wrapper.0d8fbe94c46c+armv8-a # hint=none: error, silence, peak, load and full-window speed recompute from the clips [0.16ms]
    (pass) v0_37 SPEECH_MEASUREMENTS match the checked-in lab extract > v0_37 tc-sravaani-1.0-q8_0 @ transcribe.cpp@0.5.2+af4ea6d+ggml.2ca32666+aborthook.1+wrapper.0d8fbe94c46c+armv8.2-a.fp16.dotprod # hint=native: error, silence, peak, load and full-window speed recompute from the clips [0.13ms]
    (pass) v0_37 SPEECH_MEASUREMENTS match the checked-in lab extract > v0_37 tc-sravaani-1.0-q8_0 @ transcribe.cpp@0.5.2+af4ea6d+ggml.2ca32666+aborthook.1+wrapper.0d8fbe94c46c+armv8-a # hint=native: error, silence, peak, load and full-window speed recompute from the clips [0.08ms]
    (pass) v0_37 SPEECH_MEASUREMENTS match the checked-in lab extract > v0_37 the retired i8mm rows stay in the extract but are not shipped (2026-12-10) [0.09ms]
    (pass) v0_37 SPEECH_MEASUREMENTS match the checked-in lab extract > v0_37 SraVaani's lab-10 rows are catalogued: one shipped row per production variant, none left uncatalogued [0.18ms]
    (pass) v0_37 SPEECH_MEASUREMENTS match the checked-in lab extract > v0_37 the build rule: production transcribe.cpp builds are accepted, overrides and foreign builds are not [0.12ms]
    scripts\lib\speech-runtime-build.test.ts:
    ```
  - Triage:

- [ ] **[v0.37]** `v0_37_1 the question is the app's Sheet with Save, Discard and Keep editing [0.19ms]` (bun)
  - Error:
    ```text
    
    ```
  - Triage:

- [ ] **[v0.37]** `v0_37_1 a blur while the question is up never saves behind the answer [0.15ms]` (bun)
  - Error:
    ```text
    
    ```
  - Triage:

- [ ] **[v0.37]** `v0_37 About links to the notices screen, which renders every notice from MODEL_NOTICES [0.47ms]` (bun)
  - Error:
    ```text
    
    ```
  - Triage:

- [ ] **[v0.37]** `v0_37_1 the phone decodes again when Whisper heard another language [0.20ms]` (bun)
  - Error:
    ```text
    
    ```
  - Triage:

## Run 2026-12-20T03:28:39.377Z — 2 failed / 3301 passed (cargo 2/936, bun 0/1134, jest 0/1233)

- [ ] **[v0.37]** `ai::romanize::tests::v0_37_1_the_overrides_route_emits_settings_changed_when_the_merge_notifies` (cargo)
  - Error:
    ```text
    thread 'ai::romanize::tests::v0_37_1_the_overrides_route_emits_settings_changed_when_the_merge_notifies' (29900) panicked at src\ai\romanize.rs:2114:67:
    called `Option::unwrap()` on a `None` value
    note: run with `RUST_BACKTRACE=1` environment variable to display a backtrace
    ```
  - Triage:

- [ ] **[v0.37]** `server::tests::v0_37_1_round10_the_gate_sits_inside_auth_and_names_the_device_to_update` (cargo)
  - Error:
    ```text
    thread 'server::tests::v0_37_1_round10_the_gate_sits_inside_auth_and_names_the_device_to_update' (4508) panicked at src\server\mod.rs:912:67:
    called `Option::unwrap()` on a `None` value
    ```
  - Triage:

## Run 2026-12-20T22:56:46.490Z — 1 failed / 3315 passed (cargo 0/938, bun 0/1139, jest 1/1239)

- [ ] **[v0.37]** `v0_37_2 the wrong-script store v0_37_2 a check counted before the stored state loads is added to it, not written over it` (jest)
  - Error:
    ```text
    Error: expect(received).toEqual(expected) // deep equality
    Expected: {"converted": 0, "failed": 1, "redecoded": 1}
    Received: undefined
        at Object.toEqual (C:\Users\sahni\.t3\worktrees\tesseract\v0.37.2-phone-or-desktop\apps\mobile\src\ai\scriptChecks.test.ts:70:44)
        at Generator.next (<anonymous>)
        at asyncGeneratorStep (C:\Users\sahni\.t3\worktrees\tesseract\t3-c5162682-b274d5cdac0cad6e\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:3:17)
        at asyncGeneratorStep (C:\Users\sahni\.t3\worktrees\tesseract\t3-c5162682-b274d5cdac0cad6e\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:17:9)
        at processTicksAndRejections (node:internal/process/task_queues:104:5)
    ```
  - Triage: the run overlapped a rewrite of `apps/mobile/src/ai/scriptChecks.ts` (its stored shape changed to one outcome per memo after the review of 2026-12-21); the rewritten file and test pass 7/7. Not a defect.
## Run 2026-12-21T05:35:55.963Z — 3 failed / 3371 passed (cargo 0/950, bun 3/1163, jest 0/1261)

- [x] **[v0.37]** `v0_37 the push sends the mark only after this desktop's /health said it knows it [2.91ms]` (bun)
  - Error:
    ```text
    bun test v1.5.0 (9749a871a)
    scripts\lib\partial-mark-compat.test.ts:
    109 |
    110 |   test("v0_37 the push sends the mark only after this desktop's /health said it knows it", () => {
    111 |     const client = readFileSync(join(MOBILE, "api", "client.ts"), "utf8").split("\r\n").join("\n");
    112 |     // v0.37.1 round 10 (review of round 10, finding 1): read from the answer once its route is
    113 |     // the one in use and nothing newer about it is known (`adoptProbe`).
    114 |     expect(client.includes("if (a.body) partialMarkKnown = desktopTakesPartialMark(a.body);")).toBe(true);
                                                                                                         ^
    error: expect(received).toBe(expected)
    Expected: true
    Received: false
          at <anonymous> (C:\Users\sahni\.t3\worktrees\tesseract\v0.37.2-phone-or-desktop\scripts\lib\partial-mark-compat.test.ts:114:96)
    ```
  - Triage: a source-scan test pinned the line `if (a.body) partialMarkKnown = …`, which v0.37.2 round 4 (review round 2) changed on purpose to gate the flag on the run that sent the probe. The scan was updated to the new line, keeping its intent; it passed in the next run (2026-12-21T05:37:46). Round 5 (review round 3) then tied the flag to the installed route (`partialMark`), and the scan follows that too. Fixed, not a defect in the shipped code.

- [x] **[v0.37]** `v0_37_1 a sync run checks the protocol before it pushes anything [0.48ms]` (bun)
  - Error:
    ```text
    scripts\lib\sync-protocol.test.ts:
    67 |   test('v0_37_1 a sync run checks the protocol before it pushes anything', () => {
    68 |     const sync = readFileSync(join(mobileSrc, 'api', 'sync.ts'), 'utf8');
    69 |     const inner = sync.slice(sync.indexOf('async function runSyncInner'));
    70 |     // Round 12: bound to the run's pairing (`syncCompatibilityNow(run.generation)`).
    71 |     const check = inner.indexOf('await syncCompatibilityNow(run.generation)');
    72 |     expect(check).toBeGreaterThan(0);
                           ^
    error: expect(received).toBeGreaterThan(expected)
    Expected: > 0
    Received: -1
          at <anonymous> (C:\Users\sahni\.t3\worktrees\tesseract\v0.37.2-phone-or-desktop\scripts\lib\sync-protocol.test.ts:72:19)
    ```
  - Triage: a source-scan test pinned `await syncCompatibilityNow(run.generation)`; round 4 added the run's owner on purpose (`syncCompatibilityNow(run.generation, run.owner)`), and `refreshCompat(route)` became `refreshCompat(route, owner)`. The scan was updated to the new calls, keeping its order checks; it passed in the next run (2026-12-21T05:37:46). Fixed, not a defect.

- [x] **[v0.37]** `v0_37_1 only an answer about the route in use, and not older than what is known, moves the gate [0.88ms]` (bun)
  - Error:
    ```text
    122 |     // A route check believes its answer only while that route is still the one in use.
    123 |     const check = client.slice(client.indexOf('export async function checkCachedRoute'));
    124 |     // Round 11: and while the pairing that found it is still the stored one.
    125 |     const guard = 'if (cached !== route || !isCurrentPairing(route.generation)) return;';
    126 |     expect(check.indexOf(guard)).toBeGreaterThan(-1);
    127 |     expect(check.indexOf(guard)).toBeLessThan(check.indexOf('adoptProbe(next, probe)'));
                                           ^
    error: expect(received).toBeLessThan(expected)
    Expected: < -1
    Received: 878
          at <anonymous> (C:\Users\sahni\.t3\worktrees\tesseract\v0.37.2-phone-or-desktop\scripts\lib\sync-protocol.test.ts:127:34)
    ```
  - Triage: the same scan file pinned `adoptProbe(next, probe)`; round 4 passes the run's owner on purpose (`adoptProbe(next, probe, owner)`). The scan was updated, keeping its guard-before-adoption order check; it passed in the next run (2026-12-21T05:37:46). Fixed, not a defect.
## Run 2026-12-21T22:44:38.151Z — 1 failed / 3412 passed (cargo 0/964, bun 1/1175, jest 0/1274)

- [x] **[v0.37]** `v0_37_1 the desktop's transcript and timing pass detect among the memo's languages [0.42ms]` (bun)
  - Error:
    ```text
    bun test v1.5.0 (9749a871a)
    scripts\lib\speech-languages-at-capture.test.ts:
    108 |   });
    109 | 
    110 |   test("v0_37_1 the desktop's transcript and timing pass detect among the memo's languages", () => {
    111 |     expect(has(jobsRs, "t.transcribe_memo(&pcm, &languages).await")).toBe(true);
    112 |     // v0.37.2: the wrong-script count is recorded before the result is used.
    113 |     expect(has(jobsRs, "record_script_check(app, obj_id, &languages, check);")).toBe(true);
                                                                                          ^
    error: expect(received).toBe(expected)
    Expected: true
    Received: false
          at <anonymous> (C:\Users\sahni\.t3\worktrees\tesseract\v0.37.2-phone-or-desktop\scripts\lib\speech-languages-at-capture.test.ts:113:81)
    ```
  - Triage: fixed same session (Hindi heard as English) — the source-scan test looked for `record_script_check`, renamed `record_check`; it now also pins that the language check is called and recorded.

## Run 2026-12-25T06:09:25.013Z — 1 failed / 3806 passed (cargo 0/1053, bun 1/1413, jest 0/1341)

- [x] **[v0.40]** `v0_40_4 a day starts at local midnight, not at UTC's [2.42ms]` (bun)
  - Error:
    ```text
    bun test v1.5.0 (9749a871a)
    apps/desktop/src/lib/drawingSave.test.ts:
    [tesseract] couldn't read drawing photo file-desk-photo warn: asset busy
          at <anonymous> (/Users/nishantdahiya/Developer/Tesseract/apps/desktop/src/lib/drawingSave.test.ts:221:50)
          at readFile (/Users/nishantdahiya/Developer/Tesseract/apps/desktop/src/lib/drawingFiles.ts:69:21)
          at <anonymous> (/Users/nishantdahiya/Developer/Tesseract/apps/desktop/src/lib/drawingFiles.ts:102:80)
          at map (1:11)
          at loadDrawingFiles (/Users/nishantdahiya/Developer/Tesseract/apps/desktop/src/lib/drawingFiles.ts:100:8)
          at async <anonymous> (/Users/nishantdahiya/Developer/Tesseract/apps/desktop/src/lib/drawingSave.test.ts:223:20)
    [tesseract] drawing d-left still unsaved after leaving warn: a photo: no space
          at flush (/Users/nishantdahiya/Developer/Tesseract/apps/desktop/src/lib/drawingSave.ts:262:40)
    apps/desktop/src/lib/timelineBuckets.test.ts:
    20 | 
    21 | // Bun runs tests in UTC, where local time and UTC are the same and none of this can go wrong.
    22 | const realZone = process.env.TZ;
    ```
  - Triage: fixed 2026-12-25. The test compared the time zone by name, and macOS calls Asia/Kolkata "Asia/Calcutta". It compares the clock now.

## Run 2026-12-24T09:14:08.979Z — 2 failed / 2319 passed (cargo 0/812, bun 39/762, jest 0/784)

- [x] **[v0.42]** `v0_42 a new link or a swapped Object while a large Vault re-settles leaves nothing undefined [413.66ms]` (bun)
  - Error:
    ```text
    bun test v1.5.0 (9749a871a)
    scripts\lib\android-theme-accent.test.ts:
    (pass) v0_31_17 the Android theme's accent > v0_31_17 AppTheme's colorAccent is the generated primary token [0.99ms]
    (pass) v0_31_17 the Android theme's accent > v0_31_17 that token is generated for light and night [1.04ms]
    scripts\lib\android-tokens.test.ts:
    (pass) v0_31 androidColor > passes an opaque colour through as #rrggbb [0.21ms]
    (pass) v0_31 androidColor > moves alpha to the front, where Android reads it [0.07ms]
    (pass) v0_31 androidColor > refuses a value that is not one colour [0.08ms]
    (pass) v0_31 androidColorsXml > names every sheet token as a legal resource name [0.15ms]
    (pass) v0_31 androidColorsXml > writes each token from the palette it was given [0.35ms]
    scripts\lib\bookmark-comment-sql.test.ts:
    (pass) bookmark comment SQL > v0_31_17 a cleared comment is marked for the push; one never written is not [14.66ms]
    (pass) bookmark comment SQL > v0_31_17 the marker goes once the clear is sent, and a comment is never dropped [9.51ms]
    (pass) bookmark comment SQL > v0_31_17 writing a comment again replaces the marker [9.42ms]
    scripts\lib\clear-object-push.test.ts:
    ```
  - Triage: Fixed in GraphScene.setGraph. Rebuild the temporary layout against the new snapshot so added links have finite opacity while the force layout settles. The 2,500-Object regression test now passes.

- [x] **[v0.42]** `v0_42 a new link or a swapped Object while a large Vault re-settles leaves nothing undefined [413.66ms]` (bun)
  - Error:
    ```text
    (pass) v0_42 graph motion > v0_42 with nothing moving the drawing sleeps [0.92ms]
    (pass) v0_42 graph motion > v0_42 a refresh keeps places and a view the person set [5.56ms]
    apps\desktop\src\lib\backup.test.ts:
    (pass) v0_30_11 snapshot names > v0_30_11 reads the name Rust writes now [0.19ms]
    (pass) v0_30_11 snapshot names > v0_30_11 reads the name Rust wrote before, so old snapshots show as dates too [0.07ms]
    (pass) v0_30_11 snapshot names > v0_30_11 a folder named by hand is shown as it is [0.12ms]
    (pass) v0_30_11 snapshot names > v0_30_11 a parsed name is not shown raw [5.27ms]
    apps\desktop\src\lib\canvasView.test.ts:
    (pass) v0_17 canvasView > v0_17 clientToWorld inverts worldToClient at every zoom [0.19ms]
    (pass) v0_17 canvasView > v0_17 zoomAtCursor keeps the cursor world-point fixed [0.26ms]
    (pass) v0_17 canvasView > v0_17 zoomAtCursor clamps to 0.2..3 [0.38ms]
    (pass) v0_17 canvasView > v0_17 zoomAtCursor honours a custom range [0.06ms]
    (pass) v0_17 canvasView > v0_17 hitTestBox is inclusive on edges [0.16ms]
    (pass) v0_17 canvasView > v0_17 hitTestBox returns null with no boxes [0.02ms]
    (pass) v0_17 canvasView > v0_17 hitTestBox returns the first match, not the smallest [0.03ms]
    ```
  - Triage: Duplicate of the preceding failure. The Bun run had one failing test. The summary parser also matched the words in a passing v0_39 test title. The rerun reports 724 pass and 0 fail in Bun.

## Run 2026-12-27T18:43:17.482Z — 1 failed / 4014 passed (cargo 1/1130, bun 0/1532, jest 0/1353)

- [x] **[v0.35]** `commands::versions::tests::v0_35_every_note_content_writer_records_a_version` (cargo)
  - Error:
    ```text
    thread 'commands::versions::tests::v0_35_every_note_content_writer_records_a_version' (4921573) panicked at src/commands/versions.rs:2620:9:
    content writers that record no Note version (ADR-0055): [
        "readings.rs: fn v0_45_a_box_is_named_from_its_notes_own_words() {",
    ]
    all: [
        "romanize.rs: pub fn rederive_one(conn: &Connection, id: &str, script: HindiScript) -> Result<bool, String> {",
        "objects.rs: fn insert_object_inner(conn: &Connection, input: &NewObject) -> rusqlite::Result<String> {",
        "objects.rs: fn patch_object_inner(",
        "objects.rs: fn set_memo_transcript_inner(conn: &Connection, id: &str, text: &str, now: i64) -> Result<TesseractObject, String> {",
        "objects.rs: fn upsert_object_inner(conn: &Connection, input: &IncomingObject) -> Result<TesseractObject, String> {",
        "mod.rs: pub(crate) fn import_obsidian_core(",
        "readings.rs: fn v0_45_a_box_is_named_from_its_notes_own_words() {",
        "mod.rs: fn write_desktop_transcript_inner(",
        "mod.rs: async fn drain_inner(app: &AppHandle) -> Result<usize, String> {",
        "mod.rs: fn store_caption(",
    ```
  - Triage: Fixed. `readings::tests` had become `pub(super)`, and the scan only knows a plain `mod tests`, so it read test code as app code. It is plain again.

