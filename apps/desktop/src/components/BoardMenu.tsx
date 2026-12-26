import { Check, Trash2 } from "lucide-react";
import { useMenuFit } from "../lib/menuPosition";
import { setShowTies, useShowTies } from "../lib/showTies";
import "../ctx-menu.css";

/** v0.44: right-click on the Inbox's empty canvas: the ties as a whole. */
export default function BoardMenu({
  at,
  waiting,
  found,
  onClose,
  onRemoveWaiting,
  onRemoveFound,
}: {
  at: { x: number; y: number };
  /** How many ties wait for approval, and how many were found by the AI in all. */
  waiting: number;
  found: number;
  onClose: () => void;
  onRemoveWaiting: () => void;
  onRemoveFound: () => void;
}) {
  const shown = useShowTies();
  const { ref, style } = useMenuFit(at.x, at.y);
  const run = (f: () => void) => () => {
    onClose();
    f();
  };
  return (
    <div ref={ref} className="ctx-menu" style={style} onPointerDown={(e) => e.stopPropagation()}>
      <button role="menuitemcheckbox" aria-checked={shown} onClick={run(() => setShowTies(!shown))}>
        <Check size={14} style={{ visibility: shown ? "visible" : "hidden" }} /> Show ties
      </button>
      {found > 0 && <div className="ctx-sep" />}
      {waiting > 0 && (
        <button onClick={run(onRemoveWaiting)}>
          <Trash2 size={14} /> Remove all unapproved ({waiting})
        </button>
      )}
      {found > 0 && (
        <button onClick={run(onRemoveFound)}>
          <Trash2 size={14} /> Remove all AI ties ({found})
        </button>
      )}
    </div>
  );
}
