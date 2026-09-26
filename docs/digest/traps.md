# Traps — the things that compile clean and are wrong

Condensed from the four `CLAUDE.md` files. Every entry here has already cost this project
time. The common shape: **no error, no warning, correct-looking code.** Extended 2026-09-24
with the traps v0.28–v0.30.4 found.

## Data and SQL

- **`INSERT OR REPLACE` / `ON CONFLICT` against a `vec0` table does nothing.** sqlite-vec
  ignores the conflict clause, so it behaves as a plain `INSERT` and fails the moment the
  row exists. Re-embedding an already-embedded Object never once succeeded from v0.4 until
  v0.19.5. One writer: `jobs::write_vec_row` (delete-then-insert).
- **`INSERT OR IGNORE` behaves as ABORT for foreign-key violations.** That is how a mobile
  pull wedged permanently on a re-created tag id. Anything the pull writes must tolerate
  vocabulary it hasn't got yet.
- **A migration that rebuilds a table must disable `PRAGMA foreign_keys` around it.** With
  enforcement on, `DROP TABLE objects` fires every `ON DELETE CASCADE` and silently empties
  five tables. `PRAGMA defer_foreign_keys` does *not* prevent it. Measured, not assumed.
- **Two clocks, never interchangeable.** `modified_at` = content, `synced_at` = sync
  watermark, the pull reads `MAX(...)` of both. A new write must decide which one it moves;
  bumping `modified_at` for a non-edit re-dates four desktop surfaces at once.
- **`next_watermark` can lead wall clock** — it is a cursor, not a timestamp. Never render it.
- **`row_to_collection` reads by column index** — always select `COLLECTION_COLS`, or you
  get an `InvalidColumnIndex` at runtime rather than a compile error.
- **`collections.quick_open_rank` must stay dense.** A gap still *sorts*, so it is invisible
  until something reads a rank as a position. Everything funnels through `densify_quick_open`.
- **A new `job_type` needs a migration, and forgetting it fails silently (v0.28).**
  `sync_jobs.job_type` has a CHECK, and `insert_job` is `INSERT OR IGNORE`, which swallows a
  CHECK violation exactly as quietly as the duplicate it was written for. The enqueue reports
  success and writes nothing. A test for a new job type must assert on the **row**.
- **A partial unique index constrains only the rows in its WHERE clause (v0.28.2).** A failed
  and a pending job for one Object coexist legally, so "Retry failed" moving the failed one
  back to `pending` collided with its twin and rolled the whole UPDATE back. Write a statement
  that moves a row *into* the predicate as though the index exists — for the destination, it
  does.

## The AI pipeline

- **Never spawn a model subprocess outside `models_host::supervisor::LlamaServer`.** A
  configured port is a preference, not a promise; the readiness loop must `try_wait()`
  before probing `/health`, or a `200` from someone else's process reads as success.
- **A per-job failure inside a drain must `mark(...)` and continue, never `?`.** One
  un-writable embedding once aborted an entire drain and stalled a real vault for ten days.
- **Any flag guarding a background pass must be RAII** (`jobs::FlagGuard`). Clearing it on
  the line after the work means one wedged drain disables every later drain.
- **`-c` is not the bound on embedding input — the physical batch (`-b`/`-ub`) is.** Every
  Object over ~2000 characters was un-embeddable from v0.4 until v0.20.3.
- **Sync is structurally blind to un-embedded Objects** (both passes INNER JOIN the
  embeddings table). Any new counter over that join needs `awaiting_embedding` treatment,
  or it reports success over an invisible vault.
- **Sync compares mean-centred vectors; search compares raw ones; document↔tag-name stays
  raw.** Mixing spaces silently scores high. "Unifying the metric" would be a bug.
- **One model server, one directory (v0.28.1).** llama.cpp and whisper.cpp both ship
  `ggml.dll` from different commits with no stable ABI; sharing `bin/` let whichever
  downloaded last break the other. A sixth slot gets its own directory too, and an extraction
  that can fail must stage and swap — "the binary exists" is satisfied by a stale one.
- **Never discard a model subprocess's stderr, and never guess why it died.** The supervisor
  used to blame "port may be held" on every early exit, which the port-picking code had
  already ruled out. `StderrTail` keeps the last lines for the error.
- **A fix written against one vendor's release habits is not a fix until every caller with
  that habit is changed (v0.28.3).** llama.cpp's `/releases/latest` carries no Windows build;
  whisper's picker was fixed for it in v0.28 and llama's was not, for every user.
- **A test that constructs its own input cannot witness a missing dependency.** Dropping
  symphonia's `aac` feature passed every audio test until committed `.m4a` fixtures existed.

## Desktop UI

- **Changing a card's markup silently breaks box layout (v0.24.7).** `nominal_card_h` in
  Rust is the only height the layout ever gets, and nothing in the build ties it to the CSS
  that draws the card — each arm cites its file by comment, and that comment is the whole
  contract. Under-estimating is not symmetrical with over-estimating: the same number sizes
  the row cursor *and* the box, so a low figure makes the box itself too short and the last
  row hangs out of the bottom. `MIN_BOX_W`/`MIN_BOX_H` are **not** `Board.tsx`'s
  `BOX_W`/`BOX_H` and must not be re-synced to them — one is a floor, the other a creation
  size.
- **Six places decide how an Object opens** (`Board`, `CustomCanvas`, `Timeline`, `Search`,
  `Folders`, plus `App.tsx`'s Ctrl+K). A new openable type must be added to all six or it
  degrades silently behind that screen's fallback.
- **The WebView's context menu is suppressed globally, in the bubble phase.** Making it
  `capture: true` stops every Radix menu in the app from opening — shipped and reverted
  once. Anything new that `stopPropagation()`s on `contextmenu` must `preventDefault()` too.
- **There is no native `<select>`, and adding one is a bug.** Its popup is drawn by the
  platform and cannot be styled at all.
- **A bare `<textarea>` is invisible** — Tailwind v4's preflight zeroes borders. Carry
  `nativeControl`.
- **A mutation fired from a mount effect must use `mutateAsync`.** TanStack drops per-call
  callbacks when the observer has no listeners at the moment the response lands, which is
  exactly the StrictMode mount window. That is the "Searching… forever" bug.
- **Hover and active must be mutually exclusive `cn()` branches, never layered.** Tailwind
  sorts `hover:` last and silently inverts what CSS source order used to decide.
- **An inline `fontSize` converts to `text-[Npx]`, never `text-xs`** — the theme scales ship
  a `line-height` and `global.css` sets none.
- **Never `window.confirm` — use `confirmAction()` (v0.30.3).** `tauri-plugin-dialog` makes it
  async, so `if (!window.confirm(msg)) return;` tests a Promise and never returns: nine guards,
  including Trash's permanent delete, ran the action first. The browser mock hides it,
  because its `window.confirm` is the real one. A static test now bans the pattern.
  **Since v0.30.8 `confirmAction()` draws `components/ConfirmDialog.tsx`**, never the dialog
  plugin's `confirm`/`ask`/`message` (Windows' grey box); a scan test bans those too.
- **Tooltips: write `title=`, nothing else (v0.30.9, ADR-0047).** `TooltipLayer` draws every
  one. It and `ConfirmDialog` mount in `main.tsx`, beside `<App />`: `App` returns early for
  Loading, First run and the drawing editor, so anything mounted inside it is missing there.
- **A queue is not a preference: the job queue lives on Insights, never Settings (v0.30).**
  Every string that names where it is must be a deep link, and they moved together once.

## Mobile

- **`className` only works on the wrappers in `src/tw/index.tsx`.** On anything imported
  straight from `react-native` or a third-party package it is silently dropped — no error, no
  style. That cost the Stream its `flex: 1` for two releases and, in v0.30.1, the whole
  transcription-queue row. **Now enforced** by `scripts/lib/mobile-classname-registry.test.ts`.
  The fix is a new wrapper in `src/tw/`, not moving the class to `style`.
- **`Surface`'s `className` styles its outer box, never its children** — layout goes on a
  `View` inside it.
- **A spacing class is 0.875× what Tailwind's docs say (v0.30.4).** NativeWind resolves 1rem
  to 14px, so `h-9` is 31.5dp, not 36. Write exact sizes in px and give anything under 48dp a
  `hitSlop`.
- **A glow is `boxShadow: glow(...)`, never `elevation` (v0.30.10).** Elevation casts from the
  view's outline, which stayed a rectangle on the phone: a pale square behind the round Send
  button, even after v0.30.4 gave it a numeric radius (that "fix" was ticked and didn't work).
  RN draws `boxShadow` itself, from the current border radius.
- **Declaring a permission is not asking for it (v0.30.3).** `POST_NOTIFICATIONS` is runtime
  on Android 13+, and nothing asked, so v0.26's notification never appeared anywhere. And
  audio-studio's `showNotification` must follow that permission, never lead it.
- **`PairingGate` must never unmount the navigator (v0.30.2).** Swapping it for a
  `<Redirect>` mid-session drew a flat grey screen after every QR scan. A check that a screen
  has *gone* passes a blank screen — assert what should be there.
- **Mount a Sheet to open it; never toggle a mounted one (v0.30.3).**
- **RN resolves a font weight by family name and never synthesises one.** Without
  `global.css`'s three family overrides, every heading renders at 400.
- **Never assign a reanimated shared value inside a hook that lists it as a dependency** —
  use `useDerivedValue`. The lint rule is an error, and the legacy `Animated.Value` shape
  gets away with it only because `setValue()` is a method call.
- **Import `Easing` from reanimated, not react-native.** Same shape, typechecks, lints,
  bundles — and throws on the UI thread, destroying the React instance. Grey screen, live
  process.
- **`EmptyState` must forward `style`** or an inverted list renders it upside down.
- **A paused recorder reports `isRecording: false`.** "Is a session open?" is
  `isRecording || isPaused`, or the next tap starts a second recording.
- **Finalising a recording must not run twice** — audio-studio de-dupes the native stop but
  not the JS after it, and `File.move` defaults to `overwrite: false`.
- **Nothing heavy on the launch path**, and nothing may wait on an animation callback: with
  animations disabled, an animation is exactly what might not run.
- **`MARK_DP` (160) must equal the splash drawable's rendered height.** Disagree and the
  mark jumps at hand-off — clean typecheck, clean lint, clean bundle. Checked by eye.

## Layout

- **A layout fix does not reach a box until something lays that box out.** `layout_box`
  runs on membership changes, pin/unpin, restore and Sync — never on read, never on launch.
  v0.24.7 corrected every card-height constant, shipped in release 0.9.3 and changed
  nothing anyone could see, because every stored box kept the old geometry. `db::open` now
  runs a one-time pass gated on the schema version the file arrived with. **Any future
  change to the box-sizing arithmetic needs the same treatment**, or it is invisible to
  every Vault that already exists.
- **The card-height constants track CSS and nothing in the build knows it.** Rust cannot
  see `object-card.css`, `canvas-card.css` or `BookmarkCard.tsx`. Change a card's markup
  without changing `nominal_card_h` and boxes quietly clip again — clean typecheck, clean
  lint, green suite. The regression test spells the CSS heights out as literals on purpose.
- **`layout_box` checks the lock; `layout_box_core` does not.** Everything automatic goes
  through the former; the only caller of the latter is the "Tidy up now" menu item, because
  a click the user just made outranks a preference they set earlier. A new automatic caller
  reaching for `_core` to "make sure it definitely runs" re-introduces the bug the lock
  exists to prevent.

## Process

- **`bun run test` is the entry point.** Bare `bun test` / `cargo test` / `jest` bypass the
  `docs/records/Errors_Test.md` log.
- **`bun run tokens` after editing `tokens.ts`.** The three generated files are never
  hand-edited; `tokens:check` fails if they are stale.
- **`bun run brand` after editing `brand/geometry.ts` or the palette (v0.24.12, ADR-0040).**
  **48** icon files are generated from those two (this page said 47, the v0.24.12 count, until
  2026-09-15; v0.24.13's plateless `icons/window-icon.png` is the 48th) — every Tauri icon,
  both tray polarities,
  `apps/desktop/public/`, the mobile launcher layers, both Android splash drawables *and*
  their `res/` copies, and `packages/shared/src/mark.ts`. `brand:check` fails if they are
  stale. **Never run `tauri icon`** — it overwrites the whole `icons/` directory with
  Tauri's default artwork and drops the tray pair entirely.
- **`android/` is committed and hand-patched.** Three things must be re-applied if anyone
  ever runs `expo prebuild --clean`: the ABI pin, the release signing block, and the splash
  plugin config. `docs/ops/git-release.md` § Gotchas lists all three.
- **v0.26's foreground service is declared twice and both copies must agree** — in the
  committed `AndroidManifest.xml` and in `plugins/withPipelineService.ts`, which is what a
  prebuild would regenerate it from. `scripts/lib/pipeline-service-manifest.test.ts` pins
  the two against each other and both against the Kotlin class names, because two copies of
  one fact is the failure `MARK_DP`/`0.4507` already cost this repo once. It lives in
  `scripts/` and not `apps/mobile/src/` because it reads files off disk and `apps/mobile`
  has no node types resolvable.
- **Never `bun run bump` to a working-tree version number.** `versionCode` is strictly
  increasing and cannot be walked back.
- **Tauri's installer kills any running `desktop.exe`, by name (v0.30.2).** A silent test
  install closed the real Tesseract. Never run an installer beside a `desktop.exe` you care
  about.
- **Any change to `installer-hooks.nsh` gets a run of `scripts/test-installer-hooks.ps1`** —
  the only thing that executes NSIS code short of a real install.
