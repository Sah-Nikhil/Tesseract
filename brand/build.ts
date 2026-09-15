#!/usr/bin/env bun
// Emits every icon in the repo from brand/geometry.ts + packages/shared/src/tokens.ts.
//
//   bun run brand          regenerate everything
//   bun run brand:check    fail if anything is stale (no writes) — for CI/pre-release
//
// Nothing this script writes may be hand-edited. Change the geometry or the
// palette and re-run; `brand/README.md` has the surface map and the reasoning.
//
// Two things it deliberately does NOT do. It does not run `tauri icon`, which
// overwrites the whole `icons/` directory with Tauri's default artwork and drops
// the tray pair. And it does not own colour: the palette is
// `packages/shared/src/tokens.ts` for both apps (ADR-0017), so this reads from
// there rather than carrying takyon's `tokens.json`.

import { join } from 'node:path';
import { Resvg } from '@resvg/resvg-js';
import { DARK, LIGHT, MARK_GRADIENT, MARK_GRADIENT_BARE } from '../packages/shared/src/tokens';
import { toHex } from '../packages/shared/src/oklch';
import {
  AUTHORED,
  BOX,
  DETAIL,
  INNER,
  MIDDLE,
  OUTER,
  SMALL,
  TINY,
  WEB,
  WEB_ALPHA,
  fit,
  layers,
  scaleFor,
  strokes,
  tierFor,
  type Tier,
} from './geometry';

// ------------------------------------------------------------------- palette

/** The plate, and the glyph that sits on it. The app icon is ONE fixed image per
 *  surface — a taskbar button and a launcher tile cannot follow a theme — so it
 *  takes the dark frame: near-black ground, warm cream mark. That is the splash
 *  the phone already shows, and a cream glyph survives a light taskbar where the
 *  light theme's brown does not. The green `#7C9082` this replaced was in no
 *  palette at all. */
const PLATE = toHex(DARK.background); //  #111111
const GLYPH = toHex(DARK.primary); //     #ffe0c2
/** The light theme's mark colour. Used by the light splash drawable and by the
 *  tray glyph that goes on a LIGHT taskbar. */
const GLYPH_LIGHT = toHex(LIGHT.primary); // #644a40

/**
 * The icon's metallic treatment, from `tokens.ts`'s `MARK_GRADIENT`.
 *
 * The plate is where the mark gets to be an object with a light falling on it;
 * everywhere the mark is a *functional* glyph it stays flat. Three surfaces refuse
 * the gradient for format reasons rather than taste ones and each says so at its
 * target below: the tray (one flat colour, no plate to light), the Android
 * monochrome layer (a stencil whose colour the wallpaper palette replaces), and the
 * splash drawables (which must equal `tokens.primary`, because `splash.tsx` redraws
 * the identical mark in flat `useTokens().primary` one frame later).
 */
/** A gradient ramp, structurally. Deliberately NOT `typeof MARK_GRADIENT`: those
 *  objects are `as const`, so their stop colours are string *literal* types and the
 *  second ramp is not assignable to the first. */
interface Ramp {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  stops: readonly { readonly offset: number; readonly color: string }[];
}

function gradientDef(id: string, ramp: Ramp): string {
  return [
    `<defs>`,
    `  <linearGradient id="${id}" gradientUnits="userSpaceOnUse"`,
    `      x1="${ramp.x1}" y1="${ramp.y1}" x2="${ramp.x2}" y2="${ramp.y2}">`,
    ...ramp.stops.map((s) => `    <stop offset="${s.offset}" stop-color="${s.color}"/>`),
    `  </linearGradient>`,
    `</defs>`,
  ].join('\n  ');
}

/** On the plate. Runs near-white to mid-tan, which only works because every stop
 *  has a near-black ground under it. */
const GRADIENT_ID = 'markMetal';
const GRADIENT_PAINT = `url(#${GRADIENT_ID})`;

/** On transparency. The same hues shifted down, so the lightest stop still reads on
 *  a near-white titlebar and the darkest still reads on a dark taskbar. See
 *  `MARK_GRADIENT_BARE` for why this is a second ramp and not a second colour. */
const BARE_ID = 'markMetalBare';
const BARE_PAINT = `url(#${BARE_ID})`;

const DEFS: Record<string, string> = {
  [GRADIENT_PAINT]: gradientDef(GRADIENT_ID, MARK_GRADIENT),
  [BARE_PAINT]: gradientDef(BARE_ID, MARK_GRADIENT_BARE),
};

/** A gradient painted in `userSpaceOnUse` author units resolves inside whatever
 *  transform its geometry sits in, so the `<defs>` block is emitted alongside the
 *  mark's own `<g>` and needs no per-canvas rescaling. */
const defsFor = (paint: string) => (DEFS[paint] ? [DEFS[paint]] : []);

/** Corner radius of the desktop plate, as a fraction of its width. Desktop only:
 *  Windows does not mask an icon, so the plate has to round itself. Android and
 *  the app stores mask their own, and a pre-rounded square inside a rounded mask
 *  reads as a double bevel. */
const PLATE_RADIUS = 0.18;

/** Height of the mark on the splash, in dp, and the number the whole native-to-JS
 *  hand-off rests on. `MARK_DP` in `tesseract-mark.tsx` is generated from this and
 *  the Android drawables' group scale is `MARK_DP / BOX.h`, so the two can no
 *  longer disagree — which they could, silently, until this file existed. */
const MARK_DP = 160;
/** The canvas Android 12's splash API hands a `windowSplashScreenAnimatedIcon`,
 *  and what expo-splash-screen's plugin composes onto. */
const SPLASH_CANVAS = 288;

/** Fraction of an adaptive icon's 108dp canvas the foreground mark occupies.
 *  Android's safe zone is a 66dp circle, i.e. 0.611 of the canvas; the mark is
 *  portrait and pointed at top and bottom, so it sits well inside that. */
const ADAPTIVE_FILL = 0.53;
const ADAPTIVE_CANVAS = 108;

// ----------------------------------------------------------------- svg source

const round = (n: number) => Number(n.toFixed(4));

function svgDoc(canvas: number, body: string[]): string {
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${canvas} ${canvas}" ` +
    `width="${canvas}" height="${canvas}">\n  ${body.join('\n  ')}\n</svg>\n`
  );
}

/** The mark alone on transparency, centred on a square canvas. */
function markSvg(canvas: number, colour: string, tier: Tier, fill = tier.fill): string {
  return svgDoc(canvas, [
    ...defsFor(colour),
    `<g transform="${fit(canvas, fill)}">`,
    ...layers(tier, colour, scaleFor(canvas, fill)).map((l) => `  ${l}`),
    `</g>`,
  ]);
}

/** The mark in its OWN bounding box, so the consumer's width is the mark's width
 *  with no padding to guess at. This is the form the docs and `public/mark.svg`
 *  want, and it is what `tesseract-mark.tsx` frames. */
function bareMarkSvg(colour: string, tier: Tier = DETAIL): string {
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${BOX.y} ${BOX.y} ${BOX.h} ${BOX.h}" ` +
    `width="${BOX.h}" height="${BOX.h}">\n  ` +
    [...defsFor(colour), ...layers(tier, colour)].join('\n  ') +
    `\n</svg>\n`
  );
}

/** The mark centred on a coloured plate. */
function platedSvg(
  canvas: number,
  opts: { plate: string; glyph: string; tier?: Tier; radius?: number },
): string {
  const tier = opts.tier ?? tierFor(canvas);
  const r = round(canvas * (opts.radius ?? 0));
  const rect =
    r > 0
      ? `<rect width="${canvas}" height="${canvas}" rx="${r}" ry="${r}" fill="${opts.plate}"/>`
      : `<rect width="${canvas}" height="${canvas}" fill="${opts.plate}"/>`;
  return svgDoc(canvas, [
    ...defsFor(opts.glyph),
    rect,
    `<g transform="${fit(canvas, tier.fill)}">`,
    ...layers(tier, opts.glyph, scaleFor(canvas, tier.fill)).map((l) => `  ${l}`),
    `</g>`,
  ]);
}

/** The mark on transparency in one flat colour, sized for a 16px tray slot. The
 *  fill is deliberately near the full canvas — a notification-area glyph has no
 *  plate to sit on, so its own edges are the icon's edges. */
function traySvg(colour: string, canvas = 32): string {
  return markSvg(canvas, colour, TINY, 0.94);
}

// ------------------------------------------------------------ android vectors

/**
 * An Android vector drawable of the mark.
 *
 * These cannot be the same file as the SVGs: react-native-svg cannot read a vector
 * drawable, and the native splash runs before React exists. That duplication is
 * structural — what this script removes is the duplication of the *path data*.
 */
function vectorDrawable(opts: {
  canvas: number;
  markDp: number;
  colour: string;
  tier: Tier;
  header: string;
}): string {
  const { canvas, markDp, colour, tier } = opts;
  const scale = round(markDp / BOX.h);
  const c = canvas / 2;

  const path = (d: string, width: number, alpha?: number) =>
    [
      `    <path`,
      `        android:strokeColor="${colour}"`,
      `        android:strokeWidth="${width}"`,
      ...(alpha === undefined ? [] : [`        android:strokeAlpha="${alpha}"`]),
      `        android:strokeLineCap="round"`,
      `        android:strokeLineJoin="round"`,
      `        android:pathData="${d}" />`,
    ].join('\n');

  // No pixel scale: a vector drawable is rasterised by Android at whatever density
  // the device has, so there is nothing to floor against and the authored widths
  // are the right answer. The splash draws it at 160dp, where they were designed.
  const w = strokes(tier);
  const paths: string[] = [];
  if (w.web !== null) paths.push(path(WEB, w.web, WEB_ALPHA));
  paths.push(path(OUTER, w.outer));
  paths.push(path(MIDDLE, w.middle));
  if (w.inner !== null) paths.push(path(INNER, w.inner));

  return `${opts.header}
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="${canvas}dp"
    android:height="${canvas}dp"
    android:viewportWidth="${canvas}"
    android:viewportHeight="${canvas}">
  <group
      android:translateX="${c}"
      android:translateY="${c}"
      android:scaleX="${scale}"
      android:scaleY="${scale}">
${paths.join('\n')}
  </group>
</vector>
`;
}

const GENERATED_XML = (what: string, extra: string) => `<!--
  AUTO-GENERATED by \`bun run brand\` — DO NOT EDIT BY HAND.
  Source: brand/geometry.ts (shape) + packages/shared/src/tokens.ts (colour).

  ${what}
${extra}-->`;

const splashHeader = (theme: 'light' | 'dark') =>
  GENERATED_XML(
    `The Tesseract mark as an Android vector drawable — ${theme.toUpperCase()} theme.`,
    `
  Framing is the load-bearing part. The canvas is ${SPLASH_CANVAS}dp because that is the region
  Android 12's splash API hands a \`windowSplashScreenAnimatedIcon\`, and it is what
  \`expo-splash-screen\`'s plugin composes onto. The mark's bounding box is ${BOX.w} x ${BOX.h}
  units, so the group scale of ${round(MARK_DP / BOX.h)} (${MARK_DP} / ${BOX.h}) makes it exactly ${MARK_DP}dp tall,
  centred. \`tesseract-mark.tsx\` frames the identical box into the same ${MARK_DP}dp — that
  equality is the whole reason the hand-off from the native splash to the JS one is
  invisible rather than a jump, and both numbers now come out of one file.

  ${MARK_DP}dp also keeps the mark inside the 192dp circle Android may mask the splash icon
  to. Going bigger risks the edges being clipped on some OEM shells.
`,
  );

// ------------------------------------------------------------ the mark, as TS

/** `packages/shared/src/mark.ts` — the path data as a module, so mobile's
 *  react-native-svg component and the native drawables come out of one file. */
function markModule(): string {
  return `// AUTO-GENERATED by \`bun run brand\` — DO NOT EDIT BY HAND.
// Source of truth: brand/geometry.ts. Regenerate: \`bun run brand\`.
//
// The Tesseract mark as path data. Imported by
// \`apps/mobile/src/components/ui/tesseract-mark.tsx\`; the Android vector drawables
// under \`apps/mobile/assets/splash/\` are emitted from the same source by the same
// script, which is what keeps the native splash and its JS replacement framing the
// identical shape at the identical size.

/** The tesseract's projected edges. Near-invisible by design; it is what stops the
 *  mark reading as a plain hexagon with a cube in it. */
export const MARK_WEB =
  '${WEB}';

export const MARK_OUTER =
  '${OUTER}';

export const MARK_MIDDLE =
  '${MIDDLE}';

export const MARK_INNER =
  '${INNER}';

/** Stroke widths, in author units, as authored. These are what the mark is drawn
 *  with at any size a person actually looks at it — the icon generator floors them
 *  upward for sub-pixel rasters, which is a rasterising concern and never reaches
 *  here. */
export const MARK_STROKE = {
  web: ${AUTHORED.web},
  webAlpha: ${WEB_ALPHA},
  outer: ${AUTHORED.outer},
  middle: ${AUTHORED.middle},
  inner: ${AUTHORED.inner},
} as const;

/** The mark's own bounding box: the hexagon's extreme vertices plus half the
 *  widest stroke. A viewBox of \`\${MARK_BOX.y} \${MARK_BOX.y} \${MARK_BOX.h} \${MARK_BOX.h}\`
 *  makes a rendered height equal to the requested size, with no padding. */
export const MARK_BOX = { x: ${BOX.x}, y: ${BOX.y}, w: ${BOX.w}, h: ${BOX.h} } as const;

/** Height of the mark on the splash, in dp. The Android drawables scale the same
 *  ${BOX.h}-unit box by \`MARK_DP / MARK_BOX.h\` onto their ${SPLASH_CANVAS}dp canvas; both numbers are
 *  emitted from brand/geometry.ts, so they cannot drift apart. */
export const MARK_DP = ${MARK_DP};
`;
}

// ------------------------------------------------------------------ rendering

function png(source: string, width: number): Buffer {
  return new Resvg(source, { fitTo: { mode: 'width', value: width } }).render().asPng();
}

/**
 * PNG-payload ICO. Vista and later read PNG frames directly, so there is no BMP
 * encoding here. A 256px frame is written as width byte 0, which is what the
 * format uses for "256" in a single byte.
 */
function ico(frames: Array<{ size: number; data: Buffer }>): Buffer {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(frames.length, 4);

  let offset = 6 + frames.length * 16;
  const dir: Buffer[] = [];
  for (const { size, data } of frames) {
    const entry = Buffer.alloc(16);
    entry.writeUInt8(size >= 256 ? 0 : size, 0);
    entry.writeUInt8(size >= 256 ? 0 : size, 1);
    entry.writeUInt8(0, 2); // palette size
    entry.writeUInt8(0, 3); // reserved
    entry.writeUInt16LE(1, 4); // colour planes
    entry.writeUInt16LE(32, 6); // bits per pixel
    entry.writeUInt32LE(data.length, 8);
    entry.writeUInt32LE(offset, 12);
    offset += data.length;
    dir.push(entry);
  }
  return Buffer.concat([header, ...dir, ...frames.map((f) => f.data)]);
}

/** ICNS container. Every type used below accepts a PNG payload on macOS 10.7+. */
function icns(frames: Array<{ type: string; data: Buffer }>): Buffer {
  const chunks: Buffer[] = [];
  for (const { type, data } of frames) {
    const head = Buffer.alloc(8);
    head.write(type, 0, 4, 'ascii');
    head.writeUInt32BE(data.length + 8, 4);
    chunks.push(head, data);
  }
  const body = Buffer.concat(chunks);
  const head = Buffer.alloc(8);
  head.write('icns', 0, 4, 'ascii');
  head.writeUInt32BE(body.length + 8, 4);
  return Buffer.concat([head, body]);
}

/**
 * A plated raster at `size`, rendered from an SVG authored at that size.
 *
 * Per-size sources rather than one big source scaled down: the tier the mark is
 * drawn in depends on how many pixels it will end up occupying, so a 32px icon
 * cannot be a downscale of the 1024px one. That is the whole reason this exists
 * as a build step rather than as one file.
 */
const plateCache = new Map<string, Buffer>();
function appPng(size: number, opts: { radius: number }): Buffer {
  const key = `${size}:${opts.radius}`;
  const hit = plateCache.get(key);
  if (hit) return hit;
  const data = png(
    platedSvg(size, { plate: PLATE, glyph: GRADIENT_PAINT, radius: opts.radius }),
    size,
  );
  plateCache.set(key, data);
  return data;
}

const deskPng = (size: number) => appPng(size, { radius: PLATE_RADIUS });
const flatPng = (size: number) => appPng(size, { radius: 0 });

// -------------------------------------------------------------------- targets

const trayDarkSvg = traySvg(GLYPH); //       light glyph, for a dark taskbar
const trayLightSvg = traySvg(GLYPH_LIGHT); // dark glyph, for a light taskbar

/** Each ICO frame is authored at its own size rather than downscaled from the 32px
 *  one, for the same reason the plated rasters are: the stroke floor is in device
 *  pixels, so a 16px frame rendered from a 32px source is floored for the wrong
 *  canvas and comes out at half the intended weight. */
const trayPng = (colour: string, size: number) => png(traySvg(colour, size), size);

const ICONS = 'apps/desktop/src-tauri/icons';
const PUBLIC = 'apps/desktop/public';
const SHARED = 'packages/shared/assets';
const IMAGES = 'apps/mobile/assets/images';
const SPLASH = 'apps/mobile/assets/splash';
const RES = 'apps/mobile/android/app/src/main/res';

type Target = { path: string; contents: string | Buffer };

const targets: Target[] = [
  // --- brand/svg: docs, README, anything that wants the shape ----------------
  { path: 'brand/svg/mark.svg', contents: bareMarkSvg('currentColor') },
  { path: 'brand/svg/mark-small.svg', contents: bareMarkSvg('currentColor', SMALL) },
  { path: 'brand/svg/mark-tiny.svg', contents: bareMarkSvg('currentColor', TINY) },
  {
    path: 'brand/svg/app-icon.svg',
    contents: platedSvg(1024, {
      plate: PLATE,
      glyph: GRADIENT_PAINT,
      tier: DETAIL,
      radius: PLATE_RADIUS,
    }),
  },
  { path: 'brand/svg/tray-dark.svg', contents: trayDarkSvg },
  { path: 'brand/svg/tray-light.svg', contents: trayLightSvg },

  // --- packages/shared/assets: the names the rest of the repo cites ----------
  { path: `${SHARED}/logo-3cube-mono.svg`, contents: bareMarkSvg('currentColor') },
  { path: `${SHARED}/logo-3cube.svg`, contents: bareMarkSvg(GRADIENT_PAINT) },
  {
    path: `${SHARED}/logo-3cube-bg.svg`,
    contents: platedSvg(1024, { plate: PLATE, glyph: GRADIENT_PAINT, tier: DETAIL }),
  },
  {
    path: `${SHARED}/logo-3cube-foreground.svg`,
    contents: markSvg(1024, GRADIENT_PAINT, DETAIL, ADAPTIVE_FILL),
  },
  { path: 'packages/shared/src/mark.ts', contents: markModule() },

  // --- desktop: the Tauri bundle set ----------------------------------------
  // Names are fixed — tauri.conf.json's bundle.icon array refers to them by
  // exactly these paths.
  { path: `${ICONS}/32x32.png`, contents: deskPng(32) },
  { path: `${ICONS}/64x64.png`, contents: deskPng(64) },
  { path: `${ICONS}/128x128.png`, contents: deskPng(128) },
  { path: `${ICONS}/128x128@2x.png`, contents: deskPng(256) },
  { path: `${ICONS}/icon.png`, contents: deskPng(1024) },
  ...[30, 44, 71, 89, 107, 142, 150, 284, 310].map((size) => ({
    path: `${ICONS}/Square${size}x${size}Logo.png`,
    contents: deskPng(size),
  })),
  { path: `${ICONS}/StoreLogo.png`, contents: deskPng(50) },
  {
    path: `${ICONS}/icon.ico`,
    contents: ico([16, 24, 32, 48, 64, 128, 256].map((size) => ({ size, data: deskPng(size) }))),
  },
  // macOS is not a target yet (ADR-0019 is unsettled), but the seam is cheap to
  // keep filled and tauri.conf.json already lists the file.
  {
    path: `${ICONS}/icon.icns`,
    contents: icns(
      (
        [
          ['ic07', 128],
          ['ic08', 256],
          ['ic09', 512],
          ['ic10', 1024],
          ['ic11', 32],
          ['ic12', 64],
          ['ic13', 256],
          ['ic14', 512],
        ] as const
      ).map(([type, size]) => ({ type, data: deskPng(size) })),
    ),
  },

  // --- desktop: the tray, in both polarities --------------------------------
  // Windows draws the notification area glyph over a taskbar that follows the
  // SYSTEM theme, which the user can set independently of the app theme. A single
  // light glyph disappears the moment someone runs the mixed mode, so `tray.rs`
  // reads the registry and picks. Tauri's Image::from_bytes wants PNG; the .ico
  // pair is there for anything that needs a multi-size handle.
  { path: `${ICONS}/tray-dark.png`, contents: trayPng(GLYPH, 32) },
  { path: `${ICONS}/tray-light.png`, contents: trayPng(GLYPH_LIGHT, 32) },
  {
    path: `${ICONS}/tray-dark.ico`,
    contents: ico([16, 20, 24, 32].map((size) => ({ size, data: trayPng(GLYPH, size) }))),
  },
  {
    path: `${ICONS}/tray-light.ico`,
    contents: ico([16, 20, 24, 32].map((size) => ({ size, data: trayPng(GLYPH_LIGHT, size) }))),
  },

  // --- desktop: the WINDOW icon, which is NOT the app icon -------------------
  // Windows draws this in the titlebar, the taskbar button and Alt-Tab, and it is
  // set from Rust (`lib.rs` -> `tray::apply_window_icon`) because Tauri v2's
  // WindowConfig has no `icon` field. Everything else keeps the plate: the
  // installer, the Explorer icon, the Start tile and the Android launcher.
  //
  // It is plateless because the titlebar is the app's own chrome and a near-black
  // rounded square sitting on a #f9f9f9 titlebar reads as a hole, not an icon. The
  // taskbar button inherits it, which is the same treatment the tray already gets.
  //
  // 32px: the taskbar draws it at 24-32 and the titlebar downsamples it to 16. A
  // 16px-authored source would be upscaled and blurry in the taskbar, which is the
  // larger and more-looked-at of the two.
  {
    path: `${ICONS}/window-icon.png`,
    contents: png(markSvg(32, BARE_PAINT, SMALL, 0.92), 32),
  },

  // --- desktop: what the WebView itself loads --------------------------------
  // `index.html` has always asked for `/icon.png`; there was no `public/` in this
  // app, so that request 404'd for the whole life of the project and the dev
  // server's tab showed Vite's default.
  {
    path: `${PUBLIC}/favicon.svg`,
    contents: platedSvg(64, {
      plate: PLATE,
      glyph: GRADIENT_PAINT,
      tier: SMALL,
      radius: PLATE_RADIUS,
    }),
  },
  {
    path: `${PUBLIC}/favicon.ico`,
    contents: ico([16, 32, 48].map((size) => ({ size, data: deskPng(size) }))),
  },
  { path: `${PUBLIC}/icon.png`, contents: deskPng(256) },
  { path: `${PUBLIC}/mark.svg`, contents: bareMarkSvg('currentColor') },

  // --- mobile: the launcher -------------------------------------------------
  // Square, not rounded: Android masks an adaptive icon itself and the stores mask
  // the square one, so a plate that rounds itself gets bevelled twice.
  { path: `${IMAGES}/icon.png`, contents: flatPng(1024) },
  {
    path: `${IMAGES}/android-icon-background.png`,
    contents: png(
      svgDoc(1024, [`<rect width="1024" height="1024" fill="${PLATE}"/>`]),
      1024,
    ),
  },
  {
    path: `${IMAGES}/android-icon-foreground.png`,
    contents: png(markSvg(1024, GRADIENT_PAINT, DETAIL, ADAPTIVE_FILL), 1024),
  },
  // Android tints the monochrome layer with the user's wallpaper palette, so the
  // colour here is a stencil and only the alpha survives.
  {
    path: `${IMAGES}/android-icon-monochrome.png`,
    contents: png(markSvg(1024, '#000000', DETAIL, ADAPTIVE_FILL), 1024),
  },
  { path: `${IMAGES}/favicon.png`, contents: deskPng(48) },

  // --- mobile: the splash ---------------------------------------------------
  // Committed twice on purpose: `assets/splash/` is what app.config.ts's
  // expo-splash-screen entry points at, so a future `prebuild --clean` reproduces
  // this instead of restoring Expo's white placeholder; `res/` is what the
  // committed, hand-patched android/ project actually builds. Generating both is
  // what stops them drifting (docs/ops/git-release.md's Gotchas).
  ...(
    [
      ['light', GLYPH_LIGHT, `${SPLASH}/splashscreen_logo.xml`, `${RES}/drawable/splashscreen_logo.xml`],
      ['dark', GLYPH, `${SPLASH}/splashscreen_logo_night.xml`, `${RES}/drawable-night/splashscreen_logo.xml`],
    ] as const
  ).flatMap(([theme, colour, assetPath, resPath]) => {
    const contents = vectorDrawable({
      canvas: SPLASH_CANVAS,
      markDp: MARK_DP,
      colour,
      tier: DETAIL,
      header: splashHeader(theme),
    });
    return [
      { path: assetPath, contents },
      { path: resPath, contents },
    ];
  }),

  // --- mobile: the adaptive launcher layers ---------------------------------
  // The committed android/ project referenced per-density webp bitmaps that
  // `expo prebuild` had baked the old green into, and those cannot be regenerated
  // here (resvg writes PNG, and a same-named PNG beside a .webp is a duplicate
  // resource). So the layers are re-pointed instead, in `mipmap-anydpi-v26/
  // ic_launcher{,_round}.xml`: the background becomes `@color/iconBackground`, and
  // these two become the foreground and monochrome. The stale webps stay on disk
  // because `android:icon="@mipmap/ic_launcher"` still needs a non-v26 fallback to
  // resolve against — see brand/README.md for what that means on API 24-25.
  //
  // The foreground is a PNG and the monochrome is a vector, on purpose. A vector
  // drawable *can* carry a gradient stroke (`aapt:attr` + `<gradient>`, API 24+),
  // but a stroke gradient that a given OEM's renderer declines leaves an invisible
  // icon at runtime with nothing failing at build time — the exact silent-breakage
  // shape this repo keeps getting bitten by. A raster cannot fail that way.
  // 432px is Asset Studio's own xxxhdpi foreground size; Android downsamples it for
  // every lower density.
  {
    path: `${RES}/drawable-xxxhdpi/ic_launcher_fg.png`,
    contents: png(markSvg(432, GRADIENT_PAINT, DETAIL, ADAPTIVE_FILL), 432),
  },
  {
    path: `${RES}/drawable/ic_launcher_monochrome.xml`,
    contents: vectorDrawable({
      canvas: ADAPTIVE_CANVAS,
      markDp: ADAPTIVE_CANVAS * ADAPTIVE_FILL,
      colour: '#000000',
      tier: DETAIL,
      header: GENERATED_XML(
        'The adaptive launcher icon\'s MONOCHROME layer (Android 13 themed icons).',
        `
  The colour is a stencil: Android tints this layer from the user's wallpaper
  palette and only the alpha survives. It must stay the same shape and the same
  framing as \`drawable-xxxhdpi/ic_launcher_fg.png\`, or a themed icon and an
  untinted one are two different logos on the same launcher.
`,
      ),
    }),
  },
];

// ---------------------------------------------------------------------- write

// Every path above is repo-relative and is resolved against the repo root, not
// the process's cwd — `bun run --cwd brand build` runs this from inside `brand/`,
// so a bare relative path writes a shadow copy of the whole tree in there.
const REPO = join(import.meta.dir, '..');

const check = process.argv.includes('--check');
let stale = 0;
let wrote = 0;

for (const { path: rel, contents } of targets) {
  const path = join(REPO, rel);
  const file = Bun.file(path);
  const exists = await file.exists();
  let same = false;
  if (exists) {
    if (typeof contents === 'string') {
      same = (await file.text()) === contents;
    } else {
      same = Buffer.from(await file.arrayBuffer()).equals(contents);
    }
  }

  if (same) continue;
  if (check) {
    console.error(`  STALE ${rel}`);
    stale++;
    continue;
  }
  await Bun.write(path, contents);
  console.log(`  wrote ${rel}`);
  wrote++;
}

if (check) {
  if (stale > 0) {
    console.error(`\n${stale} brand asset(s) out of date — run \`bun run brand\` and commit the result.`);
    process.exit(1);
  }
  console.log(`  ok    ${targets.length} brand assets up to date`);
} else {
  console.log(`\n${wrote} written, ${targets.length - wrote} already current.`);
}
