import { useSyncExternalStore } from "react";
import { Lock, LockOpen } from "lucide-react";
import { toggleCanvasLock, useCanvasLock } from "../lib/canvasLock";

/** What the pill needs to know about the view, published by `CanvasSurface`. */
export interface ZoomInfo {
  zoom: number;
  /** Is every card and box on screen? The pill hides when it is. */
  allInView: boolean;
}

/**
 * v0.30.7: the canvas's zoom readout, with "Fit all" and "100%".
 *
 * The zoom half is shown **only while part of the canvas is off screen** — the moment a way back to
 * everything is useful, which is also the moment the readable opening zoom
 * (`canvasOpenMode: "readable"`) has cut something off. A canvas showing all of
 * itself has nothing to offer here. The lock (`canvasLock`) is always there, unless the canvas
 * is empty.
 *
 * It reads the view through `subscribe`/`getInfo` rather than a prop because the
 * view lives in a ref inside `CanvasSurface` and changes on every pan frame: a prop
 * would re-render every card on the canvas to update one number.
 */
export default function CanvasZoomPill({
  empty,
  subscribe,
  getInfo,
  onFitAll,
  onActualSize,
  end,
}: {
  /** Nothing on the canvas, so nothing to find and nothing to lock. */
  empty: boolean;
  subscribe: (listener: () => void) => () => void;
  getInfo: () => ZoomInfo;
  onFitAll: () => void;
  onActualSize: () => void;
  /** v0.44: what a screen adds after the lock (the Inbox: the "?" for its lines). */
  end?: React.ReactNode;
}) {
  const info = useSyncExternalStore(subscribe, getInfo);
  const locked = useCanvasLock();
  if (empty) return null;
  const pct = Math.round(info.zoom * 100);
  return (
    <div
      className={"canvas-zoom-pill" + (info.allInView ? " lock-only" : "")}
      // A press here must not start a pan of the canvas underneath.
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      {!info.allInView && (
        <>
          <span className="zoom-value" aria-label={`Zoom ${pct}%`}>
            {pct}%
          </span>
          <button type="button" onClick={onFitAll} title="Show every card at once">
            Fit all
          </button>
          <button type="button" onClick={onActualSize} disabled={pct === 100} title="Zoom to 100%">
            100%
          </button>
        </>
      )}
      <button
        type="button"
        className="canvas-lock"
        aria-pressed={locked}
        aria-label="Lock cards and boxes in place"
        title={locked ? "Locked: dragging only moves the view. Click to unlock" : "Lock cards and boxes in place"}
        onClick={toggleCanvasLock}
      >
        {locked ? <Lock size={14} /> : <LockOpen size={14} />}
      </button>
      {end}
    </div>
  );
}
