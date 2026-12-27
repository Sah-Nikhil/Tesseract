import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import type { InboxTie } from "@tesseract/shared";
import { MAX_LINES, chain, foundIn, pendingIn, type Picked, type Place, type Touch } from "../lib/ties";
import { Button } from "./ui/button";
import TieRow from "./TieRow";

/** v0.44: what the picked card or box is, where it lies, and everything it is tied to. */
export default function TiePanel({
  picked,
  touches,
  place,
  titleOf,
  textOf,
  ask,
  side,
  hot,
  onHot,
  onGo,
  onPick,
  onApprove,
  onRemove,
  onSize,
}: {
  picked: Picked;
  touches: Touch[];
  place: Place;
  titleOf: (card: string) => string;
  textOf: (card: string) => string;
  ask?: React.ReactNode;
  side: "left" | "right";
  hot: string | null;
  onHot: (key: string | null) => void;
  onGo: (t: Touch) => void;
  onPick: (p: Picked | null) => void;
  onApprove: (ties: InboxTie[]) => void;
  onRemove: (ties: InboxTie[]) => void;
  /** Its height, so that lines and chips keep clear of it. */
  onSize: (h: number) => void;
}) {
  const ref = useRef<HTMLElement>(null);
  const [all, setAll] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    // The canvas zooms on every wheel event under it, with a native listener.
    const keep = (e: WheelEvent) => e.stopPropagation();
    el.addEventListener("wheel", keep);
    const ro = new ResizeObserver(() => onSize(el.offsetHeight));
    ro.observe(el);
    return () => {
      el.removeEventListener("wheel", keep);
      ro.disconnect();
    };
  }, [onSize]);

  const isCard = picked.kind === "card";
  const around = chain(place, isCard ? (place.cards.get(picked.id)?.box ?? null) : (place.boxes.get(picked.id)?.parent ?? null)).reverse();
  const ties = touches.flatMap((t) => t.ties);
  const waiting = pendingIn(ties);
  const found = foundIn(ties);
  const text = isCard ? textOf(picked.id) : "";
  const inside = isCard ? 0 : [...place.cards.values()].filter((c) => chain(place, c.box).includes(picked.id)).length;
  const rows = all ? touches : touches.slice(0, MAX_LINES);
  return (
    <aside
      ref={ref}
      className={`tie-panel ${side}`}
      aria-label="What this is tied to"
      onPointerDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      <button type="button" className="tie-close" aria-label="Close" title="Close" onClick={() => onPick(null)}>
        <X size={16} />
      </button>
      {around.length > 0 && (
        <div className="tie-path">
          {around.map((b, i) => (
            <span key={b}>
              {i > 0 && " › "}
              <button type="button" onClick={() => onPick({ kind: "box", id: b })}>
                {place.boxes.get(b)?.name}
              </button>
            </span>
          ))}
        </div>
      )}
      <h2 className={isCard ? undefined : "box"}>{isCard ? titleOf(picked.id) : place.boxes.get(picked.id)?.name}</h2>
      {text && <p className="tie-text">{text}</p>}
      {!isCard && <p className="tie-text">{inside === 1 ? "1 item" : `${inside} items`}</p>}

      {ask}

      {(touches.length > 0 || !ask) && <h3>{touches.length > 0 ? "Tied to" : "Tied to nothing"}</h3>}
      {rows.map((t, i) => (
        <TieRow
          key={t.key}
          touch={t}
          number={i < MAX_LINES ? i + 1 : undefined}
          title={t.card ? titleOf(t.card) : (place.boxes.get(t.box ?? "")?.name ?? "")}
          place={place}
          home={around[0] ?? picked.id}
          hot={hot === t.key}
          onHot={(on) => onHot(on ? t.key : null)}
          onGo={() => onGo(t)}
          onApprove={onApprove}
          onRemove={onRemove}
        />
      ))}
      {touches.length > MAX_LINES && (
        <button type="button" className="tie-more" onClick={() => setAll(!all)}>
          {all ? "Show fewer" : `${touches.length - MAX_LINES} more`}
        </button>
      )}
      {found.length > 0 && (
        <div className="tie-foot">
          {waiting.length > 0 && (
            <Button size="sm" onClick={() => onApprove(waiting)}>
              Approve all {waiting.length > 1 ? waiting.length : ""}
            </Button>
          )}
          <Button size="sm" variant="outline" onClick={() => onRemove(found)}>
            Remove all {found.length > 1 ? found.length : ""}
          </Button>
        </div>
      )}
    </aside>
  );
}
