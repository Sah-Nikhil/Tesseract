/** v0.44: how wide a text is drawn, measured on a canvas that is never shown. */
export type TextFont = "title" | "ui";

let context: CanvasRenderingContext2D | null | undefined;
const known = new Map<string, number>();

/** Width in em: multiply by the font size. Newsreader changes its shapes with the size, so a name is
 *  measured at the size it is read at. */
export function textEm(text: string, font: TextFont): number {
  const key = font + text;
  const hit = known.get(key);
  if (hit !== undefined) return hit;
  if (context === undefined) context = typeof document === "undefined" ? null : document.createElement("canvas").getContext("2d");
  if (!context) return text.length * 0.5;
  const size = font === "title" ? 21 : 13;
  const family = getComputedStyle(document.documentElement).getPropertyValue(font === "title" ? "--font-title" : "--font-ui");
  context.font = `500 ${size}px ${family}`;
  const em = context.measureText(text).width / size;
  // Before the font has loaded the answer is another font's, so it isn't kept.
  if (document.fonts.check(context.font)) known.set(key, em);
  return em;
}
