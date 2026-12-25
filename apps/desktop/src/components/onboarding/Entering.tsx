import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { MARK_BOX } from "@tesseract/shared";
import { getEntering, setEntering, useEntering } from "../../lib/entering";
import { cn } from "../../lib/utils";
import { LogoLines } from "./Logo";
import { animate, clamp01, CUBE_RADIUS, drawLogo, LOGO_LINES, smooth } from "./logoLines";
import "./onboarding.css";

const FADE = 650;
const MOVE = 1300;
const UNDO = 3900;
const REST = 400;
const FLY = 2100;
const REVEAL = 700;
/** The logo starts to unravel just before it has arrived. */
const OVERLAP = 200;

/**
 * v0.43: from first run into the app. First run fades, its logo comes to the centre and folds back into
 * the smallest cube, and the cube flies past with the empty ground of the main view inside it. The app
 * is behind an opaque cover until then, so none of it shows early. A click or a key skips it.
 *
 * Mounted beside App in `main.tsx`; `lib/entering.ts` says when.
 */
export default function Entering() {
  const entering = useEntering();
  const active = entering !== null;
  const from = entering?.from;
  const view = entering?.view ?? "inbox";
  const phase = entering?.phase;
  const place = useRef<SVGGElement>(null);
  const lines = useRef<SVGGElement>(null);
  const cover = useRef<HTMLDivElement>(null);
  const ground = useRef<HTMLDivElement>(null);

  const reveal = useCallback(() => {
    if (from) setEntering({ phase: "reveal", from, view });
  }, [from, view]);

  useLayoutEffect(() => {
    if (!active || !from) return;
    let covered = false;
    const start = from.h / MARK_BOX.h;
    const put = (x: number, y: number, s: number) => place.current?.setAttribute("transform", `translate(${x} ${y}) scale(${s})`);
    put(from.x, from.y, start);
    return animate((ms) => {
      if (!place.current || !lines.current || !ground.current) return true;
      const w = window.innerWidth;
      const h = window.innerHeight;
      const big = Math.min(230, w * 0.5, h * 0.5) / MARK_BOX.h;
      // Large enough that the nearest side of the cube is past the corners of the window.
      const last = (Math.hypot(w, h) / 2 / (CUBE_RADIUS * Math.cos(Math.PI / 6))) * 1.12;
      if (!covered && ms >= FADE) {
        covered = true;
        // Unless it was skipped before this: a phase never goes back.
        if (getEntering()?.phase === "fade") setEntering({ phase: "logo", from, view });
      }
      const t = Math.max(0, ms - FADE);
      const moved = smooth(clamp01(t / MOVE));
      drawLogo(lines.current, 1 - clamp01((t - MOVE + OVERLAP) / UNDO));
      const f = clamp01((t - MOVE + OVERLAP - UNDO - REST) / FLY);
      // The same growth each moment reads as something coming closer: slow, then past.
      const s = f === 0 ? start + (big - start) * moved : big * (last / big) ** (f * f * (1.6 - 0.6 * f));
      put(from.x + (w / 2 - from.x) * moved, from.y + (h / 2 - from.y) * moved, s);
      if (f > 0) {
        LOGO_LINES.forEach((l, i) => {
          if (!l.cube) return;
          const el = lines.current!.children[i] as SVGLineElement;
          el.setAttribute("stroke-width", String(l.width * (big / s) ** 0.55));
          // The edges that meet in the middle would stay in the middle, however close the cube is.
          if (l.x1 === 0 && l.y1 === 0) el.style.opacity = String(1 - clamp01(f / 0.5));
        });
        const r = CUBE_RADIUS * s;
        const corners = Array.from({ length: 6 }, (_, i) => {
          const a = (i * Math.PI) / 3 - Math.PI / 2;
          return `${w / 2 + r * Math.cos(a)}px ${h / 2 + r * Math.sin(a)}px`;
        });
        ground.current.style.clipPath = `polygon(${corners.join(",")})`;
        ground.current.style.opacity = String(clamp01(f / 0.6));
      }
      if (f === 1) reveal();
      return f === 1;
    });
    // One run per entrance: the phases it goes through must not restart it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  // Nothing reaches the app while it is covered: not a click, a shortcut, a paste or the Tab key.
  const covering = phase === "fade" || phase === "logo";
  useEffect(() => {
    if (!covering) return;
    const root = document.getElementById("root");
    if (root) root.inert = true;
    const stop = (e: Event) => {
      e.preventDefault();
      e.stopImmediatePropagation();
      // Not a held key (the Enter that pressed "Open Tesseract"), and not Ctrl, Shift or Alt alone: the
      // letter that follows would reach the app and run a shortcut there.
      const skips = e instanceof KeyboardEvent ? !e.repeat && !["Control", "Shift", "Alt", "Meta"].includes(e.key) : e.type === "pointerdown";
      if (skips) reveal();
    };
    const events = ["pointerdown", "keydown", "paste"];
    for (const name of events) window.addEventListener(name, stop, true);
    return () => {
      if (root) root.inert = false;
      for (const name of events) window.removeEventListener(name, stop, true);
    };
  }, [covering, reveal]);

  useEffect(() => {
    if (phase !== "reveal") return;
    const timer = window.setTimeout(() => setEntering(null), REVEAL);
    return () => window.clearTimeout(timer);
  }, [phase]);

  if (!entering) return null;
  return createPortal(
    <div
      ref={cover}
      data-entering={phase}
      aria-hidden
      className={cn(
        "fixed inset-0 z-[100] overflow-hidden text-accent-text transition-opacity duration-700 ease-out",
        phase === "logo" && "bg-background",
        phase === "reveal" && "pointer-events-none bg-background opacity-0",
      )}
    >
      <div ref={ground} className={cn("absolute inset-0 opacity-0", view === "graph" ? "bg-background" : "onb-ground")} />
      <svg className="absolute inset-0 size-full" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round">
        <g ref={place}>
          <LogoLines groupRef={lines} at={1} />
        </g>
      </svg>
    </div>,
    document.body,
  );
}
