import { memo, useEffect, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { exportToSvg } from "@excalidraw/excalidraw";
import { PencilLine, Pin } from "lucide-react";
import { formatDuration } from "@tesseract/shared";
import type { CanvasObject } from "@tesseract/shared";
import { summarize } from "../lib/tiptap";
import { drawingFilesForThumb, liveFileIds, type DrawingFilesMap } from "../lib/drawingFiles";
import { titleFor } from "../lib/objectTitle";
import { useResolvedTheme } from "../lib/theme";
import TypeIcon from "./TypeIcon";
import "./object-card.css";
import { objectTypeLabel } from "../lib/objectTypeLabel";

/**
 * v0.17 Commit A: the *contents* of an Object card, extracted out of
 * `screens/Board.tsx` so the Inbox and every Custom Canvas render the same card.
 * The positioned `.board-card` wrapper (and its drag/double-click/context-menu
 * handlers) belongs to `CanvasSurface` — this component is deliberately
 * position-agnostic.
 */

// v0.31.1: one copy for every screen, in `lib/objectTitle.ts`.
export { titleFor };

export function snippetFor(o: CanvasObject): string {
  return o.type === "note" ? summarize(o.content, o.contentFormat).snippet : "";
}

// Excalidraw's scene is an untyped boundary and stays one. The element array comes
// out of `JSON.parse` on `objects.content`, and `exportToSvg`'s `appState` wants a
// full AppState where we deliberately pass a two-field subset. Typing either properly
// means vendoring Excalidraw's element union — a large surface for a thumbnail, and
// ADR-0010 keeps Excalidraw's footprint deliberately small. The `Array.isArray` guard
// below is the real check; the disables below say the types cannot add to it.
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument */

// A drawing card preview, rendered from the Object's stored Excalidraw scene via
// Excalidraw's own `exportToSvg` (ADR-0010 refinement — the one place we reuse it here).
// v0.39 Part 3: with the drawing's photos, loaded the same way the editor loads them.
export function DrawingThumb({ content, drawingId }: { content: string | null; drawingId: string }) {
  const [src, setSrc] = useState<string | null>(null);
  // v0.40.4: the scene keeps its light-theme colours, and Excalidraw flips them on a dark canvas.
  // Without the same flip here, black strokes vanished into the dark card.
  const dark = useResolvedTheme() === "dark";
  useEffect(() => {
    let alive = true;
    void (async () => {
      let els: any[] = [];
      try {
        els = content ? JSON.parse(content) : [];
      } catch {
        els = [];
      }
      if (!Array.isArray(els) || els.length === 0) {
        setSrc(null);
        return;
      }
      const fileIds = liveFileIds(els);
      let files: DrawingFilesMap = {};
      if (fileIds.length > 0) {
        try {
          files = await drawingFilesForThumb(drawingId, fileIds);
        } catch {
          // The thumbnail draws without its photos (Excalidraw's placeholder) rather than not at all.
        }
      }
      try {
        const svg = await exportToSvg({
          elements: els,
          // exportBackground:false ⇒ transparent SVG; viewBackgroundColor is inert here
          appState: { exportBackground: false, viewBackgroundColor: "#ffffff", exportWithDarkMode: dark } as any,
          files: files as any,
        });
        const str = new XMLSerializer().serializeToString(svg);
        if (alive) setSrc("data:image/svg+xml;utf8," + encodeURIComponent(str));
      } catch {
        if (alive) setSrc(null);
      }
    })();
    return () => {
      alive = false;
    };
  }, [content, drawingId, dark]);
  return src ? <img src={src} alt="" /> : <PencilLine size={22} style={{ color: "var(--muted-foreground)" }} />;
}

/* eslint-enable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument */

function ObjectCard({
  object: o,
  body,
  also,
}: {
  object: CanvasObject;
  /** Overrides the default body — used by the Custom Canvas's inline note/todo cards. */
  body?: React.ReactNode;
  /** v0.44: "also Money", the other box it belongs with. */
  also?: string;
}) {
  return (
    <>
      {body ? (
        body
      ) : o.type === "image" && o.attachmentPath ? (
        <img className="card-image" src={convertFileSrc(o.attachmentPath)} draggable={false} alt="" />
      ) : o.type === "canvas_drawing" ? (
        <div className="card-drawing">
          <DrawingThumb content={o.content} drawingId={o.id} />
        </div>
      ) : (
        <div className="card-body" data-title={titleFor(o)}>
          <div className="card-title">{titleFor(o)}</div>
          {snippetFor(o) && <div className="card-snippet">{snippetFor(o)}</div>}
        </div>
      )}
      {!(body && o.type === "custom_canvas") && <div className="card-kind">
        {/* v0.19.1: inside a box, the pin glyph marks a card the box is HOLDING
            (`boxPlaced`), not one that is merely filed — every filed card is
            `pinned` (membership, ADR-0002/D7), so showing that would put a pin on
            every card in every box and tell the user nothing. */}
        {(o.primaryCollectionId ? o.boxPlaced : o.pinned) && (
          <Pin size={11} style={{ flexShrink: 0, color: "var(--accent-text)" }} />
        )}
        <TypeIcon type={o.type} size={14} /> {objectTypeLabel(o.type)}
        {/* v0.16.1: voice memos only — formatDuration is null for every
            other type, so the meta row is unchanged elsewhere. */}
        {formatDuration(o.durationMs) && <span>· {formatDuration(o.durationMs)}</span>}
        {also && <span className="card-also" title={also}>{also}</span>}
      </div>}
    </>
  );
}

// v0.44: picking a card redraws the canvas; the cards themselves didn't change.
export default memo(ObjectCard);
