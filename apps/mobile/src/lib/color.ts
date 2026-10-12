// Pure color helpers for the places a token has to be used at a different opacity
// than the palette states it (a glow ramp, a translucent fill over a blur).
//
// This is NOT a licence to invent colors in components. The rule from ADR-0017
// still holds — the hue always comes from `useTokens()`. What lives here is only
// the arithmetic for varying *alpha* on a token you already read, which is a
// composition decision rather than a palette one.
//
// A pure seam on purpose: `packages/shared`'s `toHex` can emit either `#rrggbb`
// or `#rrggbbaa` (an alpha token like `overlay` or `hairline-top` is the second
// form), so naive string concatenation silently produces a 10-character garbage
// color for half the palette. That bug is invisible on screen — RN renders an
// unparseable color as transparent — which is exactly the kind of thing that
// belongs in a test rather than in a component.

const HEX_RE = /^#([0-9a-fA-F]{6})([0-9a-fA-F]{2})?$/;

/**
 * Returns `hex` at `alpha` (0-1), replacing any alpha the token already carried.
 *
 * Throws on anything it can't parse rather than returning a wrong color — a
 * silently-transparent surface is far harder to find than a crash at startup.
 */
export function withAlpha(hex: string, alpha: number): string {
  const m = HEX_RE.exec(hex.trim());
  if (!m) throw new Error(`withAlpha: not a 6- or 8-digit hex color: ${hex}`);

  const clamped = Math.min(1, Math.max(0, alpha));
  const byte = Math.round(clamped * 255)
    .toString(16)
    .padStart(2, '0');

  return `#${m[1]}${byte}`;
}

/**
 * Multiplies whatever alpha the token already has by `factor`.
 *
 * For ramping a token that is *already* translucent — `hairline-top` is cream at
 * 10%, and a place wanting it at half strength means 5%, not 50%. Passing it
 * through `withAlpha(t, 0.5)` would instead brighten it fivefold, which is the
 * mistake this exists to make unavailable.
 */
export function scaleAlpha(hex: string, factor: number): string {
  const m = HEX_RE.exec(hex.trim());
  if (!m) throw new Error(`scaleAlpha: not a 6- or 8-digit hex color: ${hex}`);

  const current = m[2] === undefined ? 1 : parseInt(m[2], 16) / 255;
  return withAlpha(`#${m[1]}`, current * factor);
}

/**
 * A soft glow centred on the view, as a `boxShadow` string: `hex` at `alpha`,
 * blurred over `blur` px.
 *
 * v0.30.10: every glow here used to be iOS's `shadow*` props plus `elevation`. On
 * Android only `elevation` draws, and it casts from the view's *outline*, which
 * stayed a rectangle on the phone: the Send disc showed a pale square even after
 * v0.30.4 gave it a numeric radius. RN draws `boxShadow` itself, from the border
 * radius the view has when it draws, so a round view glows round.
 *
 * `blur` is a CSS blur radius (twice the Gaussian's sigma). An iOS `shadowRadius`
 * of r looks about like a `blur` of 2r.
 */
export function glow(hex: string, alpha: number, blur: number): string {
  return `0 0 ${blur}px ${withAlpha(hex, alpha)}`;
}

/**
 * A soft shadow cast `offsetY` px below the view, as a `boxShadow` string, for the
 * places that were a drop shadow rather than a glow (a floating `Surface`, the
 * segmented control's indicator).
 *
 * v0.31.32: like `glow`, and for the same reason, never `elevation`. Unlike `glow`
 * it *scales* the token's own alpha by `factor` instead of replacing it: the colour
 * here is `hairline-bottom` (black at 10% in light, 40% in dark), and the shadow was
 * meant to stay fainter in light. iOS's old `shadowOpacity` multiplied the colour's
 * alpha the same way. A 6-digit token counts as opaque, so `factor` is then the alpha.
 *
 * `blur` follows `glow`: twice the old iOS `shadowRadius`.
 */
export function castShadow(hex: string, factor: number, blur: number, offsetY: number): string {
  return `0 ${offsetY}px ${blur}px ${scaleAlpha(hex, factor)}`;
}
