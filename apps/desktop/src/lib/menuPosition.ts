/**
 * v0.20.1: keeping a pointer-positioned context menu inside the window.
 *
 * The two hand-rolled menus (`CardContextMenu`, `TextContextMenu`) are opened at
 * `e.clientX/clientY` and were positioned by writing those numbers straight into
 * `left`/`top`. That always opens down-and-right, so right-clicking a card near
 * the bottom of the viewport put half the menu below the window edge — Inspector
 * and Move to Trash simply weren't reachable, and the card you'd want them for is
 * the one you just dragged to the bottom.
 *
 * Radix does this for the menus it owns; these two don't use Radix, deliberately
 * (they open against a point we hit-tested ourselves, not a trigger element we
 * render — see `ctx-menu.css`). So the collision handling has to exist here.
 *
 * The rule is the platform's: open forward from the point, flip back over it when
 * that would overflow, and clamp when neither side has room. Pure and DOM-free so
 * it is testable; `useMenuFit` is the thin measure-and-apply half.
 */

import { useLayoutEffect, useState, type CSSProperties } from "react";

/** Breathing room kept between the menu and the window edge, in CSS px. */
export const MENU_MARGIN = 8;

export type MenuFit = {
  left: number;
  top: number;
  /** What the menu may grow to before it has to scroll. */
  maxHeight: number;
};

/**
 * One axis of the fit. `point` is where the user clicked, `size` the menu's
 * natural extent, `viewport` the window's — all in the same axis.
 *
 * Returns where the menu starts and how much room it actually has, which are
 * different questions once neither side fits.
 */
function fitAxis(
  point: number,
  size: number,
  viewport: number,
  margin: number,
): { start: number; room: number } {
  const forward = viewport - margin - point; // room from the point to the far edge
  const backward = point - margin; // room from the point to the near edge

  // Preferred: open forward from the click, the way every menu does.
  if (size <= forward) return { start: point, room: size };
  // Flip: the menu's far edge lands on the click point instead.
  if (size <= backward) return { start: point - size, room: size };

  // Fits neither way — the window is shorter than the menu. Take the roomier
  // side, pin the menu to that edge, and let the caller cap its height.
  return forward >= backward
    ? { start: point, room: Math.max(0, forward) }
    : { start: margin, room: Math.max(0, backward) };
}

/**
 * Where to draw a menu of `size` opened at `point`, given the window.
 *
 * `left`/`top` are viewport coordinates (these menus are `position: fixed`).
 * `maxHeight` equals the menu's own height whenever it fits, so applying it is a
 * no-op in the normal case and only bites when the window is genuinely too short.
 */
export function fitMenu(
  point: { x: number; y: number },
  size: { w: number; h: number },
  viewport: { w: number; h: number },
  margin: number = MENU_MARGIN,
): MenuFit {
  const x = fitAxis(point.x, size.w, viewport.w, margin);
  const y = fitAxis(point.y, size.h, viewport.h, margin);
  return {
    // A click inside the margin itself (or a viewport narrower than two margins)
    // can still push `start` negative; the menu is more use flush to the edge.
    left: Math.max(margin, x.start),
    top: Math.max(margin, y.start),
    maxHeight: y.room,
  };
}

/**
 * Measure the menu, then place it. Returns a ref to put on the menu element and
 * the style to spread onto it.
 *
 * The menu's size is whatever its entries add up to, so it can only be measured
 * after it exists: the first render puts it at the raw click point with
 * `visibility: hidden` (which still lays out, unlike `display: none`), the layout
 * effect measures and fits it, and it becomes visible already in the right place —
 * no flash of a menu hanging off the edge.
 *
 * The ref is a **callback** ref, and the `ResizeObserver` is not decoration:
 *   - the callback ref makes the element itself an effect dependency, so a menu
 *     that closes and reopens at the *same* coordinates with different entries
 *     (TextContextMenu's Cut/Copy/Paste come and go with the selection and the
 *     clipboard) re-measures instead of reusing the old fit;
 *   - the observer catches a size change with no remount at all.
 * Applying `maxHeight` can itself resize the element, so this must not oscillate —
 * it doesn't, because a fitted menu measures back to the same fit (`fitMenu` is
 * idempotent under its own output; there's a test).
 */
export function useMenuFit(x: number, y: number): {
  ref: (el: HTMLDivElement | null) => void;
  style: CSSProperties;
} {
  const [el, setEl] = useState<HTMLDivElement | null>(null);
  const [fit, setFit] = useState<MenuFit | null>(null);

  useLayoutEffect(() => {
    // v0.34: a closed menu forgets its fit. `TextContextMenu` stays mounted and only
    // its menu element comes and goes, so a kept fit was applied to the *next* menu
    // before it was measured: its stale `maxHeight` capped the new menu, which then
    // measured back to the cap and stayed there.
    if (!el) {
      setFit(null);
      return;
    }
    const measure = () => {
      // v0.34: the observer also fires when the menu is removed, and a detached
      // element measures 0×0 — that fit (`maxHeight: 0`) is what drew the empty
      // thin bar on the next right-click in a note. Only measure a live element.
      if (!el.isConnected) return;
      const r = el.getBoundingClientRect();
      const next = fitMenu(
        { x, y },
        { w: r.width, h: r.height },
        { w: window.innerWidth, h: window.innerHeight },
      );
      setFit((prev) =>
        prev &&
        prev.left === next.left &&
        prev.top === next.top &&
        prev.maxHeight === next.maxHeight
          ? prev
          : next,
      );
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [el, x, y]);

  return {
    ref: setEl,
    style: fit
      ? { left: fit.left, top: fit.top, maxHeight: fit.maxHeight }
      : { left: x, top: y, visibility: "hidden" },
  };
}
