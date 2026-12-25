import { useEffect, useRef, type RefObject } from "react";
import { MARK_BOX } from "@tesseract/shared";
import { reducedMotion } from "../../lib/entering";
import { animate, clamp01, drawLogo, grown, LOGO_LINES } from "./logoLines";

/** The logo's lines at `at`; `drawLogo` moves them from there. */
export function LogoLines({ groupRef, at }: { groupRef: RefObject<SVGGElement | null>; at: number }) {
  return (
    <g ref={groupRef}>
      {LOGO_LINES.map((l, i) => {
        const t = grown(l, at);
        return (
          <line
            key={i}
            x1={l.x1}
            y1={l.y1}
            x2={l.x1 + (l.x2 - l.x1) * t}
            y2={l.y1 + (l.y2 - l.y1) * t}
            strokeWidth={l.width}
            opacity={l.opacity}
            style={{ visibility: t > 0 ? "visible" : "hidden" }}
          />
        );
      })}
    </g>
  );
}

const START_MS = 450;
const BUILD_MS = 3200;

/** Welcome's logo, building itself out of its smallest cube. */
export function LogoOpening({ size }: { size: number }) {
  const lines = useRef<SVGGElement>(null);
  const calm = useRef(reducedMotion()).current;
  useEffect(() => {
    if (calm) return;
    return animate((ms) => {
      const p = clamp01((ms - START_MS) / BUILD_MS);
      if (lines.current) drawLogo(lines.current, p);
      return p === 1;
    });
  }, [calm]);
  return (
    <svg
      role="img"
      aria-label="Tesseract"
      height={size}
      width={(size * MARK_BOX.w) / MARK_BOX.h}
      viewBox={`${MARK_BOX.x} ${MARK_BOX.y} ${MARK_BOX.w} ${MARK_BOX.h}`}
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="onb-cube-in"
    >
      <LogoLines groupRef={lines} at={calm ? 1 : 0} />
    </svg>
  );
}
