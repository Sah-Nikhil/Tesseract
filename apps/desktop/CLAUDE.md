# apps/desktop — conventions

Loaded when working under `apps/desktop/`. Repo-wide rules are in the root `CLAUDE.md`; the
Rust core is in `src-tauri/CLAUDE.md`. The story behind each rule is in
`docs/records/KNOWN_ISSUES.md` under the version named.

## Menus, dialogs and errors

- **The browser's own right-click menu is turned off** (`lib/native-menu.ts`, called once in
  `main.tsx`). It listens in the *bubble* phase on purpose: in the capture phase it stops
  every Radix menu from opening. Anything new that calls `stopPropagation()` on `contextmenu`
  must call `preventDefault()` too.
- Because of that, `components/TextContextMenu.tsx` (mounted once in `App.tsx`) gives text
  fields and the note editor Cut / Copy / Paste / Select all. Paste shows only when the
  clipboard holds text (`tauri-plugin-clipboard-manager`). Spellcheck suggestions are gone and
  can't be brought back from JS. A new list with no menu of its own now has nothing on
  right-click — check.
- **Menus opened at the mouse pointer** go through `useMenuFit` in `lib/menuPosition.ts`, so
  they flip and shrink to stay inside the window. Radix menus don't need it. `fitMenu` must
  give the same answer when fed its own output (there's a test) — otherwise it re-measures
  forever.
- **"Are you sure?" is `confirmAction()` from `lib/confirm.ts`, never `window.confirm`.** The
  dialog plugin makes `window.confirm` async, so `if (!window.confirm(msg)) return` never
  returns and the action runs anyway. The browser mock hides this. A test bans the pattern.
- **It is drawn in the app** by `components/ConfirmDialog.tsx` (mounted once in `main.tsx`),
  never by the dialog plugin's `confirm`/`ask`/`message`: those are Windows' grey message box
  (v0.30.8; the same test bans them). Pass `{ title, description?, okLabel, danger? }`, the
  question as the title, `danger` only when it can't be undone. The plugin's `open` folder
  picker stays native.
- **A mutation fired from a mount effect must use `mutateAsync`** in a try/catch/finally.
  `mutate(vars, { onSuccess })` can lose its callbacks in React StrictMode, which left Search
  stuck on "Searching…" forever.
- **A step the user can take back is said with `toastUndo`** (`lib/undoToast.ts`, v0.48): one Undo for the toast and Ctrl+Z.
- **A failed load must show an error** (toast it). An error that looks like "no results" is
  worse than useless.
- **Copy image** exists only in the image preview (`components/ImageLightbox.tsx`). It calls the
  Rust command `copy_image_to_clipboard` with the file's **absolute path**, not the
  `convertFileSrc` URL; Rust decodes it (`commands/attachments.rs::decode_rgba`).

## Components and styling

- **Type, weight and radius have one home each** (v0.34). The text sizes are rem steps in `@theme` in
  `styles/global.css` (v0.40), and every screen uses them: `text-*`, or `var(--text-*)` in plain CSS
  and inline styles. A pixel size fails `scripts/lib/desktop-text-scale.test.ts`. The same role gets the
  same step on every screen: page title `text-xl`; the title of a group, panel, dialog or open Object
  `text-lg`; a row, card or Object title, body text, choices and "Loading…"/empty messages `text-base`;
  secondary lines, buttons, menus, fields, toolbars, tooltips and toasts `text-sm`; badges, counts,
  chips, keys, progress captions and rail captions `text-xs`. Weights are by role: `font-medium` and `font-semibold`, or
  `var(--font-weight-medium)` in plain CSS and inline styles, never a number. They differ per
  theme on purpose, because light text on a dark ground reads a step heavier. Radius: 6px controls
  and rows, 8px cards and menus, 10px floating toolbars, 12px panels and dialogs.
- **One spacing rhythm, the same at every width** (v0.40, after T3 Code's own). Padding, margins and
  gaps are rem steps; pixels fail `scripts/lib/desktop-spacing.test.ts`. By role:
  - Page `px-6 pt-7 pb-12`; header bar 3rem high. Setting row `px-4 py-3`, name to hint `mt-1`, text to
    control `gap-6`; group title `mb-3`, group to group `mb-8`.
  - List row `px-2.5 py-2 gap-2.5`, title to second line `mt-0.5`; section label `mb-2`, section to
    section `mb-6`. Nav and tree rows 2rem high, `px-2.5 gap-2`, 4px apart in Settings, 2px in the tree.
  - Card `p-4`, cards `mb-4`; buttons side by side `gap-2`; dialog `p-6 gap-5`; chip `px-2`.
  - An icon is 16px beside 13–15px text and 14px beside 12px text. Canvas cards are the exception: 14px,
    because Rust reserves their height.
- **In a narrow window something steps aside; the spacing never shrinks** (v0.40). `useNarrow`
  (`lib/useNarrow.ts`) measures the element, not the window: Notes' list, the Folders tree and Insights'
  list leave while a side panel is open, a canvas toolbar drops "Add", then its words
  (`ToolbarButton` keeps them as name and tooltip), the status pills keep their icon. A new toolbar
  button uses `ToolbarButton`. Check a new screen at 800x500 with the Inspector open
  (`narrow.spec.ts`).
- **One selected state, `accent-subtle`; one segmented control**, `segmentedGroup` and
  `segmentedItem` from `lib/utils.ts`, on a `ToggleGroup` with `spacing={0.5}`. **One solid
  `primary` per decision** (a view's main action), with `outline` for
  alternatives beside it.
- **An Object Type on screen goes through `objectTypeLabel`** (`lib/objectTypeLabel.ts`), never the
  stored value.
- UI parts are shadcn/ui, copied into `src/components/ui/` (Tailwind v4). Toasts: `toast()` from
  `sonner`. Icons: `lucide-react` only, no emoji. Object-type icons go through
  `components/TypeIcon.tsx`.
- **No native `<select>`** — its dropdown can't be styled and turns unreadable in dark mode. Use
  `components/ui/select.tsx`; `SelectTrigger` takes `size="sm"` or the default.
- **A bare `<textarea>` is invisible** (Tailwind removes its border). Add the `nativeControl`
  classes from `lib/utils.ts`.
- **Tailwind is only partly adopted, on purpose.** `editor.css`, `board.css` and `folders.css`
  stay plain CSS. `docs/plans/tailwind-consolidation-desktop.md` says what may convert. In
  converted files an inline `style` should only hold computed values.
- **Hover and active/selected styles must be separate `cn()` branches**, never layered —
  Tailwind sorts `hover:` last and silently flips which one wins.
- **A `text-*` step sets a line height too; `var(--text-*)` sets only the size.** Where the height is
  measured (Canvas cards, Search's 124px cards), set the line height in px beside it.
- **Tooltips: write `title=`.** `components/TooltipLayer.tsx` (mounted once in `main.tsx`)
  draws every one in the app's style (v0.30.9, ADR-0047); nothing needs wrapping. It lifts the
  title only while the mouse rests on the element, so `getByTitle` fails on that one element
  during a hover. `data-tip-side="right"` (or `top`/`left`) on an element or an ancestor picks
  the side. `title=""` opts out. `data-tip-cut` shows it only while the element's text is cut off.
  A titled element inside another shows the inner title alone (v0.40.4).
  `components/ui/tooltip.tsx` is only for rich content (`FolderTip.tsx`: an element with one has no `title`). A Timeline day's
  card (`DayCard.tsx`) stands beside the whole calendar, so it is placed by hand; both show `ContentsCard.tsx`.
- **Sync's icon is Lucide's `Orbit`** everywhere, never `RefreshCw`, which means refresh or retry.
- Fonts: Geist, bundled in `src/assets/fonts/`. No fonts from a CDN.
- `src/components/ui/sonner.tsx` uses `useResolvedTheme()` instead of `next-themes`. Re-apply
  that if `shadcn add sonner` ever overwrites it.
- `apps/desktop/public/` is generated by `bun run brand`. Don't edit or add to it by hand.

## Settings

- **Every control is a `SettingRow` inside a `SettingsGroup`** (`components/settings-ui.tsx`):
  label and at most one line of hint on the left, control on the right.
- **A field that saves on a button uses `ApplyButton`** (v0.31.1): the field holds the saved
  value (draft `null` until typed into), and Apply stays hidden until `draftChanged` says the
  value differs. A disabled Apply beside an untouched field reads as a broken setting.
  **Apply goes before the field** (v0.31.17): it keeps its space while hidden, and after
  the field that space pushed the field off the row's right edge.
- **A control reads its saved value from the `["settings"]` query, never from a copy in
  `useState`.** The phone can change a setting too (`transcriptionMode`, v0.31.11);
  `App.tsx` refetches that query on the `settings-changed` event, and a copy would keep
  showing the old value.
- **Speech models follow "Languages you speak"** (v0.40, first run and Settings → AI models, both
  `components/LanguagePicker.tsx`). Never add a control that picks a speech model by name. The rows
  come from `speech_models_status`, whose `languages` are the effective ones; `settings.speechLanguages`
  is `null` until answered.
- No page descriptions (only Keyboard and Third-party licences have one line). A hint is one
  line; anything longer belongs in an ADR. Every pane renders `PageHeader`.
- Panes: General (theme, main view, link previews, tag suggestions, Startup & tray), Keyboard, AI models,
  Phone sync, Backup, Import, About (version and updates; Third-party licences, a sub-view
  that replaces the pane with a Back button, `components/ThirdPartyLicences.tsx`).
- **Third-party licences (v0.36.1, ADR-0056)** come from `THIRD_PARTY_NOTICES.json`, which
  `scripts/third-party-notices.ts` generates (gitignored) and `src-tauri/tauri.bundle.conf.json`
  bundles. Rust's `third_party_licences` reads it only when the view opens. Name it only in
  the bundle config, never in `tauri.conf.json`: a missing resource breaks every cargo build,
  clippy and test run. A `--no-bundle` test build has no file; the view shows Rust's sentence
  in place of the list, never an empty list. Every installer build passes
  `--config src-tauri/tauri.bundle.conf.json` (a test checks `release.yml` and
  `release-desktop.ts`). A new crate whose archive ships no licence file gets a pinned copy in
  `scripts/licences/upstream/` (README there); a new SPDX id fails the generator until it is
  named in `LICENCE_NAMES`. **A new font needs a `BUNDLED_FONTS` entry** with its pinned
  licence: the bundle config runs the generator after `bun run build`, and a font file in
  `dist/` that no entry covers fails it (so does anything in
  `resources/bin/` but its README and the two `speech-server` builds).
- **The job queue is not in Settings and must not come back** (v0.30, ADR-0045). It lives in
  `components/BackgroundWorkPanel.tsx` on Insights, closed until asked for (v0.40.4). Only "Rebuild AI tags" and the
  failure-notification switch stay in Settings, under AI models → Background work. Every
  message that says where to find failed jobs links there.

## The Inspector

- It has its own small layout kit in `components/Inspector.tsx` (`Section`, `DetailRow`, …). A
  section heading is normal-weight text with a count and an action, not an uppercase label.
  An explanation sits beside its control, not inside the button label.
- Per-row delete buttons appear on hover **and** on keyboard focus (`revealOnRowHover`). Don't
  make them always visible.
- **Renaming** (`TitleField`) writes `objects.title` only; clearing it writes `null`, not `""`.
  It is keyed `key={object.id}` so a half-typed rename doesn't carry to the next Object. A
  renamed *note* gets its title overwritten by the editor on the next keystroke — known,
  needs a schema change.
- Relationship types and their display labels live in `lib/relationships.ts`. Labels are for
  display only; never store or compare them.

## Canvases

- **Both canvas screens (`screens/Board.tsx` for the Inbox, `screens/CustomCanvas.tsx`) render
  `components/CanvasSurface.tsx`**, which knows only ids and positions. Add a third canvas by
  using it, never by copying `Board.tsx`. Pure viewport maths is in `lib/canvasView.ts`.
- **A canvas fits its content when it opens**, until the user pans or zooms. Any new code that
  moves the view must set `viewAdjusted`, or the next window resize snaps the view back. It
  never zooms in past 100%.
- **The fit has a readable floor** (v0.30.7, Settings → General → Canvas, `canvasOpenMode` /
  `canvasReadableZoom`, default readable at 75%). `CanvasSurface`'s `fitMinZoom` passes it to
  `fitView`'s `minZoom`; the fit stops there. Screens get it from
  `useCanvasOpenZoom()` and pass `autoFit={ready}` so the one arrival fit waits for the
  settings. When the floor stops the fit short, the view centres on the window-sized part
  of the content that shows the most of it, not the bounding box's middle, which can be
  empty canvas (v0.31.1). The **zoom pill** (`CanvasZoomPill.tsx`, bottom-left) shows only while part of
  the canvas is off screen, reads the view through a small store rather than props (a pan
  frame must not re-render every card), and never animates.
- **One main view, Inbox or Graph** (v0.42.1, `mainView`, read through `mainViewOf`). Only that
  one is in the rail; go to it with `goHome`, never `reset({ kind: "board" })`, and to the Inbox
  itself with `openInbox`. With the Graph as main, Ctrl+N opens `components/CreateBar.tsx`
  everywhere. **A new thing on the Inbox's top bar goes in the create bar too**, and a canvas
  screen says what it can hold through `BoardActions.offers`. What was just made reaches an open
  Graph through `lib/graph-actions.ts`.
- **Sync runs through `lib/useVaultSync.ts`**, held once in `App.tsx` with its import question
  (`SyncGateDialog`). Never call `api.runSync` from a screen.
- **Navigation is a stack** (`App.tsx`'s `Route[]`). Rail clicks and Alt+1..6 reset it;
  opening a note, drawing, canvas or memo pushes onto it. The Timeline leaves its filter, rows and scroll
  position on its entry (`TimelineView`, v0.40.4), so Back returns to them.
- **How an Object opens is decided in seven places**: `Graph.tsx` (the panel's Open), `Board.tsx`, `CustomCanvas.tsx`,
  `Timeline.tsx`, `Search.tsx`, `Folders.tsx`, and `App.tsx`'s `openFromPopup` (Ctrl+K; while the Graph is on screen it
  moves to the point instead, v0.42.1). A new
  openable type must be added to all seven, before each screen's fallback, or it silently
  opens the wrong way. The Timeline and Folders share `lib/useOpenOutside.tsx` for types without a screen of their own.
- **A file is opened with `api.openAttachment(id)`** (v0.40.4), never the opener plugin's `openPath`, which the UI may not call. Rust
  opens only the endings in `OPENABLE` (`commands/attachments.rs`), inside the Vault.
- **The Drawing editor (v0.39, ADR-0057)** is `screens/DrawingEditor.tsx`, a full-screen route
  (no Canvas is mounted behind it). Photos are **stored first, then placed**
  (`lib/drawingPhotos.ts`): Excalidraw's image tool is off, and every photo — dropped, pasted or
  chosen with "Add photo" — is read, capped at 4 MiB after resizing, stored with
  `save_drawing_file`, and only then added as an `image` element. **OS file drops arrive only as
  Tauri's `onDragDropEvent`** (`dragDropEnabled` is on for the Canvas import), so the editor
  listens on the WebviewWindow too and reads the images through `read_dropped_photo`
  (`lib/drawingDrop.ts`); while it is mounted it claims OS drops, and `use-file-drop.ts` must
  stand aside (`canvasTakesOsDrop`). Keep the HTML drop handler: the browser mock and the visual
  tests only reach that one. A PNG or SVG carrying an Excalidraw scene is loaded by the editor
  (`loadFromBlob`), tracked by the saver, never handed back to Excalidraw. The editor reads only
  the photos its scene refers to. Its saver is `lib/drawingSave.ts`; a left editor's saver is
  kept by `lib/drawingOwners.ts` until Rust has everything.
- **Single click inspects, double click opens.** `Timeline.tsx`'s `Row` still opens on one
  click — the last exception.
- **Where a new card lands:** on a canvas, `useSpawnPoint` (`lib/spawn.ts`) finds the nearest
  free spot to the view centre; every create path on a canvas must use it. Anywhere else,
  `defaultSpot()` asks Rust (`next_spawn_spot`) for a spot under the existing content. The
  spiral is written twice (`lib/spawn.ts` and `commands/canvas.rs`) — change both together.
  A new **box** goes through `freeBoxSpot` (v0.31.1), which keeps it clear of every box
  and card. Since v0.31.24 the card spiral avoids boxes too (`useSpawnPoint`'s `boxes`):
  a new card in a box's frame is filed into it, which is how "+ Note" and Ctrl+V kept
  filing into the box under the view. A new canvas with boxes must pass them in.

## Collection boxes

- **A box's size is set in Rust**: `ensure_box_fits` grows it when a card is added,
  `compact_box` shrinks it when one leaves (`commands/canvas.rs`). Both work out the column
  count from the box's current width — change one and change the other, or add-then-remove
  makes the box flip back and forth. `MIN_BOX_W`/`MIN_BOX_H` (the
  smallest a box may get) are not `Board.tsx`'s `BOX_W`/`BOX_H` (the size of a new box). Don't
  make them match.
- **A card's height is a Rust constant, `nominal_card_h`.** Rust can't see the CSS, so if you
  change a card's markup (`object-card.css`, `canvas-card.css`, `BookmarkCard.tsx`), update
  that constant too, or boxes clip their cards with every Rust test still green (`board.spec.ts`
  fills four cards and compares, v0.40).
- **Right-click on a box** opens `components/BoxContextMenu.tsx`: Rename, Tidy up now, Lock
  arrangement. Delete and Merge live in Folders on purpose. A locked box (`layout_locked`,
  ADR-0038) is not arranged automatically, but "Tidy up now" still works on it.
- **A part's box shows `boxName(c)`**, never `c.name`, which carries the project's name in front (v0.46).
- **Moving a box moves its cards** (`update_collection_bounds`), including held ones. A resize
  moves nothing.

## Links, bookmarks and audio

- **What counts as a link** is `packages/shared/src/link-capture.ts` (`parseLinkCapture`), shared
  with the phone. Don't add a second URL regex. Pasting a link already on the canvas creates
  nothing and returns the existing id — don't push an undo for it.
- A Bookmark stores its URL in `content`. Its title is `title ?? aiTitle ?? content`. The
  fetched page title goes to `ai_title`, **never** `title`, or it would hide a rename. The
  user's remark is `object_ext_bookmark.comment`, shown beside the link, and it must be
  attached on every read path that draws a bookmark (`fetch_one`, `list_canvas_objects_core`,
  `list_since_core`). The page's own description (v0.31.3, `page_description`) sits in the
  same row; only the Timeline shows it (v0.40.4), and it feeds the embedding, search and tagging.
- Bookmark cards are `components/BookmarkCard.tsx`. The preview image is a normal attachment,
  so it works offline. Never use an `<iframe>`.
- **All audio plays through `components/AudioPlayer.tsx`**, which allows one player at a time.
  Don't add a second `<audio controls>`.

## Folder view

- `Folders.tsx` opens on a root view by default: the Quick Open shelf plus a Recent list.
  The rail and Alt+3 always open it there, even from inside a Collection (v0.31.25: they bump
  `App.tsx`'s `foldersKey`, which remounts the screen); Back restores the Collection from
  `route.view` (v0.31.24). Inside the screen, the Folders tab also goes back to it.
- **Quick Open is about access, never about Sync.** A shelf drag carries
  `application/x-tesseract-collection-id`, never the Object drag type, so reordering the shelf
  can't file anything. A Collection card opens on one click.
- **The Tags tab folds small tags** (used by `SMALL_TAG_MAX` = 3 Objects or fewer) into a
  "Less used ›" section header below the rest, like t3code's "Recents" (`lib/tagGroups.ts`,
  `.tag-section-toggle` in `folders.css`, v0.31.1). Never while
  searching, never when every tag is small, never for fewer than 3. Open/shut is a
  localStorage convenience.
- **Image rows show thumbnails** only if the backend attached them. The three queries feeding
  that screen (`useCollectionMembers`, `useTagMembers`, `useTimeline`) all must.
  `thumbnailPath` is images only; don't swap in `attachmentPath`, which can be a PDF.

## The two status pills (v0.27, v0.30)

- The **sync pill** (`components/DeviceSyncPill.tsx`) says whether the phone is synced; the
  **work pill** (`components/BackgroundWorkPill.tsx`) says what this machine is doing. They
  sit in `.board-pill-dock`, bottom right of the Inbox. The sync pill is also in the Graph's
  bottom strip while the Graph is the main view (v0.42.1); the work pill isn't.
- **Neither may spin.** The toolbar's Sync button runs the local clustering pass, which has
  nothing to do with the phone, and a spinner here reads as that button. The sync pill's
  glyph pulses in one state (`state.pulse`, while the phone is syncing), by design; the
  work pill never animates at all.
- Everything the sync pill says comes from the phone's own report or an open channel, never
  from `lastSeenAt`. `lib/device-link.ts` owns every device-time sentence; use `toneFor` for
  colours. A phone that has never reported is **unknown**, not failing.
- "Sync now" is disabled, with the reason shown, when the phone isn't connected — the desktop
  can't wake a closed app.
- The work pill hides when the queue is idle.
- **The re-tag bar is not on the Inbox** (v0.31.23): `components/RetagProgress.tsx` draws it in
  Settings → AI models and Insights → Background work only; the pill just counts the jobs. A
  run's state is `useRetagProgress` (the Rust jobs), never a flag in a component, or it is lost
  on leaving the screen. Progress bars are `components/ui/progress.tsx`, on the download bar's
  tokens.
- **The Insights rail icon has one badge:** amber with the failure count if any job failed,
  otherwise the pending-suggestion count. Never add the two together.

## Window icon

- `icons/window-icon.png` (no dark plate) is the titlebar and taskbar icon; the bundled
  `icon.ico` keeps its plate. Tauri's config has no window-icon field, so
  `tray::apply_window_icon` sets it from Rust, **before `win.show()`**.
- **The titlebar's theme is set from `lib/theme.ts`** (v0.31.1): `setTheme` with the
  *resolved* theme, never `null` (that ties it to Windows' system mode while the page follows
  app mode), and sent again on the window's next focus, because a theme set while the window
  is hidden isn't painted. WebView2's `document.hasFocus()` is true even behind other apps,
  so it can't decide that. The same function sets `.theme-switching` (no transitions) for
  the frame the theme flips, or `transition-all` buttons fade and look disabled for 150 ms.
- **An untitled Object's name is `UNTITLED_LABEL`** (`packages/shared/src/untitled.ts`), on
  both apps. Don't write a new "Untitled" or raw-type fallback.

## Tray, startup and staying open (ADR-0026)

- **Launch-at-login is read from the OS, never stored.** No config field, no command of ours:
  `StartupSection.tsx` calls `@tauri-apps/plugin-autostart` and re-reads on every mount. A
  test in `vault.rs` checks the field stays absent. `closeToTray` and `startMinimized` *are*
  config fields, because only the app can change them.
- **The tray icon is built first in `setup`** (`tray.rs`). If it failed (`tray_ok` false), the
  window must never be hidden. Any new "hide the window" path must check `tray_ok`, or the app
  can end up with no window and no tray icon. If a tray image fails to load, fall back to the
  window icon — never skip the tray.
- `tauri.conf.json` has `"visible": false`; `setup` calls `show()`. Anything that can fail
  before that call can leave the app invisible.
- The tray icon follows the **Windows taskbar** theme (`SystemUsesLightTheme`), not the app
  theme, and switches when the registry changes — a listener, not a timer, since the app runs
  all day. `tray-dark.png` is the cream icon for a dark taskbar.
- **Quit is `app.exit(0)`.** Don't write a second exit path; it would skip the cleanup that
  kills model servers.
- **Every in-app close goes through `close::request`** (v0.36, `src-tauri/src/close.rs`): ✕ (quit
  or hide to tray), tray Quit and the updater's restart (`request_restart`) emit `close-requested`
  (so does every macOS quit, below; Windows log-off/shutdown doesn't yet; `KNOWN_ISSUES.md` § v0.36), open note
  editors and Canvas cards save first, then the app calls `finish_close(seq)`. **One close runs at
  a time** (fix round 13): a request that arrives while one runs is queued in Rust and starts —
  with its own seq, wait and question — only after the first has fully ended (hidden, "Don't
  quit", or the window shown again); once a close ends the app, the queued ones are moot. Never
  join, merge or upgrade requests, in Rust or in `App.tsx`, and key every answer by seq (a stale
  one is ignored: `finish_close` returns `false`). A hide-to-tray waits at most ~1.8 s (Rust
  hides anyway after 2.5 s). A close, quit or restart **waits for every save** (`lib/quitFlow.ts`):
  the frontend acknowledges it at once (`close_ack`, so Rust's 2.5 s fallback only overrules a
  frontend that never answered), shows "Saving your notes before quitting…", and if a save fails
  or takes over ~10 s asks Try again / Copy text and quit / Don't quit (`cancel_close`). ✕-to-quit
  and tray Quit end in `app.exit(0)`, the restart in `app.request_restart()` (the same
  `RunEvent::Exit` cleanup). A save that leaves its editor holds its text in `lib/unsaved.ts`
  until it is safe — History or the note itself; the clipboard alone doesn't count — and a quit
  won't end while one is held. **Every clipboard rescue writes all such texts in one write, each
  under its note's name**, through the one coordinator `writeRescue` (`lib/unsaved.ts`, fix round
  14): writes run one after another and each computes its text when its turn comes, so a slow
  clipboard command can't land over a later, larger one. Never `writeText` a rescued text
  directly, or it replaces the others. On Windows the updater's `install()` ends the process
  inside the plugin, so the updater awaits `prepare_update_install` (stops the model servers)
  right before it. **A failed save may be re-armed only if nothing newer was queued or typed
  since** (fix round 15, `InlineNoteCard`'s `revision`): an older snapshot re-armed after a newer
  one saved would be sent on the newer save's base and overwrite it. (The Notes editor re-arms by
  re-reading the live editor, so it has no stale snapshot.) **A refusal or keep after the editor
  is gone must use the newest snapshot any save captured, never the refused save's own** (fix
  rounds 16–17: the card's `newestQueued`, the Notes editor's `newestSnapshot`), and drop the
  saves queued behind it first. **An async keep rechecks after every await** (fix round 18,
  `keepOwner`): still the owner, its editor still mounted, no other keep done meanwhile — else it
  writes nothing (`keep_desktop_typing` is an unconditional overwrite; a stale one replaced newer
  text). The whole close keep is a tracked write. **"Already kept" is coverage, never a flag**
  (fix round 19, `keptThrough`): a keep records the edit revision it covers, and only typing up to
  it counts as kept — a leave, close, quit or refusal keeps anything newer, and quit reports it as
  unsaved. Keeps of one note run one after another (`keepTypingOnLeave` chains them), so the newer
  one lands last. **Keeps are conditional too** (fix round 20): `keep_desktop_typing` carries the
  hashes of the bodies it may replace (the strip's phone body, the editor's base, a keep it follows)
  and is refused otherwise — the typing then becomes a draft. Never authorise a body read after
  the fact (fix round 21, ADR-0055 Amendment 7): only bodies the editor showed — the card's Keep mine
  too (round 22: bound to the body read at the refusal; a different body on click → ask again). These are the
  *desktop's* writers; the phone's own writes are still timestamp-ordered until v0.37. A note whose left editor or closed
  card still has writes in flight stays closed (`holdNoteWhile`, "Still saving this note…"), and
  only the newest write's answer may seed the caches (`issueNoteWrite`). **Based saves are a full
  compare-and-swap in Rust** (fix round 16): a save based on any body other than the stored one is
  refused (`note-changed-elsewhere`), whoever wrote it — every editor must move its base to each
  body it saved and route the refusal into its strip/draft path. A quit that waits over ~1 s or
  asks calls `reveal_for_close` so a hidden window comes back. A new editor that holds unsaved text must register a flush with
  `registerCloseFlush` — its flush must **reject** when the text isn't stored, and it should pass
  `unsavedText` (`{ noteId, title, text }`) for "Copy text and quit" — never listen for
  `close-requested` itself (a second listener would call `finish_close` before the other editors
  finish saving). The Drawing editor does too (v0.39): it has no text to copy, so its failure
  offers "Quit without saving" instead.
- `tauri-plugin-single-instance` **must stay the first plugin**, so a second launch hands over
  and exits before touching the database.
- `--minimized` only means "started at login". Whether the window stays hidden is
  `startMinimized` (`tray::wants_minimized`).
- **On a Mac** (`docs/plans/macos-port.md`):
  - ✕ always hides the window (`tray::should_hide_on_close`), still only when `tray_ok`. A Dock click
    (`RunEvent::Reopen`) or the menu bar's Open Tesseract brings it back.
  - ⌘Q, Dock → Quit, log-out and shutdown all reach AppKit's `terminate:`. `macos::hook_quit` turns that into
    `close::request(Quit)`, so editors save first, and `macos::answer_quit` then lets AppKit go on, or not after
    "Don't quit". `app.exit(0)` alone can't end the app while AppKit is waiting.
  - The menu bar icon is a template image (macOS colours it), and a click opens its menu, never the window.
  - Shortcut defaults come from `shortcutsFor(mac)`: Ctrl becomes ⌘, Alt+1…6 becomes ⌘1…6. Show a combo with
    `formatCombo`, never as fixed text such as "Ctrl+N". `isMacOS` is in `lib/platform.ts`.
- **Dev builds never register autostart** — it would point at `target\debug\desktop.exe`.
  Enforced by `#[cfg(not(debug_assertions))]` in Rust and `import.meta.env.DEV` in the UI.
- The close-to-tray switch is Windows-only in the UI (`lib/platform.ts`).
- Tray menu actions run with no window visible: report results the way `report_sync` does
  (notification if hidden, toast if not, never both), and emit an event so open screens
  refresh.
- `tray::sync_summary_line` repeats `lib/useVaultSync.ts`'s Sync toast wording in Rust. Change both.
- `installer-hooks.nsh` removes the Run key and its `StartupApproved` entry, keyed by
  `productName`, and not during updates. **Any change to it: run
  `scripts/test-installer-hooks.ps1`.**
- **A reinstall keeps launch-at-login** (v0.30.2): the uninstaller leaves a one-time
  `autostart-on-reinstall` marker, and `tray::restore_autostart_after_reinstall` uses it on the
  next launch (release builds only, 7-day limit). It is not a config field and must not become
  one.
- **First run creates nothing before "Open Tesseract"** (v0.43). `lib/onboarding.ts` has the order and the rule for a folder that already is
  a Vault: a question nobody touched is not sent (ADR-0046). A new question goes in `Answers`, and in `Question` if it has a default.
- **The way into the app is `components/onboarding/Entering.tsx`, mounted beside App**, because FirstRun unmounts once the Vault exists.
  Until it ends `#root` is `inert` and keys are swallowed in the capture phase. A modifier key alone doesn't skip it: the letter after it
  would reach the app as a shortcut.
- **The tour (`components/onboarding/tour/`) shows a sample and never the Vault.** A test bans `lib/api`, `lib/queries` and Tauri there.
- FirstRun's "Keep Tesseract always running" turns on autostart, start-hidden and
  close-to-tray together. It calls `enable()` before `choose_vault`, while errors can still be
  shown.
- **Always save config through `write_config`** — it also writes the Vault's backup copies
  (ADR-0046).
- **Change a field through `mutate_config`, never read-then-`write_config`** (v0.31.19). It holds
  one lock across the read, the change, the write and the mirror, because the Settings screen and
  the phone's `PUT /settings/transcription-mode` both write the whole file from different threads
  and each was reverting the other's fields, silently. Return `Mutation::Keep` when nothing
  changed. The closure must not `.await` (it is a `std::sync::Mutex`), so anything that awaits —
  the server lifecycle, a model move — happens after the call. `write_config_to` is atomic now
  (temp file, flush, rename): a half-written `config.json` reads as "no vault", i.e. FirstRun and
  a new `vaultId`.
