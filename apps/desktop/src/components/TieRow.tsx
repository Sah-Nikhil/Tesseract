import { Check, X } from "lucide-react";
import type { InboxTie } from "@tesseract/shared";
import { deniedBy, isPending, outermost, pendingIn, type Place, type Touch } from "../lib/ties";
import TieMark from "./TieMark";

/** v0.44: one thing the picked card or box is tied to: what it is, why, and the answer to give. Used
 *  by the panel and by the small card at a line. */
export default function TieRow({
  touch: t,
  number,
  title,
  place,
  home,
  hot,
  onHot,
  onGo,
  onApprove,
  onRemove,
}: {
  touch: Touch;
  /** The line's number; none for a row without a line. */
  number?: number;
  title: string;
  place: Place;
  /** The outer box the picked thing is in: said only when the other is elsewhere. */
  home: string | null;
  hot?: boolean;
  onHot?: (on: boolean) => void;
  onGo: () => void;
  onApprove: (ties: InboxTie[]) => void;
  onRemove: (ties: InboxTie[]) => void;
}) {
  const pending = isPending(t);
  const waiting = pendingIn(t.ties);
  const denied = deniedBy(t);
  const kinds = t.kinds.slice(0, 3).join(", ");
  const there = t.card ? outermost(place, t.box) : null;
  const where = there && there !== home ? place.boxes.get(there)?.name : null;
  const reason = t.ties.find((x) => x.reason)?.reason;
  const some = waiting.length > 1 ? ` ${waiting.length}` : "";
  return (
    <div className={"tie-row" + (hot ? " hot" : "")} onPointerEnter={() => onHot?.(true)} onPointerLeave={() => onHot?.(false)}>
      <span className={"tie-number" + (pending ? " pending" : "") + (number ? "" : " none")}>{number}</span>
      <button type="button" className="tie-go" onClick={onGo} title={`Go to ${title}`}>
        <span className="tie-title">{title}</span>
        <span className="tie-kind">
          <TieMark strength={t.strength} direction={t.direction} />
          <span>
            {kinds}
            {where && <span className="tie-where"> · in {where}</span>}
            {!t.card && t.ties.length > 1 && <span className="tie-where"> · {t.ties.length} ties</span>}
          </span>
        </span>
        {reason && <span className="tie-reason">{reason}</span>}
      </button>
      <span className={"tie-answers" + (pending ? "" : " quiet")}>
        {pending && (
          <button type="button" aria-label={`Approve${some}: ${title}`} title={`Approve${some}: it stays`} onClick={() => onApprove(waiting)}>
            <Check size={16} />
          </button>
        )}
        {denied.length > 0 && (
          <button
            type="button"
            aria-label={`${pending ? "Deny" : "Remove"}${some}: ${title}`}
            title={`${pending ? "Deny" : "Remove"}${some}: it won’t come back`}
            onClick={() => onRemove(denied)}
          >
            <X size={16} />
          </button>
        )}
      </span>
    </div>
  );
}
