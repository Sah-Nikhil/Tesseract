# Desktop Tailwind consolidation — what converts, what never does

> **Status:** plan only, nothing built (written 2026-07-30). Standalone and agent-executable like the rest of `docs/plans/`; version-agnostic filename, same as `auto-update.md` / `launch-at-startup.md` / `fix-drag-drop-elevation.md`.
> **Depends on:** the post-v0.12 UI overhaul (Tailwind v4 via `@tailwindcss/vite`, shadcn vendored in `src/components/ui/`), ADR-0017 (one generated palette), ADR-0023 (a box owns its layout).
> **Reading order:** `KNOWN_ISSUES.md` § "UI overhaul (post-v0.12)" first — the row **"Tailwind adoption is deliberately partial"** is the constraint this plan operates under, not a bug it fixes.

---

## 1. Goal

Reduce the desktop app's *accidental* styling surface — duplicated inline `CSSProperties` objects and hand-written CSS for ordinary layout — without touching the styling that is deliberately not Tailwind.

**This is a maintainability refactor with zero user-visible output.** That framing matters for how it is verified: nothing in the test suite or typecheck can tell you it worked, so every phase ends with a manual click-through or it is not done.

### Non-goals

- "Finishing the Tailwind migration." There is no migration to finish. `KNOWN_ISSUES.md` records the split as a scoped decision; §3's **Category D** is permanently out of scope and this plan does not revisit it.
- Any visual change. If a phase changes how something looks, that is a regression, even if the new look is nicer. Restyling is a separate piece of work.
- Touching mobile. `apps/mobile` has its own (worse) constraint — `className` only works on the `src/tw/index.tsx` wrappers, see CLAUDE.md § Mobile conventions.

### Exit criteria

1. `cardStyle` exists in exactly one place and is a class, not a `CSSProperties` object. `screens/Insights.tsx`'s duplicate copy is gone.
2. Phases 1–4 complete: `Settings.tsx`, `settings-ui.tsx`, `KeyboardSection.tsx`, `StartupSection.tsx`, `Insights.tsx`, `Trash.tsx`, `rail.css`, `bookmark-card.css` carry no ad-hoc layout `style={{}}` and no hand-written layout CSS.
3. `bun run typecheck && bun run lint` green, `bun run test` green, `bun run tokens:check` green (proves no one hand-edited `tokens.css`).
4. A `user_test.md` section exists for this work with one checklist row per converted screen, and each row is ticked from an actual click-through in **both** themes.
5. `KNOWN_ISSUES.md`'s "Tailwind adoption is deliberately partial" row is amended to name Category D explicitly, so the next session doesn't re-ask this question.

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
| `ctx-menu.css` | 43 | **Two consumers** (`CardContextMenu.tsx`, `Search.tsx:224`), and it's positioned at pointer coordinates from Board's custom hit-testing (KNOWN_ISSUES: kept custom on purpose rather than wrapped in a Radix `ContextMenuTrigger`). Convertible, but verification is two screens including a right-click on a pannable canvas. |
| `folders.css` | 169 | One screen, but 20 classes covering tree rows, chevrons, counts, tag chips **and drag/drop target states**. Too big for one click-through to cover. If attempted: split — convert the static sidebar/list layout, leave drop-target and drag states in CSS. |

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

---

## 4. How to convert — rules that apply to every phase

1. **Tokens stay tokens.** A `var(--border)` becomes the Tailwind utility that maps to the same token (`border-border`), **never** a raw color and never a hex. If no utility maps to a Tesseract extra token (`--accent-subtle`, `--accent-text`, `--warn`, `--success`, `--box-fill`, `--overlay`, `--code-bg`, `--board-dot`), use arbitrary-value syntax against the variable — `bg-[var(--accent-subtle)]` — rather than inventing a second name for the color.
2. **Conditional classes go through `cn()`** (`src/lib/utils.ts`, already present with `tailwind-merge`). No template-literal class concatenation.
3. **Descendant selectors expand at the call site.** `.rail button span { font-size: 10px }` → `text-[10px]` on each `<span>`. Do not reach for `[&_button]:` variants to preserve the shape of the old CSS; that trades one indirection for a worse one.
4. **Computed values stay inline.** Anything whose value comes from state, props, or the DB — `x`/`y`/`width`, progress-bar percentages, per-type tints from `TYPE_TINTS` — remains an inline `style`. Tailwind is for the static half only. `ProgressBar`'s `width: pct%` in `Settings.tsx` is the canonical example: convert its track and container, keep the fill's width inline.
5. **Delete the CSS rule in the same commit** that adds its utilities. A half-migrated class that still exists in CSS is how a specificity conflict hides.
6. **Diff the computed styles, don't eyeball the diff.** For each converted element, open devtools on the running app and compare the computed box (padding, gap, font-size, line-height, border) before and after. Two of the values in these files are non-obvious (`Kbd`'s `borderBottomWidth: 2` and its `font: "500 11.5px/1.5 var(--font-mono)"` shorthand, which sets `line-height` as a side effect — an easy silent loss).
7. **Both themes, every time.** Toggle Dark/Light in Settings on each converted screen. A missing `border-border` looks fine in one theme and invisible in the other.

---

## 5. Phases

Ordering rationale: the shared primitive first (so consumers convert once, consistently), then its consumers, then the leaf screens that share nothing, then the two safe CSS files. Category C is a separate decision at the end; Category D never.

### Phase 1 — the shared seam: `settings-ui.tsx` (+ de-duplicate `cardStyle`)

**Why first:** `cardStyle` is imported by `Settings.tsx`, `KeyboardSection.tsx` and `StartupSection.tsx`, and *re-declared independently* in `Insights.tsx`. Convert consumers first and you make four inconsistent decisions about what a card is.

1. Replace the `cardStyle` `CSSProperties` export with a class-string export (or a small `Card`-chrome wrapper component if the three consumers all use it identically — check first; `KeyboardSection` uses `{...cardStyle, padding: "4px 16px"}` and `StartupSection` uses `{...cardStyle, marginTop: 16}`, so a class string composed with `cn()` is the better fit than a component).
2. Convert `PageHeader` (header/h1/p) and `Kbd` to utilities. `Kbd` is the fiddly one — see §4.6.
3. Update the three importers to the new API. **Do not convert their other inline styles yet** — this commit is the seam only, so a regression here is unambiguous.
4. Point `Insights.tsx` at the shared export and delete its local `cardStyle`.

**Verify:** Settings (all 8 nav pages render a card), Keyboard page (`Kbd` glyphs still key-shaped, not flat), Startup section, Insights cards. Both themes.

### Phase 2 — `Settings.tsx`, one section per commit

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

### Phase 3 — `KeyboardSection.tsx`, `StartupSection.tsx`, `Insights.tsx`

Now that the seam is settled, finish these three. One commit each.

- `KeyboardSection` — mostly rows of `Kbd`; Phase 1 did the hard part.
- `StartupSection` — 11 inline sites, three switches (v0.19.7, itself still GUI-unverified — see `user_test.md` § v0.19.7). **Do not conflate**: if a switch misbehaves after this, it was probably already broken. Verify the switches work *before* converting.
- `Insights.tsx` — 38 sites, its own screen, no canvas coupling.

### Phase 4 — Category B CSS files

One commit each, in this order:

1. **`components/bookmark-card.css`** → `BookmarkCard.tsx`. Single consumer, 6 classes, no pseudo-elements, no JS positioning. Delete the file. Verify: a Bookmark card **with** a cached thumbnail, one **without** (no `og:image`), one with a `comment` (v0.18.2 — the remark renders *beside* the link), and one long title that must still truncate.
2. **`rail.css`** → `App.tsx`'s `<nav>`. Expand the four descendant rules onto each button/span; `.active` → `cn()` on `route.kind`. Delete the file. Verify: all six rail entries, hover, the active highlight, and `Ctrl+1..6` (which *resets* the route stack — the active state must follow).
3. **`components/audio-player.css`** → `AudioPlayer.tsx`, **layout only**. Keep a trimmed CSS file holding `.ap-seek`'s `accent-color` + `:disabled` rules, with a comment saying why. Verify in **both** consumers — `screens/MemoView.tsx` and the Inspector's audio section — including play/pause, seek, the speed control, and the module-level one-player-at-a-time guard (open a memo, play, navigate away mid-play).

### Phase 5 — docs (not optional, same session as Phase 4)

- **`KNOWN_ISSUES.md`** § UI overhaul: amend the "Tailwind adoption is deliberately partial" row — name Category D's files explicitly as permanently out of scope, and record what Phases 1–4 converted.
- **`user_test.md`**: add a section for this work, one row per converted screen, "must look identical to before" as the pass condition.
- **`ROADMAP.md`**: only if this gets a version number. It probably shouldn't — it's an interstitial refactor like the UI overhaul itself.
- This plan: mark phases done inline, the way `launch-at-startup.md` does.

### Phase 6 — Category C, only if Phases 1–5 landed clean

Reopen `ctx-menu.css` and `folders.css` as **their own decision**, with fresh estimates. Do not roll them into Phase 4 because momentum feels good. `folders.css`'s drag/drop states in particular need the same care as `fix-drag-drop-elevation.md`'s subject matter, and drag-drop on Windows has already burned a week.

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
| 6 — Category C | 4–6h | Medium. Separate decision. |

**Total for 1–5: ~8–11h.** Category D is 0h forever.

---

## 7. Risks

| Risk | Mitigation |
|---|---|
| **A regression ships and surfaces weeks later in an unrelated manual pass.** The standing risk in this repo; a green suite has certified wrong layout three times. | One file per commit, so `git bisect` is meaningful. Devtools computed-style comparison (§4.6), not eyeballing. |
| **A descendant selector loses a child.** `.rail button span`, `.audio-player .ap-time`, `.bookmark-card-host`. | Before deleting a CSS file, list its selectors and check each one off against a call site. The selector lists are in §3 for exactly this. |
| **Someone hand-edits `tokens.css` while "tokenizing".** | `bun run tokens:check` in the exit criteria; run it per commit, not just at the end. |
| **Scope creep into restyling.** A conversion is the ideal moment to "also fix" spacing. | Any visual change is a regression by definition here (§1 non-goals). If something genuinely looks wrong, note it in `KNOWN_ISSUES.md` and leave it. |
| **Someone reads "partial Tailwind" as unfinished and starts on Category D.** | Phase 5's `KNOWN_ISSUES.md` amendment names the files. That's the whole point of Phase 5. |
| **`tailwind-merge` silently drops a class** when `cn()` merges two utilities in the same group. | Prefer one utility per property. If a `cn()` result looks wrong, inspect the resolved `class` attribute in devtools before assuming the CSS is at fault. |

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
5. Tick the row in `user_test.md`, naming what you actually clicked. An untested row stays unticked — a compile is not verification.
