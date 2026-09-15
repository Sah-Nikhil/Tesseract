# 0040 — One mark, one generator

**Status:** accepted (2026-08-25). Extends [ADR-0017](0017-one-generated-color-palette-for-both-apps.md) (one generated palette for both apps) from colour to *shape*: the same argument, applied to the thing 0017 left hand-maintained. Sits under [ADR-0036](0036-one-warm-light-the-mobile-surface-system.md) (one warm light), which is why the icon's gradient is warm rather than silver.

## Context

ADR-0017 removed the two hand-written palettes and made `packages/shared/src/tokens.ts` the source both apps generate from. It never reached the icons, and by v0.24.11 the icons were what the palettes had been before it.

The mark's path data existed in **seven** files:

- `packages/shared/assets/logo-3cube{,-bg,-foreground,-mono}.svg`
- `apps/mobile/assets/splash/splashscreen_logo{,_night}.xml`, each committed a second time under `apps/mobile/android/app/src/main/res/drawable{,-night}/`
- `apps/mobile/src/components/ui/tesseract-mark.tsx`

Every one carried a header comment saying the others had to change with it. That is the correct thing to write when a duplication is structural — react-native-svg cannot read an Android vector drawable, and the native splash runs before React exists, so three *renderings* genuinely are needed — but it is not a mechanism. The root `CLAUDE.md` already listed the worst consequence as a standing hazard: `MARK_DP` (160, in the TSX) and the drawables' `0.4507` group scale are the same number expressed twice (160 / 355), and changing one without the other makes the mark jump at the native-to-JS splash hand-off with a **clean typecheck, a clean lint and a clean bundle**.

The colour was worse, because nothing was watching it at all:

- The plate was `#7C9082`, a sage green inherited from the Diktafone fork. ADR-0017 removed that green from mobile's *UI* in v0.24; it survived in `app.json`'s `adaptiveIcon.backgroundColor`, in `values/colors.xml`'s `iconBackground`, in `android-icon-background.png`, in `logo-3cube-bg.svg` and in fifteen per-density launcher webps. It appears in no palette in either app.
- The glyph was a cold metal gradient (`#fbfbfc` → `#83898f`) that is likewise in no palette, on a product whose entire visual system is one warm light.
- The desktop's `index.html` asked for `/icon.png`. `apps/desktop` had no `public/` directory, so that request had 404'd since the project was scaffolded.
- There was no tray glyph at all: `tray.rs` reused `default_window_icon()`, i.e. the plated app icon, in a 16px notification-area slot.

And the rasters were all downscales of one large source. A four-layer wireframe does not survive that: at 48px the authored 2.2-unit web renders at 0.4px, which a rasteriser draws not as a thin line but as a *faded* one, spread over a whole pixel at partial coverage. Twenty-two crossing segments of that is grey haze lying on top of the shapes carrying the identity — the favicon read as a smudge, and the launcher icon as a different logo from the splash.

## Decision

**`brand/geometry.ts` is the only place the mark's path data exists, and `bun run brand` writes every surface that renders it.**

Same shape as `bun run tokens`, deliberately: a `--check` mode (`bun run brand:check`) that fails on stale output, a generated-header comment in every text file it writes, and nothing it writes may be hand-edited.

### Colour comes from `tokens.ts`, not from a local `tokens.json`

takyon's equivalent carries its own three-value `tokens.json` because its palette is not locked yet. Here it is, and ADR-0017 says where it lives. The generator imports `DARK`, `LIGHT` and `MARK_GRADIENT` from `packages/shared/src/tokens.ts` directly — which is why the build step is `bun`, not `node`.

### The icon takes the dark frame on both themes

An app icon is one fixed image per surface: a Windows taskbar button and an Android launcher tile cannot follow a theme. So the plate is `DARK.background` (`#111111`) everywhere, and the glyph is the dark theme's `primary`. The alternative — the light frame — disappears into a light taskbar and into pale launcher wallpapers, which is the failure a monochrome mark on a plate exists to avoid.

Light/dark variants therefore live where a surface genuinely has two states: the **splash** (both themes, as before) and the **tray** (both taskbar polarities, new).

### `MARK_GRADIENT` is warm, and it is icon-only

The mark on a plate is an object with a light falling on it, and it takes a four-stop gradient whose midpoint is exactly `DARK.primary`. It is warm rather than the pre-existing silver because ADR-0036 makes a single warm light the premise of the whole product — every raised edge, hairline and bloom in both apps is warmed from `primary`, and a cold grey mark would be the one element not lit by it.

**Three surfaces refuse the gradient for format reasons, not taste ones**, and each is a rule rather than a preference:

- the **tray glyph** must be one flat colour — Windows composites it onto a taskbar and there is no plate for a light to fall on;
- the **Android monochrome layer** is a stencil whose colour the wallpaper palette replaces, so only its alpha survives;
- the **splash drawables** must equal `tokens.primary` exactly, because `components/splash.tsx` redraws the identical mark in flat `useTokens().primary` one frame later, and any difference is a visible flash at the hand-off.

### Optical sizing is a floor in device pixels, never per-tier constants

Each layer is held above a minimum *rendered* width (`MIN_PX`), and a tier decides only how much of the canvas the mark takes and which layers exist at all. Below 32px the web and the inner cube are dropped outright: the mark is twelve pixels tall there and four nested shapes at a pixel and a half each is a filled hexagon, not a detailed mark.

Fixed per-tier stroke constants were the first cut and are rejected, because they are **not monotonic and nothing checks that they are**: a hand-tuned 32–63px recipe carried the web while the 64–127px one above it had dropped it, so a 64px icon rendered with visibly *less* of the mark than the 48px one beside it. That was caught by looking at a contact sheet, which is not a mechanism either. Deriving from a floor makes the mistake unwriteable.

The corollary: **every raster is rendered from a source authored at its own size.** A 32px icon is not a downscale of the 1024px one, and a 16px ICO frame is not a downscale of the 32px tray PNG.

### The tray reads the *system* theme, not the app's

`SystemUsesLightTheme`, from `HKCU\...\Themes\Personalize`, and not `AppsUseLightTheme` and not `config.json`'s `theme`. Windows lets those disagree — "Choose your mode: Custom" is supported — and the notification area follows the system one. `config.json`'s `theme` is doubly wrong here: it is a claim about *this Vault's UI*, and a tray glyph is a claim about *this machine's shell*, which is the same distinction ADR-0026 draws for launch-at-startup.

The swap is a thread blocked on `RegNotifyChangeKeyValue`, not a timer. Since v0.19.7 this process is long-lived by design, so a poll would burn a wakeup every interval for the whole time the machine is on, to catch an event that happens a handful of times in a machine's life.

### Amended v0.24.13 — a bare mark is not the plated mark

The plate was applied to every desktop raster, including the one Windows draws in the
**titlebar**. That was wrong, and it took looking at it to see why: the plate is right
wherever the icon is an object among other objects — a Start tile, a launcher, a
downloads folder — and wrong in the app's own chrome, where a near-black rounded square
16px tall on a `#f9f9f9` titlebar reads as a hole punched in the window frame.

So the **window icon is a separate asset from the app icon**. `icons/window-icon.png`
is plateless; `icon.ico` keeps its plate. Windows uses the window icon for the titlebar,
the taskbar button while the app runs, and Alt-Tab; everything else uses the bundle.
Tauri v2's `WindowConfig` has no `icon` field, so it is set from Rust
(`tray::apply_window_icon`, called before `win.show()` — swapping it after is a visible
flicker on a cold start).

That forces a **second gradient ramp**, `MARK_GRADIENT_BARE`, and the reason is worth
stating because it looks like duplication. `MARK_GRADIENT` runs from near-white down to
a mid tan, which is only legible because every stop has `#111111` under it. Put that
same ramp on transparency and its light half is gone — on a light titlebar the top-left
third of the mark simply is not drawn. The bare ramp is the same hues shifted down so
the lightest stop still reads on near-white and the darkest still reads on near-black.
Same metal under a different light; not a second brand colour.

It is one **fixed** asset rather than a theme-swapped pair like the tray, because a
single image serves both the titlebar (which follows the *app* theme) and the taskbar
button (which follows the *system* theme), and Windows lets those disagree.

The Android launcher is untouched: an adaptive icon's background layer is mandatory and
a transparent one renders as a solid square anyway, so there is nothing to remove.

## Consequences

- **The `MARK_DP` / `0.4507` hazard is closed by construction.** Both are emitted from `MARK_DP` and `MARK_DP / BOX.h`. The three renderings still exist; they can no longer disagree about the shape.
- **`packages/shared/src/mark.ts` is generated and exported from the package index**, so `tesseract-mark.tsx` holds no path data. A future desktop consumer gets the same seam for free.
- **The splash is byte-identical.** The generated drawables reproduce the committed v0.24.6 geometry, transform, stroke widths and colours exactly; only the header comment differs. This ADR does not reopen v0.24.5/v0.24.6 — see `apps/mobile/CLAUDE.md` for why that design is settled.
- **`tauri`'s `image-png` feature is now on**, because `Image::from_bytes` needs a PNG decoder. It is enabled for the tray and nothing else; `commands/attachments.rs::decode_rgba` stays on the `image` crate, whose format coverage is wider.
- **`@resvg/resvg-js` is a new devDependency**, in its own `brand` workspace so a native addon does not land in either app's tree. It is a build-time dependency; neither shipped binary contains it.
- **The Android launcher's layers are re-pointed rather than replaced.** The per-density `mipmap-*/ic_launcher_*.webp` files cannot be regenerated (resvg writes PNG, and a same-named PNG beside a `.webp` is a duplicate resource), so `mipmap-anydpi-v26/ic_launcher{,_round}.xml` now name `@color/iconBackground`, `@drawable/ic_launcher_fg` and `@drawable/ic_launcher_monochrome`. The webps are unreferenced on API 26+ and cannot be deleted, because `android:icon="@mipmap/ic_launcher"` needs a non-v26 fallback — so **on API 24–25 the launcher still shows the green icon**. Tracked in `docs/records/KNOWN_ISSUES.md`; it is Android 7.x only.
- **The launcher foreground is a PNG where the monochrome layer is a vector**, and that asymmetry is deliberate. A vector drawable *can* carry a gradient stroke (`aapt:attr` + `<gradient>`, API 24+), but a stroke gradient a given OEM's renderer declines leaves an invisible icon at runtime with nothing failing at build time. A raster cannot fail that way. The monochrome layer needs no gradient by definition.
- **Nothing here is verified.** Every claim this ADR makes about how something *looks* is settled by `docs/records/user_test.md` § v0.24.12 and `docs/records/mobile_test.md` § v0.24.12, and by nothing else. The Rust tests pin that both tray polarities exist, decode, and differ; the typecheck pins that the generator's interpolations are real values. Neither can see a taskbar.
