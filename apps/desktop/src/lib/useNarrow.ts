import { useLayoutEffect, useRef, useState, type RefObject } from "react";

/**
 * v0.40: when a list beside the content (Notes' list, the Folders tree, Insights' Background
 * work panel) steps aside for an open Inspector or Version history: the width of the screen
 * without the rail, below which list (288px) + panel (320px) would leave the content under
 * 400px. The spacing stays the same at every width; something leaves instead.
 */
export const THREE_COLUMNS_MIN = 1008;

/**
 * Whether the element is narrower than `min` px. The element decides, not the window, so an
 * open side panel counts. False until it is measured, before the first paint.
 *
 * The first effect runs after every render on purpose: a screen that starts with "Loading…"
 * mounts its real element later, and an effect that ran once would have found nothing.
 */
export function useNarrow(ref: RefObject<HTMLElement | null>, min: number): boolean {
  const [narrow, setNarrow] = useState(false);
  const observed = useRef<{ el: HTMLElement; stop: () => void } | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el === (observed.current?.el ?? null)) return;
    observed.current?.stop();
    observed.current = null;
    if (!el) return;
    const measure = () => setNarrow(el.clientWidth > 0 && el.clientWidth < min);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    observed.current = { el, stop: () => ro.disconnect() };
  });
  useLayoutEffect(
    () => () => {
      observed.current?.stop();
      observed.current = null;
    },
    [],
  );
  return narrow;
}
