# Brand assets

Every icon in this repo is generated from two files:

- `geometry.ts` — the locked mark. Path data, stroke widths, and the optical-sizing
  rule. **This is the only place the path data exists.**
- `packages/shared/src/tokens.ts` — colour. Not a local `tokens.json`: ADR-0017
  makes that file the palette for both apps, and a second palette here would be a
  second palette.

Regenerate everything:

```
bun run brand
```

Fail the build if anything is stale (for a pre-release check, alongside
`bun run tokens:check`):

```
bun run brand:check
```

Nothing under `svg/`, `apps/desktop/src-tauri/icons/`, `apps/desktop/public/`,
`apps/mobile/assets/images/`, `apps/mobile/assets/splash/`,
`packages/shared/assets/`, `packages/shared/src/mark.ts` or the generated drawables
under `apps/mobile/android/.../res/` should be hand-edited. Change the geometry or
the palette, re-run, commit the result.

## What this replaced

The mark's path data lived in **seven** files — four SVGs under
`packages/shared/assets/`, two Android vector drawables (each committed twice, once
under `apps/mobile/assets/splash/` and once under `android/.../res/`), and
`apps/mobile/src/components/ui/tesseract-mark.tsx`. Every one of them carried a
comment saying the others had to change with it, including the `MARK_DP` / `0.4507`
pair that the root `CLAUDE.md` lists as a contract that breaks *silently* — clean
typecheck, clean lint, clean bundle, and a mark that jumps at launch. Both halves of
that pair are now emitted from `MARK_DP` and `MARK_DP / BOX.h`.

The rasters were also off-palette: a cold metal gradient (`#fbfbfc` → `#83898f`)
on a `#7C9082` green plate, neither of which appears in `tokens.ts`. The green was
inherited from the Diktafone fork and is what ADR-0017 removed from the *UI* in
v0.24 without ever reaching the icons.

## Colour

| | |
|---|---|
| Plate | `DARK.background`, `#111111` |
| Glyph on the plate | `MARK_GRADIENT` — four warm stops, midpoint exactly `DARK.primary` |
| Glyph on transparency | `MARK_GRADIENT_BARE` — the same hues, shifted down so both ends survive an unknown ground |
| Glyph, flat | `DARK.primary` `#ffe0c2` / `LIGHT.primary` `#644a40` |

The app icon takes the **dark** frame on both themes, because a taskbar button and
a launcher tile cannot follow one. The gradient is the icon's treatment only.
**Three surfaces refuse it for format reasons, not taste ones:**

- the **tray**, which must be a single flat colour — Windows composites it onto a
  taskbar and there is no plate for a light to fall on;
- the **Android monochrome layer**, a stencil whose colour the wallpaper palette
  replaces, so only its alpha survives;
- the **splash drawables**, which must equal `tokens.primary` exactly, because
  `components/splash.tsx` redraws the identical mark in flat `useTokens().primary`
  one frame later and any difference is a flash at the hand-off.

## Optical sizing

The mark is a four-layer wireframe, and a wireframe does not survive being scaled
down. A renderer handed a sub-pixel stroke does not draw it thin — it draws it
*faded*, spread over a whole pixel at partial coverage. At 48px the authored web is
0.4px across twenty-two crossing segments: not a faint detail, grey haze lying on
top of the shapes that carry the identity.

So `geometry.ts` holds each layer above a floor expressed in **device pixels**
(`MIN_PX`), and a tier decides only how much of the canvas the mark takes and which
layers exist at all:

| Tier | Sizes | Layers |
|---|---|---|
| `DETAIL` | ≥128px, and every vector | all four, authored widths |
| `SMALL` | 32–127px | all four, floored |
| `TINY` | <32px | outer + middle only |

The path data is identical in all three. **Do not replace the floor with fixed
per-tier stroke constants** — that was the first cut and it was not monotonic: a
hand-tuned 32–63px recipe carried the web while the 64–127px one above it had
dropped it, so a 64px icon rendered with visibly *less* of the mark than the 48px
one beside it.

Every raster is rendered from a source authored **at its own size** for the same
reason. A 32px icon is not a downscale of the 1024px one, and a 16px ICO frame is
not a downscale of the 32px tray PNG.

## Surfaces

| Surface | File | Notes |
|---|---|---|
| Installer, Explorer, Start, uninstall entry | `apps/desktop/src-tauri/icons/icon.ico` | 16/24/32/48/64/128/256, PNG frames. **Not** the titlebar or the running taskbar button — those are the window icon below |
| Tauri bundle set | `apps/desktop/src-tauri/icons/{32x32,64x64,128x128,128x128@2x,icon}.png` | names are fixed; `tauri.conf.json` refers to them literally |
| MSIX / Store tiles | `apps/desktop/src-tauri/icons/Square*Logo.png`, `StoreLogo.png` | |
| macOS, when that target exists | `apps/desktop/src-tauri/icons/icon.icns` | ic07–ic14, PNG payloads |
| System tray | `apps/desktop/src-tauri/icons/tray-{dark,light}.{png,ico}` | two polarities — see below |
| Titlebar, taskbar button, Alt-Tab | `apps/desktop/src-tauri/icons/window-icon.png` | **plateless** — see below. Set from Rust; Tauri v2's `WindowConfig` has no `icon` field |
| WebView tab / dev server | `apps/desktop/public/{favicon.svg,favicon.ico,icon.png}` | `index.html` links the first two |
| UI that wants the raw shape | `apps/desktop/public/mark.svg` | transparent, `currentColor` |
| Android launcher | `res/values/colors.xml` `iconBackground` + `res/drawable-xxxhdpi/ic_launcher_fg.png` + `res/drawable/ic_launcher_monochrome.xml` | referenced from `mipmap-anydpi-v26/ic_launcher{,_round}.xml` |
| Play listing / iOS / web | `apps/mobile/assets/images/{icon,android-icon-*,favicon}.png` | what `expo prebuild` would rebuild from |
| Android splash | `apps/mobile/assets/splash/splashscreen_logo{,_night}.xml` + the `res/drawable{,-night}/` copies | committed twice on purpose — see below |
| The mark in React Native | `packages/shared/src/mark.ts` → `apps/mobile/src/components/ui/tesseract-mark.tsx` | |
| Docs, site, README | `brand/svg/*.svg` | |

### The window icon is not the app icon

Windows draws the *window* icon in the titlebar, the taskbar button while the app is
running, and Alt-Tab. Everything else — the installer, the Explorer icon, the Start
tile, the uninstall entry — uses the bundled `icon.ico`.

They are deliberately different. The plate is right where the icon is an object among
other objects: a launcher, a Start tile, a downloads folder. It is wrong in the
titlebar, which is the app's *own chrome* — a near-black rounded square 16px tall on a
`#f9f9f9` titlebar reads as a hole punched in the window frame rather than as an icon.
So the window gets the mark on transparency, which is the same treatment the tray
glyph gets and for the same reason.

That is why there are **two gradient ramps**. `MARK_GRADIENT` is designed against
`#111111` and runs from near-white down to a mid tan, which only works because every
stop has a near-black ground under it; on transparency its light half disappears.
`MARK_GRADIENT_BARE` is the same hues shifted down, so the lightest stop still reads on
a near-white titlebar and the darkest still reads on a dark taskbar. Same metal, a
different light — not a second brand colour.

It is a **fixed** asset, not a theme-swapped pair like the tray, because one image
serves both the titlebar (which follows the app theme) and the taskbar button (which
follows the system theme), and Windows lets those two disagree.

### The tray needs both polarities

Windows draws the notification area glyph over a taskbar that follows the **system**
theme, which is a separate setting from the app theme — "Choose your mode: Custom"
is supported. So `tray.rs` reads `SystemUsesLightTheme` from the registry and picks
between `tray-dark` (cream glyph, dark taskbar) and `tray-light` (brown glyph, light
taskbar), and blocks a thread on `RegNotifyChangeKeyValue` to swap when it changes.
Reading the app theme instead — or `config.json`'s `theme`, which is a claim about
this Vault's UI rather than about this machine's shell (ADR-0026) — would hand a
monochrome glyph to a taskbar of the same colour.

Tauri's `Image::from_bytes` needs the `image-png` Cargo feature; it is enabled for
this and nothing else.

### The Android splash is committed twice, and that is not a mistake

`assets/splash/` is what `app.config.ts`'s `expo-splash-screen` entry points at, so
a future `expo prebuild --clean` reproduces this splash instead of restoring Expo's
white placeholder. `res/drawable{,-night}/` is what the committed, hand-patched
`android/` project actually builds. Generating both is what stops them drifting;
see `docs/ops/git-release.md`'s Gotchas for why `android/` is committed at all.

### The stale launcher webps

`mipmap-*/ic_launcher_{background,foreground,monochrome}.webp` still hold the old
green. They cannot be regenerated here — resvg writes PNG, and a same-named PNG
beside a `.webp` is a duplicate resource — so the adaptive icon XMLs were re-pointed
at generated assets instead and the webps are simply unreferenced on API 26+.

They cannot be deleted either: `android:icon="@mipmap/ic_launcher"` needs a non-v26
fallback to resolve against, so **on API 24–25 the launcher still shows the green
icon.** That is Android 7.x only, on a single-user app whose owner's phone is
modern. Fixing it properly means either a webp encoder in this script or dropping
`minSdk` support to 26.

## There is no wordmark here

The splash sets the name in Switzer through `components/ui/text.tsx`'s `overline`
variant (ADR-0036), and the desktop has no lockup at all. A vector wordmark would
be a second place for the typeface to be decided.
