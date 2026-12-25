// THE color source of truth for both apps. Edit this file, run `bun run tokens`,
// and desktop + mobile both pick the change up — nothing else defines a palette.
//
// Consumers, and why there are three:
//   - `apps/desktop/src/styles/tokens.css`  (generated) — oklch, `:root` + `.dark`
//   - `apps/mobile/src/styles/tokens.css`   (generated) — hex, `:root` + a
//     prefers-color-scheme media query (mobile's dark mechanism, see below)
//   - `HEX` below, imported directly by mobile's JS-side colors (Ionicons `color`,
//     `shadowColor`, tentap's editor theme) — React Native can't read a CSS var
//     from JS, so those would otherwise drift out of the system permanently.
//
// The two apps flip to dark differently, which is the whole reason a single .css
// can't be shared verbatim: desktop toggles a `.dark` class on <html>
// (`apps/desktop/src/lib/theme.ts`, config.json is source of truth), mobile relies
// on `@media (prefers-color-scheme: dark)` forced via `Appearance.setColorScheme`
// (`apps/mobile/src/lib/theme-preference.tsx`). The generator emits each app's
// own mechanism from this one palette.
//
// Authored in oklch: desktop's Chromium WebView takes it natively, and
// react-native-css@3 compiles it for mobile's CSS. Mobile's *hex* half exists for
// the JS-side strings above, converted by `oklch.ts` (validated against colorjs.io).

import { toHex } from './oklch';

/** Every token name in the palette. Adding one here forces both themes to define
 *  it — a half-defined token can't reach a generated file. */
export type TokenName = keyof Palette;

export interface Palette {
  // --- shadcn core ---
  background: string;
  foreground: string;
  card: string;
  'card-foreground': string;
  popover: string;
  'popover-foreground': string;
  primary: string;
  'primary-foreground': string;
  secondary: string;
  'secondary-foreground': string;
  muted: string;
  'muted-foreground': string;
  accent: string;
  'accent-foreground': string;
  destructive: string;
  'destructive-foreground': string;
  border: string;
  input: string;
  ring: string;
  'chart-1': string;
  'chart-2': string;
  'chart-3': string;
  'chart-4': string;
  'chart-5': string;
  sidebar: string;
  'sidebar-foreground': string;
  'sidebar-primary': string;
  'sidebar-primary-foreground': string;
  'sidebar-accent': string;
  'sidebar-accent-foreground': string;
  'sidebar-border': string;
  'sidebar-ring': string;

  // --- Tesseract extras ---
  // Not part of shadcn's scheme, but load-bearing in desktop's board.css /
  // editor.css / folders.css / rail.css. Derived to sit on the warm-taupe
  // palette above rather than carried over from the old indigo scheme.
  warn: string;
  success: string;
  /** "In progress", as distinct from `warn` (something needs attention) and
   *  `success` (done). Blue on purpose: it is the one status that means *wait*,
   *  and the warm palette has nothing that reads that way. Added v0.19.3 for
   *  mobile's sync dot; the desktop's first consumer is v0.27's Inbox pill
   *  (`lib/device-link.ts`), which paints the same five states. */
  info: string;
  'accent-subtle': string;
  'accent-text': string;
  'accent-border': string;
  /** A screen's one main action on the phone (v0.35): warmer than `accent-subtle`. */
  'accent-soft': string;
  /** Red text on `danger-subtle` or the ground, where `destructive` misses 4.5:1. */
  'danger-text': string;
  'danger-subtle': string;
  'code-bg': string;
  'code-text': string;
  'board-dot': string;
  /** v0.40.4: a folder's box on the Inbox, a tray sunk below the canvas. */
  'box-fill': string;
  /** v0.40.4: a card on a canvas or in a box. It has to stand clear of `box-fill` and `background`. */
  'canvas-card': string;
  'canvas-card-border': string;
  overlay: string;
  /** Glyph color on a `TYPE_TINTS` circle. Deliberately near-white in BOTH themes:
   *  the tints are mid-dark either way, so this can't be `primary-foreground`
   *  (dark teal in the dark theme) or `foreground` (near-black in light) — both
   *  would sink the icon into its own background in one of the two. */
  'tint-foreground': string;

  // --- Surface system (mobile's visual world, ADR-0036) ---
  // Mobile-only consumers today; they live here rather than in a mobile-local
  // file for the same reason everything else does — a color defined outside this
  // file cannot be regenerated, checked by `tokens:check`, or flipped per theme.
  // Desktop will emit them as unused CSS vars, which is harmless.
  //
  // The premise: on a near-black ground a flat fill reads as a hole, not an
  // object. What makes a dark surface read as physical is that its top edge
  // catches the light and its bottom edge does not — hence two hairlines rather
  // than one `border`. Both apps' `border` token stays what it was; these are a
  // different device, not a replacement.
  /** Card / row-group fill. One step above `background`, warmed very slightly so
   *  it belongs to the same warm light as `primary` rather than reading as a
   *  neutral grey patch on a warm palette. */
  'surface-raised': string;
  /** Composer pill, tab plate, sheets — anything that sits *over* scrolling
   *  content. One step above `surface-raised`, so the two are distinguishable
   *  when a floating element overlaps a card. */
  'surface-floating': string;
  /** The lit top edge of a raised surface. Cream at low alpha in dark (the light
   *  is warm, so the edge it catches is warm); a soft dark line in light, where
   *  a white-on-white top edge would be invisible and the shadow does the work. */
  'hairline-top': string;
  /** The unlit bottom edge. Always a shadow, never a tint. */
  'hairline-bottom': string;
  /** Hue of the single ambient light each screen is lit by (the radial bloom).
   *  Solid on purpose — the falloff ramp is a composition decision owned by
   *  `components/ui/bloom.tsx`, not a palette one, so opacity is not baked in. */
  bloom: string;
  /** What a *glowing element* emits — the tab indicator, the send button, the
   *  sync dot, a focus ring. Distinct from `bloom` (ambient) because in the light
   *  theme nothing actually glows: this degrades to a warm shadow tint there,
   *  while `bloom` stays a pale wash. */
  'glow-primary': string;

  'shadow-sm': string;
  'shadow-md': string;
  'shadow-lg': string;
}

export const LIGHT: Palette = {
  background: 'oklch(0.9860 0.0015 80)',
  foreground: 'oklch(0.2500 0.0040 60)',
  card: 'oklch(1.0000 0 0)',
  'card-foreground': 'oklch(0.2500 0.0040 60)',
  popover: 'oklch(1.0000 0 0)',
  'popover-foreground': 'oklch(0.2500 0.0040 60)',
  primary: 'oklch(0.4341 0.0392 41.9938)',
  'primary-foreground': 'oklch(1.0000 0 0)',
  secondary: 'oklch(0.9520 0.0050 80)',
  'secondary-foreground': 'oklch(0.3300 0.0200 50)',
  muted: 'oklch(0.9620 0.0030 80)',
  'muted-foreground': 'oklch(0.4650 0.0060 60)',
  accent: 'oklch(0.9380 0.0050 80)',
  'accent-foreground': 'oklch(0.2500 0.0040 60)',
  destructive: 'oklch(0.6271 0.1936 33.3390)',
  'destructive-foreground': 'oklch(1.0000 0 0)',
  border: 'oklch(0.9050 0.0035 80)',
  input: 'oklch(0.8750 0.0040 80)',
  ring: 'oklch(0.4341 0.0392 41.9938)',
  'chart-1': 'oklch(0.4341 0.0392 41.9938)',
  'chart-2': 'oklch(0.9200 0.0651 74.3695)',
  'chart-3': 'oklch(0.9310 0 0)',
  'chart-4': 'oklch(0.9367 0.0523 75.5009)',
  'chart-5': 'oklch(0.4338 0.0437 41.6746)',
  sidebar: 'oklch(0.9881 0 0)',
  'sidebar-foreground': 'oklch(0.2645 0 0)',
  'sidebar-primary': 'oklch(0.3250 0 0)',
  'sidebar-primary-foreground': 'oklch(0.9881 0 0)',
  'sidebar-accent': 'oklch(0.9761 0 0)',
  'sidebar-accent-foreground': 'oklch(0.3250 0 0)',
  'sidebar-border': 'oklch(0.9401 0 0)',
  'sidebar-ring': 'oklch(0.7731 0 0)',

  // Extras, derived on the same warm hue family (~42-75) as primary/secondary.
  warn: 'oklch(0.5300 0.1100 65)',
  success: 'oklch(0.5500 0.1100 155)',
  info: 'oklch(0.5500 0.1200 250)', // same L/C band as success, blue hue
  // A pale tan. Was C 0.014 at L 0.942 (#f2ebe2), which on the phone's white folders,
  // captures and active tab read as washed-out grey rather than brown; this keeps it a
  // quiet fill but lets the hue show (2026-12-14).
  'accent-subtle': 'oklch(0.9300 0.0260 70)',
  'accent-text': 'oklch(0.4341 0.0392 41.9938)', // == primary, for text-on-subtle
  'accent-border': 'oklch(0.7600 0.0350 60)',
  'accent-soft': 'oklch(0.9200 0.0651 74.3695)',
  'danger-text': 'oklch(0.4900 0.1700 33)',
  'danger-subtle': 'oklch(0.9500 0.0250 33.3390)',
  'code-bg': 'oklch(0.2000 0 0)', // code blocks stay dark in the light theme
  'code-text': 'oklch(0.9300 0 0)',
  'board-dot': 'oklch(0.8700 0.0040 80)',
  'box-fill': 'oklch(0.9560 0.0035 80)',
  'canvas-card': 'oklch(1.0000 0 0)',
  'canvas-card-border': 'oklch(0.8950 0.0040 80)',
  overlay: 'oklch(0.3000 0.0120 60 / 0.24)',
  'tint-foreground': 'oklch(0.9700 0 0)',

  // Surface system. In light the ground is already near-white, so elevation goes
  // *up* toward pure white and the edge treatment inverts: there is no lit top
  // edge to render (white on white), so both hairlines are soft shadows and the
  // bottom one is simply stronger. This is why the two hairlines are separate
  // tokens rather than one border with an opacity — the relationship between
  // them flips between themes, it doesn't just scale.
  'surface-raised': 'oklch(0.9911 0 0)', // == card; the light theme's card was already right
  'surface-floating': 'oklch(1.0000 0 0)', // pure white floats above a near-white ground
  'hairline-top': 'oklch(0 0 0 / 0.05)',
  'hairline-bottom': 'oklch(0 0 0 / 0.10)',
  bloom: 'oklch(0.9200 0.0651 74.3695)', // == secondary: a pale amber wash, not a glow
  'glow-primary': 'oklch(0.4341 0.0392 41.9938)', // == primary; a warm shadow tint here

  'shadow-sm': '0 1px 2px 0px oklch(0.2500 0.0100 60 / 0.05), 0 1px 3px -1px oklch(0.2500 0.0100 60 / 0.06)',
  'shadow-md': '0 2px 6px -1px oklch(0.2500 0.0100 60 / 0.07), 0 8px 20px -8px oklch(0.2500 0.0100 60 / 0.10)',
  'shadow-lg': '0 4px 10px -2px oklch(0.2500 0.0100 60 / 0.08), 0 16px 40px -12px oklch(0.2500 0.0100 60 / 0.18)',
};

export const DARK: Palette = {
  background: 'oklch(0.1776 0 0)',
  foreground: 'oklch(0.9150 0.0060 80)',
  card: 'oklch(0.2150 0.0025 66)',
  'card-foreground': 'oklch(0.9150 0.0060 80)',
  popover: 'oklch(0.2500 0.0035 66)',
  'popover-foreground': 'oklch(0.9150 0.0060 80)',
  primary: 'oklch(0.9247 0.0524 66.1732)',
  'primary-foreground': 'oklch(0.2050 0.0120 60)',
  secondary: 'oklch(0.2720 0.0060 66)',
  'secondary-foreground': 'oklch(0.8800 0.0200 70)',
  muted: 'oklch(0.2520 0.0030 66)',
  'muted-foreground': 'oklch(0.7100 0.0060 75)',
  accent: 'oklch(0.2650 0.0040 66)',
  'accent-foreground': 'oklch(0.9150 0.0060 80)',
  destructive: 'oklch(0.6271 0.1936 33.3390)',
  'destructive-foreground': 'oklch(1.0000 0 0)',
  border: 'oklch(0.2680 0.0040 66)',
  input: 'oklch(0.3250 0.0040 66)',
  ring: 'oklch(0.9247 0.0524 66.1732)',
  'chart-1': 'oklch(0.9247 0.0524 66.1732)',
  'chart-2': 'oklch(0.3163 0.0190 63.6992)',
  'chart-3': 'oklch(0.2850 0 0)',
  'chart-4': 'oklch(0.3481 0.0219 67.0001)',
  'chart-5': 'oklch(0.9245 0.0533 67.0855)',
  sidebar: 'oklch(0.2103 0.0059 285.8852)',
  'sidebar-foreground': 'oklch(0.9674 0.0013 286.3752)',
  'sidebar-primary': 'oklch(0.4882 0.2172 264.3763)',
  'sidebar-primary-foreground': 'oklch(1.0000 0 0)',
  'sidebar-accent': 'oklch(0.2739 0.0055 286.0326)',
  'sidebar-accent-foreground': 'oklch(0.9674 0.0013 286.3752)',
  'sidebar-border': 'oklch(0.2739 0.0055 286.0326)',
  'sidebar-ring': 'oklch(0.8711 0.0055 286.2860)',

  // Extras — same roles, lifted for a dark ground.
  warn: 'oklch(0.8000 0.1000 75)',
  success: 'oklch(0.7500 0.1300 155)',
  info: 'oklch(0.7500 0.1200 250)',
  'accent-subtle': 'oklch(0.2850 0.0130 66)', // == dark secondary
  'accent-text': 'oklch(0.9247 0.0524 66.1732)', // == dark primary
  'accent-border': 'oklch(0.5200 0.0300 66)',
  'accent-soft': 'oklch(0.3163 0.0190 63.6992)',
  'danger-text': 'oklch(0.7600 0.1300 35)',
  'danger-subtle': 'oklch(0.2700 0.0500 33.3390)',
  'code-bg': 'oklch(0.2134 0 0)',
  'code-text': 'oklch(0.9300 0 0)',
  'board-dot': 'oklch(0.3000 0.0040 66)',
  'box-fill': 'oklch(0.1530 0.0020 66)',
  'canvas-card': 'oklch(0.2430 0.0035 66)',
  'canvas-card-border': 'oklch(0.3130 0.0070 66)',
  overlay: 'oklch(0 0 0 / 0.50)',
  'tint-foreground': 'oklch(0.9700 0 0)', // same as light, on purpose — see the type

  // Surface system, the canonical direction. The two raised steps are only ~0.04
  // L apart: on a #111111 ground that is already a legible step, and going wider
  // turns a card into a grey box floating on black — the exact flat look this
  // replaces. The warmth (C 0.0035-0.0045 at H 66) is deliberately near the
  // threshold of perception; it should never read as "brown", only as "not the
  // same neutral grey as the ground".
  'surface-raised': 'oklch(0.2180 0.0035 66)',
  'surface-floating': 'oklch(0.2480 0.0045 66)',
  // Cream at 10%: the top edge catches the same warm light the bloom casts. A
  // neutral white hairline here is what makes most dark UIs look cold, and it
  // would be the one off-palette color on the screen.
  'hairline-top': 'oklch(0.9247 0.0524 66.1732 / 0.10)',
  'hairline-bottom': 'oklch(0 0 0 / 0.40)',
  bloom: 'oklch(0.9247 0.0524 66.1732)', // == primary: the room's one warm light
  'glow-primary': 'oklch(0.9247 0.0524 66.1732)', // == primary: what a lit element emits

  'shadow-sm': '0 1px 2px 0px oklch(0 0 0 / 0.30), 0 1px 3px -1px oklch(0 0 0 / 0.25)',
  'shadow-md': '0 2px 6px -1px oklch(0 0 0 / 0.35), 0 8px 20px -8px oklch(0 0 0 / 0.45)',
  'shadow-lg': '0 4px 10px -2px oklch(0 0 0 / 0.40), 0 16px 40px -12px oklch(0 0 0 / 0.65)',
};

/** Non-color scalars shared by both apps. Fonts are deliberately NOT here: desktop
 *  bundles Geist woff2 (`--font-ui`/`--font-mono`, no CDN — local-only rule) and
 *  mobile uses platform system fonts, so a shared font stack would be wrong on one
 *  of them. Each app's global.css owns its own font tokens. */
export const RADIUS = '0.5rem';

/** Per-ObjectType accent tints (mobile's Timeline dots). Desktop renders type
 *  icons in `--muted-foreground` and has no equivalent, so this stays a mobile
 *  concern — but it lives here so it's part of the palette you edit, not a hex
 *  literal buried in a screen. Keyed by the fixed ObjectType enum (CONTEXT.md). */
export const TYPE_TINTS: Record<string, string> = {
  note: 'oklch(0.4341 0.0392 41.9938)',
  voice_memo: 'oklch(0.6000 0.0900 55)',
  pdf: 'oklch(0.5800 0.1000 35)',
  image: 'oklch(0.5800 0.0500 240)',
  video: 'oklch(0.5500 0.0800 350)',
  bookmark: 'oklch(0.6000 0.0900 110)',
  website: 'oklch(0.5500 0.0400 180)',
  canvas_drawing: 'oklch(0.5800 0.0500 320)',
  task: 'oklch(0.5800 0.0800 145)',
  project: 'oklch(0.5800 0.0700 85)',
  contact: 'oklch(0.5800 0.0500 240)',
  idea: 'oklch(0.6500 0.1200 85)',
  code_snippet: 'oklch(0.5500 0.0400 180)',
  research_paper: 'oklch(0.5500 0.0700 300)',
  // v0.17: a Custom Canvas card. Deliberately distinct from `canvas_drawing`'s
  // violet — the two are different concepts and sit next to each other on the
  // Inbox. Without an entry here `tintOf` silently falls back to the note tint.
  custom_canvas: 'oklch(0.5600 0.0650 265)',
};

function toHexPalette(p: Palette): Record<string, string> {
  // Keys-and-index rather than `Object.entries`: `Palette` is an interface with no
  // index signature, so `Object.entries` widens its values to `any` and `toHex(v)`
  // was silently taking an untyped argument. Indexing through `keyof Palette` keeps
  // the value typed as `string` the whole way, so a non-string token would now be a
  // typecheck failure rather than something `toHex` discovers at runtime.
  const keys = Object.keys(p) as (keyof Palette)[];
  return Object.fromEntries(keys.map((k) => [k, toHex(p[k])]));
}

/** sRGB hex of every token, per theme — for React Native's JS-side color strings.
 *  `shadow-*` land here as-is (they're box-shadow shorthands, not colors); RN
 *  doesn't consume them from JS, so that's harmless. */
export const HEX = {
  light: toHexPalette(LIGHT) as unknown as Palette,
  dark: toHexPalette(DARK) as unknown as Palette,
};

/** Per-type tints as hex, keyed by ObjectType — mobile's Timeline reads this. */
export const TYPE_TINTS_HEX: Record<string, string> = Object.fromEntries(
  Object.entries(TYPE_TINTS).map(([k, v]) => [k, toHex(v)]),
);

/**
 * The mark's metallic treatment — the ONE gradient in the system, and it belongs
 * to the app icon rather than to any UI.
 *
 * It is here, and not in `Palette`, because a `Palette` entry becomes a CSS custom
 * property in both generated stylesheets and a gradient is not a colour a token can
 * hold. Nothing in either app's UI reads it: the only consumer is
 * `brand/build.ts`, which paints the plated icon rasters and the Android launcher
 * foreground with it.
 *
 * The stops are the palette's own warm range, not a grey ramp. Both apps are lit by
 * a single warm light (ADR-0036) — every surface edge, hairline and bloom is warmed
 * from `primary` — so a cold silver mark would be the one element in the product
 * not lit by that light. The midpoint is `DARK.primary` exactly, which is why the
 * icon and the flat-cream splash read as the same mark.
 *
 * **Three surfaces deliberately do NOT take it, and each for a format reason, not a
 * taste one.** The tray glyph must be a single flat colour — Windows composites it
 * against a taskbar and there is no plate to light. The Android monochrome layer is
 * a stencil whose colour Android replaces with the wallpaper palette, so only its
 * alpha survives. And the splash drawables must equal `tokens.primary`, because
 * `components/splash.tsx` draws the identical mark in flat `useTokens().primary`
 * one frame later and any difference is a visible flash at the hand-off.
 */
export const MARK_GRADIENT = {
  /** Gradient axis in the mark's own author units (see brand/geometry.ts). Runs
   *  top-left to bottom-right, i.e. lit from the same corner as every `Surface`. */
  x1: -160,
  y1: -180,
  x2: 160,
  y2: 180,
  stops: [
    { offset: 0, color: '#fff6ea' },
    { offset: 0.35, color: '#ffe0c2' },
    { offset: 0.65, color: '#d8b696' },
    { offset: 1, color: '#a8836a' },
  ],
} as const;

/**
 * The mark's metallic treatment when there is **no plate under it**.
 *
 * `MARK_GRADIENT` is designed against `#111111`: it runs from near-white down to a
 * mid tan, because everything in it has a near-black ground to sit on. Put that
 * same ramp on transparency and its light half disappears — on the app's own
 * titlebar, which is `#f9f9f9` in the light theme, the top-left third of the mark
 * simply is not there.
 *
 * So a bare mark gets its own ramp: the same warm hue family, shifted down so the
 * lightest stop still reads on a near-white ground and the darkest still reads on
 * a near-black one. It is the same metal under a different light, not a second
 * brand colour — the hues are `MARK_GRADIENT`'s, only the lightness range moves.
 *
 * The one consumer is the **window icon** (`tray.rs`'s `WINDOW_ICON`, set on the
 * main window in `lib.rs`), which is what Windows draws in the titlebar, the
 * taskbar button and Alt-Tab. The installer, the Start tile, the Explorer icon and
 * the Android launcher all keep their plate and therefore keep `MARK_GRADIENT`.
 */
export const MARK_GRADIENT_BARE = {
  x1: -160,
  y1: -180,
  x2: 160,
  y2: 180,
  stops: [
    { offset: 0, color: '#e8c9a8' },
    { offset: 0.35, color: '#d8b696' },
    { offset: 0.65, color: '#a8836a' },
    { offset: 1, color: '#6b4f3d' },
  ],
} as const;
