import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { placeTip, type TipSide } from "../lib/tooltipPosition";

/**
 * v0.30.9 (ADR-0047): every `title=` in the app, drawn in the app's style instead of the
 * WebView's system tooltip. Mounted once in `main.tsx`. Nothing else changes: an element
 * keeps writing `title="Restore"`, and this layer takes over when the mouse rests on it.
 *
 * How: the system tooltip needs the `title` attribute to still be there when its own
 * timer fires. So while the mouse is over a titled element the title is lifted off it,
 * and put back the moment the mouse leaves. At rest the DOM is exactly what React wrote,
 * so `getByTitle` in the specs and screen readers see what they always saw. While lifted,
 * an element with no text of its own (an icon button) gets the title as `aria-label`, so
 * it keeps its accessible name.
 *
 * Mouse only, like the system tooltip (the user's choice): nothing on keyboard focus.
 * Below the element by default, flipping above near the bottom edge; a container can ask
 * for another side with `data-tip-side` (the rail says `right`). 500 ms before the first
 * one, none when moving straight to a neighbour. Hidden by a click, a key, a scroll or
 * the window losing focus, and not shown again until the mouse leaves and comes back.
 *
 * v0.40.4: the titles of everything around the element are lifted with it. With only the
 * innermost one gone, the system tooltip showed the next title out, beside ours. An element with
 * `data-tip-cut` shows its tooltip only while its own text is cut off.
 *
 * Known limit: if React removes a title *while* it is lifted, React's `removeAttribute`
 * finds nothing to remove, and the old title comes back on leave. Rare, since it needs
 * the title prop to go `undefined` under a resting mouse.
 */

const OPEN_DELAY_MS = 500;
/** After one tooltip hides, the next opens at once if the mouse arrives within this. */
const SKIP_DELAY_MS = 300;

/** Marked `data-tip-cut`, and all of its text can be read as it is. */
function readableAsItIs(el: Element): boolean {
  return el.hasAttribute("data-tip-cut") && el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight;
}

export default function TooltipLayer() {
  const bubbleRef = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLSpanElement>(null);
  const arrowRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!bubbleRef.current || !textRef.current || !arrowRef.current) return;
    // Typed consts, because the function declarations below are hoisted and would not
    // see the null check above.
    const bubble: HTMLDivElement = bubbleRef.current;
    const text: HTMLSpanElement = textRef.current;
    const arrow: HTMLSpanElement = arrowRef.current;

    /** The element whose title is lifted, and what the title said. */
    let anchor: Element | null = null;
    let lifted = "";
    let labelAdded = false;
    /** Titled elements around the anchor, and what theirs said. */
    const around = new Map<Element, string>();
    let visible = false;
    /** A click or key under a resting mouse: stay hidden until it moves to something else. */
    let suppressed = false;
    let hiddenAt = Number.NEGATIVE_INFINITY;
    let openTimer: number | undefined;
    let frame = 0;

    // React may set the title again while it is lifted (a count in it changed). Lift the
    // new one too, or the system tooltip gets its chance.
    const watcher = new MutationObserver(() => {
      if (anchor) lift(anchor);
      for (const el of around.keys()) liftAround(el);
    });

    function liftAround(el: Element) {
      const title = el.getAttribute("title");
      if (title === null) return;
      el.removeAttribute("title");
      around.set(el, title);
    }

    function lift(el: Element) {
      const title = el.getAttribute("title");
      if (title === null) return;
      el.removeAttribute("title");
      lifted = title;
      text.textContent = title;
      if (labelAdded) el.setAttribute("aria-label", title);
    }

    function release() {
      if (!anchor) return;
      watcher.disconnect();
      anchor.setAttribute("title", lifted);
      if (labelAdded) anchor.removeAttribute("aria-label");
      for (const [el, title] of around) el.setAttribute("title", title);
      around.clear();
      anchor = null;
      labelAdded = false;
    }

    function hide() {
      window.clearTimeout(openTimer);
      cancelAnimationFrame(frame);
      if (visible) hiddenAt = performance.now();
      visible = false;
      bubble.hidden = true;
    }

    function place() {
      if (!anchor || !anchor.isConnected) return hide();
      const rect = anchor.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) return hide();
      const preferred = (anchor.closest("[data-tip-side]")?.getAttribute("data-tip-side") ?? "bottom") as TipSide;
      const p = placeTip(
        rect,
        { width: bubble.offsetWidth, height: bubble.offsetHeight },
        { width: window.innerWidth, height: window.innerHeight },
        preferred,
      );
      bubble.style.left = `${Math.round(p.x)}px`;
      bubble.style.top = `${Math.round(p.y)}px`;
      bubble.dataset.side = p.side;
      const vertical = p.side === "top" || p.side === "bottom";
      // The arrow is a 10px square turned 45°, half of it outside the bubble.
      arrow.style.left = vertical ? `${Math.round(p.arrow - 5)}px` : p.side === "right" ? "-4px" : "";
      arrow.style.right = !vertical && p.side === "left" ? "-4px" : "";
      arrow.style.top = vertical ? (p.side === "bottom" ? "-4px" : "") : `${Math.round(p.arrow - 5)}px`;
      arrow.style.bottom = vertical && p.side === "top" ? "-4px" : "";
      // Follow the anchor while it moves under a still mouse (a canvas easing its view).
      frame = requestAnimationFrame(place);
    }

    function show() {
      if (!anchor || suppressed || !lifted.trim() || readableAsItIs(anchor)) return;
      visible = true;
      bubble.hidden = false; // measured by `place`, so it has to be laid out first
      place();
    }

    function hoverTo(next: Element | null) {
      release();
      hide();
      suppressed = false;
      // `title=""` is how an element opts out of its parent's tooltip; honour it.
      if (!next || !next.getAttribute("title")?.trim()) return;
      anchor = next;
      labelAdded =
        !next.hasAttribute("aria-label") &&
        !next.hasAttribute("aria-labelledby") &&
        !next.textContent?.trim();
      lift(next);
      watcher.observe(next, { attributes: true, attributeFilter: ["title"] });
      for (let el = next.parentElement?.closest("[title]"); el; el = el.parentElement?.closest("[title]")) {
        liftAround(el);
        watcher.observe(el, { attributes: true, attributeFilter: ["title"] });
      }
      if (performance.now() - hiddenAt < SKIP_DELAY_MS) show();
      else openTimer = window.setTimeout(show, OPEN_DELAY_MS);
    }

    const onOver = (e: PointerEvent) => {
      if (e.pointerType !== "mouse" || !(e.target instanceof Element)) return;
      const titled = e.target.closest("[title]");
      // Still inside the lifted element (its own title is off, so `closest` skips it),
      // unless a titled child of it is the new innermost one.
      if (anchor?.contains(e.target) && !(titled && anchor.contains(titled))) return;
      hoverTo(titled);
    };

    const onOut = (e: PointerEvent) => {
      if (!anchor || e.pointerType !== "mouse") return;
      const to = e.relatedTarget;
      if (to instanceof Node && anchor.contains(to)) return;
      // Leaving: a pointerover for whatever is under the mouse now follows at once.
      release();
      hide();
    };

    const onDismiss = () => {
      hide();
      suppressed = true;
    };

    const onBlur = () => {
      release();
      hide();
    };

    document.addEventListener("pointerover", onOver);
    document.addEventListener("pointerout", onOut);
    document.addEventListener("pointerdown", onDismiss, true);
    document.addEventListener("keydown", onDismiss, true);
    document.addEventListener("wheel", onDismiss, { capture: true, passive: true });
    document.addEventListener("scroll", onDismiss, true);
    window.addEventListener("blur", onBlur);
    return () => {
      document.removeEventListener("pointerover", onOver);
      document.removeEventListener("pointerout", onOut);
      document.removeEventListener("pointerdown", onDismiss, true);
      document.removeEventListener("keydown", onDismiss, true);
      document.removeEventListener("wheel", onDismiss, true);
      document.removeEventListener("scroll", onDismiss, true);
      window.removeEventListener("blur", onBlur);
      release();
      hide();
    };
  }, []);

  // Same look as `components/ui/tooltip.tsx` (inverted, 12px, arrow), which nothing uses.
  // Above every dialog and menu (z-50), and never in the mouse's way.
  return createPortal(
    <div
      ref={bubbleRef}
      role="tooltip"
      hidden
      className="app-tooltip pointer-events-none fixed z-[100] max-w-[280px] animate-in rounded-md bg-foreground px-3 py-1.5 text-sm leading-snug text-balance whitespace-pre-line text-background fade-in-0 zoom-in-95 data-[side=bottom]:origin-top data-[side=left]:origin-right data-[side=right]:origin-left data-[side=top]:origin-bottom motion-reduce:animate-none"
    >
      <span ref={textRef} />
      <span ref={arrowRef} aria-hidden className="absolute size-2.5 rotate-45 rounded-[2px] bg-foreground" />
    </div>,
    document.body,
  );
}
