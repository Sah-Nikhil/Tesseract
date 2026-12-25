/**
 * v0.40.4: the Timeline's jumps, seen rather than teleported: a real scroll over rows that are really
 * there, ending like a spring.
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
export const BOUNCE_SHARE = 0.01;

/** The spring at the end: how much it holds back (1 would not bounce) and how quick it is, per second. */
const DAMPING = 0.76;
const SPEED = 11;
const DECAY = DAMPING * SPEED;
const SWING = SPEED * Math.sqrt(1 - DAMPING ** 2);

/** What is left of the way, `t` seconds after the spring is furthest past, where it is past by 1. */
const springLeft = (t: number) => -Math.exp(-DECAY * t) * (Math.cos(SWING * t) + (DECAY / SWING) * Math.sin(SWING * t));
/** Where the travel hands over to the spring: at its fastest, when nothing is pulling at it yet. */
const HANDOVER = (Math.acos(DAMPING) - Math.PI) / SWING;
const HANDOVER_LEFT = springLeft(HANDOVER);
const HANDOVER_SPEED = -Math.exp(-DECAY * HANDOVER) * (SPEED ** 2 / SWING) * Math.sin(SWING * HANDOVER);
/** By then it is a fraction of a pixel away. */
const SETTLED = 4 / DECAY;

/**
 * The movement of a jump over `distance` pixels: what is left of it after `t` seconds, and how long it
 * takes. It goes `past` the end by that much and comes back. One movement: the travel slows down to the
 * very speed the spring takes over at, so nowhere on the way does it stop or change speed at once. A
 * scroll that ends and a bounce that then begins were two movements, with a visible halt between them.
 */
export function glideCurve(distance: number, past: number): { left: (t: number) => number; seconds: number } {
  const travel = Math.min(1.1, 0.3 + 0.008 * Math.sqrt(distance));
  const way = distance - past * HANDOVER_LEFT;
  const speed = past * HANDOVER_SPEED * travel;
  return {
    seconds: past > 0 ? travel - HANDOVER + SETTLED : travel,
    left: (t) => {
      if (t >= travel) return past * springLeft(t - travel + HANDOVER);
      const u = t / travel;
      const eased = u ** 3 * (10 - 15 * u + 6 * u ** 2);
      const arriving = u ** 3 * (-4 + 7 * u - 3 * u ** 2);
      return distance - way * eased - speed * arriving;
    },
  };
}

/**
 * Scrolls `page` to `place()` and calls `done` when it is there. The place is asked for again on
 * arrival, so a row that changed its height on the way doesn't leave the page beside it. The user's own
 * wheel, touch, press or key stops it where it is. Returns the same stop, which calls `done` too.
 *
 * At the very top there is nothing past it, and no bounce.
 */
export function glide(page: HTMLElement, place: () => number, done: () => void): () => void {
  const listening = new AbortController();
  let frame = 0;
  let tries = 0;

  const stop = () => {
    if (listening.signal.aborted) return;
    listening.abort();
    cancelAnimationFrame(frame);
    done();
  };
  const go = () => {
    const at = place(); // Makes the room the next line counts with.
    const end = page.scrollHeight - page.clientHeight;
    const to = Math.max(0, Math.min(at, end));
    const from = page.scrollTop;
    const distance = Math.abs(to - from);
    if (distance < 1 || lessMotion() || tries === 3) {
      page.scrollTop = to;
      return stop();
    }
    tries++;
    const way = Math.sign(to - from);
    const room = way > 0 ? end - to : to;
    const { left, seconds } = glideCurve(distance, Math.min(BOUNCE_PX, distance * BOUNCE_SHARE, room));
    let start: number | undefined;
    const step = (now: number) => {
      start ??= now;
      const t = (now - start) / 1000;
      if (t >= seconds) {
        page.scrollTop = to;
        return go();
      }
      page.scrollTop = to - way * left(t);
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
  };

  const on = { capture: true, passive: true, signal: listening.signal };
  const byHand = (e: Event) => {
    if (forThePage(e)) stop();
  };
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
