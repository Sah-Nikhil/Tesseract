/**
 * v0.30.9 (ADR-0047): where the app's tooltip goes. Pure, so `bun test` can reach it;
 * `components/TooltipLayer.tsx` measures the anchor and the bubble and calls this on
 * every frame the tooltip is up, so it follows a canvas that pans underneath it.
 */

export type TipSide = "top" | "bottom" | "left" | "right";

/** A `DOMRect`, or anything shaped like one. */
export type Box = { left: number; top: number; right: number; bottom: number };

export type TipPlacement = {
  /** The bubble's top-left corner, in viewport pixels. */
  x: number;
  y: number;
  /** The side it ended up on, after any flip. */
  side: TipSide;
};

/** Anchor edge to bubble edge. */
export const TIP_GAP = 8;
/** The bubble never comes closer than this to the window edge. */
export const TIP_MARGIN = 8;

const OPPOSITE: Record<TipSide, TipSide> = { top: "bottom", bottom: "top", left: "right", right: "left" };

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(v, Math.max(lo, hi)));

/**
 * `preferred` wins when the bubble fits there, then the opposite side, then whichever of
 * the two has more room. Along the other axis the bubble centres on the anchor and is
 * pushed back inside the window.
 */
export function placeTip(
  anchor: Box,
  size: { width: number; height: number },
  viewport: { width: number; height: number },
  preferred: TipSide,
): TipPlacement {
  const room: Record<TipSide, number> = {
    bottom: viewport.height - TIP_MARGIN - (anchor.bottom + TIP_GAP),
    top: anchor.top - TIP_GAP - TIP_MARGIN,
    right: viewport.width - TIP_MARGIN - (anchor.right + TIP_GAP),
    left: anchor.left - TIP_GAP - TIP_MARGIN,
  };
  const need = (s: TipSide) => (s === "top" || s === "bottom" ? size.height : size.width);
  const other = OPPOSITE[preferred];
  const side =
    room[preferred] >= need(preferred)
      ? preferred
      : room[other] >= need(other)
        ? other
        : room[preferred] >= room[other]
          ? preferred
          : other;

  if (side === "top" || side === "bottom") {
    const cx = (anchor.left + anchor.right) / 2;
    const x = clamp(cx - size.width / 2, TIP_MARGIN, viewport.width - TIP_MARGIN - size.width);
    const y = side === "bottom" ? anchor.bottom + TIP_GAP : anchor.top - TIP_GAP - size.height;
    return { x, y, side };
  }
  const cy = (anchor.top + anchor.bottom) / 2;
  const y = clamp(cy - size.height / 2, TIP_MARGIN, viewport.height - TIP_MARGIN - size.height);
  const x = side === "right" ? anchor.right + TIP_GAP : anchor.left - TIP_GAP - size.width;
  return { x, y, side };
}
