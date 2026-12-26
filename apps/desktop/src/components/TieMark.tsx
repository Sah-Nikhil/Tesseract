import type { TieStrength } from "@tesseract/shared";
import type { TieDirection } from "../lib/ties";

/** v0.44: a line in small, for a panel row and the legend: ends say the direction, stroke the strength. */
export default function TieMark({ strength, direction }: { strength: TieStrength; direction: TieDirection }) {
  return (
    <svg className={`tie-mark ${strength}`} width="26" height="10" viewBox="0 0 26 10" aria-hidden="true">
      <path d={`M${direction === "both" ? 5 : direction === "in" ? 8 : 1} 5H${direction === "both" ? 21 : direction === "out" ? 18 : 25}`} />
      {direction === "both" && <circle cx="4" cy="5" r="3" />}
      {direction === "both" && <circle cx="22" cy="5" r="3" />}
      {direction === "out" && <polygon points="25,5 18,1.5 18,8.5" />}
      {direction === "in" && <polygon points="1,5 8,1.5 8,8.5" />}
    </svg>
  );
}
