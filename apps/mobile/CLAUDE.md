# apps/mobile — conventions

Loaded when working under `apps/mobile/`. Repo-wide rules are in the root `CLAUDE.md`. The
story behind each rule is in `docs/records/KNOWN_ISSUES.md` under the version named.

## Styling — most of these fail with no error at all

- **`className` works only on the wrappers in `src/tw/index.tsx`.** On a component imported
  straight from `react-native` or any other package it is silently dropped. A test
  (`scripts/lib/mobile-classname-registry.test.ts`) now fails on it. The fix is a new wrapper
  in `src/tw/`, not moving the class to `style`. Raw React Native components take `style`;
  read colours with `useCSSVariable`.
- **`Surface`'s `className` styles its outer box, not its children.** Put layout classes on a
  `View` inside it. Getting this wrong clips text to zero height, invisibly — it has happened
  three times.
- **Spacing classes are 0.875× what Tailwind's docs say** (NativeWind makes 1rem = 14px):
  `h-9` is 31.5dp, not 36. Write exact sizes in px (`h-[36px]`). Give any control smaller
  than 48dp a hit area with `hitSlopFor(size)` from `pressable-surface.tsx`.
- **`items-end` only lines up things of equal height.** The composer gives every control a
  `COMPOSER_H` (44dp) slot for that reason.
- **A glow is `boxShadow: glow(...)` (`lib/color.ts`), never `elevation`.** Elevation casts
  from the view's outline, which stayed a rectangle on the phone even with a numeric
  `borderRadius` (v0.30.10): a pale square behind the round Send button. RN draws
  `boxShadow` itself, from the current border radius. A drop shadow that scales a token's own
  alpha is `castShadow(...)` in the same file. Since v0.31.32 a test
  (`scripts/lib/mobile-no-elevation.test.ts`) fails on any `elevation:` or `shadow*:` style key
  under `src/` (`<Surface elevation="floating">` is a variant name and passes; a real exception
  takes `// elevation-ok: <why>`).
- **Combine classes with `lib/cn.ts`**, never string templates — otherwise a caller's override
  can silently lose.
- **The look is `components/ui/` (ADR-0036).** Use a `text.tsx` variant, never a hand-picked
  size. One `bloom.tsx` per screen, drawn only in dark (v0.35). `screen-header.tsx` is the only header.
  **`--primary` (cream) is a light, not a fill:** cream fills only small targets (send button,
  sync dot); a wide button uses `secondary` with `accent-text` and an `accent-border` edge.
  **Warmth goes by role (v0.35):** `accent-subtle` for content and selected states (captures,
  folders, the active tab), and `<Button variant="lead">` (`accent-soft`) for a screen's one
  main action, never two on a screen.
- A folder tile is `components/ui/collection-tile.tsx`: a plain rounded tile since v0.45.1 (user,
  2026-12-28), no longer the desktop's drawn folder; never a photo; width from
  `useWindowDimensions`, never `flex: 1`. Its contents are in words (`coverSummary`), sorted
  `count desc, type asc`, the same as Rust — a test pins it.
- An Object in a list is `components/ui/object-row.tsx`, one card each since v0.45.1 (Home, every Vault
  view, folders, Tags, Search). Don't write a new one. What it says is the pure `lib/object-card.ts`.
- **A swipe to the right deletes in the Vault** (v0.45.1, ADR-0066): `components/vault/trash-row.tsx` around
  `ObjectRow`. Never write `deleted_at` anywhere else: `trashObjectHere` hides the row and promises the delete
  (`pending_trash`) in one transaction; the sync claims and sends it (`lib/trash-send.ts`) once the desktop has the row and
  every file, after the put-off answers of step 3b and before the pull,
  and `PULLED_DELETED_AT` keeps a pull from undoing it. A new writer of a pulled row uses that expression.
- **A drag that must win over the sections' pager** starts sooner than its 16 dp: `activeOffsetX` of 8 to 12, and
  `failOffsetY` so a list still scrolls (the day row, `trash-row.tsx`).
- **The three sections share one frame** (`components/shell/`): the bar with its fade and the only `Bloom`
  (`section-bar.tsx`), `BottomFade` behind the round buttons. A list runs the whole screen height and starts with
  `paddingTop: useSectionTop()`; a section draws no `Bloom` of its own.
- **The note editor's native theme is `lib/editor-theme.ts`** (v0.31.29). tentap keeps every
  colour it is not given, and its defaults are white: set a surface there, never inline.
  `scripts/lib/mobile-editor-theme.test.ts` walks tentap's own default theme.
- `EmptyState` must pass `style` through to its root, or an inverted list shows it upside
  down.

## Launch and the splash screen

- **The splash is two screens that must look like one still frame:** Android's native splash
  draws the whole logo, then `components/splash.tsx` covers it with an identical frame plus
  the glow and the wordmark. Don't make it animate the logo in (tried in v0.24.5, reverted).
- Its sizes come from `brand/geometry.ts` via `bun run brand`. Never edit the drawables or the
  mark component by hand. The splash stays flat `useTokens().primary`, or it flashes at the
  switch.
- `hideAsync()` belongs in the overlay's own `onLayout`, nowhere earlier.
- **Nothing heavy runs at launch.** The transcription queue (`runPipelineQueue`), the first
  sync (`useSyncTrigger`) and the command channel (`useCommandChannel`) all wait for `splashDone`.
  Anything new on that path does too. The splash has a 6-second fallback, so it can't hang.
- **Nothing at launch may wait on an animation.** With Reduce motion on, the animation may
  never run; exits use timers. `FADE_MS.reduced` is 0 so an invisible overlay doesn't swallow
  taps.
- **`_layout.tsx` must not return `null` before it's ready.** Providers mount at once; only the
  navigator waits (for the saved theme, `useThemeHydrated`).
- `GestureHandlerRootView` wraps the app once in `app/_layout.tsx`. Don't add another.

## First run (v0.46, `docs/plans/v0.46-mobile-onboarding.md`)

- **`PairingGate` picks the first screen from the database, once, before the navigator mounts**: no Vault ever recorded
  (`getDataVaultId`) means `/welcome`, anything else `/pairing`. The pairing can't say it, because Disconnect and a revoke
  forget it. A database that fails, or doesn't answer in 20 s, counts as not new. **Until the answer
  is known the gate sends the phone nowhere**: the navigator reports ready before it is on screen, and the first build put
  every new phone on the scanner (2026-12-29). Logcat says which it was (`gate:`). `gateKnows` must stay true once true.
- **`/welcome` is one route for all five steps**; the step lives in `lib/onboarding-store.ts` because `/pairing` moves it too.
  A successful pairing sets the next step *before* it shows "Connected", so Back can never land on Connect again. Which step
  follows which is the pure `lib/onboarding.ts`.
- **The way into the app (`components/onboarding/entering.tsx`) runs on timers**, like the splash. It is mounted in the root
  layout, over the navigator, because the page it starts from is replaced underneath it.
- **The logo's lines come from `LOGO_LINES`** (`packages/shared/src/logo-lines.ts`, the desktop's too) and are drawn as one path
  per layer (`lib/logo-path.ts`), rebuilt in a worklet. Don't animate the lines one by one.
- **The tour's demos run a small copy of the app** (`components/onboarding/mini-app.tsx`): the real + button, text box,
  recording strip, section pill, day row, cards and folder tiles over an invented Vault (`lib/tour-sample.ts`). It never
  touches the phone's Vault, the recorder or the navigator. Changing one of those parts changes the tour too: check both.
  Where the script touches is `SPOTS`, measured from the same edges. A new demo joins `TOUR_PARTS` and `tour.tsx`.

## Pairing and sync

- **`PairingGate` must never unmount the navigator** (v0.30.2). Doing so caused a blank grey
  screen after every QR scan. `pairing-store.ts` updates its snapshot synchronously, before
  `savePairing`/`clearPairing` return; the gate redirects with `router.replace` once the
  navigator is ready. The decision is the pure `lib/pairing-route.ts`. Every pairing change
  goes through the store's `publish`.
- **When testing that a screen has gone away, check what should be there instead.** A blank
  screen passes "gone".
- **The phone's notes know their Vault** (v0.31.15, ADR-0051): `sync_meta`
  `tesseract.dataVaultId`, in the database because the pairing is forgotten on Disconnect.
  A code for another Vault, with notes on the phone, is asked about on the pairing screen
  *before* `POST /pair`. After approval, `savePairing` suspends the old credential and stages the
  new one in SecureStore. `db/vaultSwitchSql.ts` commits the Vault change and the pairing receipt
  together before `savePairing` publishes the new pairing and starts sync. Recovery picks the
  credential that matches the committed Vault. The SQL tests use the real schema in
  `scripts/lib/vault-switch-sql.test.ts`.
- **Disconnect warns while the phone works** (v0.31.15): the sheet reads `isSyncing`,
  `isPipelineRunning` and `downloadsInFlight` when it opens (`lib/disconnect-guard.ts`). A new
  kind of background work that Disconnect would cut off belongs in that list.
- **A pull must always be able to move its cursor forward.** `INSERT OR IGNORE` does *not*
  ignore foreign-key errors, so one bad tag once wedged sync forever. Anything the pull
  writes must cope with tags or Collections it doesn't have yet.
- **A sync run writes only through its bound db** (`pairingForRun`, ADR-0059 amendments 2 and 3):
  every write checks, inside its own transaction, that the run's pairing and Vault are still the
  phone's and that the run is still the current one (`isRunCurrent`). A run the stall watch gave up
  on throws `SyncRunSupersededError` at its next write and stops before its next push or upload.
  A new write in a run must use that `db`, never `getDb()`, or an abandoned run can write older
  rows over a newer run's (`scripts/lib/superseded-sync-run.test.ts`).
  The run's client carries the same check (`apiForPairing(generation, owner)`): a late answer to a
  replaced run unpairs nothing, drops no route and records no 426, and a probe it sent adopts and
  sends no setting. Anything new in `api/client.ts` that a response triggers takes the `owner`
  (`api/client-bound.test.ts` § round 5). The test app can hold a fetched page before it is stored
  (`lib/pull-hold.ts`, flag files over ADB) for the device check; never widen it beyond the test app.
- The pull cursor is `(watermark, id)`. Only `serverTime` is saved; `sinceId` resets each
  run.
- **Tab screens stay mounted and read the database once**, and React Query's focus refetch
  never fires in React Native. Every local list is read again when a sync run ends and when
  a tab gains focus (`lib/local-refresh.ts`, wired in `(tabs)/_layout.tsx` and `(tabs)/vault/_layout.tsx`, v0.31.17). A new
  list on a tab puts its query key in `LOCAL_LIST_QUERY_KEYS`; a test scans the tab screens.
- **A link's comment cleared here is a NULL `object_ext_bookmark` row until pushed**
  (v0.31.17, `db/bookmarkCommentSql.ts`): the push sends `comment: ''` for it and nothing for
  a comment never touched. "Has a comment" is `comment IS NOT NULL`, never "the row exists".
- **The pull's repair point is written before its cursor** (`commitPullPoint`,
  `lib/pull-cursor.ts`, v0.31.19). They are two statements and Android kills a headless drain at
  any line; the other order can leave an advanced cursor with no record that a page dropped a
  Collection or tag link, and nothing ever asks for those rows again. Any new durable watermark
  joins that function, in the order that is safe to die inside.
- **Clearing `needs_push` names the version that was pushed** (`db/pushSql.ts`, v0.31.19):
  `WHERE id = ? AND modified_at = ?`. The row the run read is not necessarily the row on disk by
  the time its own clear lands — the awaits in a run interleave with the UI, and v0.31.14's
  watchdog lets an abandoned run keep going for minutes — and an unconditional clear marked that
  edit synced without ever sending it.
- **The sync badge** (`components/shell/sync-symbol.tsx`, on the profile circle and in its menu) gets its shape from the
  pure `deriveSyncHealth` (`lib/sync-state.ts`), and "syncing right now" from a subscription, not a
  poll.
- **The phone reports itself to the desktop** (v0.27, ADR-0042). `api/sync-report.ts` sends a
  report at the start and end of each sync; it is best-effort and never fails the sync.
  `api/use-command-channel.ts` keeps a request open while the app is in the foreground, so the
  desktop's "Sync now" works only while the app is open. A `sync` command calls the normal
  `runSync`. Which run owns the channel is decided by a counter in `lib/command-loop.ts`, not a
  boolean (a boolean let several run at once).

## Search (v0.25, ADR-0037)

- Keyword search is local. **Semantic search runs on the desktop**: `remoteSearch` sends the
  words and gets back ranked ids, which `objectsByIds` looks up locally.
- Skip an id the phone hasn't synced yet, silently. Keep the desktop's order
  (`orderByIds`). Show the mode that actually ran.
- **`remoteSearch` never throws.** On any failure it returns a reason, and the screen falls
  back to keyword search with a sentence that stays on screen. Its 30-second timeout is
  deliberate: loading the model on a cold desktop takes several seconds.
- **Refuse before sending** while the desktop's local-Wi-Fi fallback is on (it's unencrypted).
  A missing `lanFallbackEnabled` counts as on.
- **The cached route's copy of that flag is refreshed on every route check**
  (`afterRouteCheck`, `lib/reachability.ts`, v0.31.19). Nothing drops a route that keeps
  answering, so reading only "did it answer" left the gate judging every search against the flag
  recorded when the route was first cached: flip the switch on the desktop mid-session and the
  query went out over cleartext, with the desktop's 403 arriving after the wire crossing. Any new
  fact carried on a `Route` has to be replaced there too.
- **"No matches" only after a search for the current text finished** (`searchEmptyState`,
  v0.31.7): while the text is still inside the debounce or a fetch runs, Semantic shows the
  desktop spinner and Keyword shows nothing.
- Pure search helpers live in `db/searchQuery.ts`, because `db/queries.ts` imports native code
  jest can't load. `ftsMatchQuery` quotes each word and puts the `*` outside the quotes
  (`"tok"*`), so user text can't inject search operators but `meet` still finds `meeting`.

## Opening things

- **Where a tap goes is `openRouteFor` in `lib/object-display.ts`**, a map over every Object
  type, so a new type fails the typecheck instead of doing nothing. Routes: `/image/[id]`,
  `/memo/[id]`, `/note/[id]`.
- **Never send a voice memo or a binary type to `/note/[id]` unchecked** — the note editor
  would treat it as editable text. `hasNoMobileViewer` runs before the markdown branch.
- The three screens share the query key `['note', id]`, so a rename on one shows on the others.

## Timeline date filter (v0.24.10)

- It is a sheet over the Timeline, and its maths is in `lib/timeline-filter.ts`.
- **Filter in SQL, never with `.filter()` on the result** — the read is capped at 100 rows.
- Step days with `new Date(y, m, d + n)`, never `+ 86_400_000` (clock changes make 23- and
  25-hour days).
- The "This week" preset must match the "This Week" group heading; a test pins them.
- The filter resets when you leave the tab.
- No date-picker library, on purpose: the common one can't pick a range and is drawn by
  Android in the wrong font and colours.

## Recording voice memos

- **A paused recorder reports `isRecording: false`.** "Is a recording open?" is
  `isRecording || isPaused`.
- **A memo's length is its m4a's** (`lib/memo-duration.ts`, v0.31.17), read from the file's
  `mvhd` box; audio-studio's `durationMs` counts the WAV, which can stop ~2 s before the m4a.
- **Finishing a recording must not run twice** (`finalizeRef` in `useMemoRecorder`). Never
  call `File.move` straight into `memos/`, and don't "fix" a clash with `overwrite: true` — it
  would let a second run destroy the first recording.
- **`useMemoRecorder` is used once, in `components/capture/capture-host.tsx`** (v0.45.1), which is drawn over the
  root navigator (`components/shell/app-shell.tsx`) and hidden by a prop, never unmounted. A second hook takes a live
  recording for a lost one, stops it and saves it (`scripts/lib/one-recorder.test.ts`). Never move it into a screen: a share
  or a revoked pairing replaces those under a recording. From the press until the memo is written the app is dimmed, blurred
  and can't be touched; code that acts without a touch asks `useCaptureLocked()`. Every way of capturing is `hooks/use-capture.ts`; the + button's geometry is `lib/capture-arc.ts`.
- **The native recorder outlives the hook** (v0.31.12). audio-studio's recorder is a
  process-wide singleton; `useAudioRecorder` starts idle on every mount and only reads
  `status()` while it already says "recording". A rebuilt Stream over a live recording
  left the mic idle and every tap failing with `ALREADY_RECORDING`. `useMemoRecorder`
  reads `AudioStudioModule.status()` once on mount and before each start, and on an
  orphan (or that error code) stops it and keeps its audio as a memo through the finishing
  record (`startFinishStopped`, v0.37). The rules are the pure `lib/recorder-recovery.ts`. Never
  poll `status()`.
- **Asking for a permission is separate from declaring it.** `POST_NOTIFICATIONS` must be
  requested at run time on Android 13+. `lib/notifications.ts` asks on each mic press while
  it's denied, and on the Whisper download. audio-studio's `showNotification` is set only when
  permission is granted, or recording fails.
- A multi-line `TextInput` must not have its own vertical padding (the cursor gets cut off).
  Pad a wrapper `View`; set `includeFontPadding: false` and a `lineHeight`.
- **A text field's colours are `{...textSelectionColors(tokens.primary)}`** (v0.31.17,
  `lib/text-selection.ts`): caret and handles `primary`, the highlight `primary` at 30%.
  `selectionColor={tokens.primary}` alone draws a solid cream block behind cream text.
- **Android's theme accent is `@color/tesseract_primary`** (`styles.xml`, v0.31.17), so a
  WebView's handles and any control left on its default colour aren't AppCompat teal. A
  test keeps it (`scripts/lib/android-theme-accent.test.ts`).
- **Every `KeyboardAvoidingView` uses `behavior="padding"` on both platforms**, offset 0
  (v0.31.17): edge-to-edge never shrinks the window, so `undefined` on Android does nothing
  and the note editor's toolbar sat under the keyboard. A scan test
  (`scripts/lib/mobile-keyboard-avoiding.test.ts`) fails on any other form. The capture box, Chat, Search
  and the note editor have one. A box as tall as the window also needs `enabled={avoid}` from
  `hooks/use-keyboard-open.ts`, or Android leaves a gap when the keyboard closes.
- **A `Sheet` with a text field takes `keyboardAware`** (v0.31.12) and uses gorhom's
  `BottomSheetTextInput`. Without it gorhom waits for a window resize that edge-to-edge never
  does, and the keyboard covers the whole sheet (`lib/sheet-keyboard.ts`).

## Background transcription (v0.26, ADR-0041)

- **`modules/pipeline-service/` is an Android foreground service** that keeps the app's normal
  JS queue running with the screen off. No second JS engine. It loads with
  `requireOptionalNativeModule`, so a broken setup shows as `null`, not a crash.
- **Still one model at a time.** The service changes *when* work runs, not how much.
- **A desktop title ends the phone's drafting step** (v0.30.6). The transcript is pushed as
  soon as Whisper finishes, so the desktop usually titles a memo before Qwen3 does, and its
  title wins anyway. `DRAFT_SUPERSEDED` (`db/pipelineSql.ts`) keeps those rows out of every
  queue read, the runner clears them each pass, and `APPLY_MOLD_SQL` never writes a draft over
  a desktop title. **Compare `ai_enriched_by` with `IS`, never `=`**: it is NULL on every fresh
  memo, and a `NOT (… = 'desktop')` drops them all from the queue silently. The statements run
  against real SQLite in `scripts/lib/draft-superseded.test.ts`.
- **A memo is never hidden behind its queue step.** On its page the player and transcript show as
  soon as they exist; the step and its actions are above them (`components/memo/memo-progress.tsx`). The
  decisions are the pure `lib/memo-bubble.ts`.
- **The wake lock must always be released:** a 2-hour limit, release in `onDestroy`, and
  `stopPipelineService()` in the queue's `finally`. The service is `START_NOT_STICKY`.
- **Every queue step runs under a deadline** (`withDeadline(work(), stepDeadlineMs(…))`,
  v0.31.1). A native model promise can fail to settle (whisper.rn drops one silently in its
  shutdown paths), and without a deadline that parked the drain with the service up for
  80+ min. A timed-out step ends the drain rather than moving on, so two models are never
  loaded at once; the drain then restarts itself after the memo's retry wait, at least 30 s
  (`resumeAfterTimeoutMs`, v0.37), unless the user pressed Stop. Keep every deadline under the wake lock's 2 hours.
- **A memo over thirty seconds is decoded in pieces** (v0.40, `ai/memoPieces.ts`), because
  transcribe.cpp's memory grows by about 270 MB per minute of audio. `runTranscribeCpp` cuts it at
  the quietest 300 ms of each piece's last half, by the desktop's numbers (`pieces` in
  `hindi_engine.rs`; `scripts/lib/mobile-memo-pieces.test.ts` compares them), decodes the pieces in
  order on one loaded model and joins them. SraVaani also skips words in long stretches where the voice
  changes. Thirty seconds or less stays one call on the memo's own WAV. Pieces are temporary WAVs in `cache/speech-pieces/`, one at a time
  (`ai/memoPieceFiles.ts`), never in the files folder, where the recorder looks for recordings. **Never
  wait on `setTimeout` inside a step's work:** React Native stops timers while the app is in the
  background (`JavaTimerManager.onHostPause`), so use `memoPieceFiles.pause()`. whisper.rn's
  Parakeet still decodes a memo in one pass.
- **The queue logs to logcat** (v0.31.29): `pipeline:` lines next to `sync:` ones, for every
  drain, pass, wait and step. A new decision in the loop gets a `trace` line.
- **The service is declared twice** — in the committed `android/` manifest and in
  `plugins/withPipelineService.ts` — and a test keeps them equal.
- **A failed step saves its reason** in `pipeline_error`. Only success clears it — not
  "Retry". Retries wait 30 s, then 2 min (`nextRetryDelayMs`). A memo whose WAV file is gone
  fails once, for good.
- **The queue order is written twice**, in SQL (`PIPELINE_ORDER`) and in JS (`sortQueue`).
  Keep them equal. Dragging is hand-built on `Gesture.Pan`; "Move to top/bottom" in the row
  menu is the non-drag option.
- **Whisper's window follows the memo's length** (v0.31.2, `ai/whisperWindow.ts`): fixed sizes
  (512 up to 9 s, 768 up to 14 s, else full), never "length × 50 + padding", which repeated
  and garbled sentences in testing. `audioCtx` exists only through
  `patches/whisper.rn@0.7.4.patch`, registered in the **root** `package.json`; upgrading
  whisper.rn means re-making that patch for the new version, or the option is silently ignored.
  Measurements: `docs/research/voice-transcription/WHISPER_WINDOW_RESEARCH.md`.
- **whisper.rn's segment text is repaired before it reaches JS** (one-tap AI setup lab, 2026-12-05):
  whisper.cpp returns raw token bytes, a segment can start or end mid-character (Devanagari is
  3 bytes), and Hermes' `createFromUtf8` silently stops at the first ill-formed byte, so one stray
  byte blanked a transcript or cut it short. The same patch (`readSegments` in
  `RNWhisperJSI.cpp`) moves a split character into the later segment and drops any byte still
  ill-formed; well-formed text passes byte for byte. It also adds a lab-only `noTimestamps`
  option (`runWhisper(…, { noTimestamps })`); shipping calls never set it. Evidence and native tests (local scratch,
  not committed): `tmp/whisperrn-utf8/`; KNOWN_ISSUES.md § "whisper.rn dropped text after a
  stray byte".
- **The phone no longer drafts** (v0.37.2, ADR-0061; was v0.31.10's ADR-0049): every transcript
  the transcribe step writes is final (`transcript_by` NULL, short window included). A
  `'mobile_draft'` row made before the update is still pushed as one (`pushedTranscriptBy`), the
  desktop's `'desktop'` transcript replaces it on the pull (Diagnostics logs how many words
  changed), and the "Draft" label (`isDraftTranscript`, `lib/memo-bubble.ts`) stays for it and for
  drafts other phones pushed. Never write `'mobile_draft'` again. The pull `COALESCE`s
  `transcript_by` (an older desktop sends none).
- **Who transcribes is a setting** (v0.31.11, ADR-0050): `phone` / `desktop` since v0.37.2
  (ADR-0061: `both` is retired; a stored or received `both` reads as `phone` —
  `parseTranscriptionMode`, `normalizeTranscriptionMode` — the stored setting is rewritten once
  with its stamp kept, and `MIGRATION_23` rewrites queued memos' mode), the desktop's value
  mirrored here. The rules are the pure `lib/transcription-mode.ts`; the
  AsyncStorage half is `transcription-mode-store.ts`. **The memo carries the decision, in a
  column** (v0.31.20): `captureTranscription(mode, kind)` decides at capture and reports the
  mode it used, which `createCapture` writes to `transcription_mode_at_capture`, and the
  pipeline hands **that** value to `keepsWavForRerun` (the Incomplete mark) — never
  `currentTranscriptionMode()`. (Before v0.37.2 it also decided draft vs final, through the
  removed `transcriptByAfterPhone`; read from the live setting, a switch while memos waited in
  the queue changed how every one of them was finalised.) The column is mobile-local and must never enter
  `api/sync.ts`'s push allowlist; `scripts/lib/mode-at-capture.test.ts` scans for all of
  that, because `ai/pipeline.ts` has native imports jest cannot load. `desktop`
  queues no stage, writes `transcript_by = 'desktop_pending'` and deletes the WAV (never
  the m4a, and not the WAV when it is the only audio). NULL and `both` read as `phone`. Read the mode with
  `await currentTranscriptionMode()`, never the store's `get()` alone: the share drain
  runs with no screen mounted, so nothing else has loaded the stored value.
- **The desktop's failure is the desktop's** (v0.37.2, `MIGRATION_24`):
  `desktop_transcribe_error` arrives two ways only: on the pull (`desktopTranscribeError`; null
  clears, an absent key keeps it) and with an ordinary push answer (`acknowledgeObjectPush`, on the sent
  pending revision only: a pull skips a pending row), and is never pushed — keep it out of
  `incomingFor` (`scripts/lib/desktop-transcribe-error.test.ts` scans it). Both surfaces decide by
  `desktopFailureFor` (`desktop_pending`, no transcript, no speech step of the phone's own) and
  word the way out with `desktopRetryHint`. The phone has no way to ask the desktop to run a memo
  again, so the line points to the desktop; don't add a phone "Transcribe again" for it without a
  route.
- **The newer change wins** (v0.31.22, ADR-0050's 2026-10-03 amendment). `ModeState.changedAt`
  is when this phone's value was chosen (or when the desktop chose the value it adopted), it is
  persisted, and `reconcile` compares it with `/health`'s `transcriptionModeChangedAt`. A pending
  change wins only while it is at least as new; a tie goes to the phone. The `PUT` carries
  `changedAt` and its answer carries the winner, which `afterSend` adopts — without that a losing
  change is re-sent on every probe for ever. The store takes an injected clock for the same reason
  its storage is injected.
- **The mode is learned on every `/health` probe and sent with a plain `fetch`**
  (`api/client.ts`), not `request`: the probe runs before the route is cached, and
  `request` would start another walk. A change made here stays pending until the desktop
  took it, and a pending change wins over the desktop's value. A probe asked before the
  change was confirmed is ignored (`epoch`), or its older answer would undo the change.
- **A transcript the user edited is theirs** (v0.31.31, ADR-0049/0054): `EDIT_TRANSCRIPT_SQL`
  (never the title, `'user'`, timings cleared) is the only writer, and `APPLY_TRANSCRIPT_SQL`
  never writes over it. Segments are pushed only when there are some, never `null`.
- **Nor does the phone's step replace the desktop's** (v0.37, `TRANSCRIPT_KEPT` =
  `'user'` or `'desktop'`): a late phone run or partial keeps the desktop's text, lines,
  version and push flag; a speech step on a desktop-transcribed memo is ended each pass
  (`SUPERSEDE_DESKTOP_TRANSCRIBED_SQL`, its WAV deleted) and skipped by the queue reads.
- **A transcript write is a new version** (v0.37): both transcript applies and "Keep this
  text" set `modified_at = modified_at + 1` (`NEXT_PHONE_VERSION`, never the wall clock) with
  `needs_push`, so a stale push ack (`CLEAR_OBJECT_PUSH_SQL`) cannot clear newer words
  (`scripts/lib/speech-transcript-versions.test.ts`), and the phone's push never becomes the
  newest write on the desktop (where it would take back a title the user typed there; the
  desktop orders the phone's transcript fields by `phone_transcript_at` instead).
- **An incomplete transcript is flagged, synced and resolved** (v0.37, ADR-0058 2026-12-08):
  `'mobile_partial'` is pushed (`pushedTranscriptBy`); the desktop shows it and makes no title
  from it. The bubble offers "Transcribe again" (`retryPipelineStage` on the kept WAV) and "Keep
  this text" (`KEEP_PARTIAL_TRANSCRIPT_SQL`, then the WAV is deleted and the title drafted). The
  pull clears the mark when the desktop serves none (`PULL_TRANSCRIPT_BY_SQL`: auto-accept or a
  desktop transcript), and `SUPERSEDE_ACCEPTED_ELSEWHERE_SQL` then ends the kept step. The
  threshold (`partialAcceptAfter`) is the desktop's Vault-level setting, cached and written back
  by `lib/partial-accept-store.ts` (the generic `lib/synced-setting.ts`, the mode's rules) on
  every `/health` probe; the desktop runs the clock.
- **One interrupted recording at a time** (v0.40, user 2026-12-24): `beginRecording` refuses a new recording
  while one waits (`INTERRUPTED_FIRST_TOAST`), the mic dims and says why, and one card shows over Home and the Vault,
  oldest first. Resume, Finish or Discard opens the way again.
- **A recording cut off by the app's end waits on a card (`capture-host.tsx`); in doubt, keep the audio**
  (v0.37, ADR-0058 2026-12-12 + fix round 1; replaces the 2026-12-08 auto-rescue, which looked
  for `recording_<ms>_<uuid>.wav` and never found anything: audio-studio names each file
  `<filename>.wav` / `.m4a` in the files dir, a fresh UUID per file when no `filename` is
  given). Every start passes `filename: partStem(…)` and `beginRecording` writes
  `recorder-state.json` (pid, token = stem, `lastPart`) **before** the native start, then sets
  the token as the process-state summary and starts `RecorderTaskWatchService` (pipeline-service,
  never transcribe-cpp: its sources are a build hash). **A failed state write throws and nothing
  starts.** The record is kept twice (`recorder-state.spare.json`, written first, v0.45.1), so a write cut
  short leaves one whole, and after a read that failed nothing is written. Discard happens only on unambiguous evidence for that part (`killVerdict`): its own
  process's exit record (pid + main process + `summary === token` + after its start) with
  `REASON_USER_REQUESTED` and a "remove task" / "from pid N" description, or the swipe marker
  (`files/recorder-task-removed`: token, pid, near the WAV's last write). Everything else keeps
  it: package/component/user changes, `USER_STOPPED`, unknown wording, no record, API < 30, and
  any file without a pid/token (earlier builds, a lost state file). Nothing is settled while
  `AudioStudioModule.status()` is unreadable (`nativeKnownClosed`: unknown = open). Finish is a
  `FinishingPlan` with the memo's object/attachment ids written before any move:
  `placeFinishing` (moves / joins through a temp file checked for its exact length, repairs a
  single part's header first) → `onMemo` writes only missing rows (`captureRowsExist`) →
  `ackFinishing` deletes the sources and forgets the record; the next launch replays a record
  left behind. A stop with no result is kept (`parkActive`), never deleted by its persisted
  name; a part is dropped only when its own header says < 1 s. Failed deletes go to
  `pendingDeletes` and are retried, never re-adopted; a part number is never reused. A manifest
  entry naming any file outside its session's grammar is quarantined. An earlier build's AAC
  is never paired with a WAV by name. Rules: the pure `lib/recording-interrupt.ts`; the file work
  `lib/recorder-session.ts`, run for real against an in-memory files dir with fault injection in
  `scripts/lib/recorder-session-faults.test.ts`; header and join on the real fixture in
  `scripts/lib/crashed-recording.test.ts`. Every decision logs `recorder:` lines
  (`adb logcat -s TesseractShare`). On a phone: `adb shell am force-stop` should log a
  "from pid" description (discarded); see `mobile_test.md` § v0.37.
- **A crash ends the recording at once** (v0.37.2, ADR-0058 2026-12-22). Android's own
  uncaught-exception handler waits for the crash dialog before it kills the process (five minutes
  at most; the dialog shows on a second crash within about two minutes), and audio-studio's
  recording thread kept the mic open meanwhile. `RecorderCrashStop.kt` (pipeline-service,
  installed in the module's `OnCreate`) closes the recorder first, then **always** calls the
  previous handler; it kills the process if the recorder is still open after 3 s. A fatal JS error
  comes the same way (a release build rethrows it as a `JavascriptException`), so there is no
  `ErrorUtils` hook. audio-studio is reached by name (`AudioRecorderManager.getInstance`,
  `isRecording`, `cleanup`): `scripts/lib/recorder-crash-stop.test.ts` fails when an upgrade
  renames one. Never call `setDefaultUncaughtExceptionHandler` anywhere else. Logcat:
  "recorder: crash stop installed" at launch, "recorder: crash: recording stopped in N ms".
- **A step deletes a WAV only through `releaseWav`** (v0.37 fix round 4, `db/wavRelease.ts`):
  never one that is also the memo's attachment (an interrupted recording, an orphan with no AAC) —
  that file is the recording. `scripts/lib/wav-release.test.ts` runs every path and scans for
  any other delete. Such audio is uploaded as `audio/wav` (`audioMimeForPath`).
- **The Incomplete mark is pushed only to a desktop that knows it** (`desktopTakesPartialMark`:
  `/health` serves `partialAcceptAfter`), and the pull never adopts it onto a memo not marked
  here, and clears it on a NULL only from such a desktop (`pullTranscriptBySql(desktopKnowsMark)`,
  every `upsertFromServer` call passes `partialMarkKnownNow()`). A hand edit
  (`EDIT_TRANSCRIPT_SQL`) ends any held transcribe step, and a step's failure is written only over
  the stage it started from (`RECORD_PIPELINE_FAILURE_SQL`).
- **A Hindi transcript is stored twice** (v0.37.1, ADR-0060 amended 2026-12-10):
  `transcript_original` (the engine's Devanagari, JSON text + lines) and the shown words in
  `content` / `content_text` / `transcript_segments`, in the synced `hindiScript`
  (`lib/hindi-script-store.ts`). The transcribe step goes through `recognizerTranscript`;
  `rederiveTranscripts` rewrites the shown copy after each pull and on a setting change, with no
  `modified_at` and no `needs_push` (the desktop re-derives its own). Never write a memo's
  `content` from a recognizer without its original, and never over a `'user'` transcript.
  `scripts/lib/hindi-transcript-sync.test.ts` runs the real statements.
- **The words carry their own version** (v0.37 fix round 6, review N-a): `transcript_edited_at`
  (`MIGRATION_17`, which backfills `modified_at` for pushed `'user'` rows) is set by `EDIT_TRANSCRIPT_SQL` and by the pull (`PULL_TRANSCRIPT_EDITED_AT_SQL`)
  and pushed as `transcriptVersion` with a `'user'` transcript (`pushedTranscriptVersion`). A rename
  moves only `modified_at`, so the desktop keeps its newer edit of the words. A `'user'` push
  answered with other `'user'` words is adopted at once (`desktopKeptItsTranscript` with contents).
  `scripts/lib/transcript-version.test.ts` runs the scenario on the real schema.

## One-tap AI setup (ADR-0058, `docs/plans/one-tap-ai-setup.md`)

- **One resolver decides which model file loads** (`ai/setup/resolver.ts`): the queue's
  readiness check, the transcribe and title steps, the Stream bubble and Settings all ask it.
  Never build a model path anywhere else. Only *verified* files count: exact size plus a SHA-256
  record matching size and mtime. A pre-setup download is hashed once at launch
  (`verifyInstalledFiles`) before anything loads it.
- **Speech has three slots** (`ai/setup/setupState.ts`): active, candidate (on trial), previous.
  A verified replacement is a trial; only a successful load at an ordinary job makes it active,
  and a failed trial load falls back to the active model *in the same job*. A failed load of the
  active model changes nothing (the queue's normal retries apply). A trial marker
  (`trialSession`) is flushed to storage before the trial load; one left by an earlier process
  (the load killed the app) counts as a failed load, so a crashing model is never retried.
- **Promotion is one native `rename(2)`** (`renameFileAtomic`, `DeviceProbe.kt`). Never
  `File.move(…, { overwrite: true })` over a model: it deletes the destination first.
- **The install queue is app-lifetime and persisted** (`ai/setup/installer.ts`, AsyncStorage
  `tesseract-ai-setup`): staged files in `models/.staging/<id>.part` resume by byte offset; it
  waits (never fails) for Wi-Fi when Wi-Fi-only is on, a connection, and memory pressure —
  never for the desktop: the queue is built for the stored mode, and a later Desktop answer
  drops the job (`followMode`). A job dropped by a mode change or a new setup stops its
  transfer and keeps its partial (`transferAfterChange`); only the user's Cancel deletes it,
  and the Cancel is kept in `optOut` until setup is applied again. Desktop mode queues nothing
  new but keeps models older queued memos need. A deferred hash of a pre-setup file (low
  memory, a hash error) re-arms itself (`verifyRecheckDelayMs`), job or no job.
- **Writers wait for the real read of the setup record** (`setupStore.hydrated()`); only
  capture-path readers use `ready()`'s timeout. A change made before the read lands is
  replayed over the stored record, never written over it.
- **The ranker and catalog are shared** (`packages/shared/src/speech-setup.ts`); the baseline
  Whisper is read from `packages/shared/ai-setup/whisper-turbo.json`, never restated.
  `SPEECH_MEASUREMENTS` holds recorded lab runs only (since v0.37 the December 2026 lab rows on
  the Nothing Phone (3a) Pro, each naming its run files in `source`); a phone with no applicable
  row keeps the conservative rules. The title model is queued only with a recorded fit
  (`TITLE_MEASUREMENTS`), else it stays a manual download.
- **A speech candidate is a (runtime, model) pair** (v0.37, ADR-0058's 2026-12-07 amendment):
  `SpeechCandidate.runtime` (`'whisper.rn' | 'transcribe.cpp'`) and `kind` (`whisper`,
  `parakeet-tdt`, `nemotron-asr`); the same model on two runtimes is two ids. A measurement
  counts only on its exact native build (`WHISPER_RN_BUILD`: version + patch hash;
  `TRANSCRIBE_CPP_LAB_BUILD`: commit + CPU flags; production transcribe.cpp:
  `transcribeCppProductionBuild(variant)`, pin + abort-hook revision + `TRANSCRIBE_CPP_WRAPPER_HASH`
  (the module's own C++/JNI/Kotlin/CMake, `scripts/lib/transcribe-cpp-wrapper-hash.ts`) + the
  loaded variant's `-march`), and only when the phone declares that build:
  `phoneSpeechRuntimes(variant)` (`ai/setup/artifacts.ts`), which the device check fills from
  `transcribeCpp.info()` via `declaredTranscribeCppVariant` (the loaded variant, else none after a
  `loadError`, else auto; never `version()`: it loads a library and fixes the variant) into
  `profile.runtimes`. Editing anything under `modules/transcribe-cpp/android/src/main/` or its
  CMake changes the build: `speech-runtime-build.test.ts` fails until the hash is updated, and
  rows on the old string stop counting (the 2026-12-08 WAV-reader fix moved it to
  `0d8fbe94c46c`: lab-8/lab-9 rows no longer count; lab-10 rows for the armv8 and dotprod variants are loaded since 2026-12-09, so Nemotron is installable; the i8mm rows were dropped with that build on 2026-12-10). SraVaani 1.0 (`tc-sravaani-1.0-q8_0`: kind `parakeet-tdt` on transcribe.cpp, hosted at `V3SPER/sravaani-1.0-gguf`, public since 2026-12-09; the release preflight's `downloads:check` fails on any pinned model URL that does not answer anonymously, as a private repo's 401 would) has lab-10 rows for both variants too and was the Hindi-only pick until v0.40 (next bullet); its MIT text, credit and citation are `MODEL_NOTICES` (`packages/shared/src/model-notices.ts`, Settings → About → Model notices). The toolchain (module `build.gradle` + the NDK version
  from React Native's version catalog) is `TRANSCRIBE_CPP_TOOLCHAIN_HASH`; while it equals
  `TRANSCRIBE_CPP_TOOLCHAIN_BASELINE` (the lab-8/9 toolchain) the string has no toolchain part,
  otherwise `+tc.<hash>`. Rows in the extract are keyed by (candidate, `runtimeBuild`), so a lab
  row and per-variant production rows coexist; stopped-early clips never count toward speed. A candidate
  measured only on another build of its runtime is filtered with "… has not been measured on this
  build of transcribe.cpp yet." and the language note "Hindi needs transcribe.cpp, whose build in
  this app has not been measured yet."; a transcribe.cpp candidate is installable only once a row
  on a production build exists (`phoneSpeechCandidatesFor`). `scripts/lib/speech-runtime-build.test.ts` fails when the patch or the
  pinned version changes: re-measure, then update the build string. Other runtimes' candidates
  are filtered with a stated reason, plus "Hindi needs the transcribe.cpp runtime, not in this
  build." (`speechLanguageGapNotes`, also shown under the language picker). Only
  `PHONE_SPEECH_CANDIDATES` are installable, resolvable or listed in Settings. Never wire the lab's
  `TranscribeLab` into production (the lab itself no longer calls it).
- **SraVaani 1.5 is the model whenever Hindi is chosen** (v0.40, user decision of 2026-12-23,
  ADR-0058). Three general rules decide it, none by model name; English-only picks are unchanged.
  - **With Hindi chosen, English is judged on Indian-accented English** (`werPctByLanguage['en-IN']`,
    `speechErrorKeys`), else on plain `en`. SraVaani 1.5 is over the 20 % limit on American readers
    and well under it on Indian ones.
  - **Hindi word error is counted in Latin letters**, as the app shows it. In Devanagari a model
    that writes "television" in Latin is marked wrong for it, and Nemotron comes out ahead: this
    rule decides the Hindi pick (8.2 % against 10.8 %, `PHONE_LAB_2026_12.md` § 2026-12-24).
  - **`supersedes`:** an older release stays in the catalog, so SraVaani 1.0 still resolves and runs
    where it is installed, but takes no role where the newer one qualifies.
  Only the dotprod build has SraVaani 1.5's row (2026-12-24). On armv8 the picks are the old ones until
  the larger clip set is run there for both models; `v0_40` tests pin that, so change them with the row.
  Existing setups keep their model until the user applies setup or takes a suggestion (next bullets).
  The file is `packages/shared/ai-setup/sravaani-1.5.json`, which the desktop downloads too: change
  the pin only there. The extract test fails on a file whose weights were not measured.
- **The setup slider is the AI level: the model, and how much a memo is tidied** (v0.40, ADR-0062 amended
  2026-12-24, `phoneCleanVersion` in `packages/shared/src/cleanup.ts`). Fast: as heard. Balanced: the safe full stops and
  capitals, only for a candidate that says `writesPunctuation: false` (SraVaani), never by a model's name.
  Accurate, whatever the engine: "umm" and spoken corrections go too, and `clean.pending = 0` asks the desktop's AI
  model to finish the memo after a sync; the pull brings that version back and it replaces the phone's own. The
  level is the stored one when the memo is transcribed. Only Hindi and English. **A pause alone never ends a sentence** (`sentenceEndsAt`): in doubt there is no full stop, because one
  at a thinking pause is far worse than a missing one. The rules and lists are the desktop's too: after changing
  either, run `bun run romanize:parity`, and keep the written pauses in `cleanup-cases.json` at zero wrong ones.
  An English memo then has a `transcript_original` as well (its words as heard), so "has an original" no longer
  means Hindi: ask `hasDevanagari` before offering anything about the Hindi script.
- **Wait is ranked on the cohort self-tuning measures**: lab speech clips of 15 s or more
  (`computeRtfFull`), per language where measured (`computeRtfFullByLanguage`; a language set is
  the mean of its languages), so the memo correction compares like with like. Every row is
  recomputed from `docs/research/voice-transcription/phone-lab-2026-12-rows.json` by
  `scripts/lib/speech-measurements-extract.test.ts`.
- **A memo only goes to a model covering its capture languages** (v0.37). The resolver narrows
  every slot, trial fallback included, to `speechIdsCovering(installed, memo languages)`; the
  queue's readiness, the transcribe step and the Stream bubble (`readiness.speechCoverage`) all
  ask with the memo's `speech_languages`. Uncovered (`memoCoverage.ts`): the memo waits with the
  reason on the bubble (a covering download, or no model at all, too). v0.37's hand-off of a
  Both-mode memo to the desktop is gone with Both (v0.37.2). **A waiting memo is never a dead
  end** (v0.37.2 fix round): the bubble shows "No model for Hindi on this phone." and a tappable
  "Add Hindi in AI setup" (`uncoveredMemoPrompt`), which opens `/ai-setup?addLanguages=hi`; the
  screen derives its picked languages from the stored ones plus `parseAddLanguagesParam` each
  render (`withLanguagesAdded`) and stores nothing until Apply. `scripts/lib/uncovered-memo-prompt.test.ts`
  scans the wiring.
  Parakeet never writes a Hindi memo.
- **A choice no model fits is said and kept** (`setupState.speechUnavailable`, set by
  `commitApply`, refreshed at launch for an existing setup by `availabilityAfterCheck`, shown
  only while it matches the stored languages and slider): Continue toasts it
  (`unavailableToast`), Settings' headline reads "No model for your languages".
- **The transcribe step routes through the engine registry** (`speechEngine.ts`, keyed
  `<runtime>/<kind>`; `PRODUCTION_SPEECH_ENGINES` in `ai/transcription.ts`): Whisper →
  `runWhisper`, Parakeet TDT → `runParakeet` (whisper.rn's `initParakeet`, the lab's settings:
  CPU, `audioCtx: 0`, default threads, no language), Nemotron and SraVaani → `runTranscribeCpp`
  (`ai/transcribeCppSpeech.ts`, pure, jest-tested; production module, auto variant, whisper.rn's
  default threads, the memo's decode language only in the candidate's `'native'` hint mode and in
  the GGUF's own `general.languages` spelling — Nemotron is `'none'` and sends no language, by
  the 2026-12-10 phone A/B; SraVaani 1.0 is `'native'`, 1.5 `'none'` (a hint changes nothing there) —, word-grouped lines, `audioCtx: 0`; failures by
  `transcribeCppFailureKind`; threads are the lab's `whisperRnDefaultThreads`; a load result with
  an unknown `libraryVariant` is `ERR_TRANSCRIBE_CPP_RESULT`). A `partial` decode returns
  `incomplete`: (`keepsWavForRerun`; since v0.37.2 never a draft) the text is saved with a mark and the WAV kept
  (`APPLY_INCOMPLETE_TRANSCRIPT_SQL`: `transcript_by = 'mobile_partial'` — the mark, pushed so
  the desktop shows it, cleared by a pull that serves none — plus a terminal `transcribe:failed` with
  `INCOMPLETE_TRANSCRIPT_REASON`); the bubble labels the text "Incomplete" whatever the step's
  latest error, and it offers "Transcribe again" / "Keep this text" (the user's decision of
  2026-12-08; see the Background transcription bullets). The timing record
  carries `partial` (skipped by the speed learning), `languageIgnored`, and after an engine bug
  `fellBackFrom` / `engineError`. transcribe.cpp `AUDIO` / `TOO_LONG` become `UnusableAudioError`
  (the step fails at once, `stageAfterFailure`, reason on the bubble); `ARGS` becomes
  `EngineCallError` (same-job fallback to a covering model on another runtime,
  `resolveSpeechOnOtherRuntime`, no slot change). A run's build is `transcribeCppRunBuild`: the
  production string only when the loaded library's `version()` names the pinned commit and the
  abort hook, else `+override`. The error classes live in the pure
  `ai/speechErrors.ts`. parakeet.cpp stamps its one segment t0 = 0,
  t1 = encoder frames, so a Parakeet memo stores one whole-memo line (`wholeMemoSegment`) and its
  candidate has `perLineTimings: false`; it reports `audioCtx: 0`. A candidate with no engine
  throws `ModelLoadError`, so a trial of it falls back like a bad file.
- **A step deadline stops the model and blocks late writes** (v0.37, `ai/stepAbort.ts`):
  `withDeadline(…, onTimeout)` aborts the step's `StepAbort`; `runEngineCall` calls the native
  job's `stop`, discards a result that still arrives and releases the context once the job
  settles; `transcribeAudio` skips trial promotion/verdicts and the timing log after it; the
  pipeline checks `abort.throwIfAborted()` before every apply and the WAV delete. Speech and
  title calls queue behind one `modelGate`, so the next model never loads beside a context that
  has not been released (a call that never settles keeps the gate; later steps time out instead).
- **Setup asks which languages the user speaks** (ADR-0060, `setupState.languages`, English
  preselected; an old record reads as `['en']`). The ranker keeps only models covering every
  chosen language, scores them on the geometric mean of their word error, and drops any above
  `maxLanguageErrorPct` in one of them (so an `.en` file is out once Hindi is chosen).
  `transcribeAudio` decodes in `speechDecodeLanguage(languages)`: one language forced, several
  `'auto'`. A language change is applied like a slider change. Mixed Hindi-English is not
  offered: `mixedHiEnWerPct` is a measurement slot only, and the picker says so.
- **A memo's languages are fixed at capture and pushed** (v0.37, ADR-0060). `createCapture`
  writes `objects.speech_languages` (`MIGRATION_16`, JSON codes, `db/speechLanguages.ts`) for a
  voice memo; the queue read hands it to `transcribeAudio(wav, { languages })` — never
  `setupStore.get().languages`, for the mode-at-capture reason. Unlike that column it **is** in
  the push (`pushedSpeechLanguages`), so the desktop finalises in the same languages. NULL reads
  as `['en']`. `scripts/lib/speech-languages-at-capture.test.ts` scans the wiring.
- **Roles follow T3 Code with phone budgets** (`assignRoles`, `SPEECH_POLICY`): wait is seconds
  per audio minute (cold load + compute). Balanced = lowest cost within 60 s/min, Fast = most
  accurate quicker than Balanced within 20, Accurate = most accurate better than Balanced
  within 180; one role per model; an empty role uses Balanced's model and says why. A model
  without per-line timings costs `noTimingsPenaltyPct` and setup warns tap-to-play won't work.
- **The phone's memos can suggest another model, never switch to it** (plan step 6,
  `ai/setup/speedTuning.ts`, pure; `speedOffer.ts` binds it). Three or more full-window memos of
  15 s or more (no trial, no thermal throttling; `TranscribeDetail.trial` / `thermalStatus`)
  give a measured wait; the shared `correctForObservedSpeed` scales every candidate by measured
  ÷ estimated and re-ranks. The card appears in AI setup when the model changes and the speed
  is more than 25% off this class's own lab figure (exceptions in the plan). A decline is kept in
  `speedOfferDeclined` (setup record, still version 1: a bump would make an older build drop the
  record). Worked out when a screen using `useAiSetup` opens, never at launch. The card's
  buttons take the offer *their render* drew (`status.offer.offer`), never the store's slot.
  Apply's decision is the pure `ai/setup/applyPlan.ts`: an acceptance writes nothing up front
  and is re-checked at the commit (`commitApply`), and selection, queue and `speedCalibration`
  change in one `setupStore.update`, after every await and on one synchronous mode snapshot
  (`runApply` / `runFollowMode`: queue counts first, then `modeNow()`). A transcribe timing
  records the memo's capture `languages` (`TranscribeDetail.languages`; absent = `['en']`), and
  speeds are learned only from memos of the chosen language set. The log's read merges early
  records (`ai/timingStore.ts`) instead of racing them.
- **Setup never names a model to the user** (v0.40, `statusView.ts`): "voice model", "Update", "Keep current". The
  names are in the licences and the log.
- **A better model is offered, never installed** (v0.40, `ai/setup/modelOffer.ts`). `evaluateOffer` fills
  the same card and store slot: the speed suggestion first, else setup's own choice for the stored
  slider and languages (`setupPick`, the function Apply uses), when it has a lower measured error than
  the model in use or `supersedes` it. It needs no memos. A phone model nobody
  measured gets it too, for what setup would choose there. A
  "Keep" is added to `modelOffersDeclined` (still version 1) and silences that model on both kinds of card until
  setup is applied again. The card claims fewer wrong words only for
  languages both models were measured on with the same recordings (the same `werPctByLanguage` key), says
  "newer" when it replaces the model without a lead, and stays away from Hindi speakers who read Devanagari.
- **An existing setup changes only while no memo is transcribing** (v0.37, ADR-0058
  2026-12-10, `ai/setup/changeGate.ts`): slider, languages, Apply and Switch are disabled with
  the live count (`useSpeechChangeGate`) and `runApply` returns `queue-busy`. What counts is
  `countsTowardSpeechQueue` (speech step, retries included, runnable now; never `…:failed`,
  `mold`, desktop-transcribed or uncovered memos, which could hold the gate for ever). The model
  is resolved inside `modelGate.run`, so a swap waits for the memo in progress; keep it there.
- **The previous model's file goes once the new one has proven itself** (v0.37, ADR-0058
  2026-12-10): `speech.activeProven` is set by the first *complete* transcript the active model
  saves — `applyTranscript` must report `applied` (its `RETURNING`): a user's or desktop's
  transcript kept by the write proves nothing — (`reportSpeechTranscribed`) and cleared by every
  promotion. The order and checks are the pure `ai/setup/retireRunner.ts` (jest drives every
  failure window); `installer.settlePreviousSpeechModel(modelGate)` binds it, called at drain
  start, after such a step and at drain end. The intent (`speech.retiring`) must be acknowledged
  by storage (`setupStore.commit()` / `durable()`; `flush()` swallows failures and is not
  enough) before any delete, outside the model gate; a failed or stalled write puts the model
  back as the fallback (`retireAborted`). Only the final step runs in `modelGate` *and* the
  speech-queue lock (`db/speechQueueLock.ts`, which `retryPipelineStage` and
  `retryAllStuckPipeline` take too): the queue is read again, and a memo that would run needing a
  language only the old model covers (`memosNeedingRetiring`) calls the delete off; then file and
  staged partial go, and the intent and hash record only once both are gone. Rules: the pure
  `previousRetireDecision` / `retireAction` (`setupState.ts`); never a file the active,
  candidate, selection, a queued job or the title model names (by file name). The resolver
  ignores a `retiring` model, but setup's ranking and Apply count its verified file
  (`setupInstalledSpeechIds`), and choosing it again clears the intent in the same update
  (`applySelection`). Any new way to put a memo back in the speech queue takes
  `speechQueueLock`. Delete a model file nowhere else but here and Settings'
  `removeInstalledModel`.
- **A model becoming usable bumps `modelsGeneration()`** (`ai/setup/readiness.ts`): a running
  drain re-tries rows it skipped, and a trigger arriving while a drain ends is re-run
  (`rerunRequested`). Ownership is untouched: a phone transcript is final (v0.37.2).
- **Lab benchmark** (`ai/setup/labBenchmark.ts`, Diagnostics): only in a bundle built with
  `EXPO_PUBLIC_TESSERACT_LAB=1` *and* installed as a `.test` app id. It runs every `labCatalog.ts`
  model found in `files/lab/` on three engines (Whisper through `runWhisper`, the shipping path;
  whisper.rn's Parakeet; transcribe.cpp through `runTranscribeCpp` on the production module, with
  `variant=` forcing its CPU build and each row naming `runtimeBuild` / `libraryVariant`; a clip
  is aborted at `labTranscribeCppClipLimitMs`, and its row lands only once native code freed the
  model) over the English and Hindi clips in
  `fixtures.json`, each decoded in its clip's language; a model lacking the language skips the
  clip (`skipped: 'language'`). It writes `results-<startedAt>.json` + `meta-<startedAt>.json`
  (never overwritten) for `tmp/ai-setup-benchmark/score.py`, which scores WER/CER per language and
  the ranker's geomean; it holds the pipeline while it runs. `tesseract://diagnostics?run=1`
  starts a run (`&only=<lab id>`, `&variant=armv8|dotprod`; any other `variant` is refused on screen and nothing starts); `tmp/ai-setup-benchmark/run-lab.ps1`
  (`-Only`, `-Variant`) pushes one model at a time and drives it.
  A fourth engine, `whisper.rn/whisper-vadchunk` (entries with `vadChunk`), cuts each clip at
  pauses with Silero VAD (`vadChunkPlan.ts`, a port of the PC reference `vad_lines.py`, pinned by
  jest) and decodes each piece without timestamps, one line per piece; it needs `LAB_VAD_MODEL`
  pushed into `files/lab/` by hand (it is not a catalog entry, so `run-lab.ps1` never deletes it).

## transcribe.cpp module (v0.37, ADR-0058's 2026-12-07 amendment)

- **`modules/transcribe-cpp/` is the production transcribe.cpp runtime** (Android arm64 only).
  Call it only through `ai/transcribeCpp.ts` (`load` / `transcribe` / `release`,
  `transcribeOnce`, `engineCall` for `runEngineCall`); the logic and its jest tests are
  `ai/transcribeCppCore.ts`. It loads with `requireOptionalNativeModule`, so a build without
  it rejects with `ERR_TRANSCRIBE_CPP_UNAVAILABLE`, never crashes. It is not the lab's
  `TranscribeLab`, which stays lab-only.
- **The source is fetched, never committed.** `android/cmake/TranscribeCppSource.cmake` holds
  the pin (version, commit, SHA-256 of GitHub's archive of that commit), downloads it at CMake
  configure, refuses a mismatch and keeps the verified archive in the gitignored
  `android/.transcribe-cpp/`. A pin bump changes all three values together and re-runs the
  host check (`host/`). Offline, put the verified archive in `android/.transcribe-cpp/` (or
  `TRANSCRIBE_CPP_DOWNLOAD_DIR`) beforehand: that keeps the hash check and the hook.
  `TRANSCRIBE_CPP_SOURCE_DIR` builds from a local checkout, unverified and without the abort
  hook: never ship that. `scripts/lib/transcribe-cpp-module.test.ts`
  checks the pin, that no source is committed, and the Kotlin/CMake/JNI name pairs.
- **One .so per CPU variant** (`libtranscribecpp` armv8-a, `_v82_dotprod`; `-march` reaches
  only ggml-cpu). `TranscribeCppNative.kt` picks from `/proc/cpuinfo` (a feature counts only if
  every core lists it), so a phone without dotprod never runs it. Auto = dotprod (it also
  enables tinyBLAS for Q8_0). **No i8mm build** (removed 2026-12-10, ADR-0058): it compiles
  tinyBLAS out and was 12–21 % slower on the phone with the same transcripts;
  `scripts/lib/transcribe-cpp-module.test.ts` fails if CMake or the Kotlin loader names it
  again. The variant is fixed per process: asking for another rejects with
  `ERR_TRANSCRIBE_CPP_VARIANT`.
- **A wrapper edit that leaves every shipped library byte-identical can keep the build string**
  (`TRANSCRIBE_CPP_WRAPPER_CARRY_OVER`: build hash, new source hash, each variant's `.so`
  SHA-256). Used once, for the i8mm removal; prove it by rebuilding and hashing the APK's libraries,
  never by reasoning. Any other edit bumps `TRANSCRIBE_CPP_WRAPPER_HASH` and needs new rows.
- **A step deadline really stops it.** `transcribe(…, { signal })`: the abort reaches native at
  once (sync `abort(token)`), transcribe.cpp's `poll_abort` stops between chunks/decode steps,
  and a hook the CMake adds to the vendored ggml (a default abort callback on every CPU
  backend) stops inside one encoder pass — without it Nemotron/SraVaani ran a short memo as
  one uninterruptible pass. The call rejects with `TranscribeCppAbortError` (name
  `'AbortError'`, `partialTranscript`); if native code has not returned within
  `abortGraceMs` (3 s) it rejects anyway with `nativeStillRunning: true`, `release()`
  resolves `false` (freed when the run returns) and a new `load` gets
  `ERR_TRANSCRIBE_CPP_BUSY`, so two models are never resident. A second call while one runs
  is refused (`BUSY`), not queued. `engineCall`'s and `transcribeOnce`'s release is
  `releaseUntilIdle()`: it resolves only once native reports the model freed, so `ModelGate`
  stays shut while a stuck run still holds memory.
- **Who frees the model is `ModelLifecycle.kt`** (pure Kotlin; JUnit `ModelLifecycleTest`, run
  `./gradlew :transcribe-cpp:testReleaseUnitTest` from `apps/mobile/android`; not in
  `bun run test` or CI). Every load/run holds its lock for the whole native call and only the
  lock holder frees; a load stores its handle inside the same non-cancellable unit as the
  native call (a JS reload mid-load leaked the model before); a release that cannot get the
  lock leaves a record the holder honours on its way out, scoped by operation sequence so a
  load asked for after the release is never freed by it. The Expo module must go through it
  (`scripts/lib/transcribe-cpp-module.test.ts` checks).
- **The engine seam maps failures by `transcribeCppFailureKind(e)`**, never "any load
  rejection = `ModelLoadError`": only `'model'` (`LOAD`, `UNAVAILABLE`) may become
  `ModelLoadError` (that fails a trial and falls back in the same job). `BUSY` arrives as
  `TranscribeCppBusyError` (`retryable: true`) and, like `VARIANT`/`RUN`/`RESULT`/`NOT_LOADED`,
  is `'retry'`: a stuck previous run must never mark a good model failed. `'permanent'`
  (`AUDIO`, `TOO_LONG`, `ARGS`) must not be retried forever, and a result with `partial` set
  must not be stored as a complete transcript without a mark.
- **Text is repaired natively** (`tcpp_utf8.h`, the whisper.rn patch's rule): a character split
  across segments moves into the later one, ill-formed bytes are dropped. Results come back
  as UTF-8 bytes, never `NewStringUTF`.
- **Lines:** `segments` is `[{ text, t0Ms, t1Ms }]`. The Parakeet family (Nemotron, SraVaani,
  Parakeet) returns one segment per utterance below its long-form threshold (a 41 s clip was
  one line), so the module asks for word times and groups them natively (`tcpp_lines.h`: a
  700 ms pause, a sentence end once the line is 1.5 s, or 12 s max; `lineSource: 'words'`).
  Whisper keeps its own segments (`'segments'`). canary, moonshine, sensevoice, qwen3_asr,
  granite 5 CTC and Fun-ASR give `[]` with `timestampKind: 'none'`.
- Build: autolinked from `./modules` like the others; CMake 3.22.1, NDK from
  `rootProject.ext.ndkVersion`; CI's `android-apk` action needs nothing extra (network at
  configure). It adds the archive download (~48 MB) and two ggml-cpu builds to a clean build.

## Small rules from the 2026-09-29 phone run (v0.31.1)

- **Errors the user must see are toasts** (`lib/toast.ts`), never a line inside a layout row.
- **One failed transport walk is believed for 10 s** (`lib/reachability.ts`). Without it an
  offline sync walked Tailscale, LAN and mDNS once per request (~90 s of "Syncing…").
- **A 503 with `x-tesseract-restarted: 1` is sent once more** (v0.31.24,
  `lib/restart-retry.ts`): the desktop restarted phone sync and refused a request on an old
  connection; the resend opens a new one. Never more than once.
- **Every request has a time limit** (v0.31.8, `requestTimeoutMs`): React Native's Android HTTP
  client has none, so a request to a dead cached address waited ~2 min for the OS. 10 s by
  default, 30 s for Object pages; only the command channel (own `signal`) and
  `POST /sync/run` pass `timeoutMs: null` (file transfers are not `request`s, see below).
  A new long-running call must opt out explicitly.
- **An attachment is never read into memory to send it** (v0.31.12), nor to fetch it: a
  150 MB video overflowed the app's 256 MB heap and could never upload. `api.putAttachment`
  takes a path and `api.downloadAttachment` a destination (`File.upload` /
  `File.downloadFileAsync`, which copy between disk and socket in native code); `request`
  has no raw-body option. The decisions are the pure `lib/attachment-transfer.ts`.
- **Expo async calls share one native thread** (`expo.modules.AsyncFunctionQueue`). Anything
  that blocks on it blocks SecureStore, file moves and every other Expo call. expo-file-system
  56's `File.downloadFileAsync` copies the body *on that thread* unless it is given a `signal`
  or `onProgress`; `api.downloadAttachment` passes a `signal` for that reason (v0.31.15: a
  sync waited 42 s on `loadPairing` behind photo downloads). Downloads run two at a time
  (`lib/limiter.ts`).
- **A run checks the cached address first** (`checkCachedRoute`, 3 s) and **ends at the first
  `DesktopUnreachableError`**; the desktop coming back (`onDesktopReachableAgain`) starts a sync.
- **A sync step marks its progress** (`mark(gen, step)` in `api/sync.ts`, v0.31.14). A run with
  no mark for 90 s outside a file transfer is abandoned (`lib/sync-watchdog.ts`), because every
  trigger joins the run in flight and one that never ends blocks sync for good (2026-10-01,
  cause unknown). A new step that can wait gets its own `mark`; a transfer marks with
  `transferring: true`. The abandoned run must not write the cursor or Last error
  (`isCurrentRun`).
- **Sync logs to logcat**: `syncTrace` (`api/sync-trace.ts`) goes through the share module's
  native log, the only channel a release build keeps. `adb logcat -s TesseractShare`, lines
  starting `sync:`. Read it before guessing at a sync bug.
- **One walk at a time** (`createSharedWalk`): a request arriving during a walk joins it, and
  there is one `Zeroconf` for the app. mDNS needs `CHANGE_WIFI_MULTICAST_STATE` (manifest and
  `app.config.ts`, `scripts/lib/zeroconf-permission.test.ts`); without it the scan never ran.
- **Neighbouring touch targets give each other little slop** (`SLOP_TOWARD_QUEUE`): a 12 dp slop
  on both sides of a 7 dp gap put one dot's target over the other's centre.
- **A list of media never prepares players up front**, and since v0.31.9 **never owns one**:
  every memo control shows the app's one player (`ui/memo-player.ts`) for its memo id. Don't
  call `useAudioPlayer` per row: expo-audio builds an ExoPlayer and a MediaSession per hook on
  mount (Android refuses a 101st session per app, then the constructor crashes). Warm-up is
  `onPressIn`, never while something plays; at most 3 paused memos keep their place.
- **Any library foreground service is ours to stop.** audio-studio leaves its service up when
  `showNotification` is off; `stopRecordingService` stops it after a recording.

## Share target (v0.31, ADR-0048)

- **`modules/share-intent/` is what Android's share sheet opens.** `ShareActivity` is a
  native sheet that never starts React Native and never opens the database. It copies each
  shared file **as soon as it opens** (a `content://` grant dies with the Activity) into
  `share-inbox/<id>/`, and on Save writes `entry.json` last. The app turns entries into
  captures in `lib/share-drain.ts`; what each becomes is the pure `lib/share-classify.ts`.
  Don't make Kotlin write captures: that would be a second copy of `createCapture`.
- **The composer's Attach button is a share without the sheet** (v0.31.13). `FilePick.kt`
  opens `ACTION_OPEN_DOCUMENT` and spools each picked file with the sheet's own code
  (`ShareItem.picked`, `SpoolCopy`, `ShareSpool.fileJson`); the Stream then drains
  (`drainNewShareEntries`). Never give picks a capture path of their own. The picker's
  MIME list, answer and toast are the pure `lib/attach-files.ts`.
- **A multi-file share is capped** (v0.31.19): `ShareItem.MAX_ITEMS` (20) and `MAX_TOTAL_BYTES`
  (500 MB), applied by `capBatch` in `parse`. `MAX_BYTES` is per file and never saw the batch, so
  a gallery multi-select of 60 photos spooled all of them before anything was saved. The overflow
  stays in the list as `State.SKIPPED` so the sheet says what it is not taking; `capBatch` can
  only count declared sizes, so `ShareActivity.copy` re-checks the running total in bytes
  actually read. A new `State` must be given a branch in the row's detail text, which the Kotlin
  build enforces, and `scripts/lib/share-batch-caps.test.ts` scans for the wiring because there
  is no Kotlin test runner here.
- **The drain must stay idempotent.** The spool id is the Object id; every step checks
  whether it already happened; an entry leaves the spool only after its capture is complete.
  Android can kill the headless task at any line.
- **`main` is `index.ts`, not `expo-router/entry`.** It loads the router unchanged and
  registers the headless task (`TesseractShareDrain`) during bundle evaluation, because the
  task can start with no Activity and no component ever mounting. Break that file and the app
  does not start at all.
- **The manifest entries live in the module's own `AndroidManifest.xml`**, merged at build
  time, so `prebuild` cannot drop them. Its MIME list must equal `objectTypeForMime`'s
  families (`scripts/lib/share-manifest.test.ts`), and `ShareItem.familyOf` in Kotlin mirrors
  both. Never register `*/*`.
- **The sheet's colours are generated** (`res/values{,-night}/tesseract_tokens.xml`, from
  `bun run tokens`). Add a token to `SHARE_SHEET_TOKENS` in `scripts/lib/android-tokens.ts`,
  never a hex to Kotlin. Android writes alpha first (`#AARRGGBB`); `androidColor` converts.
  Inside `GradientDrawable().apply {}`, a field named `colors` resolves to the drawable's own
  property, which is why the palette field is `ui`.
- The sheet's fonts are the app's `assets/fonts/`, packed as Android assets by the module's
  `build.gradle`. The sheet follows the phone's dark mode, not the app's own theme setting.
- **A shared voice note starts at the pipeline's `decode` step** (`decodeToWav`, Android's
  MediaCodec, 16 kHz mono). It waits for the Whisper model like `transcribe`, and every
  "transcribe or mold?" label asks `needsWhisper(step)`, so `decode` needs no branch there.
- Release builds strip `console`: the share path logs through `shareLog` to logcat, so
  `adb logcat -s TesseractShare` shows the native side and the JS drain in one stream.

## Note history (v0.35, ADR-0055)

- **Versions live only on the desktop.** The phone reads them with `fetchNoteVersions` /
  `fetchNoteVersion` (`api/client.ts`, through `request`, so same walk, timeouts and 401
  unpairing) and stores nothing: no table, no cache beyond React Query's memory.
- **All three calls never throw** (`restoreNoteVersion` too); the outcome and every sentence are
  the pure `lib/note-history.ts`. No answer, not paired, or 401 → "Connect to your desktop to see
  this note's history"; 404 for a note the desktop already had → the desktop has no history (a
  desktop older than v0.35); 403 `lan-fallback-is-cleartext` → "History needs Tailscale"; 410 (restore only, the
  note is in the desktop's Trash) → "Restore it there first"; anything else → failed. Reading a
  trashed note's history is a 200.
- **History sends the note first** (ADR-0055 amendment 3, `loadHistoryAfterPush`): opening the
  list first saves the open note's body and title (`noteDrafts.flushOpen`; the note screen stays
  mounted under History, so its `beforeRemove` never runs; failure → "Your latest edits couldn't
  be saved", History not opened). Then a note with `needs_push` (which includes one created here
  and never sent) is pushed, **this note only** (`api/sync.ts` `pushOneNoteNow`,
  `lib/push-one.ts`, also behind restore's `pushNoteNow`), never a full sync, and the push's own
  result decides: a cleared `needs_push` is never proof of delivery, **and neither is a 200**
  (round 11): the desktop's `POST /objects` refuses an older `modifiedAt` inside its upsert and
  answers 200 with the row it kept, so `refusedBy` reads a newer answer that differs in title or
  body as a refusal. A refusal (that, or a 409) changes nothing locally and shows "This note
  changed on your desktop too" with "Take the desktop's version" (`lib/take-desktop-row.ts`:
  the restore pipeline). The take **fetches the desktop's row again inside the hold** (pushes
  the pending row once more, `fetchLatest`), never the row History saw: a pull meanwhile could
  have skipped a newer desktop edit (the row was pending) and moved its cursor past it. Its
  write (`applyDesktopRowOverPending`) keeps the phone's differing title and body as a **phone
  copy** (`lib/phone-copy.ts`, one `sync_meta` row per copy, `db/phoneCopySql.ts`) in the
  same transaction, never in memory only, and the note screen offers it
  (`components/phone-copy-strip.tsx`) on every note, editable or read-only: "Use this title",
  "Use this text" (only into an editor that supports the body), "Discard phone's version"; a
  part leaves the database only after its save succeeded. A push taken after all → `sent`;
  nothing pending any more → `not-pending`; neither replaces anything. A restore whose push is
  refused stops as `failed`/`conflict` and points to History. History then loads, so the phone's own edits show as versions. No desktop, a failed push, a note still
  pending, or a 404 right after sending → "This note hasn't reached your desktop yet. History
  starts once it syncs." (`not-synced`). The cleartext refusal still comes before anything.
  **The full sync reads the answer the same way** (round 12): `runSyncInner`'s push step is
  `lib/push-loop.ts`, through the same `sendPendingRow`. A refused Note keeps `needs_push`
  (the pull skips it, so nothing writes over the phone's text; every run sends it again,
  harmlessly) and gets a refusal record (`lib/push-refusal.ts`, a `sync_meta` row written
  only while the refused revision is still pending, `db/pushRefusalSql.ts`); the note screen
  then shows "This note changed on your desktop too" with "Open History"
  (`components/push-refused-strip.tsx`) until a push is taken, the take runs, or an edit at
  least as new as the desktop's row is typed. Any other type takes the desktop's row after
  step 3 (last-writer-wins, `takeRefusedRow`, only while the refused revision is unchanged);
  it has no History to resolve a conflict in, and kept pending it would never sync again.
- **A phone copy never outlives its note as hidden text** (round 13, `lib/phone-copy-rescue.ts`).
  Anything that deletes `objects` rows first turns the copies of each deleted note into new
  pending notes (`source 'note_editor'`, new id, a `tesseract.phoneCopyRescued.<newId>` marker
  naming the old note) **in the same transaction**: `hardDeleteObject` (a tombstone) runs
  `deleteObjectKeepingCopies`; `applyVaultSwitch` rescues copies whose note "Bring the unsent"
  drops; each sync's tombstone step sweeps copies left with no note (`rescueOrphanPhoneCopies`),
  **or whose note is in the desktop's Trash** (v0.36 review: the phone has no Trash screen, so
  such a copy was out of reach; `RESCUE_OWNER_SQL`'s `trashed`). Restoring that note on the
  desktop afterwards leaves both: the note, and the phone's version as its own note.
  "Start fresh" deletes every copy, and the pairing question counts copies as unsent
  (`localDataSummary`). A new delete path of `objects` rows must do the same. The note screen
  shows `components/missing-note.tsx` for a row that is gone (`getObject` → `null`), never
  "Loading…" for ever, with links to the notes its copies became; a rescued note shows
  `components/phone-copy-rescue-strip.tsx` until dismissed. A part "used" on a note whose row is
  gone is not removed (`removePhoneCopyPart` → false). The push sends `contentFormat` only for a
  markdown row (`pushedContentFormat`): the desktop reads it only when the push creates the row.
- **History follows search's cleartext rule** (ADR-0055 amendment, 2026-11-17): `historyRouteGate`
  refuses before composing any history or restore request while the route's
  `lanFallbackEnabled` is on (the same check `remoteSearch` makes), and the desktop's 403 reads
  the same way. No "anyway" button.
- Routes: `/history/[id]` (list) and `/history/[id]/[versionId]` (one version). The clock button
  sits beside the note screen's title, not in the header's `right` slot (that would bring back
  v0.30.4's empty title row). Only `note` Objects get it (`hasVersionHistory`).
- A version body draws in tentap with `editable: false` only when the phone's editor supports
  every node (`versionBody`); otherwise plain text with a reason. Markdown shows raw.
- **A desktop image never reaches the phone's WebView** (`isPhoneRenderableImageSrc`): an image with
  `data-attachment-id`, or any `src` other than `https:` / `data:image/` (the desktop's
  `convertFileSrc` URLs, `http://asset.localhost/…`, `asset://localhost/…`), becomes the words
  "[Image on your desktop]" before tentap mounts, and markdown `![…](tsr-att://…)` likewise. Not
  resolved through `ensureAttachmentDownloaded`: its `file://` copy can't load in tentap's
  HTML-string WebView, and `GET /attachments/:id` needs a bearer header an `<img>` can't send.
- **The phone restores through the desktop** (amendment): the order is the pure
  `lib/note-restore.ts` (`restoreVersion`, every step injected so jest drives it): unsynced edits
  to the note go up first (`runSync`, and the flag is re-read; still set → nothing restored), then
  `POST …/restore` with the `modifiedAt` held after that push, then the answer is written through
  `upsertFromServer` (the pull's path). A 409 pulls (`runSync`) and offers "Restore anyway". The
  wiring and the confirm Sheet are `components/restore-version.tsx`; a ref guards double taps.
- **A phone restore runs only with the note's editor closed** (ADR-0055 amendment 2; round 5's
  lock/flush/fence of a live editor is gone, never bring it back). `lib/phone-restore.ts`:
  claiming the note (`noteWriteGate.claimRestore`, one per note, a reopened screen joins) makes
  the note screen swap its body for "Restoring…", which unmounts the editor and the title field;
  the restore waits for `noteDrafts.whenClosed` (nothing mounted, last save done) and stops if a
  save failed or the editor didn't close in 15 s. Then `hold` (released in a `finally`) covers
  the needs_push check → push → POST → local write.
- **Every local writer of a note row goes through the write gate**: `patchLocalObject` and
  `setBookmarkComment` call `noteWriteGate.localWrite`, refused with `NoteRestoringError` while a
  restore holds the note (the list rename says so in a toast). A new writer of an `objects` row
  goes through it too. The sync pull stores rows through `storePulledRow`: a held note's row,
  or one from a page requested before a restore changed the note (`pullStamp`/`markChanged`),
  is skipped and its page fetched again next run (`repullFrom`).
- **The pull does not compare `modified_at`** to refuse an "older" row: the server stores phone
  timestamps (POST keeps the phone's `modifiedAt`) next to desktop ones, so with clock skew a
  newer desktop edit or transcript can carry a smaller `modified_at` (round 6 report). The
  restore stamp is what keeps a stale page out.
- **The editor saves when it closes** (`lib/note-autosave.ts`, `lib/note-drafts.ts`): every
  change reads the body from the WebView at once and keeps it in `noteDrafts`; unmounting saves
  it now instead of dropping the 600 ms debounce. A failed save keeps the text, and the next
  mount starts from it. A read that never answers is given up after 5 s (nothing waits on it
  for ever) and makes the next restore refuse once. One controller per mount, made in a
  `useState` initializer; tentap's bridge object is new every render, so it is passed with
  `setRead` and must never reset the pending save.
- After a restore the note's query is seeded with the verified read-back row; **every other
  ending resets it** (`resetQueries`, round 7 N1), because the note screen's observer stays
  mounted and its body remounts without a refetch. Each body save also writes its body into
  `['note', id]`. Never build an editor from a cache a save may have outrun.
- **A kept draft carries its base** (round 7 N4): the stored body it was typed over. When the
  note opens on a different stored body, `noteDrafts.openBody` sets the draft aside and the
  editor shows a strip ("Use earlier text" / "Discard"); it is never applied or saved silently.
- **Every WebView read carries a change revision** (round 8, R6-1): an answer older than one
  already taken is dropped, and an answer arriving after the editor closed is never saved (it is
  set aside and offered on the next mount, `noteDrafts.offerLate`).
- **Closing is a handshake** (R6-2): `autosave.flushNow` reads the latest change's body and saves
  it while the WebView still exists. The note screen's `beforeRemove` runs it (only when
  something is unsaved) before letting the navigation go on, and a restore runs it
  (`flushOpen`) before claiming the note. `dispose` on unmount is only the last resort.
- **Title saves run one at a time per note** (R6-4, `noteDrafts.saveTitle`), each on the
  newest draft when its turn comes. Never start a title write outside it.
- **The pull's repair point honours the tie** (R6-3, `lib/pull-loop.ts` `repairPointFor`): a
  page that began inside a tied watermark W (it had a `sinceId`) is fetched again from W − 1,
  because the next run starts with no id and `since` alone is exclusive (ADR-0028 D4/D5). A
  tombstone skipped for a held note leaves the committed cursor where it was, so the next run
  sees it again.
- **The hold's wait for running writes is bounded** (R6-5, 10 s): a write that does not finish
  ends the restore as `writer-busy` before anything is checked or sent. Once the steps start
  nothing releases the hold early: a database call that never returns keeps the note held until
  the app restarts, because releasing it could let that call land on a later edit. The push
  loop's take-the-409-row write goes through `noteWriteGate.syncWrite` (allowed inside the
  restore's own hold, waited for otherwise).
- Both module maps prune idle entries (N5): the gate keeps one only while a write, hold or
  restore runs, or for a restored note's stamp; the draft store only while a note is open or
  has unsaved or set-aside text.

## React rules

- **The React Compiler is on and its lint rules are errors:** no reading a ref during render,
  no `Date.now()` in render, no `setState` directly inside an effect.
- **Never assign a reanimated shared value inside a hook that lists it as a dependency.** Use
  `useDerivedValue`.
- Reanimated can't call a plain imported function from a gesture; mark it `'worklet'` (see
  `lib/image-zoom.ts`).
- `src/tw/index.tsx` routes every wrapper through one loosely-typed helper
  (`useCssElementLoose`). Don't add per-wrapper `@ts-expect-error` — the TypeScript error it
  avoids moves around as code changes.

## Testing (mobile)

- **Only pure logic is tested with jest.** The database (`op-sqlite`), network, sync engine and
  anything importing a native model are checked by hand with `docs/records/mobile_test.md`.
  When pure logic is stuck inside a file with native imports, move it into its own file
  (as `moldParse.ts` was split from `molding.ts`).
- A test that reads files from disk goes in `scripts/lib/`, not `apps/mobile/src/` — this
  workspace has no Node types.
- `@babel/runtime` is an explicit dev dependency, pinned to `^7.29.7`. If a *new* test file
  fails with `Cannot find module '@babel/runtime/helpers/...'`, that has regressed.
- Setting up jest for another Expo package here: `transformIgnorePatterns: []`, an explicit
  `babel.config.js`, and `"types": ["jest"]` in `tsconfig.json`.
- **What has run on a real phone** (2026-09-26): the real phone ran release 0.12.3 on
  2026-09-24, so everything up to v0.28 launches; a 2026-09-25 screenshot showed v0.30.4's
  composer on it, release not recorded. Most `mobile_test.md` sections are still unworked, and
  nobody has watched a memo transcribe with the screen off. v0.30.2 and v0.30.3 were checked on
  a test build; v0.30.1, v0.30.6 and v0.30.10 have never been on a phone. There is no emulator
  in CI.
