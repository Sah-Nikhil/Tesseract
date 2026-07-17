// oklch() -> sRGB hex, hand-rolled (no dep).
//
// Why this exists: the token palette (`tokens.ts`) is authored in oklch, which is
// what desktop's Chromium WebView wants. Mobile needs the same colors as hex —
// not because CSS can't take oklch there (react-native-css@3 compiles it via
// colorjs.io), but because React Native's JS side takes raw color *strings*:
// Ionicons `color`, `shadowColor`, tentap's editor theme. Those can't read a CSS
// variable, so the generator emits hex for mobile and both halves stay in step.
//
// Math is the standard Björn Ottosson OKLab transform:
//   oklch -> oklab (polar to cartesian) -> LMS' -> LMS -> linear sRGB -> gamma.
// Reference: https://bottosson.github.io/posts/oklab/

const OKLCH_RE = /^oklch\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*(?:\/\s*([\d.]+)\s*)?\)$/;

function gamma(c: number): number {
  // Linear sRGB -> sRGB transfer function.
  return c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
}

function toByte(c: number): string {
  // Clamp: an oklch triple can land outside the sRGB gamut, and there is no
  // meaningful hex for a color a phone screen cannot show — clip to the closest
  // channel value, which is what browsers do for out-of-gamut oklch anyway.
  const v = Math.round(Math.min(1, Math.max(0, c)) * 255);
  return v.toString(16).padStart(2, '0');
}

/** Converts an `oklch(L C H)` / `oklch(L C H / A)` string to `#rrggbb` (or
 *  `#rrggbbaa` when alpha < 1 — React Native accepts 8-digit hex). Throws on
 *  anything it can't parse rather than silently emitting a wrong color. */
export function oklchToHex(input: string): string {
  const m = OKLCH_RE.exec(input.trim());
  if (!m) throw new Error(`oklchToHex: not an oklch() color: ${input}`);

  const L = Number(m[1]);
  const C = Number(m[2]);
  const H = Number(m[3]);
  const alpha = m[4] === undefined ? 1 : Number(m[4]);

  const hRad = (H * Math.PI) / 180;
  const a = C * Math.cos(hRad);
  const b = C * Math.sin(hRad);

  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.291485548 * b;

  const l = l_ * l_ * l_;
  const mm = m_ * m_ * m_;
  const s = s_ * s_ * s_;

  const r = gamma(4.0767416621 * l - 3.3077115913 * mm + 0.2309699292 * s);
  const g = gamma(-1.2684380046 * l + 2.6097574011 * mm - 0.3413193965 * s);
  const bl = gamma(-0.0041960863 * l - 0.7034186147 * mm + 1.707614701 * s);

  const hex = `#${toByte(r)}${toByte(g)}${toByte(bl)}`;
  return alpha >= 1 ? hex : `${hex}${toByte(alpha)}`;
}

const EMBEDDED_OKLCH_RE = /oklch\([^)]*\)/g;

/** Rewrites every `oklch(...)` inside a value to hex, leaving the rest alone.
 *  Handles both a bare color (`oklch(1 0 0)`) and one embedded in a shorthand
 *  (`--shadow-sm: 0 1px 3px oklch(0 0 0 / 0.1)`), which is why this is a global
 *  replace rather than a whole-string parse. Non-oklch notations the palette
 *  states directly (plain hex, `rgba(...)`, `transparent`) pass through. */
export function toHex(value: string): string {
  return value.replace(EMBEDDED_OKLCH_RE, (match) => oklchToHex(match));
}
