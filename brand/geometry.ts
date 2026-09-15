// The Tesseract mark, in one place.
//
// A tesseract projected onto the plane: an outer hexagon, a middle cube, an inner
// cube, and the fine web of projected edges that connects the three. Before this
// file the same path data lived in seven places — four SVGs under
// `packages/shared/assets/`, two Android vector drawables (each committed twice,
// once under `apps/mobile/assets/splash/` and once under `android/.../res/`), and
// `apps/mobile/src/components/ui/tesseract-mark.tsx`. Every one of them carried a
// comment saying the others had to change with it. This is that comment, enforced.
//
// Nothing here is a colour. Colour comes from `packages/shared/src/tokens.ts`,
// which is the palette for both apps (ADR-0017) and stays the only place a hex
// value is authored. That is the one deliberate difference from takyon's
// `brand/tokens.json`, whose palette is not locked yet and has nowhere else to be.

/** The tesseract's projected edges. Deliberately near-invisible at full size; it
 *  is what stops the mark reading as a plain hexagon with a cube in it. */
export const WEB =
  'M-148.49,-85.73 L-83.16,-48.01 M0,-171.46 L0,-96.02 M148.49,-85.73 L83.16,-48.01 M148.49,85.73 L83.16,48.01 M0,171.46 L0,96.02 M-148.49,85.73 L-83.16,48.01 M-148.49,-85.73 L0,-96.02 M0,-171.46 L-83.16,-48.01 M0,-171.46 L83.16,-48.01 M148.49,-85.73 L0,-96.02 M148.49,-85.73 L83.16,48.01 M148.49,85.73 L83.16,-48.01 M148.49,85.73 L0,96.02 M0,171.46 L83.16,48.01 M0,171.46 L-83.16,48.01 M-148.49,85.73 L0,96.02 M-148.49,85.73 L-83.16,-48.01 M-148.49,-85.73 L-83.16,48.01 M0,-96.02 L0,-46.3 M0,96.02 L0,46.3 M83.16,48.01 L40.09,23.15 M-83.16,48.01 L-40.09,23.15';

/** The outer hexagon. Its vertices are the extremes of the whole mark. */
export const OUTER =
  'M-148.49,-85.73 L0,-171.46 M0,-171.46 L148.49,-85.73 M148.49,-85.73 L148.49,85.73 M148.49,85.73 L0,171.46 M0,171.46 L-148.49,85.73 M-148.49,85.73 L-148.49,-85.73';

export const MIDDLE =
  'M-83.16,-48.01 L0,-96.02 M0,-96.02 L83.16,-48.01 M83.16,-48.01 L83.16,48.01 M83.16,48.01 L0,96.02 M0,96.02 L-83.16,48.01 M-83.16,48.01 L-83.16,-48.01 M0,0 L-83.16,-48.01 M0,0 L83.16,-48.01 M0,0 L0,96.02';

export const INNER =
  'M-40.09,-23.15 L0,-46.3 M0,-46.3 L40.09,-23.15 M40.09,-23.15 L40.09,23.15 M40.09,23.15 L0,46.3 M0,46.3 L-40.09,23.15 M-40.09,23.15 L-40.09,-23.15 M0,0 L-40.09,-23.15 M0,0 L40.09,-23.15 M0,0 L0,46.3';

/**
 * The mark's own bounding box, in author units: the hexagon's extreme vertices
 * (±148.49 x, ±171.46 y) plus half of the widest stroke (12 / 2). Rounded out to
 * a half unit, which is the form every existing file already spells.
 *
 * `H` is the number the splash contract is written in — see `MARK_DP` in
 * `apps/mobile/src/components/ui/tesseract-mark.tsx` and the `0.4507` group scale
 * in the Android drawables, both of which are 160 / 355.
 */
export const BOX = { x: -154.5, y: -177.5, w: 309, h: 355 } as const;

/** Stroke widths as authored, in author units. Every tier starts from these; what
 *  a small tier changes is the FLOOR they are held above, never the ratios. */
export const AUTHORED = { web: 2.2, outer: 12, middle: 9, inner: 4 } as const;

/**
 * The floor each layer is held above, in **device pixels**.
 *
 * This is the whole of the optical-sizing rule and it is expressed in the only
 * unit that means anything: a renderer handed a stroke narrower than a pixel does
 * not draw it thin, it draws it *faded* — spread over a whole pixel at partial
 * coverage. So a web at 0.2px is not a faint detail, it is grey haze lying on top
 * of the shapes that carry the identity, and an inner cube at 0.6px closes the
 * middle cube's face into a blob. Holding each layer at its floor keeps the mark
 * drawn rather than smeared, and keeps the shapes distinguishable from each other:
 * outer reads heaviest, web lightest, at every size.
 *
 * The four numbers are a judgement made off a rendered contact sheet at 16/32/48,
 * not a measurement. `docs/records/user_test.md` is what settles them on a real taskbar.
 */
export const MIN_PX = { web: 0.9, inner: 1.1, middle: 1.5, outer: 2.0 } as const;

/**
 * A tier decides two things and nothing else: how much of the canvas the mark
 * takes, and which layers exist at all. Widths are derived — see `strokes`.
 *
 * `web: false` / `inner: false` means the layer is omitted rather than drawn at
 * its floor. Below about 32px the mark is twelve pixels tall, and four nested
 * shapes at a pixel and a half each is not a detailed mark, it is a filled
 * hexagon.
 */
export interface Tier {
  /** Fraction of the canvas the mark's HEIGHT occupies. Small icons need more of
   *  their canvas — there is less room for the shape to be recognised in. */
  fill: number;
  web: boolean;
  inner: boolean;
}

/** ≥128px, and every vector consumed at an unknown size. The whole mark. */
export const DETAIL: Tier = { fill: 0.62, web: true, inner: true };

/** 32–127px — the favicon, the tiles, the mid ICO frames. Still the whole mark;
 *  the floors do the work, so nothing is dropped where it can still be drawn. */
export const SMALL: Tier = { fill: 0.7, web: true, inner: true };

/** Under 32px — the tray, the 16px ICO frame. Outer and middle only. */
export const TINY: Tier = { fill: 0.76, web: false, inner: false };

/**
 * Which tier a rendered pixel size gets. Only ONE threshold matters (32px, where
 * layers start being dropped); 128 exists so a large icon keeps its authored
 * proportions instead of the roomier small-size framing.
 */
export function tierFor(px: number): Tier {
  if (px >= 128) return DETAIL;
  if (px >= 32) return SMALL;
  return TINY;
}

/**
 * The stroke widths to draw a tier with, given how many device pixels one author
 * unit will occupy.
 *
 * `scale` omitted means "rendered at an unknown size" — a vector consumed by a
 * browser or by Android, where there is no pixel count to floor against — and the
 * authored widths are used as-is.
 *
 * **The floors are the reason this is a function and not four tables.** Fixed
 * per-tier constants were the first cut and they were not monotonic: a
 * hand-tuned 32-63px recipe carried the web while the 64-127px one above it had
 * dropped it, so the 64px icon rendered with visibly LESS of the mark than the
 * 48px one beside it. Deriving from a floor makes that impossible to write.
 */
export function strokes(tier: Tier, scale?: number): {
  web: number | null;
  outer: number;
  middle: number;
  inner: number | null;
} {
  const at = (authored: number, floorPx: number) =>
    scale === undefined ? authored : Math.max(authored, floorPx / scale);
  return {
    web: tier.web ? at(AUTHORED.web, MIN_PX.web) : null,
    outer: at(AUTHORED.outer, MIN_PX.outer),
    middle: at(AUTHORED.middle, MIN_PX.middle),
    inner: tier.inner ? at(AUTHORED.inner, MIN_PX.inner) : null,
  };
}

/** Device pixels per author unit, for a mark drawn at `fill` of a `canvas`-px square. */
export const scaleFor = (canvas: number, fill: number) => (canvas * fill) / BOX.h;

/** Opacity of the web layer wherever it is drawn. */
export const WEB_ALPHA = 0.9;

const round = (n: number) => Number(n.toFixed(4));

/**
 * Transform that centres the mark on a `canvas`×`canvas` square with its HEIGHT
 * at `fill` of the canvas. Height, not width: the mark is portrait (309 × 355), so
 * fitting by width would push the hexagon's points past the edges.
 */
export function fit(canvas: number, fill: number): string {
  const scale = (canvas * fill) / BOX.h;
  const tx = canvas / 2 - (BOX.x + BOX.w / 2) * scale;
  const ty = canvas / 2 - (BOX.y + BOX.h / 2) * scale;
  return `translate(${round(tx)},${round(ty)}) scale(${round(scale)})`;
}

/** The mark's layers as `<path>` elements, in draw order.
 *
 *  `scale` is device pixels per author unit; omit it for a vector whose render
 *  size is not known here (see `strokes`). */
export function layers(tier: Tier, colour: string, scale?: number): string[] {
  const w = strokes(tier, scale);
  const stroke = (d: string, width: number, alpha?: number) =>
    `<path d="${d}" fill="none" stroke="${colour}" stroke-width="${round(width)}"` +
    (alpha === undefined ? '' : ` stroke-opacity="${alpha}"`) +
    ' stroke-linecap="round" stroke-linejoin="round"/>';

  const out: string[] = [];
  if (w.web !== null) out.push(stroke(WEB, w.web, WEB_ALPHA));
  out.push(stroke(OUTER, w.outer));
  out.push(stroke(MIDDLE, w.middle));
  if (w.inner !== null) out.push(stroke(INNER, w.inner));
  return out;
}
