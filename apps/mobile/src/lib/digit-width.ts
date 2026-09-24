/**
 * v0.30.3 — a minimum width for a short run of digits, so Android cannot clip the last one.
 *
 * Measured on the test phone (density 375, 2.34 px/dp): "0:03" at 12 px needs 23.472 dp =
 * 55.01 px, and the laid-out box came back 54 px wide. One pixel short, Android wraps the
 * final glyph onto a second line the box has no height for, so the Stream bubble read
 * "0:0". "0:06" is the same width in the font and happened to get 55 px. Which strings
 * lose depends on sub-pixel rounding, so it cannot be fixed by picking a string; it is
 * fixed by never letting the box be narrower than the ink.
 *
 * The numbers are Switzer-Regular's advance widths (units per em 1000), read from
 * `assets/fonts/Switzer-Regular.ttf`: every digit is 576, the colon is 228. Anything else
 * is costed at a digit's width, which over-reserves slightly rather than under.
 */
const SWITZER_ADVANCE: Record<string, number> = { ':': 228 };
const DIGIT_ADVANCE = 576;
/** Room for rounding on both edges, plus a hair for kerning. */
const SLACK_DP = 1.5;

/** Pure: the width, in dp, a Switzer-Regular `text` at `fontSize` needs with no clipping.
 *  `fontScale` is the system font-size setting, which RN applies to `fontSize`. */
export function digitRunMinWidth(text: string, fontSize: number, fontScale = 1): number {
  let units = 0;
  for (const ch of text) units += SWITZER_ADVANCE[ch] ?? DIGIT_ADVANCE;
  return Math.ceil((units / 1000) * fontSize * fontScale + SLACK_DP);
}
