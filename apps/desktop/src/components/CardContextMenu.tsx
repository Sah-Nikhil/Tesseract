import { PanelRight, Pencil, Pin, RefreshCw, SquareArrowOutUpRight, Tags, Trash2 } from "lucide-react";
import type { CanvasObject } from "@tesseract/shared";
import { useMenuFit } from "../lib/menuPosition";
import "../ctx-menu.css";

/**
 * v0.17 Commit A: the Object card's right-click menu, lifted out of
 * `screens/Board.tsx`. Both Canvas surfaces open the same menu on a card, so it
 * lives here rather than being copy-pasted into `screens/CustomCanvas.tsx`.
 *
 * Deliberately still hand-rolled rather than a Radix ContextMenu: it is opened at
 * pointer coordinates from the surface's own hit-testing, and wrapping a pannable
 * canvas in a `ContextMenuTrigger` fights that (KNOWN_ISSUES § UI overhaul).
 *
 * Entries the host screen doesn't pass a handler for are simply not rendered —
 * that's how a Custom Canvas omits the Inbox-only ones.
 */

export type CardMenuState = { x: number; y: number; object: CanvasObject };

function openLabel(type: string): string {
  if (type === "note") return "Open in editor";
  if (type === "canvas_drawing") return "Open drawing";
  if (type === "image") return "Preview";
  if (type === "custom_canvas") return "Open canvas";
  if (type === "voice_memo") return "Open memo"; // v0.18: transcript + player
  return "Open";
}

export default function CardContextMenu({
  menu,
  onClose,
  onOpen,
  onTogglePin,
  onRename,
  onInspect,
  onRefreshPreview,
  onRetag,
  onTrash,
}: {
  menu: CardMenuState;
  onClose: () => void;
  onOpen: (o: CanvasObject) => void;
  /** Omitted on a Custom Canvas — pinning is a Sync-classification concept (ADR-0002). */
  onTogglePin?: (o: CanvasObject) => void;
  onRename?: (o: CanvasObject) => void;
  onInspect?: (o: CanvasObject) => void;
  /** v0.17.2: bookmarks only — re-fetch og:title/og:image (ADR-0022). */
  onRefreshPreview?: (o: CanvasObject) => void;
  /** v0.31.23: redo this one card's AI tags, as a background job; no dialog. */
  onRetag?: (o: CanvasObject) => void;
  onTrash?: (o: CanvasObject) => void;
}) {
  const o = menu.object;
  const run = (f: (o: CanvasObject) => void) => () => {
    f(o);
    onClose();
  };

  // v0.20.1: flips up/left rather than running off the window. A card near the
  // bottom of the viewport is exactly where you right-click to trash it, and the
  // raw click point put Inspector and Move to Trash below the edge.
  const { ref, style } = useMenuFit(menu.x, menu.y);

  return (
    <div ref={ref} className="ctx-menu" style={style} onPointerDown={(e) => e.stopPropagation()}>
      <button onClick={run(onOpen)}>
        <SquareArrowOutUpRight size={14} /> {openLabel(o.type)}
      </button>

      {/* v0.19.1 (ADR-0023): pinning means two different things depending on where
          the card is, because "the user has decided about this card" means different
          things there. Inside a box it holds the card's spot — the box arranges every
          member it isn't holding. Loose on the canvas it is the original Sync
          opt-out. The label says which, rather than leaving the user to find out. */}
      {onTogglePin && (
        <button onClick={run(onTogglePin)}>
          <Pin size={14} />
          {o.primaryCollectionId
            ? o.boxPlaced
              ? "Un-pin (let the box arrange it)"
              : "Pin in place (keep this spot)"
            : o.pinned
              ? "Un-pin (let Sync manage)"
              : "Pin (keep here)"}
        </button>
      )}

      {/* Notes derive their card title from the document's first heading
          (titleFor), so a stored `title` wouldn't show — every other type,
          voice memos included, renders `title || aiTitle`. */}
      {onRename && o.type !== "note" && <button onClick={run(onRename)}><Pencil size={14} /> Rename</button>}

      {/* v0.17.2: the manual path — retry after a failed fetch, refresh a stale
          preview, or get one at all when automatic previews are switched off. It is
          the only menu entry here that makes a network request, so it says "Fetch"
          rather than hiding behind a vaguer verb. */}
      {onRefreshPreview && o.type === "bookmark" && (
        <button onClick={run(onRefreshPreview)}>
          <RefreshCw size={14} />
          {o.aiTitle || o.attachmentPath ? "Refresh preview" : "Fetch preview"}
        </button>
      )}

      {/* A canvas card is a container, never embedded, so the tag pass can't read it. */}
      {onRetag && o.type !== "custom_canvas" && <button onClick={run(onRetag)}><Tags size={14} /> Re-tag</button>}

      {onInspect && <button onClick={run(onInspect)}><PanelRight size={14} /> Inspector</button>}

      {onTrash && (
        <>
          <div className="ctx-sep" />
          <button className="danger" onClick={run(onTrash)}>
            <Trash2 size={14} /> Move to Trash
          </button>
        </>
      )}
    </div>
  );
}
