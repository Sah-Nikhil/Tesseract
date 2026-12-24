/**
 * v0.40.4: the Timeline's jumps, seen rather than teleported. As in T3 Code, it is the browser's own
 * smooth scrolling, over rows that are really there.
 */

export const lessMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

export const SCROLL_KEYS = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " ", "Tab"]);

/** Whether the user means the page. The calendar beside the list takes keys on its own, a click in it is
 *  the next jump, and the wheel scrolls it; but one short enough to fit passes the wheel on. */
export function forThePage(e: Event): boolean {
  const nav = e.target instanceof Element ? e.target.closest("nav") : null;
  return !nav || (e.type === "wheel" && nav.scrollHeight <= nav.clientHeight);
}

/** Chromium takes 1.5 s at most. This is for an engine without `scrollend`, or one that never sends it. */
const GIVE_UP_MS = 4000;

/**
 * Scrolls `page` to `place()` and calls `done` when it is there. The place is asked for again on
 * arrival, so a row that changed its height on the way doesn't leave the page beside it. The user's own
 * wheel, touch, press or key stops it where it is. Returns the same stop, which calls `done` too.
 */
export function glide(page: HTMLElement, place: () => number, done: () => void): () => void {
  const listening = new AbortController();
  let timer: number | undefined;
  let tries = 0;

  const off = () => {
    const to = Math.max(0, Math.min(place(), page.scrollHeight - page.clientHeight));
    return Math.abs(to - page.scrollTop) >= 1 ? to : null;
  };
  const end = () => {
    listening.abort();
    window.clearTimeout(timer);
    done();
  };
  const stop = () => {
    if (listening.signal.aborted) return;
    page.scrollTo({ top: page.scrollTop, behavior: "instant" });
    end();
  };
  const go = () => {
    window.clearTimeout(timer);
    const to = off();
    if (to === null) return end();
    if (lessMotion() || tries === 3) {
      page.scrollTo({ top: to, behavior: "instant" });
      return end();
    }
    tries++;
    timer = window.setTimeout(() => {
      tries = 3;
      go();
    }, GIVE_UP_MS);
    page.scrollTo({ top: to, behavior: "smooth" });
  };

  const on = { capture: true, passive: true, signal: listening.signal };
  const byHand = (e: Event) => {
    if (forThePage(e)) stop();
  };
  page.addEventListener("scrollend", (e) => e.target === page && go(), on);
  page.addEventListener("wheel", byHand, on);
  page.addEventListener("touchstart", byHand, on);
  page.addEventListener("pointerdown", byHand, on);
  window.addEventListener("keydown", (e) => SCROLL_KEYS.has(e.key) && byHand(e), on);
  go();
  return stop;
}

/**
 * The entrance of a list that replaced another: it slides in from where the jump was going. Calls
 * `done` when it stands still. Returns what ends it early.
 */
export function slideIn(el: HTMLElement, from: "above" | "below", done: () => void): () => void {
  const slide = el.animate(
    [{ opacity: 0.2, transform: `translateY(${from === "below" ? "" : "-"}2rem)` }, { opacity: 1, transform: "none" }],
    { duration: 350, easing: "cubic-bezier(0.16, 1, 0.3, 1)" },
  );
  slide.onfinish = done;
  return () => {
    slide.onfinish = null;
    slide.cancel();
    done();
  };
}
