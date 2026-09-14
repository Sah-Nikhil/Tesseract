import { useEffect, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { exportToSvg } from "@excalidraw/excalidraw";
import { Pin } from "lucide-react";
import { formatDuration } from "@tesseract/shared";
import type { CanvasObject } from "@tesseract/shared";
import { summarize } from "../lib/tiptap";
import TypeIcon from "./TypeIcon";
import "./object-card.css";

/**
 * v0.17 Commit A: the *contents* of an Object card, extracted out of
 * `screens/Board.tsx` so the Inbox and every Custom Canvas render the same card.
 * The positioned `.board-card` wrapper (and its drag/double-click/context-menu
 * handlers) belongs to `CanvasSurface` — this component is deliberately
 * position-agnostic.
 */

export function fileName(p: string | null): string {
  return p ? (p.split(/[\\/]/).pop() ?? "") : "";
}

export function titleFor(o: CanvasObject): string {
  if (o.type === "note") return summarize(o.content, o.contentFormat).title || "New note";
  if (o.type === "bookmark") return o.title || o.content || "Bookmark";
  // v0.26 (ADR-0041): a voice memo never falls through to its filename.
  //
  // `put_with_id_core` stores an upload as `attachments/{the phone's uuidv7}.m4a`,
  // so for an untranscribed memo this arm printed the attachment's id on the card —
  // the "gibberish" in the report that prompted v0.26. It is not a name anyone
  // typed and it cannot become one: `enqueue_enrichment` gates on `has_content`, so
  // the desktop will not even queue a `title_summary` job for a memo whose
  // transcript never arrived. Matched to `screens/MemoView.tsx`'s
  // `memo.title ?? memo.aiTitle ?? "Voice memo"`, which is what the same memo
  // already said when opened — the card and the detail view disagreed about the
  // same row.
  if (o.type === "voice_memo") return o.title || o.aiTitle || "Voice memo";
  return o.title || o.aiTitle || fileName(o.attachmentPath) || o.type.replace("_", " ");
}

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
export function DrawingThumb({ content }: { content: string | null }) {
  const [src, setSrc] = useState<string | null>(null);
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
      try {
        const svg = await exportToSvg({
          elements: els,
          // exportBackground:false ⇒ transparent SVG; viewBackgroundColor is inert here
          appState: { exportBackground: false, viewBackgroundColor: "#ffffff" } as any,
          files: {},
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
  }, [content]);
  return src ? <img src={src} alt="" /> : <span style={{ fontSize: 28 }}>✏️</span>;
}

/* eslint-enable @typescript-eslint/no-explicit-any */

export default function ObjectCard({
  object: o,
  body,
}: {
  object: CanvasObject;
  /** Overrides the default body — used by the Custom Canvas's inline note/todo cards. */
  body?: React.ReactNode;
}) {
  return (
    <>
      {body ? (
        body
      ) : o.type === "image" && o.attachmentPath ? (
        <img className="card-image" src={convertFileSrc(o.attachmentPath)} draggable={false} alt="" />
      ) : o.type === "canvas_drawing" ? (
        <div className="card-drawing">
          <DrawingThumb content={o.content} />
        </div>
      ) : (
        <div className="card-body">
          <div className="card-title">{titleFor(o)}</div>
          {snippetFor(o) && <div className="card-snippet">{snippetFor(o)}</div>}
        </div>
      )}
      <div className="card-kind">
        {/* v0.19.1: inside a box, the pin glyph marks a card the box is HOLDING
            (`boxPlaced`), not one that is merely filed — every filed card is
            `pinned` (membership, ADR-0002/D7), so showing that would put a pin on
            every card in every box and tell the user nothing. */}
        {(o.primaryCollectionId ? o.boxPlaced : o.pinned) && (
          <Pin size={11} style={{ flexShrink: 0, color: "var(--accent-text)" }} />
        )}
        <TypeIcon type={o.type} size={12} /> {o.type.replace("_", " ")}
        {/* v0.16.1: voice memos only — formatDuration is null for every
            other type, so the meta row is unchanged elsewhere. */}
        {formatDuration(o.durationMs) && <span>· {formatDuration(o.durationMs)}</span>}
      </div>
    </>
  );
}
