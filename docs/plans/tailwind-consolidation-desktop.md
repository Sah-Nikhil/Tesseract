# Desktop Tailwind consolidation — what converts, what never does

> **Status** (written 2026-07-30; corrected 2026-09-15 by the plan/ADR audit): **Phases 1–4 done 2026-07-31, all GUI-unverified.** This line said "Phases 1–3 done … Phases 4–6 outstanding" while §5 marked Phase 4 DONE on the same day — §5 was right. **Phases 5–7 outstanding:** Phase 5 (docs) is all but done, missing only the `docs/records/user_test.md` ticks; Phase 6 (`ctx-menu.css`, 53 lines since `6f07148` on 2026-08-15; this said "still 43") is gated on those ticks; Phase 7 (the type scale) is not started — `styles/global.css` has no `--text-*` block and 48 inline `fontSize:` sites remain (re-counted 2026-09-24; it was 51). **Phase 7 (type scale) added 2026-07-31** and is the one phase permitted to change how the app looks — see §1 non-goals. Standalone and agent-executable like the rest of `docs/plans/`; version-agnostic filename, same as `auto-update.md` / `launch-at-startup.md` / `fix-drag-drop-elevation.md`.
> **Depends on:** the post-v0.12 UI overhaul (Tailwind v4 via `@tailwindcss/vite`, shadcn vendored in `src/components/ui/`), ADR-0017 (one generated palette), ADR-0023 (a box owns its layout).
> **Reading order:** `docs/records/KNOWN_ISSUES.md` § "UI overhaul (post-v0.12)" first — the row **"Tailwind adoption is deliberately partial"** is the constraint this plan operates under, not a bug it fixes.

---

## 1. Goal

Reduce the desktop app's *accidental* styling surface — duplicated inline `CSSProperties` objects and hand-written CSS for ordinary layout — without touching the styling that is deliberately not Tailwind.

**This is a maintainability refactor with zero user-visible output.** That framing matters for how it is verified: nothing in the test suite or typecheck can tell you it worked, so every phase ends with a manual click-through or it is not done.

### Non-goals

- "Finishing the Tailwind migration." There is no migration to finish. `docs/records/KNOWN_ISSUES.md` records the split as a scoped decision; §3's **Category D** is permanently out of scope and this plan does not revisit it.
- Any visual change. If a phase changes how something looks, that is a regression, even if the new look is nicer. Restyling is a separate piece of work. **One declared exception: Phase 7 (the type scale), added 2026-07-31, whose entire purpose is to change pixels.** It is numbered last and gated on 1–6 precisely so that "identical" stays the pass condition everywhere else.
- Touching mobile. `apps/mobile` has its own (worse) constraint — `className` only works on the `src/tw/index.tsx` wrappers, see CLAUDE.md § Mobile conventions.

### Exit criteria

1. `cardStyle` exists in exactly one place and is a class, not a `CSSProperties` object. `screens/Insights.tsx`'s duplicate copy is gone.
2. Phases 1–4 complete: `Settings.tsx`, `settings-ui.tsx`, `KeyboardSection.tsx`, `StartupSection.tsx`, `Insights.tsx`, `Trash.tsx`, `rail.css`, `bookmark-card.css` carry no ad-hoc layout `style={{}}` and no hand-written layout CSS.
3. `bun run typecheck && bun run lint` green, `bun run test` green, `bun run tokens:check` green (proves no one hand-edited `tokens.css`).
4. A `docs/records/user_test.md` section exists for this work with one checklist row per converted screen, and each row is ticked from an actual click-through in **both** themes.
5. `docs/records/KNOWN_ISSUES.md`'s "Tailwind adoption is deliberately partial" row is amended to name Category D explicitly, so the next session doesn't re-ask this question.

---

## 2. Why this is dangerous, stated up front

Read this before starting; it is the reason for the phase ordering.

- **Nothing verifies CSS here.** No visual regression tests, no snapshot tests of rendered styles. `bun run typecheck` passes on a component whose layout has collapsed. This repo's standing failure mode is exactly that — a green suite certified wrong box layout three times (ADR-0023's Revisions).
- **Tailwind utilities are not 1:1 with CSS rules.** Every `.parent .child` descendant selector in a CSS file becomes N separate edits at N call sites. Miss one child and it silently loses its style.
- **Some class names are cross-file contracts.** `.ctx-menu` is consumed by both `CardContextMenu.tsx` and `Search.tsx`. Converting it means verifying two unrelated screens.
- **Some CSS is coupled to Rust arithmetic.** `MIN_BOX_W`/`MIN_BOX_H` in `commands/canvas.rs` must stay in step with `BOX_W`/`BOX_H` in `Board.tsx`; box and card geometry arrives as inline `x`/`y`/`width`. Tailwind cannot express it and has no business trying.

**Hard rule for every phase: one file per commit.** Not one phase per commit. A commit that touches two files makes a bisect useless when the regression turns up a week later in a manual pass.

---

## 3. File categories

Measured 2026-07-30 in `apps/desktop/src`. "inline" = count of `style={` occurrences.

### Category A — inline `CSSProperties`, self-contained, no canvas coupling

Ordinary flex/gap/padding/font layout expressed as inline objects. Convertible mechanically; blast radius is one screen.

| File | inline | LOC | Notes |
|---|---|---|---|
| `screens/Settings.tsx` | 84 | 1290 | Largest single win. 8 independent section components + a settings-local sidebar (`page` state, `NAV` array) — converts section by section, not in one pass. |
| `screens/Insights.tsx` | 38 | 406 | **Has its own duplicate `cardStyle`** (line ~46) unrelated to `settings-ui.tsx`'s. De-duplicate as part of Phase 1. |
| `screens/Trash.tsx` | 21 | 230 | Self-contained. Renders `TrashCanvasChildren` (5 inline) — that one is Category B by proximity, do it in the same phase. |
| `components/KeyboardSection.tsx` | 16 | 255 | Imports `PageHeader`/`Kbd`/`cardStyle`. Must follow Phase 1. |
| `components/StartupSection.tsx` | 11 | 152 | Same — imports `cardStyle` (v0.19.7). |
| `components/settings-ui.tsx` | 4 | 65 | **The seam.** Exports `cardStyle` (a `CSSProperties` const), `PageHeader`, `Kbd`. Converting this first makes every consumer's conversion consistent instead of eight ad-hoc guesses. |
| ~~`components/Inspector.tsx`~~ | ~~24~~ → 0 | 500 | **Done 2026-07-30**, out of band, then **redesigned the same day** — see the note below. Missing from this table when it was measured. |

> **Inspector.tsx converted early (2026-07-30), and not under this plan's no-visual-change rule.** It was the one screen still using bare `<button>`/`<input>`/`<select>`/`<textarea>`, which Tailwind's preflight renders borderless and background-less — the whole panel read as flat text. Fixing that is a *restyle* (§1 non-goals), so it could not wait for a phase whose pass condition is "looks identical". The inline-`CSSProperties` conversion was done in the same pass because the file was already open. Two consequences for whoever picks this plan up:
> - The shared native-control class now lives in `lib/utils.ts` as `nativeControl`, next to `cn()`, and covers `<textarea>` only. **`nativeSelect` was deleted the same day**: a native `<select>`'s popup is platform-drawn and unstyleable (a light-grey list with unreadable text in a dark Vault), so all four sites — `Inspector.tsx` ×2, `Insights.tsx`, `Folders.tsx`'s merge dialog, `Settings.tsx`'s backup drive, the last of which was the hand-rolled fourth spelling this note used to complain about — moved to the vendored `components/ui/select.tsx`. Phases 1–4 should meet no native `<select>` at all; if they do, it is new.
> - Inspector is rendered by six hosts (Board, CustomCanvas, Timeline, Search, Folders, Insights), so its verification is six screens, not one. It is **GUI-unverified** as of this note.
>
> **Then redesigned (2026-07-30, same day).** De-flattening the controls was necessary but not sufficient — the panel was still an uppercase-micro-label stack with a run-on `type · created · modified` string. It was rebuilt against two references the user supplied: [t3code's `settingsLayout.tsx`](https://github.com/pingdotgg/t3code/blob/main/apps/web/src/components/settings/settingsLayout.tsx) for section/row structure, and two dark sidebar screenshots for density, count pills, icon tiles and hover-revealed affordances. What changed structurally, so a later phase doesn't "restore" any of it by accident:
> - **The panel has its own layout kit** — local `Section` / `DetailRow` / `panelCard` / `listRow` / `emptyNote` / `revealOnRowHover`. Documented as a house pattern in CLAUDE.md § Desktop UI conventions.
> - **`inspectorChrome` lost its padding.** The header is `sticky top-0` and full-bleed, so padding moved onto the header and the scrolling body separately.
> - **The identity block is the sticky header**: a `TypeIcon` in an `accent-subtle` tile, a `line-clamp-3` title, and `type · duration` beneath. `TypeIcon` in the Inspector is new (the panel previously printed `object.type` as bare text) and also now appears in the link-picker rows.
> - **Pinning became a t3code-shaped row** inside the same card as Created/Modified: `Pin`/`Un-pin` button plus a one-sentence explainer that folds in ADR-0024's `filedByUser` notice. The old long button labels ("Pin (keep here)") are gone — the explanation is beside the control, not inside it.
> - **"Link to…" moved into the Relationships section header** as a ghost `Link` action, and the picker opens directly under that heading rather than at the panel's bottom. Escape closes it.
> - **Empty states are per-section sentences** ("Not linked to anything yet." / "Nothing links here.") instead of two identical "None."s.
> - This is a genuine visual change by design; the tag pill is also now `accent-subtle`/`accent-text` rather than `secondary`. **Still GUI-unverified**, both themes × six hosts.

### Category B — hand-written CSS, single consumer

One `className` call site, no positioning from JS, no Rust coupling.

| File | LOC | Consumer | Notes |
|---|---|---|---|
| `components/bookmark-card.css` | 60 | `BookmarkCard.tsx` only | 6 classes (`.bookmark-card`, `-thumb`, `-body`, `-title`, `-host`, `-comment`), all on elements in that one file. Pure typography/spacing. Cleanest CSS-file candidate. |
| `rail.css` | 34 | `App.tsx:321` (`<nav className="rail">`) only | Flex column + hover + `.active`. **Catch:** rules are descendant selectors (`.rail button`, `.rail button span`, `.rail button:hover`, `.rail button.active`) — the utilities land on every `<button>` and its `<span>` in App.tsx's nav, and `.active` becomes a `cn()` conditional. |
| `components/audio-player.css` | 81 | `AudioPlayer.tsx` only | **Partial only.** `.ap-seek` sets `accent-color: var(--primary)` on an `input[type=range]` — deliberately one line instead of per-engine `::-webkit-slider-thumb` rules. Tailwind v4 has `accent-*`, but keep a small CSS block rather than fight it; convert `.ap-row`/`.ap-btn`/`.ap-play`/`.ap-time`/`.ap-speed` layout only. |

### Category C — convertible, but not cheaply. Decide per-file, later.

| File | LOC | Why it's harder |
|---|---|---|
| `ctx-menu.css` | 43 | **Two consumers** (`CardContextMenu.tsx`, `Search.tsx:224`), and it's positioned at pointer coordinates from Board's custom hit-testing (KNOWN_ISSUES: kept custom on purpose rather than wrapped in a Radix `ContextMenuTrigger`). Convertible, but verification is two screens including a right-click on a pannable canvas. **Re-assessed 2026-07-31 → recommend convert; see §6.1.** (`Folders.tsx` also imports it, but the import is stale — it uses Radix now.) |
| ~~`folders.css`~~ | ~~169~~ | ~~One screen, but 20 classes covering tree rows, chevrons, counts, tag chips **and drag/drop target states**.~~ **Moved to Category D 2026-07-31 by the user's decision** — it had doubled to 351 lines since this was measured (v0.20's root view). Argument in §6.1; entry now in the Category D table. |

### Category D — never convert

| File / thing | Reason |
|---|---|
| `styles/tokens.css` (168) | **Generated** by `bun run tokens` (ADR-0017). Hand edits get clobbered and `tokens:check` exits 1. |
| `styles/global.css` (85) | *Is* the Tailwind entry + the `@font-face` declarations for bundled Geist. Nothing to convert. |
| `index.html`'s boot block | Generated between `tokens:boot:start/end` markers; runs before `global.css` parses, so it can't even use a token — the exact failure the generator exists to prevent. |
| `editor.css` (131) | Targets **ProseMirror-generated DOM**. There is no JSX element to attach a class to. Structurally impossible. |
| `components/object-card.css` (82) | `.board-card` is the positioned wrapper `CanvasSurface` renders; the file header says "do not Tailwind-ify". |
| `components/canvas-card.css` (201) | Card internals on the canvas surface. |
| `components/canvas-surface.css` (72) | Pan/zoom surface chrome; geometry from `lib/canvasView.ts`. |
| `board.css` (48) | Inbox-only Collection box + lightbox. Box size is owned by `ensure_box_fits`/`compact_box` in `commands/canvas.rs`; `MIN_BOX_W`/`MIN_BOX_H` must stay in step with `Board.tsx`'s `BOX_W`/`BOX_H`. |
| `components/ui/*` | Already Tailwind (vendored shadcn). Don't touch — a future `shadcn add` overwrites them. Note `sonner.tsx` is already hand-patched to use `useResolvedTheme()`. |
| `folders.css` (351) | **Promoted from Category C on 2026-07-31**, after re-measuring: 169 → 351 lines since this plan was written (v0.20's Quick Open shelf + All Collections grid). Three reasons, and the first two are structural rather than effort: (1) four rules **draw** v0.20's cascading guide lines with `::before`/`::after` and a `:last-child::before` override — a drawing, not layout; (2) `.folder-row.selected .folder-star` / `.folder-glyph` recolour a **child from the parent's state**, which in Tailwind means adding `group` wrappers, i.e. editing JSX structure rather than swapping classes; (3) the drag/drop states are interleaved with the layout, so a static-half split deletes nothing while still touching the filing surface — where ADR-0020's two-mime rule (`application/x-tesseract-collection-id` vs `DND_MIME`) makes a mis-edit a **data** bug, and where `fix-drag-drop-elevation.md` already cost a week. Full argument in §6.1. |

---

## 4. How to convert — rules that apply to every phase

1. **Tokens stay tokens.** A `var(--border)` becomes the Tailwind utility that maps to the same token (`border-border`), **never** a raw color and never a hex. If no utility maps to a Tesseract extra token (`--accent-subtle`, `--accent-text`, `--warn`, `--success`, `--box-fill`, `--overlay`, `--code-bg`, `--board-dot`), use arbitrary-value syntax against the variable — `bg-[var(--accent-subtle)]` — rather than inventing a second name for the color.
2. **Conditional classes go through `cn()`** (`src/lib/utils.ts`, already present with `tailwind-merge`). No template-literal class concatenation.
3. **Descendant selectors expand at the call site.** `.rail button span { font-size: 10px }` → `text-[10px]` on each `<span>`. Do not reach for `[&_button]:` variants to preserve the shape of the old CSS; that trades one indirection for a worse one.
4. **Computed values stay inline.** Anything whose value comes from state, props, or the DB — `x`/`y`/`width`, progress-bar percentages, per-type tints from `TYPE_TINTS` — remains an inline `style`. Tailwind is for the static half only. `ProgressBar`'s `width: pct%` in `Settings.tsx` is the canonical example: convert its track and container, keep the fill's width inline.
5. **Delete the CSS rule in the same commit** that adds its utilities. A half-migrated class that still exists in CSS is how a specificity conflict hides.
6. **Diff the computed styles, don't eyeball the diff.** For each converted element, open devtools on the running app and compare the computed box (padding, gap, font-size, line-height, border) before and after. Two of the values in these files are non-obvious (`Kbd`'s `borderBottomWidth: 2` and its `font: "500 11.5px/1.5 var(--font-mono)"` shorthand, which sets `line-height` as a side effect — an easy silent loss).
7. **Both themes, every time.** Toggle Dark/Light in Settings on each converted screen. A missing `border-border` looks fine in one theme and invisible in the other.
8. **An inline `fontSize` becomes `text-[Npx]`, not `text-xs`/`text-sm`** — in Phases 1–6. The theme scales ship a fixed `line-height`; `global.css` sets no `line-height` at all, so the app currently computes `normal` everywhere. `text-xs` is a size change *and* a leading change, which §1 forbids here. This rule expires in **Phase 7**, which replaces both with a named scale. Spacing needs no equivalent rule — Tailwind's spacing utilities are already rem (`p-2` = 0.5rem), so padding, margin and gap come out rem for free.
9. **An inline `opacity` that shares a condition with `disabled` becomes `disabled:opacity-*`.** As a bare `opacity-*` class it loses the cascade to shadcn's own `disabled:opacity-50`, where the inline style it replaced always won. Phase 3 hit this on `KeyboardSection`'s reset button.
10. **A hover state and an active/selected state must be mutually exclusive branches in `cn()`, never two classes on the same element.** Hand-written CSS routinely relies on *source order* between equal-specificity rules — `.x:hover` then `.x.active` means active wins, so a selected item shows no hover feedback. Tailwind sorts `hover:` after base utilities and inverts that silently. Hit three times: Settings' sidebar (Phase 2), the rail (Phase 4), `AudioPlayer`'s play button (Phase 4). Write `cn(base, isActive ? active : hover)`.

---

## 5. Phases

Ordering rationale: the shared primitive first (so consumers convert once, consistently), then its consumers, then the leaf screens that share nothing, then the two safe CSS files. Category C is a separate decision at the end; Category D never.

### Phase 1 — the shared seam: `settings-ui.tsx` (+ de-duplicate `cardStyle`) — **DONE 2026-07-31, GUI-unverified**

> **What actually landed**, including four things this plan got wrong when it was written:
> - **`cardStyle` is now `settingsCard`**, a class string (`rounded-xl border border-border bg-card px-4 py-3.5`). Renamed rather than kept, because a `cn(cardStyle, …)` call reads as a bug. Consumers compose with `cn()` as §4.2 requires; `tailwind-merge` resolves the two overriding sites (`p-0` over `px-4 py-3.5`, `border-destructive`/`bg-danger-subtle` over the card's own).
> - **There is a fourth `Kbd` consumer the table missed: `components/ShortcutsHelp.tsx`** (the `Ctrl+/` overlay). Verification for `Kbd` is two surfaces, not one.
> - **§4.1's arbitrary-value advice is stale.** `tokens.css`'s `@theme inline` block already aliases *every* Tesseract extra (`--color-accent-subtle`, `--color-danger-subtle`, `--color-warn`, `--color-box-fill`, …), so `bg-danger-subtle` is a real utility. Use it; `bg-[var(--danger-subtle)]` is only for a token with no `--color-*` alias, and there aren't any.
> - **Insights' card was a near-duplicate, not a duplicate** — `borderRadius: 14, padding: 12` against settings' `12 / 14px 16px`. Adopting the shared class is therefore a small *visual* change (2px less rounding, 2–4px more padding) in a plan whose §1 forbids visual change. Taken deliberately: exit criterion 1 asks for one card, and two cards differing by 2px is the drift the criterion exists to end. `docs/records/user_test.md`'s row 5 names it so it isn't reported as a regression.
>
> Typecheck, lint, `tokens:check` and `bun run test` all green — which, per §2, proves nothing about the CSS. `docs/records/user_test.md` § "Tailwind consolidation — Phase 1" is written and **unticked**.


**Why first:** `cardStyle` is imported by `Settings.tsx`, `KeyboardSection.tsx` and `StartupSection.tsx`, and *re-declared independently* in `Insights.tsx`. Convert consumers first and you make four inconsistent decisions about what a card is.

1. Replace the `cardStyle` `CSSProperties` export with a class-string export (or a small `Card`-chrome wrapper component if the three consumers all use it identically — check first; `KeyboardSection` uses `{...cardStyle, padding: "4px 16px"}` and `StartupSection` uses `{...cardStyle, marginTop: 16}`, so a class string composed with `cn()` is the better fit than a component).
2. Convert `PageHeader` (header/h1/p) and `Kbd` to utilities. `Kbd` is the fiddly one — see §4.6.
3. Update the three importers to the new API. **Do not convert their other inline styles yet** — this commit is the seam only, so a regression here is unambiguous.
4. Point `Insights.tsx` at the shared export and delete its local `cardStyle`.

**Verify:** Settings (all 8 nav pages render a card), Keyboard page (`Kbd` glyphs still key-shaped, not flat), Startup section, Insights cards. Both themes.

### Phase 2 — `Settings.tsx`, one section per commit — **DONE 2026-07-31, GUI-unverified**

> All eight sub-steps landed, in the order below. `Settings.tsx` now contains **one** `style={}`: `ProgressBar`'s fill width, which is state (§4.4). Notes for whoever verifies:
> - **`SectionHeading` is in `settings-ui.tsx`** as §Phase 2 asked. It was *five* spellings, not three — four `h3`s plus one `div` in `ImportSection` doing the same job. It is always `flex items-center gap-1.5` because half the uses lead with a lucide icon; the bottom margin stays a caller argument (`mb-1` default, `mb-1.5`, `mb-2`) because unifying 4/6/8px would be a visual change.
> - **Two easing traps.** `transition: transform 150ms` and `transition: width 200ms ease` both resolve to CSS `ease`; Tailwind's `duration-150`/`duration-200` default to `cubic-bezier(.4,0,.2,1)`. Both are written as arbitrary `[transition:…]` properties instead. If you convert another animated element, check this — it is invisible in a diff and invisible in a screenshot.
> - **The settings sidebar's hover was JavaScript.** Two `onMouseEnter`/`onMouseLeave` handlers assigning `e.currentTarget.style.background`; now `hover:bg-secondary` on the inactive branch. Same effect, but this is the one behavioural change in the phase — verify hover on an inactive item, and that the *active* item does **not** highlight on hover (the old handlers were guarded by `isActive`, the new class is on the inactive branch only).
> - `ProgressBar`'s fill was `var(--accent-text, var(--primary))`. The fallback was dead — `--accent-text` is defined in both `:root` and `.dark` — so it is now plain `bg-accent-text`.

### Phase 2 — original plan (reference)

Eight independent section components, each rendered by the `NAV` array. Convert in this order (least → most dynamic content), one commit each:

1. `AboutSection` (smallest, safest warm-up)
2. `AppearanceSection` — also exercises the theme toggle you're about to depend on for verification
3. `ImportSection`
4. `BackupSection`
5. `PhoneSyncSection` (includes `TailscaleWalkthrough`)
6. `QueueInspectorSection`
7. `ModelsSection` (+ `ModelRow`, `AiStorageRow`, `LinkPreviewRow`, `FiledTagSuggestionsRow`) — largest, most rows
8. The screen shell: the `display:flex; height:100vh` wrapper and the settings-local 220px sidebar

Keep `ProgressBar`'s fill width inline (§4.4). The three repeated `<h3 style={{fontSize:13, fontWeight:600, ...}}>` blocks are the same thing three times — extract one `SectionHeading` into `settings-ui.tsx` rather than repeating a utility string.

**Verify per commit:** open that Settings page, both themes, and exercise its controls (a switch that no longer lines up with its label is the expected failure).

### Phase 3 — `KeyboardSection.tsx`, `StartupSection.tsx`, `Insights.tsx` — **DONE 2026-07-31, GUI-unverified**

> All three files now contain **zero** `style={` (grepped). Four things worth carrying forward:
>
> - **An inline `opacity` that coincides with `disabled` must become `disabled:opacity-*`, not `opacity-*`.** `KeyboardSection`'s reset button had `style={{ opacity: fixed || isDefault ? 0.3 : 1 }}` and `disabled={fixed || isDefault}` — the same condition. Inline styles beat every class, so 0.3 always won; as a plain `opacity-30` class it loses to shadcn Button's own `disabled:opacity-50` (later variant, equal specificity) and the button silently dims to the wrong value. Written as `disabled:opacity-30` so `tailwind-merge` drops shadcn's.
> - **`text-[Npx]` was used everywhere an inline `fontSize` was, never the `text-xs`/`text-sm` scale.** Tailwind's theme scales ship a fixed `line-height` (`text-xs` = 12px**/16px**); `global.css` sets `body { font-size: 14px }` with **no** `line-height`, so every element in the app currently inherits `normal` — font-metric-derived, and recomputed against each element's own size. Swapping `fontSize: 12` for `text-xs` therefore replaces a ~1.2 computed leading with a hard 1.33 and moves the row a pixel or two. Same trap as `Kbd` in Phase 1, and the reason Phase 7 exists.
> - `var(--warn, var(--destructive))` in `ShortcutRow` was a **dead fallback** (`--warn` is defined in both themes) → `text-warn`. Third one of these; the codebase has a habit of defensive fallbacks against tokens that always exist.
> - `Insights`' `previewBox` and the merge box are `rounded-[10px]` on purpose — 10px is between `rounded-lg` (8) and `rounded-xl` (12), and rounding it either way is a visible change on a 320px-wide card.
>
> Not done: the plan's instruction to verify `StartupSection`'s three switches *before* converting. They are GUI-unverified from v0.19.7 and still are — the conversion touched no handler, no query and no `disabled` expression, so a misbehaving switch is v0.19.7's, not this phase's.

### Phase 3 — original plan (reference)

Now that the seam is settled, finish these three. One commit each.

- `KeyboardSection` — mostly rows of `Kbd`; Phase 1 did the hard part.
- `StartupSection` — 11 inline sites, three switches (v0.19.7, itself still GUI-unverified — see `docs/records/user_test.md` § v0.19.7). **Do not conflate**: if a switch misbehaves after this, it was probably already broken. Verify the switches work *before* converting.
- `Insights.tsx` — 38 sites, its own screen, no canvas coupling.

### Phase 4 — Category B CSS files — **DONE 2026-07-31, GUI-unverified**

> **Items 2 and 3.**
>
> - **`rail.css`'s two state rules had equal specificity, so `.active` won on source order and an active rail entry showed *no* hover feedback.** Tailwind sorts `hover:` variants after base utilities, so emitting `hover:bg-secondary` alongside `bg-accent-subtle` would have inverted that and greyed out the highlighted entry under the cursor. Fixed the same way as Settings' sidebar in Phase 2 — idle and active are mutually exclusive branches, never layered. **This is the third instance of the pattern; it is now §4.10.**
> - **The plan says "all six rail entries". There are eight** — Inbox, Notes, Folders, Timeline, Search, Insights, Settings, Trash. Search has no active state (it opens a popup, it is not a route) and Trash keeps its `marginTop: auto`/`opacity` inline, since that is its position in the flex column rather than rail chrome.
> - `.rail button span` also matched the **Insights unread badge**, not just the eight labels. The badge carries its own inline `fontSize: 10`, so removing the descendant rule left it unchanged — but that was luck, not design, and a descendant selector matching more than you think is exactly the §7 risk row.
> - `rounded-md` and `rounded-lg` are **not approximations** of `calc(var(--radius) - 2px)` and `var(--radius)` — `tokens.css` defines `--radius-md`/`--radius-lg` as those exact expressions. Confirmed in the emitted bundle.
> - **`audio-player.css` is trimmed, not gone** (as the plan required), and the trim forced a selector change worth knowing about: the kept rules were `.audio-player .ap-seek`, but `.audio-player` is no longer a class in the JSX, so the descendant selector would have matched **nothing** and the seek bar would have lost its `accent-color` silently. Rewritten as bare `.ap-seek`, which drops specificity 0,2,0 → 0,1,0 — the same as a utility. Safe only because no utility is applied to that input.
> - `.ap-play`'s hover beat `.ap-btn`'s on source order, the same trap again. `apBtnHover` is applied to the two skip buttons and the speed button and deliberately **not** to play, rather than emitting both and letting `tailwind-merge` arbitrate.
> - Hover states are written as arbitrary `[&:hover:not(:disabled)]:` rather than v4's `not-disabled:` variant, to reproduce the old selector exactly. Verified in the bundle: it compiles to `:hover:not(:disabled)`.
>
> **Item 1.**
>
> **Convention for this phase, decided by the user 2026-07-31: a converted CSS file is NOT deleted — it is emptied into a single commented-out block and left on disk until the GUI pass ticks.** So "delete the file" below means "comment it out" for now. The comment block keeps each old rule next to the utilities that replaced it, which doubles as the §7 mitigation "list its selectors and check each one off against a call site" — the checklist survives in the file instead of living in a commit message. Two mechanical notes: the **`import "./x.css"` line must go** (that, not the file, is what affects the build), and **CSS comments do not nest**, so inner `/* */` delimiters have to be stripped or the first `*/` ends the block and dumps raw CSS back into the bundle.
>
> - **`bookmark-card.css`'s own header said `do not Tailwind-ify`, contradicting this plan's Category B.** Resolved in favour of the plan, on the grounds that the header is a *proximity* claim ("matching object-card.css / canvas-card.css") rather than the structural one Category D actually rests on: those files style `.board-card`, the wrapper `CanvasSurface` positions from JS. `bookmark-card.css` has no geometry, no state classes, no pseudo-elements, and all six classes sit on JSX in one 61-line component. Checked before converting: **no selector outside the file targets any of the six** (`object-card.css` uses `.board-card .card-*` — different names), so there is no specificity coupling to lose. If a future reader disagrees, that reasoning is the thing to argue with.
> - The CSS file's four explanatory comments (why the thumb is short, why the comment has a left rule, why `overflow-wrap` matters) were **moved into the JSX**, not dropped. A deleted CSS file usually takes its rationale with it; that is most of what these conversions cost.
> - **`bun run build` (vite only — `tsc && vite build`, no tauri bundle) is a real verification step for a CSS-file conversion** and worth repeating for items 2 and 3: grep the emitted `dist/assets/*.css` for the new rules. Confirmed `line-clamp-2/3` emit the same four properties the hand-written rule did, `wrap-anywhere` → `overflow-wrap:anywhere`, and `bookmark` appears **0** times in the bundle. This is the only check between "it typechecks" and "click it", and it catches a misspelled utility, which nothing else does.
> - Tooling trap: `Select-String` **silently finds nothing** in a minified 231KB single-line CSS bundle. Use `[IO.File]::ReadAllText` + `[regex]::Matches`. The first pass reported 0 hits for everything and looked like a broken build.

One commit each, in this order:

1. **`components/bookmark-card.css`** → `BookmarkCard.tsx`. Single consumer, 6 classes, no pseudo-elements, no JS positioning. Delete the file. Verify: a Bookmark card **with** a cached thumbnail, one **without** (no `og:image`), one with a `comment` (v0.18.2 — the remark renders *beside* the link), and one long title that must still truncate.
2. **`rail.css`** → `App.tsx`'s `<nav>`. Expand the four descendant rules onto each button/span; `.active` → `cn()` on `route.kind`. Delete the file. Verify: all six rail entries, hover, the active highlight, and `Ctrl+1..6` (which *resets* the route stack — the active state must follow).
3. **`components/audio-player.css`** → `AudioPlayer.tsx`, **layout only**. Keep a trimmed CSS file holding `.ap-seek`'s `accent-color` + `:disabled` rules, with a comment saying why. Verify in **both** consumers — `screens/MemoView.tsx` and the Inspector's audio section — including play/pause, seek, the speed control, and the module-level one-player-at-a-time guard (open a memo, play, navigate away mid-play).

### Phase 5 — docs (not optional, same session as Phase 4)

- **`docs/records/KNOWN_ISSUES.md`** § UI overhaul: amend the "Tailwind adoption is deliberately partial" row — name Category D's files explicitly as permanently out of scope, and record what Phases 1–4 converted.
- **`docs/records/user_test.md`**: add a section for this work, one row per converted screen, "must look identical to before" as the pass condition.
- **`ROADMAP.md`**: only if this gets a version number. It probably shouldn't — it's an interstitial refactor like the UI overhaul itself.
- This plan: mark phases done inline, the way `launch-at-startup.md` does.

### Phase 6 — Category C — **decided 2026-07-31, one file left, blocked on the GUI gate**

> **`folders.css` is out of scope permanently** (user's decision, 2026-07-31) and has moved to §3's Category D table. **Category C is now `ctx-menu.css` alone**, and it is **not started**: the gate below is Phases 1–5 landing *clean*, and clean means `docs/records/user_test.md`'s Phase 1–4 rows are ticked from a real click-through. They aren't yet. §6.1 is the ready-to-execute assessment.

Reopen `ctx-menu.css` and `folders.css` as **their own decision**, with fresh estimates. Do not roll them into Phase 4 because momentum feels good. `folders.css`'s drag/drop states in particular need the same care as `fix-drag-drop-elevation.md`'s subject matter, and drag-drop on Windows has already burned a week.

#### 6.1 The fresh estimates, taken 2026-07-31 (assessment only — nothing converted)

**Not executed.** The gate above is "Phases 1–5 landed clean", and clean means the `docs/records/user_test.md` rows for Phases 1–4 are ticked from a real click-through. They are not. This section is the decision the phase asks for, so it is ready when the gate opens.

**`ctx-menu.css` — 43 lines, 5 rules. Recommend: convert.** Smaller than §3 implies and the two hard parts are now solved problems.

| Finding | Detail |
|---|---|
| **Two consumers, not three.** | §3 and the file's own header both say three screens import it. `Folders.tsx:86` imports it but **never uses the class** — its menus became Radix `ContextMenu` during the UI overhaul, and the import's own comment admits it ("Board still uses it"). CSS imports are global once bundled, so it is a no-op line, not a dependency. Verification is **two** surfaces: `CardContextMenu.tsx` (canvas right-click) and `Search.tsx`'s history dropdown. Delete the stale import either way — it is the only thing making this file look like a three-screen contract. |
| Call sites | 7: six literal `<button>`s in `CardContextMenu.tsx` (one of them `.danger`) and one mapped `<button>` in `Search.tsx`'s dropdown. |
| The `.danger` pair | `.ctx-menu button:hover` (0,2,0) vs `.ctx-menu button.danger:hover` (0,3,0) — danger wins on **specificity** here, not source order, so it survives a naive conversion. Write it as a §4.10 branch anyway: `cn(item, danger ? "text-destructive hover:bg-danger-subtle" : "hover:bg-secondary")`. |
| Geometry | `.ctx-menu` only carries `position: fixed; z-index: 40` — the pointer coordinates are already inline from JS. Nothing to preserve. |
| Estimate | **45–60 min**, including both click-throughs. |

**`folders.css` — 351 lines, ~35 classes. Recommend: do NOT convert. Reclassify as permanent-keep. — ACCEPTED by the user 2026-07-31; it is now a Category D row and this argument is retained as the reason.**

§3 records this file as 169 LOC / 20 classes. **It has since doubled** — v0.20's root view (Quick Open shelf, All Collections grid, `CollectionCard.tsx`) added ~180 lines. The estimate the plan was built on is stale, and the split-it-in-half suggestion no longer buys what it did:

| Blocker | Why Tailwind is the wrong tool here |
|---|---|
| **4 pseudo-element rules** draw v0.20's cascading guide lines — `.folder-row.subfolder::before/::after` plus a `:last-child::before { bottom: 50% }` override that stops the last child's rule at its elbow. | Expressible as `before:`/`after:` + `content-['']` + `last:before:`, but the result is unreadable, and this is a *drawing*, not layout. CSS is the right language for it. |
| **2 parent-state → child selectors** — `.folder-row.selected .folder-star` and `.folder-row.selected .folder-glyph` recolour a child from the row's state. | Needs a `group` wrapper plus `group-[.selected]:` variants, i.e. **editing the JSX structure**, not just swapping classes. That is no longer a styling refactor. |
| **3 hover-vs-selected ordering traps** (`.folder-row`, `.tag-row`, `.collection-card`) — the §4.10 pattern again. | Solvable, but three more chances to invert a selection highlight on the screen where selection *is* the interaction. |
| **Drag/drop states** on the app's filing surface (`.drag-over` on both tree rows and Collection cards, `.dragging` on the shelf). | Already carved out by §3. But they are interleaved with the layout, so a "static half only" split leaves the file alive — meaning **zero deletion win** while still touching the surface that has burned a week (`fix-drag-drop-elevation.md`), and while ADR-0020's two-mime rule (`application/x-tesseract-collection-id` vs `DND_MIME`) makes a mis-edit here a data bug, not a visual one. |

The honest arithmetic: a split converts perhaps 40% of the file, deletes nothing, and spends its risk budget on the one screen where a mistake files an Object into the wrong Collection. **Recommend moving `folders.css` to §3's Category D** with the reason "pseudo-element drawing + parent-state-to-child selectors + drag/drop on the filing surface", and closing Category C. If a future session disagrees, the argument to beat is the deletion-win one, not the effort one.

Estimate if overruled: **5–7h**, up from §6's 4–6h, and the risk is Medium-High rather than Medium.

### Phase 7 — the type scale — **the one phase allowed to change pixels**

> Added 2026-07-31, after Phase 3, in response to: *"instead of explicit pixel values shouldn't we use rem values or `sm`/`xs`?"* The short answer during Phases 1–3 was no, for the reasons in §4.8. The long answer is this phase: the objection is right, but the fix is a designed scale, not a spelling change.

#### 7.1 The problem, measured

Phases 1–3 converted 82 inline `fontSize`s to `text-[Npx]`. Another **63** are still inline elsewhere in `apps/desktop/src` (`Search.tsx`, `Folders.tsx`, `Trash.tsx`, `MemoView.tsx`, `Timeline.tsx`, `Notes.tsx`, `CustomCanvas.tsx`, `DrawingEditor.tsx`, `WikilinkSuggestionList.tsx`, `ShortcutsHelp.tsx`, `TrashCanvasChildren.tsx`, `CloseToTrayPrompt.tsx`, `NoteEditor.tsx`, `ObjectCard.tsx`, `App.tsx`). **145 sites, twelve distinct sizes:**

`10, 10.5, 11, 11.5, 12, 12.5, 13, 13.5, 14, 14.5, 16, 18` (plus `28`, which is `ObjectCard`'s emoji-scale glyph, not type).

Nobody chose twelve. 13 vs 13.5 vs 14 is accretion across twenty versions. Writing them as `text-[13.5px]` did not create that problem — it stopped the problem hiding inside a style object, which is the only reason it's now visible enough to fix.

#### 7.2 Decisions

| # | Decision | Why |
|---|---|---|
| D1 | **Five named steps, not twelve.** | Twelve sizes is not a scale, it's a history. Five is enough for meta / hint / body / title / heading, which is every role these 145 sites actually play. |
| D2 | **New names (`--text-meta`…`--text-head`), NOT redefining `--text-xs`/`--text-sm`/`--text-base`.** | Overriding the stock steps silently resizes every vendored shadcn component — `Button`, `SelectTrigger`, `DropdownMenuItem`, `CommandItem` all use `text-sm`/`text-xs` today and would move without appearing in any diff. That turns a type cleanup into an uncontrolled app-wide restyle. Category D says don't touch `components/ui/*`; this is the same rule reached from the other side. |
| D3 | **The scale lives in `styles/global.css`'s `@theme`, desktop-only.** | Not `tokens.ts`: ADR-0017 shares the *palette* and explicitly does **not** share fonts (desktop bundles Geist, mobile uses platform system fonts), so a shared type scale would be a new claim the ADR doesn't make. Not `tokens.css`: that file is generated and hand edits fail `tokens:check`. |
| D4 | **Ship font-size first, leading second — two commits, not one.** | See §7.4. This is the decision that keeps the phase reviewable. |
| D5 | **rem in the token, never in the call site.** | `text-body` at the call site; `0.8125rem` only inside `@theme`. Nobody should read `text-[0.8125rem]` in a component, and if a UI-scale setting ever lands, one block changes instead of 145 sites. |

#### 7.3 The scale

```css
/* styles/global.css — NOT tokens.css (generated). Desktop only; see D3. */
@theme {
  --text-meta:  0.6875rem;  /* 11px  ← was 10, 10.5, 11        — counts, timestamps, .section-label */
  --text-hint:  0.75rem;    /* 12px  ← was 11.5, 12, 12.5      — explanatory sentences under a control */
  --text-body:  0.8125rem;  /* 13px  ← was 13, 13.5            — default row/label text */
  --text-title: 0.875rem;   /* 14px  ← was 14, 14.5            — card titles, section h3 */
  --text-head:  1.125rem;   /* 18px  ← was 18 (and 16, see below) — screen headings */
}
```

Per-site delta, so the visual pass knows what it's looking for:

| Old | → | Δ | Notes |
|---|---|---|---|
| 10, 10.5 | meta | +1, +0.5 | Smallest text in the app gets slightly bigger. Deliberate — 10px is below comfortable at 100% scale. |
| 11 | meta | 0 | Most common small size; unchanged. |
| 11.5, 12.5 | hint / hint | +0.5, −0.5 | The half-pixel sizes are the accretion. Both collapse to 12. |
| 12 | hint | 0 | |
| 13.5 | body | −0.5 | `KeyboardSection`'s shortcut labels, `Settings.tsx:1243`. |
| 13 | body | 0 | |
| 14.5 | title | −0.5 | `Inspector.tsx:321`. |
| 14 | title | 0 | Also `body`'s inherited default — so an element that *drops* its size class renders at 14, not 13. Watch for that. |
| 16 | head? | +2 | **One site, `Trash.tsx:104`, and the only genuine judgement call.** 16 is not a step. Either promote to `head` (18) or demote to `title` (14) — decide with it on screen, don't guess from here. |
| 18 | head | 0 | |
| 28 | — | — | `ObjectCard.tsx:69` — a glyph sized as an icon. Leave it inline; it is not type. |

**Bonus that matters for Category D:** a plain `@theme` block (not `@theme inline`) emits its variables into `:root` as real custom properties. So `editor.css`, `canvas-card.css`, `object-card.css` and `board.css` can adopt the scale with `font-size: var(--text-body)` **without being converted to utilities** — the thing Category D forbids is Tailwind-ifying those files, not sharing a value with them. Verify the emission in devtools before relying on it.

#### 7.4 The leading problem — read before writing any code

`global.css` sets `body { font-size: 14px }` and **no `line-height`**. Every element in the app therefore computes `line-height: normal` against its own font-size — font-metric derived, roughly 1.2–1.3 for Geist.

That means **attaching a `--text-*--line-height` to each step is a bigger visual change than the font sizes are.** Going from `normal` (~1.2) to a designed 1.45–1.55 loosens every line in the app; on a 320px Inspector row or a dense Settings list, that is the change people will actually notice, and it will swamp a ±0.5px size delta in any before/after comparison.

Hence D4 — **two commits:**

1. **Sizes only.** Define the five steps with **no** line-height modifier, so every converted element keeps computing `normal` exactly as it does today. Convert all 145 sites. The only visual deltas are the ones tabled in §7.3, each ≤1px except `Trash.tsx:104`. This commit is reviewable.
2. **Leading, as its own commit and its own decision.** Add `--text-*--line-height` values, one step at a time if needed, and look at every screen. If the app reads better with `normal` everywhere, *don't do commit 2* — "we deliberately inherit `normal`" is a legitimate outcome and should then be written into CLAUDE.md so the next agent doesn't re-open it.

#### 7.5 Work breakdown

1. Add the `@theme` block (D3), no call-site changes. Confirm in devtools that `--text-body` lands on `:root` and that `text-body` generates.
2. Convert the **82 already-Tailwind sites** first — `Settings.tsx`, `settings-ui.tsx`, `Insights.tsx`, `Inspector.tsx`, `KeyboardSection.tsx`, `StartupSection.tsx`, `FilterBar.tsx`, `SearchPopup.tsx`, `Folders.tsx`. Pure find-and-replace of `text-[Npx]` → a named step, one file per commit (§2's hard rule still applies). These are the files Phases 1–3 already made safe.
3. Then the **63 still-inline sites**, which are simultaneously a `style={{fontSize}}` → class conversion *and* a scale change. Higher risk per site; the screens are `Search`, `Folders`, `Trash`, `MemoView`, `Timeline`, `Notes`, `CustomCanvas`, `DrawingEditor` and five small components.
4. `.section-label` in `global.css` hardcodes `font-size: 11px` — point it at `var(--text-meta)` so there's one definition of "smallest text".
5. Only then consider commit 2 (leading), per §7.4.
6. CLAUDE.md § Desktop UI conventions gets a line: **the type scale is five named steps; a new `text-[Npx]` in a component is a bug.** Without that line this phase is undone within three sessions.

#### 7.6 Verification — different from every other phase

"Looks identical" is **not** the pass condition here, so §8's script is insufficient on its own.

- **Screenshot every screen before starting.** Not per phase — per *screen*, both themes. This is the only phase where the before/after comparison is the deliverable rather than a safety net.
- Expect and accept the §7.3 deltas. Anything **not** in that table is a bug.
- The two screens that will show it most: **Settings › Models** (the densest list of mixed sizes) and the **Inspector** (nine distinct sizes in a 320px column, and it is rendered by six hosts).
- Add a `docs/records/user_test.md` section whose rows say *what should have changed*, not "identical to before" — the opposite of Phases 1–4's rows.

#### 7.7 Out of scope for Phase 7

- **Mobile.** Same reason as §1: `apps/mobile` has its own font story (**Switzer since v0.24, ADR-0036 — not platform system fonts; corrected 2026-09-15**, `className` only on `src/tw/index.tsx` wrappers). If mobile wants a scale it gets its own, and ADR-0017's "fonts are deliberately not shared" is the precedent, not an obstacle.
- **Font weights, letter-spacing, font families.** One variable at a time. Weights are a second accretion problem (`500`/`600` used interchangeably) and deserve their own look, not a ride-along.
- **`28`** (`ObjectCard`) and any size arriving from state or the DB (§4.4 still holds).

---

## 6. Effort

Rough, assuming a manual click-through per commit (which is most of the cost, not the editing).

| Phase | Est. | Risk |
|---|---|---|
| 1 — `settings-ui.tsx` seam | 1–1.5h | Low, but it touches four files' rendering at once — the one place the "one file per commit" rule can't fully hold. Verify all four consumers. |
| 2 — `Settings.tsx` × 8 | 3–4h | Low. Highest volume, lowest coupling. |
| 3 — `KeyboardSection`, `StartupSection`, `Insights` | 1.5–2h | Low. |
| 4 — bookmark-card, rail, audio-player | 2–3h | Low–medium. `rail.css`'s descendant expansion and audio-player's two consumers are where a miss hides. |
| 5 — docs | 30m | — |
| 6 — Category C | ~~4–6h~~ **45–60m** | Re-estimated 2026-07-31 (§6.1), then **settled**: `folders.css` moved to Category D by the user's decision, so this row collapses to `ctx-menu.css` alone — 43 lines, and only two consumers, since one of its three turned out to be a stale import. Blocked on the Phase 1–4 GUI pass, not on effort. |
| 7 — type scale | 3–4h editing, **4–6h looking** | Medium, and the only phase whose risk is *judgement* rather than breakage. 145 mechanical edits; the cost is the screen-by-screen visual pass, which cannot be delegated to a suite. Split as §7.4 says or it becomes unreviewable. |

**Total for 1–5: ~8–11h.** Category D is 0h forever. Phase 7 is a separate decision with its own budget — do not start it in the same session as Phase 4.

---

## 7. Risks

| Risk | Mitigation |
|---|---|
| **A regression ships and surfaces weeks later in an unrelated manual pass.** The standing risk in this repo; a green suite has certified wrong layout three times. | One file per commit, so `git bisect` is meaningful. Devtools computed-style comparison (§4.6), not eyeballing. |
| **A descendant selector loses a child.** `.rail button span`, `.audio-player .ap-time`, `.bookmark-card-host`. | Before deleting a CSS file, list its selectors and check each one off against a call site. The selector lists are in §3 for exactly this. |
| **Someone hand-edits `tokens.css` while "tokenizing".** | `bun run tokens:check` in the exit criteria; run it per commit, not just at the end. |
| **Scope creep into restyling.** A conversion is the ideal moment to "also fix" spacing. | Any visual change is a regression by definition here (§1 non-goals). If something genuinely looks wrong, note it in `docs/records/KNOWN_ISSUES.md` and leave it. |
| **Someone reads "partial Tailwind" as unfinished and starts on Category D.** | Phase 5's `docs/records/KNOWN_ISSUES.md` amendment names the files. That's the whole point of Phase 5. |
| **`tailwind-merge` silently drops a class** when `cn()` merges two utilities in the same group. | Prefer one utility per property. If a `cn()` result looks wrong, inspect the resolved `class` attribute in devtools before assuming the CSS is at fault. |
| **Phase 7 gets started early**, because `text-[13.5px]` looks like debt while you're typing it. | It *is* debt, and Phase 7 is the payment — but it changes how the app looks, so starting it mid-Phase-4 destroys the "identical or it's a regression" rule that makes 1–6 reviewable. Finish 1–6 first; that is the only reason Phase 7 is numbered last rather than done alongside. |
| **Phase 7's scale is defined and then bypassed** — a new component lands with `text-[12px]` six weeks later. | §7.5's last step: the rule goes in CLAUDE.md § Desktop UI conventions, not only in this plan. A plan in `docs/plans/` is read once, at execution; CLAUDE.md is read every session. |

---

## 8. Verification script

Per commit:

```
bun run typecheck
bun run lint
bun run tokens:check
```

Per phase, plus at the end:

```
bun run test          # must stay green; proves nothing about CSS, run it anyway
bun run dev           # from a NON-elevated terminal (see fix-drag-drop-elevation.md)
```

Then, in the running app, for each screen touched in that phase:

1. Open the screen. Compare against the pre-change look — screenshot before you start each phase, so there's something to compare *to*.
2. Toggle Dark → Light → System in Settings › Appearance. Check the screen in both resolved themes.
3. Exercise the screen's interactive controls (switches, buttons, the audio transport, the rail's `Ctrl+1..6`).
4. Resize the window narrow. Inline flex layout hid no breakpoints; utilities shouldn't add any.
5. Tick the row in `docs/records/user_test.md`, naming what you actually clicked. An untested row stays unticked — a compile is not verification.
