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
  size. One `bloom.tsx` per screen. `screen-header.tsx` is the only header.
  **`--primary` (cream) is a light, not a fill:** cream fills only small targets (send button,
  sync dot, tab indicator); a wide button uses `secondary` with cream text.
- A folder tile is `components/ui/collection-tile.tsx` and must match the desktop's
  `CollectionCard`: drawn, never a photo; width from `useWindowDimensions`, never `flex: 1`.
  Its type-count chips sort `count desc, type asc`, the same as Rust — a test pins it.
- A list row is `components/ui/object-row.tsx`. Don't write a new one. (`TimelineRow` stays
  separate on purpose.)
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

## Pairing and sync

- **iroh is the phone's only Vault transport** (v0.32, ADR-0055). The Rust `cdylib` in
  `modules/iroh-transport/rust/` uses hyper HTTP/1.1 over one iroh QUIC stream per request.
  Kotlin's `DeviceKeyStore` wraps the Device Key with a non-exportable Android Keystore key;
  its secret never enters JavaScript. Unwrapping failure sets the old blob aside and makes a
  new key, so the Device must re-pair.
- **The endpoint is process-wide.** `IrohRuntime` starts it on the first UI or headless share
  request and reuses it; Rust closes it after five idle minutes. Both the default-network and
  non-VPN network callbacks call `networkChange()`, including when Wi-Fi changes under a VPN.
  Native calls run on `Dispatchers.IO`. `ERR_IROH_WRONG_KEY` means the desktop key changed;
  `ERR_IROH_NOT_PAIRED` means the desktop rejected this Device Key. They must not become a
  generic unreachable error.
- **`build-rust.sh` is the one native build script.** Run it in WSL before a test APK. It
  builds the arm64 library and UniFFI Kotlin bindings and checks alignment; Gradle rejects
  missing or stale output. CI's `android-apk` action runs it before Gradle (NDK r28 for the
  Rust library only; Gradle keeps its own NDK) and fails on APK alignment after; no hosted run
  has proved that yet. iroh is unconditional; `EXPO_PUBLIC_IROH_PROTO` is gone.
- **Pairing is v2.** `parseStoredPairing` requires `desktopEndpointId`; a saved v1 pairing
  routes to `/pairing?reason=upgraded`. The QR key is 64 lowercase hex characters, and both
  screens show its first eight characters uppercased. A successful `/health` refreshes stored
  address and relay hints only when changed and only for the current pairing generation; it
  never changes the pinned desktop key.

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
  *before* `POST /pair`; the phone is emptied only *after* the desktop approved and *before*
  `savePairing` (which starts a sync). The statements are `db/vaultSwitchSql.ts`, run against
  the real schema in `scripts/lib/vault-switch-sql.test.ts`; change them there first.
- **Disconnect warns while the phone works** (v0.31.15): the sheet reads `isSyncing`,
  `isPipelineRunning` and `downloadsInFlight` when it opens (`lib/disconnect-guard.ts`). A new
  kind of background work that Disconnect would cut off belongs in that list.
- **A pull must always be able to move its cursor forward.** `INSERT OR IGNORE` does *not*
  ignore foreign-key errors, so one bad tag once wedged sync forever. Anything the pull
  writes must cope with tags or Collections it doesn't have yet.
- The pull cursor is `(watermark, id)`. Only `serverTime` is saved; `sinceId` resets each
  run.
- **Tab screens stay mounted and read the database once**, and React Query's focus refetch
  never fires in React Native. Every local list is read again when a sync run ends and when
  a tab gains focus (`lib/local-refresh.ts`, wired in `(tabs)/_layout.tsx`, v0.31.17). A new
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
- **The sync dot** (`components/stream/SyncStatusDot.tsx`) gets its colour from the pure
  `deriveSyncHealth` (`lib/sync-state.ts`), and "syncing right now" from a subscription, not a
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
- **Semantic search uses the same iroh route as every Vault request** (v0.32, ADR-0055).
  `allowLanFallback` and the cleartext search gate are retired.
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
- **The native recorder outlives the hook** (v0.31.12). audio-studio's recorder is a
  process-wide singleton; `useAudioRecorder` starts idle on every mount and only reads
  `status()` while it already says "recording". A rebuilt Stream over a live recording
  left the mic idle and every tap failing with `ALREADY_RECORDING`. `useMemoRecorder`
  reads `AudioStudioModule.status()` once on mount and before each start, and on an
  orphan (or that error code) stops it and keeps its audio as a memo through
  `saveToMemos`. The rules are the pure `lib/recorder-recovery.ts`. Never poll `status()`.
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
  (`scripts/lib/mobile-keyboard-avoiding.test.ts`) fails on any other form. The Stream, Search
  and the note editor have one; Browse has none.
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
- **The Stream bubble never hides a memo behind its queue step.** Player and transcript show as
  soon as they exist; the step is one line under them. The decisions are the pure
  `lib/memo-bubble.ts`.
- **The wake lock must always be released:** a 2-hour limit, release in `onDestroy`, and
  `stopPipelineService()` in the queue's `finally`. The service is `START_NOT_STICKY`.
- **Every queue step runs under a deadline** (`withDeadline(work(), stepDeadlineMs(…))`,
  v0.31.1). A native model promise can fail to settle (whisper.rn drops one silently in its
  shutdown paths), and without a deadline that parked the drain with the service up for
  80+ min. A timed-out step ends the drain rather than moving on, so two models are never
  loaded at once. Keep every deadline under the wake lock's 2 hours.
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
  Measurements: `docs/research/WHISPER_WINDOW_RESEARCH.md`.
- **A short-window transcript is a draft** (v0.31.10, ADR-0049): the transcribe step writes
  `transcript_by = 'mobile_draft'` when `isDraftWindow(audioCtx)`, else NULL; the push sends
  only that value; the desktop's `'desktop'` transcript replaces it on the pull, and
  Diagnostics logs how many words changed. The pull `COALESCE`s `transcript_by` (an older
  desktop sends none), and the "Draft" label is the pure `isDraftTranscript` in
  `lib/memo-bubble.ts`.
- **Who transcribes is a setting** (v0.31.11, ADR-0050): `both` / `phone` / `desktop`, the
  desktop's value mirrored here. The rules are the pure `lib/transcription-mode.ts`; the
  AsyncStorage half is `transcription-mode-store.ts`. **The memo carries the decision, in a
  column** (v0.31.20): `captureTranscription(mode, kind)` decides at capture and reports the
  mode it used, which `createCapture` writes to `transcription_mode_at_capture`, and
  `transcriptByAfterPhone` is handed **that** value by the pipeline — never
  `currentTranscriptionMode()`. Read from the live setting, a switch to `phone` while memos
  waited in the queue made every one of them final phone text with no desktop correction,
  and the WAV is deleted after the step so nothing could undo it. NULL (a row from before
  the column) reads as `both`. The column is mobile-local and must never enter
  `api/sync.ts`'s push allowlist; `scripts/lib/mode-at-capture.test.ts` scans for all of
  that, because `ai/pipeline.ts` has native imports jest cannot load. `desktop`
  queues no stage, writes `transcript_by = 'desktop_pending'` and deletes the WAV (never
  the m4a, and not the WAV when it is the only audio). Read the mode with
  `await currentTranscriptionMode()`, never the store's `get()` alone: the share drain
  runs with no screen mounted, so nothing else has loaded the stored value.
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
  D11 failure** (`isConnectionFailure`: unreachable, not paired, another Vault, wrong desktop
  key; v0.32), whose Last error is that sentence alone (`syncFailureStatus`), and sends no
  failure report. The four classes live in `lib/connection-errors.ts` (pure; `api/client.ts`
  re-exports them) and are recognised by class. Any answer or transport failure for a previous
  pairing's token after a re-pair (a 401, the wrong desktop key, another Vault's 401, even a
  success) throws `PairingChangedError`, never a D11 class, and leaves the new route cached:
  `request`, the upload and the download check the credential generation right after each
  transport answer and first in each catch (reviews r9, r10). The desktop coming back (`onDesktopReachableAgain`) starts a sync.
- **A sync step marks its progress** (`mark(gen, step)` in `api/sync.ts`, v0.31.14). A run with
  no mark for 90 s outside a file transfer is abandoned (`lib/sync-watchdog.ts`), because every
  trigger joins the run in flight and one that never ends blocks sync for good (2026-10-01,
  cause unknown). A new step that can wait gets its own `mark`; a transfer marks with
  `transferring: true`. The abandoned run must not write the cursor or Last error
  (`isCurrentRun`).
- **Sync logs to logcat**: `syncTrace` (`api/sync-trace.ts`) goes through the share module's
  native log, the only channel a release build keeps. `adb logcat -s TesseractShare`, lines
  starting `sync:`. Read it before guessing at a sync bug.
- **One walk at a time** (`createSharedWalk`): a request arriving during a walk joins it.
  `react-native-zeroconf` is gone (v0.32 Stage B), but `CHANGE_WIFI_MULTICAST_STATE` stays in
  the manifest and `app.config.ts` (`scripts/lib/zeroconf-permission.test.ts`) for v0.32.3's
  mDNS through iroh; without it a multicast scan never runs.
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
