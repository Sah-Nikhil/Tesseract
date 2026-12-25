import { useEffect, useRef, type KeyboardEvent, type PointerEvent } from "react";
import { MEMO_CLEANUP_OPTIONS, type MemoCleanup } from "@tesseract/shared";
import { reducedMotion } from "../../lib/entering";
import { cn } from "../../lib/utils";
import { LogoLines } from "./Logo";
import { clamp01, CUBE_RADIUS, drawLogo, LOGO_LINES } from "./logoLines";
import "./onboarding.css";

/** One strand of the voice: two waves of its own, and how strongly it shows. */
const STRANDS = Array.from({ length: 11 }, (_, i) => {
  const r = (n: number) => {
    const v = Math.sin(i * 127.1 + n * 311.7) * 43758.5453;
    return v - Math.floor(v);
  };
  return {
    size: 0.55 + r(1) * 0.45,
    slow: 3.2 + r(2) * 5.2,
    fast: 8 + r(3) * 9,
    shiftA: r(4) * 6.28,
    shiftB: r(5) * 6.28,
    drift: (r(6) - 0.5) * 0.9,
    lane: (i - 5) / 5,
    opacity: 0.35 + r(7) * 0.65,
  };
});
const HEIGHT = 84;
const MID = HEIGHT / 2;
/** Half the bubble, so that it never hangs over either end. */
const PAD = 25;
const POINTS = 64;
const LAST = MEMO_CLEANUP_OPTIONS.length - 1;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/**
 * v0.43: first run's AI level. The strands are a voice memo, tangled at Fast and drawn into one clean
 * line at Accurate. The bubble holds the logo, one cube, two, then all of it, built as it is dragged.
 */
export function LevelSlider({ level, onChange, labelledBy }: { level: MemoCleanup; onChange: (l: MemoCleanup) => void; labelledBy: string }) {
  const at = MEMO_CLEANUP_OPTIONS.findIndex((o) => o.value === level);
  const track = useRef<HTMLDivElement>(null);
  const rest = useRef<SVGGElement>(null);
  const lit = useRef<SVGGElement>(null);
  const clip = useRef<SVGRectElement>(null);
  const bubble = useRef<HTMLSpanElement>(null);
  const zoom = useRef<SVGGElement>(null);
  const logo = useRef<SVGGElement>(null);
  const goal = useRef(at / LAST);
  const held = useRef(false);
  useEffect(() => {
    if (!held.current) goal.current = at / LAST;
  }, [at]);

  useEffect(() => {
    const calm = reducedMotion();
    let id = 0;
    let last = performance.now();
    let pos = goal.current;
    let speed = 0;
    let drawn = "";
    const frame = (now: number) => {
      id = requestAnimationFrame(frame);
      const dt = Math.min(0.032, (now - last) / 1000);
      last = now;
      const w = track.current?.clientWidth ?? 0;
      if (!w || !rest.current || !lit.current || !logo.current) return;
      if (calm) {
        // Nothing drifts, so a frame is only needed when the level or the size changed.
        pos = goal.current;
        if (drawn === `${pos} ${w}`) return;
        drawn = `${pos} ${w}`;
      } else {
        // A spring that settles without bouncing, stiffer while the bubble is held.
        const [pull, drag] = held.current ? [900, 56] : [260, 27];
        speed += ((goal.current - pos) * pull - speed * drag) * dt;
        pos += speed * dt;
      }
      const u = clamp01(pos);
      const t = calm ? 0 : now / 1000;
      const x = PAD + (w - 2 * PAD) * u;
      STRANDS.forEach((s, i) => {
        let d = "";
        for (let n = 0; n <= POINTS; n++) {
          const k = n / POINTS;
          const loose = 27 * (1 - k) ** 1.35 * Math.min(1, k * 7 + 0.25);
          const wave = 0.62 * Math.sin(s.slow * k * 3 + s.shiftA + t * s.drift) + 0.38 * Math.sin(s.fast * k * 3 + s.shiftB - t * s.drift * 1.4);
          d += `${n ? "L" : "M"}${(k * w).toFixed(1)} ${(MID + loose * s.size * wave + s.lane * 1.1 * (1 - k)).toFixed(1)}`;
        }
        rest.current!.children[i].setAttribute("d", d);
        lit.current!.children[i].setAttribute("d", d);
      });
      clip.current?.setAttribute("width", String(x));
      if (bubble.current) bubble.current.style.transform = `translate(${x}px, ${MID}px) translate(-50%, -50%)`;
      drawLogo(logo.current, u);
      // What there is of the logo always fills the bubble, a little more at each level.
      const z = u < 0.5 ? mix(10.5 / CUBE_RADIUS, 14 / 96, u * 2) : mix(14 / 96, 17 / 171.5, u * 2 - 1);
      zoom.current?.setAttribute("transform", `scale(${z})`);
      LOGO_LINES.forEach((l, i) => {
        const least = l.cube ? 1.25 : l.width < 3 ? 0.55 : 1.4;
        logo.current!.children[i].setAttribute("stroke-width", String(Math.max(l.width * z, least) / z));
      });
    };
    id = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(id);
  }, []);

  const pick = (n: number) => onChange(MEMO_CLEANUP_OPTIONS[Math.min(LAST, Math.max(0, n))].value);
  const move = (e: PointerEvent) => {
    const box = track.current!.getBoundingClientRect();
    goal.current = clamp01((e.clientX - box.x - PAD) / (box.width - 2 * PAD));
    pick(Math.round(goal.current * LAST));
  };
  const drop = () => {
    held.current = false;
    goal.current = Math.round(goal.current * LAST) / LAST;
  };
  const key = (e: KeyboardEvent) => {
    const to = { ArrowRight: at + 1, ArrowUp: at + 1, ArrowLeft: at - 1, ArrowDown: at - 1, Home: 0, End: LAST }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    pick(to);
  };

  return (
    <div>
      <div
        ref={track}
        role="slider"
        tabIndex={0}
        aria-labelledby={labelledBy}
        aria-valuemin={0}
        aria-valuemax={LAST}
        aria-valuenow={at}
        aria-valuetext={MEMO_CLEANUP_OPTIONS[at].label}
        onKeyDown={key}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          held.current = true;
          move(e);
        }}
        onPointerMove={(e) => held.current && move(e)}
        onPointerUp={drop}
        onPointerCancel={drop}
        onLostPointerCapture={drop}
        className="group relative cursor-grab touch-none outline-none active:cursor-grabbing"
        style={{ height: HEIGHT }}
      >
        <svg aria-hidden width="100%" height={HEIGHT} fill="none" strokeLinecap="round" className="onb-strands block">
          <defs>
            <clipPath id="onb-level">
              <rect ref={clip} width="0" height={HEIGHT} />
            </clipPath>
          </defs>
          <g ref={rest} className="stroke-muted-foreground" strokeWidth="1">
            {STRANDS.map((s, i) => (
              <path key={i} strokeOpacity={s.opacity * 0.6} />
            ))}
          </g>
          <g clipPath="url(#onb-level)">
            <g ref={lit} className="stroke-primary" strokeWidth="1.35">
              {STRANDS.map((s, i) => (
                <path key={i} strokeOpacity={s.opacity} />
              ))}
            </g>
          </g>
        </svg>
        <span
          ref={bubble}
          aria-hidden
          className="absolute top-0 left-0 block size-[50px] rounded-full bg-primary text-primary-foreground shadow-lg group-focus-visible:outline-2 group-focus-visible:outline-offset-3 group-focus-visible:outline-ring"
        >
          <svg
            width="50"
            height="50"
            viewBox="-25 -25 50 50"
            fill="none"
            stroke="currentColor"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="block transition-[scale] duration-200 group-hover:scale-105 group-active:scale-115"
          >
            <g ref={zoom}>
              <LogoLines groupRef={logo} at={at / LAST} />
            </g>
          </svg>
        </span>
      </div>
      {/* The slider says its level to a screen reader; these are the same choice for the mouse. */}
      <div className="mt-1 grid grid-cols-3 px-2" aria-hidden>
        {MEMO_CLEANUP_OPTIONS.map((o, i) => (
          <button
            key={o.value}
            type="button"
            tabIndex={-1}
            onClick={() => onChange(o.value)}
            className={cn(
              "cursor-pointer text-sm",
              i === 0 ? "text-left" : i === LAST ? "text-right" : "text-center",
              i === at ? "font-medium text-foreground" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}
