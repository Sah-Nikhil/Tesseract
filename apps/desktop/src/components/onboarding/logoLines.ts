import { grown, LOGO_LINES } from "@tesseract/shared";

// v0.46: the table of lines moved to `packages/shared/src/logo-lines.ts`, because the phone's onboarding
// draws the same logo. What is left here is the desktop's way of drawing it.
export { clamp01, CUBE_RADIUS, grown, LOGO_LINES, smooth, TWO_CUBES } from "@tesseract/shared";

/** Shows the logo at `p` on lines drawn by `LogoLines`. Straight to the DOM: it runs every frame. */
export function drawLogo(g: SVGGElement, p: number): void {
  LOGO_LINES.forEach((l, i) => {
    const el = g.children[i] as SVGLineElement;
    const t = grown(l, p);
    el.setAttribute("x2", String(l.x1 + (l.x2 - l.x1) * t));
    el.setAttribute("y2", String(l.y1 + (l.y2 - l.y1) * t));
    // A line of no length still shows its round cap.
    el.style.visibility = t > 0.002 ? "visible" : "hidden";
  });
}

/** Calls `frame` with the milliseconds since it began, until it returns true. */
export function animate(frame: (ms: number) => boolean): () => void {
  let id = 0;
  let from = -1;
  const step = (now: number) => {
    if (from < 0) from = now;
    if (!frame(now - from)) id = requestAnimationFrame(step);
  };
  id = requestAnimationFrame(step);
  return () => cancelAnimationFrame(id);
}
