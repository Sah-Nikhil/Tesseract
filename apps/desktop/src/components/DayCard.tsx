import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { dayTitle, type DayKey, type TimelineCounts } from "../lib/timelineBuckets";
import { placeTip } from "../lib/tooltipPosition";
import ContentsCard from "./ContentsCard";

const OPEN_DELAY_MS = 300;
/** The card stays this long over an empty day or a gap, on the way from one dot to the next. */
const CLOSE_DELAY_MS = 120;

/**
 * v0.40.4: what was made on the day under the mouse, on a card beside the Timeline's calendar. It has
 * its own state, so pointing at a day draws no dot again. Mouse only, like every tooltip (ADR-0047).
 */
export default function DayCard({
  calendar,
  days,
  today,
}: {
  /** Its days are the `[data-dot]` elements. The card never covers any of it. */
  calendar: RefObject<HTMLElement | null>;
  days: TimelineCounts["days"];
  today: DayKey;
}) {
  const [day, setDay] = useState<DayKey | null>(null);
  const cardRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const nav = calendar.current;
    if (!nav) return;
    let shown = false;
    let over: DayKey | null = null;
    let timer: number | undefined;
    /** Where the mouse was at its last event: a page that moves under a still mouse sends events too. */
    let at = "";

    const show = (next: DayKey | null) => {
      window.clearTimeout(timer);
      shown = next !== null;
      setDay(next);
    };
    const onMove = (e: PointerEvent) => {
      const here = `${e.screenX},${e.screenY}`;
      if (e.pointerType !== "mouse" || here === at) return;
      at = here;
      const next = (e.target as Element).closest<HTMLElement>("[data-dot]")?.dataset.dot ?? null;
      if (next === over) return;
      over = next;
      window.clearTimeout(timer);
      if (next && shown) show(next);
      else if (next || shown) timer = window.setTimeout(() => show(next), next ? OPEN_DELAY_MS : CLOSE_DELAY_MS);
    };
    const onLeave = () => {
      over = null;
      show(null);
    };
    // Not again until the mouse goes to another day: `over` stays as it is.
    const dismiss = () => show(null);

    nav.addEventListener("pointermove", onMove);
    nav.addEventListener("pointerleave", onLeave);
    const always = { capture: true, passive: true };
    for (const type of ["pointerdown", "wheel", "scroll", "keydown"]) document.addEventListener(type, dismiss, always);
    window.addEventListener("blur", onLeave);
    return () => {
      window.clearTimeout(timer);
      nav.removeEventListener("pointermove", onMove);
      nav.removeEventListener("pointerleave", onLeave);
      for (const type of ["pointerdown", "wheel", "scroll", "keydown"]) document.removeEventListener(type, dismiss, always);
      window.removeEventListener("blur", onLeave);
    };
  }, [calendar]);

  // Beside the whole calendar, level with the day.
  useLayoutEffect(() => {
    const card = cardRef.current;
    const dot = calendar.current?.querySelector(`[data-dot="${day}"]`)?.getBoundingClientRect();
    if (!card || !dot) return;
    const { left, right } = calendar.current!.getBoundingClientRect();
    const { x, y } = placeTip(
      { left, right, top: dot.top, bottom: dot.bottom },
      { width: card.offsetWidth, height: card.offsetHeight },
      { width: window.innerWidth, height: window.innerHeight },
      "left",
    );
    card.style.left = `${Math.round(x)}px`;
    card.style.top = `${Math.round(y)}px`;
  }, [calendar, day, days]);

  const made = day === null ? undefined : days.get(day);
  if (day === null || !made) return null;
  return createPortal(
    <div
      ref={cardRef}
      role="tooltip"
      // The look of `ui/tooltip.tsx`, which can only stand beside its own trigger.
      className="pointer-events-none fixed z-50 w-max origin-right animate-in rounded-xl border border-border bg-popover text-popover-foreground shadow-md fade-in-0 zoom-in-95 motion-reduce:animate-none"
    >
      <ContentsCard title={dayTitle(day, today)} types={made.types}>
        {made.count.toLocaleString()} {made.count === 1 ? "item" : "items"}
      </ContentsCard>
    </div>,
    document.body,
  );
}
