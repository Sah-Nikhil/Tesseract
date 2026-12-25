/**
 * v0.40.4: the Timeline's jumps, seen rather than teleported. As in T3 Code, it is the browser's own
 * smooth scrolling, over rows that are really there. It ends with a slight bounce.
 */

export const lessMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

export const SCROLL_KEYS = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " ", "Tab"]);

/** Whether the user means the page. The calendar beside the list takes keys on its own, a click in it is
 *  the next jump, and the wheel scrolls it; but one short enough to fit passes the wheel on. */
export function forThePage(e: Event): boolean {
  const nav = e.target instanceof Element ? e.target.closest("nav") : null;
  return !nav || (e.type === "wheel" && nav.scrollHeight <= nav.clientHeight);
}

/** How far past its place a jump goes before it settles, at most: a short one goes less far. */
export const BOUNCE_PX = 14;
const BOUNCE_SHARE = 0.05;
const SETTLE_MS = 340;

/** Chromium takes 1.5 s at most. This is for an engine without `scrollend`, or one that never sends it. */
const GIVE_UP_MS = 4000;

/**
 * Scrolls `page` to `place()` and calls `done` when it is there. The place is asked for again on
 * arrival, so a row that changed its height on the way doesn't leave the page beside it. The user's own
 * wheel, touch, press or key stops it where it is. Returns the same stop, which calls `done` too.
 *
 * The scroll itself goes a little too far, so it slows down there without a break, and `rows` then
 * settle back. At the very top there is nothing past it, and no bounce.
 */
export function glide(page: HTMLElement, rows: HTMLElement, place: () => number, done: () => void): () => void {
  const listening = new AbortController();
  let timer: number | undefined;
  let tries = 0;
  let settling: Animation | undefined;

  const within = (top: number) => Math.max(0, Math.min(top, page.scrollHeight - page.clientHeight));
  const end = () => {
    listening.abort();
    window.clearTimeout(timer);
    done();
  };
  const stop = () => {
    if (listening.signal.aborted) return;
    // Halfway through the bounce, the page takes over what the rows are still off by.
    const left = settling ? new DOMMatrixReadOnly(getComputedStyle(rows).transform).m42 : 0;
    if (settling) {
      settling.onfinish = null;
      settling.cancel();
    }
    page.scrollTo({ top: page.scrollTop - left, behavior: "instant" });
    end();
  };
  /** The page is put in its place and the rows look as if it were not yet: both in one frame. */
  const settle = (to: number, past: number) => {
    page.scrollTo({ top: to, behavior: "instant" });
    settling = rows.animate([{ transform: `translateY(${-past}px)` }, { transform: "none" }], {
      duration: SETTLE_MS,
      easing: "cubic-bezier(0.45, 0, 0.25, 1)",
    });
    settling.onfinish = end;
  };
  const go = () => {
    if (settling) return;
    window.clearTimeout(timer);
    const to = within(place());
    const past = page.scrollTop - to;
    if (Math.abs(past) < 1) return end();
    // `tries`: a jump that starts this close still has to scroll.
    if (tries > 0 && Math.abs(past) <= BOUNCE_PX + 1 && !lessMotion()) return settle(to, past);
    if (lessMotion() || tries === 3) {
      page.scrollTo({ top: to, behavior: "instant" });
      return end();
    }
    tries++;
    timer = window.setTimeout(() => {
      tries = 3;
      go();
    }, GIVE_UP_MS);
    page.scrollTo({ top: within(to - Math.sign(past) * Math.min(BOUNCE_PX, Math.abs(past) * BOUNCE_SHARE)), behavior: "smooth" });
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
 * The entrance of a list that replaced another: it slides in from where the jump was going, with the
 * same bounce. Calls `done` when it stands still. Returns what ends it early.
 */
export function slideIn(el: HTMLElement, from: "above" | "below", done: () => void): () => void {
  const way = from === "below" ? 1 : -1;
  const slide = el.animate(
    [
      { opacity: 0.2, transform: `translateY(${way * 2}rem)`, easing: "cubic-bezier(0.16, 1, 0.3, 1)" },
      { opacity: 1, transform: `translateY(${-way * BOUNCE_PX * 0.6}px)`, offset: 0.5, easing: "cubic-bezier(0.45, 0, 0.25, 1)" },
      { opacity: 1, transform: "none" },
    ],
    { duration: 350 + SETTLE_MS },
  );
  slide.onfinish = done;
  return () => {
    slide.onfinish = null;
    slide.cancel();
    done();
  };
}
