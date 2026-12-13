import { MARK_BOX, MARK_INNER, MARK_MIDDLE, MARK_OUTER, MARK_STROKE, MARK_WEB } from "@tesseract/shared";

/**
 * The Tesseract mark, drawn from the generated path data in `packages/shared/src/mark.ts`,
 * so it cannot drift from the app icon. Flat `currentColor`: the metallic gradient belongs
 * to the app icon only (ADR-0040).
 */
export function TesseractMark({ size = 40, className }: { size?: number; className?: string }) {
  return (
    <svg
      role="img"
      aria-label="Tesseract"
      viewBox={`${MARK_BOX.x} ${MARK_BOX.y} ${MARK_BOX.w} ${MARK_BOX.h}`}
      height={size}
      width={(size * MARK_BOX.w) / MARK_BOX.h}
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
    >
      <path d={MARK_WEB} strokeWidth={MARK_STROKE.web} opacity={MARK_STROKE.webAlpha} />
      <path d={MARK_OUTER} strokeWidth={MARK_STROKE.outer} />
      <path d={MARK_MIDDLE} strokeWidth={MARK_STROKE.middle} />
      <path d={MARK_INNER} strokeWidth={MARK_STROKE.inner} />
    </svg>
  );
}
